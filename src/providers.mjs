// The providers that do the work. Claude (the Claude seats' own sign-ins) and DeepSeek (its
// Anthropic-compatible endpoint) run through Claude Code: each gets a generated settings
// file that says exactly where a worker connects, so a run never depends on whatever
// ~/.claude/settings.json happens to point at today. Google (an AI Pro or Ultra
// subscription) runs through Antigravity CLI, with its accounts kept in google.mjs. ChatGPT
// (a ChatGPT plan) runs through Codex's app-server, with its accounts in chatgpt.mjs.
import fs from 'node:fs';
import path from 'node:path';
import * as chatgpt from './chatgpt.mjs';
import * as claude from './claude.mjs';
import { cliInfo, resetCliCache, resolveCli, runCli } from './cli.mjs';
import { findGit, lack } from './git.mjs';
import { checkGoogle, checkGoogleModel, googleAvailability, publicGoogle, recordGoogleFailure, recordGoogleSuccess, refreshQuotas as refreshGoogleQuotas, usedOf } from './google.mjs';
import { googleGroup } from './router.mjs';
import { deleteSecret, getSecret, migratePlaintextSecret, setSecret } from './keychain.mjs';
import { paths } from './paths.mjs';
import { getSettings } from './settings.mjs';
import { bus, list } from './store.mjs';
import { keptJson, readJson, writeJsonAtomic } from './util.mjs';

export const PROVIDERS = ['claude', 'google', 'chatgpt', 'deepseek'];
export const PROVIDER_LABEL = { claude: 'Claude', google: 'Google', chatgpt: 'ChatGPT', deepseek: 'DeepSeek' };

const BLANKED = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
];

const state = {
  deepseek: { ok: null, balance: null, balanceAt: null, lastError: null, blockedUntil: null },
  cli: { version: null },
  // 'provider:model' -> the outcome of the last "does this model run" check.
  models: {},
  ...readJson(paths.providerState, {}),
};

// Saved from the runs' own events (limit readings, a run's end): a file Windows holds
// for a moment must not throw there, so a failed save waits in memory for its retry.
const stateFile = keptJson(paths.providerState, () => state);

function save() {
  stateFile.changed();
  stateFile.save();
  bus.emit('providers', publicProviders());
}

// ------------------------------------------------------------------ DeepSeek key

function userClaudeEnv() {
  return readJson(path.join(paths.claudeConfig, 'settings.json'), {})?.env || {};
}

/** Where the DeepSeek key comes from: one saved in the keychain (auto-migrating legacy plaintext), else Claude Code's, else env. */
export function deepseekKey() {
  const migrated = migratePlaintextSecret('deepseekKey');
  if (migrated) return { key: migrated, source: 'stored' };
  const stored = getSecret('deepseekKey');
  if (stored) return { key: stored, source: 'stored' };
  const env = userClaudeEnv();
  if (env.ANTHROPIC_AUTH_TOKEN && /deepseek/i.test(env.ANTHROPIC_BASE_URL || '')) {
    return { key: env.ANTHROPIC_AUTH_TOKEN, source: 'claude-settings' };
  }
  if (process.env.DEEPSEEK_API_KEY) return { key: process.env.DEEPSEEK_API_KEY, source: 'env' };
  return { key: null, source: null };
}

export function setDeepseekKey(key) {
  const trimmed = key ? String(key).trim() : '';
  if (trimmed) setSecret('deepseekKey', trimmed);
  else deleteSecret('deepseekKey');
  const secrets = readJson(paths.secrets, {});
  if ('deepseekKey' in secrets) {
    delete secrets.deepseekKey;
    writeJsonAtomic(paths.secrets, secrets);
  }
  state.deepseek.ok = null;
  state.deepseek.lastError = null;
  state.deepseek.blockedUntil = null;
  refreshSettingsFiles();
  save();
}

/** In-memory environment variables carrying a provider's secret, never written to disk. */
export function providerEnv(provider) {
  if (provider === 'deepseek') {
    const { key } = deepseekKey();
    return key ? { ANTHROPIC_AUTH_TOKEN: key } : {};
  }
  return {};
}

// ------------------------------------------------------------------ settings files

const settingsFile = (id, lean = false) => path.join(paths.providers, `${id}${lean ? '.lean' : ''}.settings.json`);

/** The lean profile also switches the user's plugins off, so their hooks and prompts add nothing to a worker. */
function withoutPlugins() {
  const user = readJson(path.join(paths.claudeConfig, 'settings.json'), {});
  const names = Object.keys(user.enabledPlugins || {});
  return names.length ? { enabledPlugins: Object.fromEntries(names.map((name) => [name, false])) } : {};
}

function blankedEnv() {
  const env = Object.fromEntries(BLANKED.map((key) => [key, '']));
  // Blank whatever else the user's own settings inject for another provider.
  for (const key of Object.keys(userClaudeEnv())) if (/^ANTHROPIC_/.test(key)) env[key] = '';
  return env;
}

/** Write both providers' settings files. Called at start and whenever the team or a key changes. */
export function refreshSettingsFiles() {
  const settings = getSettings();
  const lean = withoutPlugins();
  writeJsonAtomic(settingsFile('claude'), { env: blankedEnv() });
  writeJsonAtomic(settingsFile('claude', true), { env: blankedEnv(), ...lean });
  const { key } = deepseekKey();
  if (key) {
    const tiers = settings.team.tiers;
    const env = {
      ...blankedEnv(),
      ANTHROPIC_BASE_URL: settings.providers.deepseek.baseUrl,
      ANTHROPIC_DEFAULT_OPUS_MODEL: tiers.heavy.deepseek,
      ANTHROPIC_DEFAULT_SONNET_MODEL: tiers.medium.deepseek,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: tiers.light.deepseek,
      ANTHROPIC_SMALL_FAST_MODEL: tiers.light.deepseek,
    };
    // Keep ANTHROPIC_AUTH_TOKEN unset in the file so the in-memory env var from providerEnv() takes effect.
    delete env.ANTHROPIC_AUTH_TOKEN;
    writeJsonAtomic(settingsFile('deepseek'), { env });
    writeJsonAtomic(settingsFile('deepseek', true), { env, ...lean });
  } else {
    fs.rmSync(settingsFile('deepseek'), { force: true });
    fs.rmSync(settingsFile('deepseek', true), { force: true });
  }
}

/** CLI arguments that pin a run to a provider. `lean` picks the profile without the user's plugins. */
export function providerArgs(id, lean = false) {
  if (!fs.existsSync(settingsFile(id, lean))) refreshSettingsFiles();
  return ['--settings', settingsFile(id, lean)];
}

// ------------------------------------------------------------------ health

export async function checkClaude() {
  await claude.checkClaudeAccounts();
  return publicProviders().claude;
}

export async function checkDeepseek() {
  const deepseek = state.deepseek;
  const { key } = deepseekKey();
  if (!key) {
    deepseek.ok = false;
    deepseek.lastError = 'Chưa có khoá API DeepSeek.';
    save();
    return deepseek;
  }
  try {
    const origin = new URL(getSettings().providers.deepseek.baseUrl).origin;
    const res = await fetch(`${origin}/user/balance`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 401 || res.status === 403) {
      deepseek.ok = false;
      deepseek.lastError = 'Khoá API DeepSeek không hợp lệ.';
    } else if (!res.ok) {
      deepseek.lastError = `DeepSeek trả mã ${res.status} khi hỏi số dư.`;
    } else {
      const body = await res.json();
      deepseek.balance = (body.balance_infos || []).map((b) => ({
        currency: b.currency,
        total: Number(b.total_balance),
        granted: Number(b.granted_balance),
        toppedUp: Number(b.topped_up_balance),
      }));
      deepseek.balanceAt = Date.now();
      deepseek.ok = body.is_available !== false;
      deepseek.lastError = deepseek.ok ? null : 'Tài khoản DeepSeek hết số dư.';
      if (deepseek.ok) deepseek.blockedUntil = null;
    }
  } catch (error) {
    deepseek.lastError = `Không kết nối được DeepSeek: ${error.message}`;
  }
  save();
  return deepseek;
}

/** Look for Claude Code again: it may have been installed, or brought up to date, since the last time. */
export async function checkCli() {
  resetCliCache();
  const known = resolveCli().version;
  if (known) state.cli.version = known;
  else {
    const res = await runCli(['--version'], { timeoutMs: 15_000 });
    state.cli.version = res.code === 0 ? res.stdout.trim().split(/\s+/)[0] : null;
  }
  save();
  return state.cli;
}

/**
 * Ask one model for one word, with the lean worker profile, and note what answered.
 * A model id can be refused by an old engine, and an alias can resolve to an older
 * model than its name suggests; this is the only way to know for sure.
 */
export async function checkModel(provider, model, { account } = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error('Nhà cung cấp không hợp lệ.');
  const started = Date.now();
  const entry = { ok: false, runsAs: null, note: '', ms: 0, at: started, cli: resolveCli().version || state.cli.version || null };
  const runAs = provider === 'claude' ? claude.runAs(account) : null;
  const ready = availability(provider, { model, ...(runAs ? { account: runAs.id } : {}) });
  if (!ready.ok) {
    entry.note = ready.reason;
  } else if (provider === 'google') {
    Object.assign(entry, await checkGoogleModel(model));
  } else if (provider === 'chatgpt') {
    Object.assign(entry, await checkChatGPTModel(model));
  } else {
    const res = await runCli(
      [
        ...providerArgs(provider, true),
        '-p',
        '--output-format', 'json',
        '--model', model,
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--disable-slash-commands',
        '--exclude-dynamic-system-prompt-sections',
        '--tools', 'Read',
      ],
      { cwd: paths.providers, input: 'Reply with exactly: OK', timeoutMs: 120_000, env: { ...providerEnv(provider), ...(runAs ? claude.envFor(runAs) : {}) } },
    );
    try {
      const lines = res.stdout.trim().split(/\r?\n/);
      const out = JSON.parse(lines[lines.length - 1]);
      entry.ok = out.is_error !== true;
      entry.runsAs = Object.keys(out.modelUsage || {})[0] || null;
      if (!entry.ok) entry.note = String(out.result || out.subtype || 'Lỗi không rõ').slice(0, 300);
    } catch {
      entry.note = (res.stderr || res.stdout || 'Claude Code không trả lời.').trim().slice(0, 300);
    }
  }
  entry.ms = Date.now() - started;
  state.models = { ...state.models, [`${provider}:${model}`]: entry };
  save();
  return entry;
}

/** One very short Codex turn on the active ChatGPT account: does this model run there? */
async function checkChatGPTModel(model) {
  const started = Date.now();
  const entry = { ok: false, runsAs: null, note: '', ms: 0, at: started, cli: chatgpt.publicChatGPT().cli?.version || null };
  const account = chatgpt.runAs();
  const { CodexRun } = await import('./codexEngine.mjs');
  const proc = new CodexRun({
    provider: 'chatgpt',
    model,
    cwd: paths.providers,
    prompt: 'Reply with exactly: OK',
    readOnly: true,
    schema: null,
    decide: () => 'deny',
    maxTokens: 200_000,
    account: account.id,
    env: account.env,
    toolset: 'lean',
    efforts: chatgpt.effortsOf(model),
  });
  proc.on('ratelimit', (info) => chatgpt.recordRateLimit(info, account.id));
  await new Promise((resolve) => {
    proc.on('exit', (out) => {
      entry.ok = out.status === 'done';
      entry.runsAs = out.status === 'done' ? proc.stats.actualModel || model : null;
      if (!entry.ok) entry.note = String(out.error || 'Codex không trả lời.').slice(0, 300);
      if (out.status === 'done') chatgpt.recordSuccess(account.id, { startedAt: started });
      else if (out.failKind === 'limit' || out.failKind === 'auth') chatgpt.recordFailure(account.id, out.failKind, { text: out.error });
      resolve();
    });
    proc.start();
  });
  entry.ms = Date.now() - started;
  return entry;
}

export async function checkAll() {
  refreshSettingsFiles();
  await Promise.all([findGit(), checkCli(), checkClaude(), checkDeepseek(), checkGoogle(), checkChatGPT()]);
  return publicProviders();
}

export async function checkChatGPT() {
  await chatgpt.checkChatGPT();
  return publicProviders().chatgpt;
}

export const QUOTA_POLL_MS = 2 * 60_000;
let quotaPollTimer = null;
let quotaPollRun = null;

/** Refresh quotas for all enabled, zero-token providers (Google, ChatGPT, DeepSeek). */
export function refreshQuotas() {
  if (quotaPollRun) return quotaPollRun;
  const settings = getSettings().providers || {};
  const tasks = [];
  if (settings.google?.enabled) tasks.push(refreshGoogleQuotas());
  if (settings.chatgpt?.enabled) tasks.push(chatgpt.refreshQuotas());
  if (settings.deepseek?.enabled && deepseekKey().key) tasks.push(checkDeepseek());
  if (!tasks.length) return Promise.resolve();
  quotaPollRun = Promise.allSettled(tasks).finally(() => {
    quotaPollRun = null;
  });
  return quotaPollRun;
}

/** Periodically re-read zero-token provider quotas so numbers stay current without reloading. */
export function startQuotaPolling(intervalMs = QUOTA_POLL_MS) {
  stopQuotaPolling();
  const ms = Math.max(10_000, Number(intervalMs) || QUOTA_POLL_MS);
  quotaPollTimer = setInterval(() => {
    refreshQuotas().catch(() => {});
  }, ms);
  quotaPollTimer.unref?.();
}

export function stopQuotaPolling() {
  if (quotaPollTimer) {
    clearInterval(quotaPollTimer);
    quotaPollTimer = null;
  }
}

// ------------------------------------------------------------------ live signals from runs

/** A `rate_limit_event` from the CLI: the real fill of a Claude limit window. */
export function recordRateLimit(info, account) {
  claude.recordRateLimit(info, account);
}

export function recordChatGPTRateLimit(info, account) {
  chatgpt.recordRateLimit(info, account);
}

export function recordFailure(id, kind, { text, resetAt, account, model } = {}) {
  if (id === 'google') {
    recordGoogleFailure(account, kind, { text, model });
    return;
  }
  if (id === 'chatgpt') {
    chatgpt.recordFailure(account, kind, { text, resetAt });
    return;
  }
  if (id === 'claude') {
    claude.recordFailure(account, kind, { text, resetAt });
    return;
  }
  if (kind === 'balance' || kind === 'auth') state.deepseek.blockedUntil = Date.now() + 10 * 60_000;
  if (kind === 'auth') state.deepseek.ok = false;
  state.deepseek.lastError = text || null;
  save();
}

export function recordSuccess(id, { account, model, startedAt } = {}) {
  if (id === 'google') {
    recordGoogleSuccess(account, { model, startedAt });
    return;
  }
  if (id === 'chatgpt') {
    chatgpt.recordSuccess(account, { startedAt });
    return;
  }
  if (id === 'claude') {
    claude.recordSuccess(account, { startedAt });
    return;
  }
  state.deepseek.ok = true;
  state.deepseek.lastError = null;
  state.deepseek.blockedUntil = null;
  save();
}

/** The fullest Claude limit window still in force, 0-100, or null when no run has reported one yet. */
export function claudeUsedPercent() {
  return claude.usedForRouting();
}

/** How full each quota group of the Google account in use is, in % ({ gemini, 3p }). */
export const googleUsed = () => usedOf();

/** The fullest limit window still in force of the ChatGPT account in use, 0-100, or null when no run has reported one yet. */
export const chatgptUsedPercent = () => chatgpt.usedOf();

/**
 * Whether a provider can take a run right now, and why not. `off` marks a provider that is not
 * part of the team at all (switched off, or its program is not installed): automatic routing passes
 * over it. Google and ChatGPT: `account` is the account a run must stay on (it continues a
 * conversation there). Google: `model` narrows the answer to the quota group that model draws on.
 */
export function availability(id, { account, model } = {}) {
  const settings = getSettings().providers[id];
  if (!settings?.enabled) return { ok: false, off: true, reason: `${PROVIDER_LABEL[id]} đang tắt trong cài đặt` };
  // DeepSeek has no program of its own: it runs through Claude Code.
  if (id === 'deepseek' && resolveCli().missing) return { ok: false, off: true, reason: 'Máy này chưa có Claude Code để chạy DeepSeek' };
  if (id === 'google') {
    const google = googleAvailability({ account });
    const group = model && google.groups?.[googleGroup(model)];
    return group && !group.ok ? { ...group, account: google.account } : google;
  }
  if (id === 'claude') {
    return claude.availability({ account });
  }
  if (id === 'chatgpt') {
    return chatgpt.availability({ account });
  }
  if (!deepseekKey().key) return { ok: false, reason: 'DeepSeek chưa có khoá API' };
  if (state.deepseek.blockedUntil && state.deepseek.blockedUntil > Date.now()) {
    return { ok: false, reason: state.deepseek.lastError || 'DeepSeek tạm thời không dùng được', until: state.deepseek.blockedUntil };
  }
  return { ok: true };
}

// ------------------------------------------------------------------ cost

/** DeepSeek bills by its own table; the CLI's own figure assumes Claude prices. */
export function deepseekCost(model, usage, at = new Date()) {
  const cfg = getSettings().providers.deepseek;
  const price = cfg.prices?.[model];
  if (!price || !usage) return null;
  const hour = at.getUTCHours();
  const day = at.getUTCDay();
  const isPeak = day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  const factor = isPeak ? 1 : Number(cfg.offPeakFactor ?? 0.5);
  const cost =
    ((usage.in || 0) * price.miss + (usage.cacheRead || 0) * price.hit + (usage.cacheWrite || 0) * price.miss + (usage.out || 0) * price.out) / 1e6;
  return cost * factor;
}

/** What Workboard itself has spent per provider: last 24 hours, 7 days and 30 days. */
export function usageLedger() {
  const windows = { day: 24 * 3600_000, week: 7 * 24 * 3600_000, month: 30 * 24 * 3600_000 };
  const out = {};
  for (const id of PROVIDERS) {
    out[id] = Object.fromEntries(Object.keys(windows).map((w) => [w, { runs: 0, tokens: 0, cost: 0 }]));
  }
  const nowMs = Date.now();
  for (const run of list('runs')) {
    if (!run.startedAt || !out[run.provider]) continue;
    const age = nowMs - Date.parse(run.startedAt);
    const tokens = (run.usage?.in || 0) + (run.usage?.out || 0) + (run.usage?.cacheRead || 0) + (run.usage?.cacheWrite || 0);
    for (const [name, span] of Object.entries(windows)) {
      if (age > span) continue;
      const bucket = out[run.provider][name];
      bucket.runs += 1;
      bucket.tokens += tokens;
      bucket.cost += run.costUsd || 0;
    }
  }
  return out;
}

/** Approved task outcomes per model and provider over the last `days` days. */
export function approvedLedger({ days = 14 } = {}) {
  const windowMs = days * 24 * 3600_000;
  const cutoff = Date.now() - windowMs;
  const missions = new Map(list('missions').map((m) => [m.id, m]));
  const runsByTask = new Map();
  for (const run of list('runs')) {
    if (run.kind !== 'task' || !run.taskId) continue;
    let bucket = runsByTask.get(run.taskId);
    if (!bucket) {
      bucket = [];
      runsByTask.set(run.taskId, bucket);
    }
    bucket.push(run);
  }

  const runTime = (r) => Date.parse(r?.endedAt || r?.finishedAt || r?.startedAt || 0) || 0;
  const runTokens = (r) => (r.usage?.in || 0) + (r.usage?.out || 0) + (r.usage?.cacheRead || 0) + (r.usage?.cacheWrite || 0);
  const runDuration = (r) => {
    if (typeof r.durationMs === 'number' && r.durationMs >= 0) return r.durationMs;
    const start = Date.parse(r.startedAt || 0);
    const end = Date.parse(r.endedAt || r.finishedAt || 0);
    return start && end && end >= start ? end - start : 0;
  };

  const blankAcc = () => ({ approvedTasks: 0, firstPassTasks: 0, tokens: 0, costUsd: 0, totalMs: 0 });
  const finalize = (acc) => ({
    approvedTasks: acc.approvedTasks,
    firstPassTasks: acc.firstPassTasks,
    firstPassRate: acc.approvedTasks ? Math.round((acc.firstPassTasks / acc.approvedTasks) * 1000) / 1000 : 0,
    tokens: acc.tokens,
    tokensPerApproved: acc.approvedTasks ? Math.round(acc.tokens / acc.approvedTasks) : 0,
    costUsd: acc.costUsd,
    costPerApproved: acc.approvedTasks ? acc.costUsd / acc.approvedTasks : 0,
    avgMs: acc.approvedTasks ? Math.round(acc.totalMs / acc.approvedTasks) : 0,
  });

  const modelMap = new Map();
  const providerAcc = Object.fromEntries(PROVIDERS.map((p) => [p, blankAcc()]));

  for (const task of list('tasks')) {
    if (task.status !== 'done') continue;
    const mission = missions.get(task.missionId);
    if (mission?.status === 'discarded') continue;
    const taskRuns = (runsByTask.get(task.id) || []).slice().sort((a, b) => runTime(a) - runTime(b));
    if (!taskRuns.length) continue;
    const lastDone = [...taskRuns].reverse().find((r) => r.status === 'done') || taskRuns.at(-1);
    const completedAt = Date.parse(task.completedAt || task.finishedAt || task.updatedAt || 0) || runTime(lastDone) || Date.parse(task.createdAt || 0);
    if (!completedAt || completedAt < cutoff) continue;

    const provider = lastDone.provider;
    const model = lastDone.model || lastDone.actualModel || 'unknown';
    if (!provider || !providerAcc[provider]) continue;

    const hasFixReview = Array.isArray(task.reviews) && task.reviews.some((r) => r?.verdict === 'fix');
    const fixedByReview = task.lastFix?.from === 'task' || task.lastFix?.from === 'final';
    const firstPass = (task.reviewRounds || 0) === 0 && !hasFixReview && !fixedByReview;

    const tokens = taskRuns.reduce((sum, r) => sum + runTokens(r), 0);
    const costUsd = taskRuns.reduce((sum, r) => sum + (Number(r.costUsd) || 0), 0);
    const totalMs = taskRuns.reduce((sum, r) => sum + runDuration(r), 0);

    const key = `${provider}:${model}`;
    let mAcc = modelMap.get(key);
    if (!mAcc) {
      mAcc = { provider, model, ...blankAcc() };
      modelMap.set(key, mAcc);
    }
    for (const acc of [mAcc, providerAcc[provider]]) {
      acc.approvedTasks += 1;
      if (firstPass) acc.firstPassTasks += 1;
      acc.tokens += tokens;
      acc.costUsd += costUsd;
      acc.totalMs += totalMs;
    }
  }

  const models = [...modelMap.values()]
    .map((m) => ({ provider: m.provider, model: m.model, ...finalize(m) }))
    .sort((a, b) => b.approvedTasks - a.approvedTasks || a.tokensPerApproved - b.tokensPerApproved);

  const byProvider = Object.fromEntries(PROVIDERS.map((p) => [p, finalize(providerAcc[p])]));
  return { windowDays: days, models, byProvider };
}

// ------------------------------------------------------------------ public view

export function publicProviders() {
  const settings = getSettings();
  const key = deepseekKey();
  const cli = resolveCli();
  return {
    claude: claude.publicClaude(),
    chatgpt: chatgpt.publicChatGPT(),
    deepseek: {
      enabled: settings.providers.deepseek.enabled,
      configured: Boolean(key.key),
      keySource: key.source,
      keyTail: key.key ? key.key.slice(-4) : null,
      ok: state.deepseek.ok,
      balance: state.deepseek.balance,
      balanceAt: state.deepseek.balanceAt,
      lastError: state.deepseek.lastError,
      available: availability('deepseek'),
    },
    google: publicGoogle(),
    cli: { ...cliInfo(), version: cli.version || state.cli.version },
    // The one other program nothing goes without.
    gitLack: lack(),
    models: state.models || {},
    usage: usageLedger(),
    approved: approvedLedger(),
  };
}
