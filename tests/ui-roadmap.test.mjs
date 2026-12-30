import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ENV_MODE, PRESET, REVIEW } from '../public/js/format.js';
import { lang, setLang } from '../public/js/i18n.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const MODIFIED_JS = [
  'public/js/format.js',
  'public/js/store.js',
  'public/js/numbers.js',
  'public/js/app.js',
  'public/js/views/asks.js',
  'public/js/views/dashboard.js',
  'public/js/views/settings.js',
  'public/js/views/project-settings.js',
  'public/js/views/composer.js',
  'public/js/views/mission.js',
  'public/js/views/line.js',
  'public/js/views/drawer.js',
];

const DONE_IDS = [
  'A1', 'A2', 'A4', 'C3', 'C4', 'D3', 'D4',
  'D1', 'C1', 'D2', 'B5', 'A3', 'B1',
  'C2', 'C5', 'E1', 'E2', 'E3', 'B2', 'D6',
];

const DEFERRED_IDS = [
  'B3', 'B4', 'B6', 'F1', 'F2', 'F3', 'F4', 'F5', 'A5', 'E4', 'C6', 'D5', 'D7',
  'A6', 'C7', 'E5', 'F6', 'F7', 'F8',
];

test('all modified public/js modules pass node --check', () => {
  for (const rel of MODIFIED_JS) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing ${rel}`);
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
  }
});

test('public/js/format.js exports REVIEW.risk, PRESET, and ENV_MODE in en (default) and vi', () => {
  assert.equal(lang(), 'en');
  assert.equal(REVIEW.risk?.short, 'By risk');
  assert.ok(REVIEW.risk?.label && REVIEW.risk?.hint);

  setLang('vi');
  assert.equal(REVIEW.risk?.short, 'Theo rủi ro');
  setLang('en');

  for (const key of ['economy', 'balanced', 'thorough', 'custom']) {
    assert.ok(PRESET[key]?.label, `Missing PRESET.${key}.label`);
    assert.ok(PRESET[key]?.hint, `Missing PRESET.${key}.hint`);
  }

  for (const key of ['copy', 'example', 'none']) {
    assert.equal(typeof ENV_MODE[key], 'string');
    assert.ok(ENV_MODE[key].length > 0);
  }
});

test('every URGENT key in store.js exists in WAITS in asks.js', () => {
  const storeSrc = fs.readFileSync(path.join(ROOT, 'public/js/store.js'), 'utf8');
  const asksSrc = fs.readFileSync(path.join(ROOT, 'public/js/views/asks.js'), 'utf8');

  const urgentMatch = storeSrc.match(/export const URGENT = \{([^}]+)\}/);
  assert.ok(urgentMatch, 'Could not find URGENT in store.js');
  const urgentKeys = [...urgentMatch[1].matchAll(/(\w+)\s*:/g)].map((m) => m[1]);

  const waitsMatch = asksSrc.match(/export const WAITS = \{([\s\S]*?)\};/);
  assert.ok(waitsMatch, 'Could not find WAITS in asks.js');
  const waitsKeys = new Set([...waitsMatch[1].matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1]));

  assert.ok(urgentKeys.includes('stall'), 'URGENT must include stall');
  for (const key of urgentKeys) {
    assert.ok(waitsKeys.has(key), `WAITS is missing URGENT key: ${key}`);
  }
});

test('UI wires new API contract fields and actions', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const settings = read('public/js/views/settings.js');
  const composer = read('public/js/views/composer.js');
  const projectSettings = read('public/js/views/project-settings.js');
  const mission = read('public/js/views/mission.js');
  const line = read('public/js/views/line.js');
  const drawer = read('public/js/views/drawer.js');
  const app = read('public/js/app.js');
  const dashboard = read('public/js/views/dashboard.js');
  const numbers = read('public/js/numbers.js');

  assert.match(settings, /set-preset/);
  assert.match(settings, /maxTokensPerMission/);
  assert.match(settings, /stallMinutes/);
  assert.match(composer, /composer-preset/);

  for (const field of ['envMode', 'quickChecks', 'autoQuickCheck', 'riskPaths', 'memory', 'memoryLock']) {
    assert.match(projectSettings, new RegExp(field));
    assert.match(app, new RegExp(field));
  }
  assert.match(projectSettings, /memorySha/);
  assert.match(line, /memorySha/);

  assert.match(mission, /resolve-mission-merge/);
  assert.match(mission, /finalMergeCheck/);
  assert.match(mission, /Array\.isArray\(fmc\)/);
  assert.match(mission, /r\.baseline\?\.preExistingOnly/);
  assert.match(mission, /mission\.contracts/);
  assert.match(read('public/js/store.js'), /r\.baseline\?\.preExistingOnly/);
  assert.match(drawer, /type === 'scope'/);
  assert.match(drawer, /stalledAt/);
  assert.match(app, /\/resolve-merge/);
  assert.match(app, /'set-preset'/);
  assert.match(app, /'composer-preset'/);

  assert.match(numbers, /providers\?\.approved\?\.models/);
  assert.match(dashboard, /tokensPerApproved/);
});

test('ROADMAP.md marks exactly the 20 priority items done and keeps deferred items unchecked', () => {
  const roadmapPath = path.join(ROOT, 'ROADMAP.md');
  if (!fs.existsSync(roadmapPath)) return;
  const md = fs.readFileSync(roadmapPath, 'utf8');
  const rows = [...md.matchAll(/^\|\s*([A-F]\d+)\s*\|\s*\[(x| )\]\s*\|/gm)];
  const done = rows.filter((m) => m[2] === 'x').map((m) => m[1]);
  const deferred = rows.filter((m) => m[2] === ' ').map((m) => m[1]);

  assert.equal(done.length, 20, `Expected 20 done items, got ${done.length}: ${done.join(', ')}`);
  assert.deepEqual([...done].sort(), [...DONE_IDS].sort());

  assert.deepEqual([...deferred].sort(), [...DEFERRED_IDS].sort());
  for (const id of DEFERRED_IDS) {
    assert.ok(!done.includes(id), `Deferred item ${id} must not be marked [x]`);
  }
});
