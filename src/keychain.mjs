// OS keychain storage for sensitive provider keys (zero external npm dependencies).
// - Windows: DPAPI (CurrentUser) via PowerShell, ciphertext saved in secrets.json under `${name}Dpapi`.
// - macOS:   `security` generic-password CLI (service: workboard).
// - Linux:   `secret-tool` (libsecret); falls back to a 0o600 AES-256-GCM obfuscated file with a warning.
// - Tests:   when NODE_TEST_CONTEXT or WORKBOARD_KEYCHAIN_FILE is set, uses a fast local 0o600
//            AES-256-GCM file so tests never pay PowerShell/keychain startup overhead.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME, paths } from './paths.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';

const SERVICE = 'workboard';
let warnedFallback = false;

function testFile() {
  return process.env.WORKBOARD_KEYCHAIN_FILE || path.join(HOME, '.keychain.test.json');
}

function fallbackFile() {
  return path.join(HOME, '.keychain.json');
}

function useTestBackend() {
  return Boolean(process.env.WORKBOARD_KEYCHAIN_FILE || process.env.NODE_TEST_CONTEXT);
}

function localCipherKey() {
  let identity = 'workboard';
  try {
    identity = `${os.hostname()}:${os.userInfo().username}:${HOME}`;
  } catch {}
  return crypto.createHash('sha256').update(`workboard-keychain-v1:${identity}`).digest();
}

function sealLocal(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', localCipherKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function openLocal(blob) {
  if (!blob || typeof blob !== 'string') return null;
  if (!blob.startsWith('v1:')) return null;
  const parts = blob.split(':');
  if (parts.length !== 4) return null;
  try {
    const [, ivB64, tagB64, ctB64] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', localCipherKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function readLocalStore(file) {
  return readJson(file, {});
}

function writeLocalStore(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, data);
  try {
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  } catch {}
}

function hasSecretTool() {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync('which', ['secret-tool'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Windows DPAPI

export function dpapiEncrypt(plaintext) {
  const script = `Add-Type -AssemblyName System.Security; $b = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); $e = [Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'); [Convert]::ToBase64String($e)`;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: String(plaintext),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

export function dpapiDecrypt(ciphertext) {
  const script = `Add-Type -AssemblyName System.Security; $b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $d = [Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'); [Text.Encoding]::UTF8.GetString($d)`;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: String(ciphertext),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// ------------------------------------------------------------------ backend selection

export function keychainBackend() {
  if (useTestBackend()) return 'test-file';
  if (process.platform === 'win32') return 'dpapi';
  if (process.platform === 'darwin') return 'macos-keychain';
  if (hasSecretTool()) return 'secret-tool';
  return 'file-fallback';
}

function warnFileFallback() {
  if (warnedFallback) return;
  warnedFallback = true;
  console.warn('[workboard] secret-tool không có sẵn trên máy Linux này; lưu bí mật trong tệp mã hoá quyền 0600.');
}

// ------------------------------------------------------------------ public API

export function getSecret(name, { secretsPath = paths.secrets, backend = keychainBackend() } = {}) {
  if (!name) return null;
  if (backend === 'test-file') {
    const store = readLocalStore(testFile());
    return openLocal(store[name]);
  }
  if (backend === 'dpapi') {
    const secrets = readJson(secretsPath, {});
    const blob = secrets[`${name}Dpapi`];
    if (!blob) return null;
    try {
      return dpapiDecrypt(blob);
    } catch {
      return null;
    }
  }
  if (backend === 'macos-keychain') {
    try {
      return execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }
  if (backend === 'secret-tool') {
    try {
      return execFileSync('secret-tool', ['lookup', 'service', SERVICE, 'account', name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }
  // file-fallback (headless Linux without libsecret)
  const store = readLocalStore(fallbackFile());
  return openLocal(store[name]);
}

export function setSecret(name, value, { secretsPath = paths.secrets, backend = keychainBackend() } = {}) {
  if (!name) return false;
  const text = String(value ?? '').trim();
  if (!text) return deleteSecret(name, { secretsPath, backend });

  if (backend === 'test-file') {
    const file = testFile();
    const store = readLocalStore(file);
    store[name] = sealLocal(text);
    writeLocalStore(file, store);
    return true;
  }
  if (backend === 'dpapi') {
    const secrets = readJson(secretsPath, {});
    secrets[`${name}Dpapi`] = dpapiEncrypt(text);
    delete secrets[name];
    writeJsonAtomic(secretsPath, secrets);
    return true;
  }
  if (backend === 'macos-keychain') {
    execFileSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', text], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return true;
  }
  if (backend === 'secret-tool') {
    execFileSync('secret-tool', ['store', '--label=Workboard', 'service', SERVICE, 'account', name], {
      input: text,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    return true;
  }
  warnFileFallback();
  const file = fallbackFile();
  const store = readLocalStore(file);
  store[name] = sealLocal(text);
  writeLocalStore(file, store);
  return true;
}

export function deleteSecret(name, { secretsPath = paths.secrets, backend = keychainBackend() } = {}) {
  if (!name) return false;
  if (backend === 'test-file') {
    const file = testFile();
    const store = readLocalStore(file);
    if (name in store) {
      delete store[name];
      writeLocalStore(file, store);
    }
    return true;
  }
  if (backend === 'dpapi') {
    const secrets = readJson(secretsPath, {});
    const dpapiKey = `${name}Dpapi`;
    let changed = false;
    if (dpapiKey in secrets) {
      delete secrets[dpapiKey];
      changed = true;
    }
    if (name in secrets) {
      delete secrets[name];
      changed = true;
    }
    if (changed) writeJsonAtomic(secretsPath, secrets);
    return true;
  }
  if (backend === 'macos-keychain') {
    try {
      execFileSync('security', ['delete-generic-password', '-s', SERVICE, '-a', name], { stdio: 'ignore' });
    } catch {}
    return true;
  }
  if (backend === 'secret-tool') {
    try {
      execFileSync('secret-tool', ['clear', 'service', SERVICE, 'account', name], { stdio: 'ignore' });
    } catch {}
    return true;
  }
  const file = fallbackFile();
  const store = readLocalStore(file);
  if (name in store) {
    delete store[name];
    writeLocalStore(file, store);
  }
  return true;
}

/**
 * Migrate a legacy plaintext secret stored directly in secrets.json into the OS keychain
 * and delete the plaintext field from secrets.json. Returns the migrated secret or null.
 */
export function migratePlaintextSecret(name, { secretsPath = paths.secrets, backend = keychainBackend() } = {}) {
  const secrets = readJson(secretsPath, {});
  const plain = secrets?.[name];
  if (!plain || typeof plain !== 'string') return null;
  const trimmed = plain.trim();
  if (!trimmed) {
    delete secrets[name];
    writeJsonAtomic(secretsPath, secrets);
    return null;
  }
  setSecret(name, trimmed, { secretsPath, backend });
  // Re-read in case setSecret updated the same secrets.json file (dpapi backend).
  const latest = readJson(secretsPath, {});
  if (name in latest) {
    delete latest[name];
    writeJsonAtomic(secretsPath, latest);
  }
  return trimmed;
}
