// User-editable settings: routing policy, the team's models, run defaults.
import { paths } from './paths.mjs';
import { bus } from './store.mjs';
import { deepMerge, readJson, spokenModel, writeJsonAtomic } from './util.mjs';

export const TIERS = ['heavy', 'medium', 'light'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const ROUTING_MODES = ['auto', 'save', 'claude', 'google', 'chatgpt', 'deepseek'];
export const PROVIDER_IDS = ['claude', 'google', 'chatgpt', 'deepseek'];
export const PERMISSIONS = ['ask', 'allow', 'deny'];
export const REVIEW_SCOPES = ['off', 'task', 'mission', 'both', 'risk'];
export const HANDOVERS = ['direct', 'branch'];
export const PRESET_IDS = ['economy', 'balanced', 'thorough'];
export const PRESETS = {
  economy: {
    routing: { shiftFrom: 55 },
    run: { toolset: 'lean', review: 'risk', reviewRounds: 1, autoReport: false, maxTokensPerRun: 800_000 },
  },
  balanced: {
    routing: { shiftFrom: 70 },
    run: { toolset: 'auto', review: 'mission', reviewRounds: 2, autoReport: false, maxTokensPerRun: 1_500_000 },
  },
  thorough: {
    routing: { shiftFrom: 85 },
    run: { toolset: 'auto', review: 'both', reviewRounds: 3, autoReport: true, maxTokensPerRun: 3_000_000 },
  },
};
/** The most agents that may work at the same time. The user picks the number; this only stops a slip of the finger from starting hundreds of processes. */
export const MAX_AGENTS = 50;

/** Names the Claude apps use for the effort levels. */
export const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' };

const MODEL_ID = /^[\w.\-:\[\]]{1,80}$/;

export const DEFAULTS = {
  version: 7,
  server: { port: 7790 },
  routing: {
    // auto: down the order below, each provider with a limit (Claude, Google, ChatGPT) keeping the work
    //       until its limit fills up; DeepSeek bills per token and takes what reaches it
    // save: Claude only for hard work, the rest goes down the order without Claude
    // claude / google / chatgpt / deepseek: one provider only
    mode: 'auto',
    // The order providers take work in. Claude, Google AI Pro and ChatGPT are flat subscriptions,
    // DeepSeek bills per token.
    order: ['claude', 'google', 'chatgpt', 'deepseek'],
    // In auto mode: light work leaves a provider at this % of its limit, medium at +10, heavy at +20.
    shiftFrom: 70,
    failover: true,
    escalate: true,
  },
  // A seat is a model and an effort level on each provider, the same two choices the Claude apps offer.
  team: {
    // Google: Neon plans and Helium carries out, the pair the Antigravity app itself defaults to.
    leader: {
      claude: 'claude-opus-5-6',
      claudeEffort: 'high',
      google: 'gemini-4-neon',
      googleEffort: 'high',
      chatgpt: 'gpt-6.3-astra',
      chatgptEffort: 'high',
      deepseek: 'deepseek-v4-pro',
      deepseekEffort: 'high',
    },
    tiers: {
      heavy: {
        claude: 'claude-opus-5-6',
        claudeEffort: 'high',
        google: 'gemini-4-neon',
        googleEffort: 'high',
        chatgpt: 'gpt-6.3-astra',
        chatgptEffort: 'high',
        deepseek: 'deepseek-v4-pro',
        deepseekEffort: 'high',
      },
      medium: {
        claude: 'claude-sonnet-5-6',
        claudeEffort: 'medium',
        google: 'gemini-helium',
        googleEffort: 'medium',
        chatgpt: 'gpt-6.2-sol',
        chatgptEffort: 'medium',
        deepseek: 'deepseek-flash',
        deepseekEffort: 'medium',
      },
      light: {
        claude: 'claude-haiku-5-5',
        claudeEffort: 'low',
        google: 'gemini-helium',
        googleEffort: 'low',
        chatgpt: 'gpt-6.1-sol',
        chatgptEffort: 'low',
        deepseek: 'deepseek-flash',
        deepseekEffort: 'low',
      },
    },
  },
  // Full model ids, not aliases: an alias means whatever the installed Claude Code decides
  // ("opus" was Opus 4.8 on an engine from a few months back), an id always means one model.
  models: {
    claude: [
      { id: 'claude-opus-5-6', label: 'Opus 5.6' },
      { id: 'claude-fable-5-2', label: 'Fable 5.2' },
      { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ],
    // What a Google AI Pro account runs through Antigravity CLI (agy models). A model is its
    // family; the effort level goes with it separately, as for Claude. The Claude models here
    // draw on the subscription's own "Claude and GPT" quota, not on the Claude plan, and are
    // the versions agy lists, which come later than on Claude itself.
    google: [
      { id: 'gemini-4-neon', label: 'Gemini Neon' },
      { id: 'gemini-4-carbon', label: 'Gemini Carbon' },
      { id: 'gemini-helium', label: 'Gemini Helium' },
      { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (qua Google)' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (qua Google)' },
    ],
    // What a ChatGPT plan runs through Codex (model/list). Effort levels go with each model
    // separately, like Claude and Google.
    chatgpt: [
      { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
      { id: 'gpt-6-astra', label: 'GPT-6-Astra' },
      { id: 'gpt-6-sol', label: 'GPT-6-Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
    ],
    // vision: false marks a model that cannot look at images (measured: V4 Pro answers
    // "[Unsupported Image]"). A run that carries an attached image avoids such a model.
    deepseek: [
      { id: 'deepseek-v4-pro', label: 'V4 Pro', vision: false },
      { id: 'deepseek-flash', label: 'Flash' },
    ],
  },
  // Requests the user gives again and again, saved with their options.
  templates: [],
  run: {
    maxConcurrent: 2,
    permission: 'ask',
    // auto: the leader gives the full profile (the user's MCP servers, skills, plugins) only to the
    // tasks that need it. lean: six core tools for every task, about a third of the tokens per step.
    // full: everything for every task.
    toolset: 'auto',
    // The report tab already lists every task's result; a written summary costs one more run.
    autoReport: false,
    approval: 'auto',
    // When two tasks' changes collide, let the task's own agent merge them (checked afterwards).
    autoResolve: true,
    // The leader checks finished work against what it asked for and sends it back until it is right.
    // mission: the whole result against the goal, once, when every task is done (one extra run).
    // task: every editing task against its brief, as soon as it finishes. both, or off.
    review: 'mission',
    // How many times one piece of work may be sent back before a person is asked.
    reviewRounds: 2,
    // What happens to finished work.
    // direct: it is put into the project folder as uncommitted edits, the way an editor leaves
    //         them; the user reviews, commits and pushes. No branch is left behind.
    // branch: it stays on the mission's own branch until the user merges it or opens a pull request.
    handover: 'direct',
    // With direct: also commit the handed-over files on the branch that is checked out.
    autoCommit: false,
    // A single run is stopped once it has processed this many tokens. 0 turns the guard off.
    maxTokensPerRun: 1_500_000,
    // A whole mission is paused once its runs have processed this many tokens. 0 means unlimited.
    maxTokensPerMission: 0,
    // Minutes without progress before a running task is flagged as stalled. 0 turns the warning off.
    stallMinutes: 10,
  },
  providers: {
    // autoSwitch: with several Claude accounts, work moves by itself to another one that has room
    // once the one in use is full or has lost its sign-in. Off, the user is the only one who chooses.
    claude: { enabled: true, autoSwitch: false },
    // bin: the agy to run, when not the one winget or the install script put on this machine.
    google: { enabled: true, bin: null },
    // bin: the codex to run, when not the one on PATH or the npm install.
    chatgpt: { enabled: true, bin: null },
    deepseek: {
      enabled: true,
      baseUrl: 'https://api.deepseek.com/anthropic',
      // USD per 1M tokens at peak hours; off-peak is half (api-docs.deepseek.com, 2026-11-14).
      prices: {
        'deepseek-flash': { hit: 0.006, miss: 0.3, out: 1.2 },
        'deepseek-v4-pro': { hit: 0.044, miss: 1.32, out: 3.96 },
      },
      offPeakFactor: 0.5,
    },
  },
  cli: { bin: null },
  ui: { theme: 'dark', lang: 'en', notify: true },
};

const saved = readJson(paths.settings, {});
let current = deepMerge(DEFAULTS, saved);

// Version 2 changed two defaults to cut token use: the lean worker profile, and no
// written report at the end. A file saved by version 1 holds the old defaults, which
// nobody chose, so they are moved to the new ones once.
if (saved.version === 1) {
  current = deepMerge(current, { version: 2, run: { toolset: 'lean', autoReport: false } });
  writeJsonAtomic(paths.settings, current);
}

// Version 3: seats name full model ids, and each provider has its own effort level.
const ALIASES = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' };
if (saved.version === 1 || saved.version === 2) {
  const seat = (merged, old = {}) => {
    const out = { ...merged };
    if (ALIASES[out.claude]) out.claude = ALIASES[out.claude];
    if (old.effort !== undefined) {
      out.claudeEffort = old.effort;
      out.deepseekEffort = old.effort;
    }
    delete out.effort;
    return out;
  };
  const team = { leader: seat(current.team.leader, saved.team?.leader), tiers: {} };
  for (const tier of TIERS) team.tiers[tier] = seat(current.team.tiers[tier], saved.team?.tiers?.[tier]);
  const known = DEFAULTS.models.claude;
  const extra = (current.models.claude || []).filter((m) => !ALIASES[m.id] && !known.some((k) => k.id === m.id));
  current = { ...current, version: 3, team, models: { ...current.models, claude: [...known, ...extra] } };
  writeJsonAtomic(paths.settings, current);
}

// Version 4: finished work is handed over into the project folder (run.handover 'direct')
// instead of waiting on a branch to be merged. A file from before has no such key, so the
// new default already applies; only the version is recorded.
if ([1, 2, 3].includes(saved.version)) {
  current = { ...current, version: 4 };
  writeJsonAtomic(paths.settings, current);
}

// Version 5: the tool profile is chosen per task ("auto"). A saved "lean" was the earlier default,
// put there by version 2, not a choice: it moves to "auto" once.
if (typeof saved.version === 'number' && saved.version < 5) {
  current = deepMerge(current, { version: 5, run: current.run.toolset === 'lean' ? { toolset: 'auto' } : {} });
  writeJsonAtomic(paths.settings, current);
}

// Version 6: Opus 5.6 and Sonnet 5.6 take over from 5.5, at the same price: in the seats, on the
// list, and where a saved request names its leader. Only on Claude itself: Google runs what agy
// lists. It happens once, so a 5.5 the user puts back afterwards stays.
const SUCCESSOR = { 'claude-opus-5-5': 'claude-opus-5-6', 'claude-sonnet-5-5': 'claude-sonnet-5-6' };
if (typeof saved.version === 'number' && saved.version < 6) {
  const seat = (s) => ({ ...s, claude: SUCCESSOR[s.claude] || s.claude });
  const team = { ...current.team, leader: seat(current.team.leader), tiers: { ...current.team.tiers } };
  for (const tier of TIERS) team.tiers[tier] = seat(team.tiers[tier]);
  const claude = [];
  for (const model of current.models.claude || []) {
    const next = DEFAULTS.models.claude.find((m) => m.id === SUCCESSOR[model.id]);
    if (!claude.some((m) => m.id === (next || model).id)) claude.push({ ...model, ...next });
  }
  const pin = (value) => String(value || '').replace(/^(claude:)([^@]+)/, (all, provider, id) => provider + (SUCCESSOR[id] || id));
  const templates = (current.templates || []).map((t) => ({ ...t, leader: pin(t.leader) }));
  current = { ...current, version: 6, team, templates, models: { ...current.models, claude } };
  writeJsonAtomic(paths.settings, current);
}

// Version 7: ChatGPT joins the team. Work saved before it takes the new default order with
// ChatGPT before DeepSeek; a user who already arranged the order keeps it otherwise.
if (typeof saved.version === 'number' && saved.version < 7) {
  const order = [...(current.routing.order || DEFAULTS.routing.order)];
  if (!order.includes('chatgpt')) {
    const at = order.indexOf('deepseek');
    if (at >= 0) order.splice(at, 0, 'chatgpt');
    else order.push('chatgpt');
  }
  current = { ...current, version: 7, routing: { ...current.routing, order } };
  writeJsonAtomic(paths.settings, current);
}

export const getSettings = () => current;

/** What a model is called: its label on the list or, for one no longer there, what its id says. */
export const modelName = (provider, id) => current.models?.[provider]?.find((m) => m.id === id)?.label || spokenModel(id);

/**
 * Whether a model can look at an image. What the settings say wins; a model they do
 * not list is taken to see, except the DeepSeek reasoning models, which are known not to.
 */
export function canSee(provider, model) {
  const entry = current.models?.[provider]?.find((m) => m.id === model);
  if (typeof entry?.vision === 'boolean') return entry.vision;
  return !(provider === 'deepseek' && /v4-pro|reasoner/i.test(String(model)));
}

/** Return the settings patch for a named preset, or {} if unknown. */
export function applyPreset(presetId) {
  const preset = PRESETS[presetId];
  if (!preset) return {};
  return {
    routing: { ...preset.routing },
    run: { ...preset.run },
  };
}

/** Detect which preset matches the core fields of settings, or 'custom'. */
export function detectPreset(settings = current) {
  const s = settings || {};
  for (const id of PRESET_IDS) {
    const p = PRESETS[id];
    if (
      s.run?.toolset === p.run.toolset &&
      s.run?.review === p.run.review &&
      s.run?.reviewRounds === p.run.reviewRounds &&
      s.routing?.shiftFrom === p.routing.shiftFrom
    ) {
      return id;
    }
  }
  return 'custom';
}

export function updateSettings(patch) {
  const next = deepMerge(current, sanitize(patch));
  current = next;
  writeJsonAtomic(paths.settings, current);
  bus.emit('settings', current);
  return current;
}

/** Keep only what the settings screen may change, with values clamped to something the engine can run. */
function sanitize(patch) {
  const out = {};
  const raw = patch || {};
  const p = PRESET_IDS.includes(raw.preset) ? deepMerge(applyPreset(raw.preset), raw) : raw;
  if (p.routing) {
    out.routing = {};
    if (ROUTING_MODES.includes(p.routing.mode)) out.routing.mode = p.routing.mode;
    if (Array.isArray(p.routing.order)) {
      const order = [...new Set(p.routing.order.filter((id) => PROVIDER_IDS.includes(id)))];
      if (order.length) out.routing.order = [...order, ...PROVIDER_IDS.filter((id) => !order.includes(id))];
    }
    if (p.routing.shiftFrom !== undefined) out.routing.shiftFrom = clamp(p.routing.shiftFrom, 10, 100);
    if (typeof p.routing.failover === 'boolean') out.routing.failover = p.routing.failover;
    if (typeof p.routing.escalate === 'boolean') out.routing.escalate = p.routing.escalate;
  }
  if (p.team) {
    out.team = {};
    if (p.team.leader) out.team.leader = pickSeat(p.team.leader);
    if (p.team.tiers) {
      out.team.tiers = {};
      for (const tier of TIERS) if (p.team.tiers[tier]) out.team.tiers[tier] = pickSeat(p.team.tiers[tier]);
    }
  }
  if (p.models) {
    out.models = {};
    for (const provider of PROVIDER_IDS) {
      if (!Array.isArray(p.models[provider])) continue;
      out.models[provider] = p.models[provider]
        .map((m) => ({ id: String(m.id || '').trim(), label: String(m.label || m.id || '').trim(), ...(typeof m.vision === 'boolean' ? { vision: m.vision } : {}) }))
        .filter((m) => MODEL_ID.test(m.id))
        .slice(0, 30);
    }
  }
  if (Array.isArray(p.templates)) {
    out.templates = p.templates
      .filter((t) => t && typeof t === 'object' && String(t.text || '').trim())
      .slice(0, 40)
      .map((t, index) => ({
        id: /^tp_[\w-]{4,24}$/.test(String(t.id)) ? t.id : `tp_${Date.now().toString(36)}${index}`,
        name: String(t.name || '').trim().slice(0, 60) || String(t.text).trim().split(/\r?\n/)[0].slice(0, 60),
        text: String(t.text).slice(0, 8000),
        mode: ['plan', 'single'].includes(t.mode) ? t.mode : 'plan',
        leader: typeof t.leader === 'string' ? t.leader.slice(0, 120) : '',
        review: REVIEW_SCOPES.includes(t.review) ? t.review : '',
        toolset: ['lean', 'full'].includes(t.toolset) ? t.toolset : '',
      }));
  }
  if (p.run) {
    out.run = {};
    if (p.run.maxConcurrent !== undefined) out.run.maxConcurrent = clamp(p.run.maxConcurrent, 1, MAX_AGENTS);
    if (PERMISSIONS.includes(p.run.permission)) out.run.permission = p.run.permission;
    if (['auto', 'full', 'lean'].includes(p.run.toolset)) out.run.toolset = p.run.toolset;
    if (typeof p.run.autoReport === 'boolean') out.run.autoReport = p.run.autoReport;
    if (['auto', 'each'].includes(p.run.approval)) out.run.approval = p.run.approval;
    if (typeof p.run.autoResolve === 'boolean') out.run.autoResolve = p.run.autoResolve;
    if (REVIEW_SCOPES.includes(p.run.review)) out.run.review = p.run.review;
    if (HANDOVERS.includes(p.run.handover)) out.run.handover = p.run.handover;
    if (typeof p.run.autoCommit === 'boolean') out.run.autoCommit = p.run.autoCommit;
    if (p.run.reviewRounds !== undefined) out.run.reviewRounds = clamp(p.run.reviewRounds, 1, 5);
    if (p.run.maxTokensPerRun !== undefined) out.run.maxTokensPerRun = p.run.maxTokensPerRun ? clamp(p.run.maxTokensPerRun, 50_000, 50_000_000) : 0;
    if (p.run.maxTokensPerMission !== undefined) out.run.maxTokensPerMission = p.run.maxTokensPerMission ? clamp(p.run.maxTokensPerMission, 100_000, 200_000_000) : 0;
    if (p.run.stallMinutes !== undefined) out.run.stallMinutes = clamp(p.run.stallMinutes, 0, 120);
  }
  if (p.providers) {
    out.providers = {};
    if (p.providers.claude) {
      const c = p.providers.claude;
      out.providers.claude = {};
      if (typeof c.enabled === 'boolean') out.providers.claude.enabled = c.enabled;
      if (typeof c.autoSwitch === 'boolean') out.providers.claude.autoSwitch = c.autoSwitch;
    }
    if (p.providers.deepseek) {
      const d = p.providers.deepseek;
      out.providers.deepseek = {};
      if (typeof d.enabled === 'boolean') out.providers.deepseek.enabled = d.enabled;
      if (typeof d.baseUrl === 'string' && /^https:\/\/[\w.\-/:]+$/.test(d.baseUrl)) out.providers.deepseek.baseUrl = d.baseUrl;
      if (d.prices && typeof d.prices === 'object') out.providers.deepseek.prices = d.prices;
    }
    if (p.providers.google) {
      const g = p.providers.google;
      out.providers.google = {};
      if (typeof g.enabled === 'boolean') out.providers.google.enabled = g.enabled;
      if (g.bin === null || (typeof g.bin === 'string' && g.bin.length < 400)) out.providers.google.bin = g.bin ? g.bin.trim() : null;
    }
    if (p.providers.chatgpt) {
      const c = p.providers.chatgpt;
      out.providers.chatgpt = {};
      if (typeof c.enabled === 'boolean') out.providers.chatgpt.enabled = c.enabled;
      if (c.bin === null || (typeof c.bin === 'string' && c.bin.length < 400)) out.providers.chatgpt.bin = c.bin ? c.bin.trim() : null;
    }
  }
  if (p.cli && (p.cli.bin === null || typeof p.cli.bin === 'string')) out.cli = { bin: p.cli.bin || null };
  if (p.ui) {
    out.ui = {};
    if (['dark', 'light'].includes(p.ui.theme)) out.ui.theme = p.ui.theme;
    if (['en', 'vi'].includes(p.ui.lang)) out.ui.lang = p.ui.lang;
    if (typeof p.ui.notify === 'boolean') out.ui.notify = p.ui.notify;
  }
  return out;
}

function pickSeat(seat) {
  const out = {};
  for (const provider of PROVIDER_IDS) {
    if (typeof seat[provider] === 'string' && MODEL_ID.test(seat[provider].trim())) out[provider] = seat[provider].trim();
    const effort = seat[`${provider}Effort`];
    if (EFFORTS.includes(effort) || effort === '') out[`${provider}Effort`] = effort;
  }
  return out;
}

function clamp(value, min, max) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}
