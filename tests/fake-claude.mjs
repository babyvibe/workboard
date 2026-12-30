// A stand-in for the Claude CLI that speaks the same stream-json protocol, so the
// whole board can be exercised without spending a token. Behaviour is scripted by
// markers inside the prompt:
//
//   <<plan>>{...}<<end>>   the plan the "leader" returns (planning runs only)
//   [[fail]]               the turn ends in an error
//   [[limit:2h]]           Claude reports its usage limit as reached (Claude runs only); it opens after
//                          that time, an hour when none is given
//   [[claudeauth]]         Claude's sign-in is gone (Claude runs only)
//   [[overload]]           the provider answers 529
//   [[write:path|text]]    create a file through the Write tool (asks for approval, as the real CLI does)
//   [[rawwrite:path|text]] change a file without asking, the way a shell command would
//   [[bash:command]]       run a command that needs approval
//   [[git:arguments]]      really run git in the working folder, without asking (a merge of another branch, say)
//   [[slow:ms]]            pause mid-turn (lets a test steer or stop the run)
//   [[pause:ms]]           pause without taking messages: one sent meanwhile starts a second turn
//   [[burn:tokens]]        report a large token use (for the per-run budget)
//   [[ask:question]]       finish with STATUS: NEEDS_INPUT
//   [[blocked:reason]]     finish with STATUS: BLOCKED
//   [[team:fact]]          add a "TEAM: fact" line to the report, as a worker does for the others
//   [[once:directive]]     that directive the first time only: [[once:fail]], [[once:slow:60000]],
//                          [[once:write:old.txt|x]]. Later runs of the same task go without it
//   [[read:path]] [[grep:text]] [[run:command]] [[say:text]] [[todo:2|a;b;c]] [[wait:ms]]
//                          steps for the demo board: read a file, search, run a command that needs no
//                          approval, a remark between two steps, the worker's own checklist (two done)
//                          and a pause in its place among the others
//
// The leader's checks are scripted the same way:
//   [[reject:N|text]]      in a task brief: the leader sends that task back the first N times, with
//                          `text` as what must change ({{...}} in it becomes a [[...]] for the worker)
//   [[checkfail]]          in a task brief: the check run fails
//   [[checkbad]]           in a task brief: the check returns no usable verdict
//   [[checkslow:ms]]       in a task brief: the check takes this long
//   [[checklimit:2h]]      in a task brief: the check hits Claude's limit
//   [[planlimit:2h]]       in the goal: planning hits Claude's limit
//   [[planslow:ms]]        in the goal: planning takes this long
// A whole-mission check that is told a project check FAILED sends the first task back to create ok.txt.
//   [[finalfix:key|text]]  in the goal: the first whole-mission check sends task `key` back
//   [[finalnew:text]]      in the goal: the first whole-mission check asks for work no task covers
//   [[finalalways:key|text]] in the goal: every whole-mission check sends task `key` back
//   [[finalask:command]]   in the goal: the first whole-mission check wants to run that command
//   <<followup>>{...}<<end>> in a follow-up request: what the leader answers to it
//
// In a task prompt only the part from "# Your task" up to the next heading is read,
// so markers in the mission goal or in other tasks' briefs do not leak into a worker.
// A "# Merge conflict" prompt makes it resolve the listed files by keeping both
// sides, or only its own side when a file contains the text DROP-THEIRS.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { scripted } from '../demo/script.mjs';

const argv = process.argv.slice(2);

// "claude mcp add|remove --scope user <name> …": the entry in the settings file of the test's own folder.
//   FAKE_MCP_FAIL=<text>  adding a command line that holds this text fails
if (argv[0] === 'mcp') {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const servers = (saved.mcpServers ||= {});
  const [own, line] = argv.includes('--') ? [argv.slice(4, argv.indexOf('--')), argv.slice(argv.indexOf('--') + 1)] : [argv.slice(4), []];
  const [name] = own;
  const say = (text) => {
    process.stderr.write(`${text}\n`);
    process.exit(1);
  };
  if (argv[1] === 'remove') {
    if (!servers[name]) say(`No MCP server found with name: ${name}`);
    delete servers[name];
  } else {
    if (servers[name]) say(`MCP server ${name} already exists in user config`);
    if (process.env.FAKE_MCP_FAIL && line.join(' ').includes(process.env.FAKE_MCP_FAIL)) say('Could not write the settings');
    servers[name] = { type: 'stdio', command: line[0], args: line.slice(1), env: Object.fromEntries(own.flatMap((word, i) => (word === '-e' ? [own[i + 1].split(/=(.*)/s).slice(0, 2)] : []))) };
  }
  fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  process.exit(0);
}
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
};
const has = (name) => argv.includes(name);
const configDir = process.env.CLAUDE_CONFIG_DIR || '';
const workboardHome = process.env.WORKBOARD_HOME || '';
const isProfile = Boolean(
  configDir && workboardHome && path.resolve(configDir).toLowerCase().startsWith(path.join(path.resolve(workboardHome), 'claude').toLowerCase() + path.sep),
);
const authFile = configDir ? path.join(configDir, '.credentials.json') : null;
const metaFile = configDir ? path.join(configDir, '.claude.json') : path.join(os.homedir(), '.claude.json');
const profileId = isProfile ? path.basename(path.dirname(path.resolve(configDir))) : null;
const readJsonFile = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const readCredentials = () => (authFile ? readJsonFile(authFile) : null);
const accountSettings = configDir ? readJsonFile(path.join(configDir, '.fake-claude.json'), {}) || {} : {};
const accountEmail = () => {
  const creds = readCredentials();
  return creds?.email || creds?.claudeAiOauth?.email || readJsonFile(metaFile)?.oauthAccount?.emailAddress || null;
};
const accountName = () => {
  if (!isProfile) return 'machine';
  const email = accountEmail();
  return email ? email.split('@')[0] : profileId || 'profile';
};
/** "2h", "4s", "300ms" in milliseconds; a bare number is seconds. */
const durationMs = (text) => {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(String(text || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n * { ms: 1, s: 1000, m: 60_000, h: 3600_000, d: 86_400_000 }[(m[2] || 's').toLowerCase()];
};
const markApplies = (mark) => {
  if (!mark?.arg) return true;
  const wanted = mark.arg.trim();
  const names = new Set([isProfile ? null : 'machine', accountName(), accountEmail(), profileId].filter(Boolean).map((v) => String(v).toLowerCase()));
  if (names.has(wanted.toLowerCase())) return true;
  // "1h|hai" or "2h": a time in front only says how long the limit lasts.
  const after = wanted.includes('|') ? wanted.slice(wanted.lastIndexOf('|') + 1) : wanted;
  return names.has(after.toLowerCase());
};
const limitMark = (text, name) =>
  [...text.matchAll(new RegExp(`\\[\\[${name}(?::([^\\]]*))?\\]\\]`, 'g'))].map((m) => ({ name, arg: m[1] || '' })).find(markApplies) || null;
const limitReset = (mark) => {
  const arg = mark?.arg || '';
  if (!arg) return null;
  const before = arg.includes('|') ? arg.slice(0, arg.lastIndexOf('|')) : arg;
  return durationMs(before);
};

// Folders the run may read outside its working folder.
const addDirs = argv.flatMap((arg, i) => (arg === '--add-dir' ? [argv[i + 1]] : []));
// The deny rules of the command line: everything after --disallowedTools up to the next flag.
const denyRules = [];
for (let i = argv.indexOf('--disallowedTools') + 1; i > 0 && i < argv.length && !argv[i].startsWith('--'); i += 1) denyRules.push(argv[i]);
const deniedByRule = (command) =>
  denyRules.some((rule) => {
    const prefix = /^Bash\((.+):\*\)$/.exec(rule)?.[1];
    return Boolean(prefix) && (command === prefix || command.startsWith(`${prefix} `));
  });

let providerEnv = {};
try {
  providerEnv = JSON.parse(fs.readFileSync(flag('--settings'), 'utf8')).env || {};
} catch {}
const provider = /deepseek/i.test(providerEnv.ANTHROPIC_BASE_URL || '') ? 'deepseek' : 'claude';

if (has('--version')) {
  console.log('9.9.9 (Fake Claude)');
  process.exit(0);
}
if (argv.includes('auth') && argv.includes('status')) {
  const creds = readCredentials();
  const meta = readJsonFile(metaFile)?.oauthAccount || {};
  const machineIn = !isProfile && process.env.FAKE_CLAUDE_LOGGED_OUT !== '1';
  const loggedIn = Boolean(creds) || machineIn;
  const email = accountEmail() || (loggedIn ? 'fake@example.com' : null);
  console.log(
    JSON.stringify({
      loggedIn,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      email,
      subscriptionType: creds?.subscriptionType || creds?.claudeAiOauth?.subscriptionType || meta.seatTier || (loggedIn ? 'team' : null),
    }),
  );
  process.exit(0);
}
if (argv.includes('auth') && argv.includes('login')) {
  const emailFlag = flag('--email');
  console.log('Opening browser to sign in…');
  console.log("If the browser didn't open, visit:");
  console.log(`https://claude.ai/oauth/authorize?client_id=fake&state=${process.pid}`);
  process.stdout.write('Paste code here if prompted > ');
  setTimeout(() => {
    process.stderr.write('\nError: login timed out waiting for authorization code\n');
    process.exit(1);
  }, Number(process.env.FAKE_CLAUDE_LOGIN_WAIT || 300_000));
  const rl = readline.createInterface({ input: process.stdin });
  let answered = false;
  rl.on('line', (line) => {
    answered = true;
    const m = /code-([\w.]+)/.exec(line.trim());
    if (!m && !emailFlag) {
      process.stderr.write('Error: login failed: invalid authorization code\n');
      process.exit(1);
    }
    const name = m ? m[1] : emailFlag.split('@')[0];
    const email = emailFlag || `${name}@example.com`;
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        email,
        subscriptionType: 'team',
        claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 86_400_000, subscriptionType: 'team', email },
      }),
    );
    const meta = readJsonFile(metaFile, {}) || {};
    meta.oauthAccount = { ...(meta.oauthAccount || {}), emailAddress: email, accountUuid: `fake-${name}`, seatTier: 'team_tier_1' };
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    console.log(`\nSigned in as ${email} (Claude).\n`);
    process.exit(0);
  });
  rl.on('close', () => {
    if (answered) return;
    process.stderr.write('Error: login cancelled: no authorization code was entered\n');
    process.exit(1);
  });
}
if (argv.includes('auth') && argv.includes('logout')) {
  try {
    if (authFile) fs.rmSync(authFile, { force: true });
    const meta = readJsonFile(metaFile, null);
    if (meta?.oauthAccount) {
      delete meta.oauthAccount;
      fs.writeFileSync(metaFile, JSON.stringify(meta));
    }
  } catch {}
  console.log('Signed out.\n');
  process.exit(0);
}

const requested = flag('--model') || 'sonnet';
const model = provider === 'claude' && !requested.startsWith('claude-') ? `claude-${requested}-fake` : requested;

// One question, one JSON answer: what the "does this model run" check uses.
const oneShot = flag('--output-format') === 'json';
if (oneShot) {
  process.stdin.resume();
  process.stdin.on('end', () => {
    const bad = /unsupported/.test(requested);
    console.log(
      JSON.stringify({
        type: 'result',
        subtype: bad ? 'error_during_execution' : 'success',
        is_error: bad,
        result: bad ? 'API Error: 400 Claude Code 9.9.9 does not support this model; version 10.0.0 or newer is required' : 'OK',
        modelUsage: bad ? {} : { [model]: { inputTokens: 10, outputTokens: 2 } },
      }),
    );
    process.exit(0);
  });
}

const schema = flag('--json-schema');
/** Which of the leader's structured answers this run is asked for. */
const schemaKind = (() => {
  if (!schema) return null;
  try {
    const props = Object.keys(JSON.parse(schema).properties || {});
    if (props.includes('fixes') && props.includes('tasks')) return 'followup';
    if (props.includes('fixes')) return 'final';
    if (props.includes('fix')) return 'check';
  } catch {}
  return 'plan';
})();
// A fork continues from a session in a new one, as --fork-session does.
const sessionId = flag('--resume') && !has('--fork-session') ? flag('--resume') : crypto.randomUUID();

// A resumed check only gets the new report, so what the first prompt scripted is kept per session.
const memoFile = path.join(process.env.WORKBOARD_HOME || os.tmpdir(), 'fake-sessions', `${sessionId}.json`);
const loadMemo = () => {
  try {
    return JSON.parse(fs.readFileSync(memoFile, 'utf8'));
  } catch {
    return {};
  }
};
const saveMemo = (memo) => {
  fs.mkdirSync(path.dirname(memoFile), { recursive: true });
  fs.writeFileSync(memoFile, JSON.stringify(memo));
};
/** Whether this is the first time the home sees that text; it is not the first time any more after asking. */
const firstTime = (text) => {
  const mark = path.join(process.env.WORKBOARD_HOME || os.tmpdir(), 'fake-once', crypto.createHash('sha1').update(text).digest('hex'));
  if (fs.existsSync(mark)) return false;
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, text);
  return true;
};
/** The task a prompt is about, so that "once" is once for each task. A message in the same session means the same one. */
const taskIn = (text) => {
  const named = /^# (?:Your task: |The task you gave\n)([^\n]+)/m.exec(text)?.[1];
  if (named) saveMemo({ ...loadMemo(), task: named });
  return named || loadMemo().task || '';
};
const marksIn = (text) =>
  [...text.matchAll(/\[\[(\w+)(?::([^\]\n]*))?\]\]/g)].flatMap((m) => {
    if (m[1] !== 'once') {
      const mark = { name: m[1], arg: m[2] || '' };
      if (['limit', 'checklimit', 'planlimit', 'claudeauth'].includes(mark.name) && !markApplies(mark)) return [];
      return [mark];
    }
    const [, name, arg = ''] = /^(\w+)(?::(.*))?$/.exec(m[2] || '') || [];
    return name && firstTime(`${schemaKind || 'work'} ${taskIn(text)} ${m[0]}`) ? [{ name, arg }] : [];
  });
const toWorker = (text) => text.replace(/\{\{/g, '[[').replace(/\}\}/g, ']]');
/** "head|rest" split at the first bar only: the rest may hold a directive with bars of its own. */
const cut = (arg) => {
  const at = arg.indexOf('|');
  return at < 0 ? [arg] : [arg.slice(0, at), arg.slice(at + 1)];
};
const wantsApproval = flag('--permission-prompt-tool') === 'stdio';
const STEP = Number(process.env.FAKE_CLAUDE_DELAY || 12);
const cwd = process.cwd();

const emit = (obj) => process.stdout.write(`${JSON.stringify({ ...obj, session_id: sessionId })}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const uuid = () => crypto.randomUUID();

let started = false;
let busy = false;
let interrupted = false;
let turns = 0;
const queue = [];
const waiting = new Map();
const totals = { in: 0, out: 0, cacheRead: 0 };
/** What the demo's script has for the message in hand; empty in the tests. */
let demo = {};

function init() {
  if (started) return;
  started = true;
  emit({ type: 'system', subtype: 'init', cwd, model, permissionMode: flag('--permission-mode') || 'default', tools: (flag('--tools') ?? 'Read,Edit,Write,Bash,Grep,Glob,Task,WebFetch').split(',').filter(Boolean), mcp_servers: [], uuid: uuid() });
}

function assistant(content, usage = {}) {
  const [input = 400, output = 60, cached = 2000] = demo.tokens || [];
  const u = { input_tokens: input, output_tokens: output, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, ...usage };
  totals.in += u.input_tokens;
  totals.out += u.output_tokens;
  totals.cacheRead += u.cache_read_input_tokens;
  emit({ type: 'assistant', message: { id: `msg_${uuid()}`, model, role: 'assistant', content, usage: u }, parent_tool_use_id: null, uuid: uuid() });
}

function toolResult(id, content, isError = false, extra = undefined) {
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null, tool_use_result: extra, uuid: uuid() });
}

function result({ isError = false, text = '', subtype, apiStatus = null, structured } = {}) {
  turns += 1;
  emit({
    type: 'result',
    subtype: subtype || (isError ? 'error_during_execution' : 'success'),
    is_error: isError,
    api_error_status: apiStatus,
    duration_ms: 50,
    num_turns: 2,
    result: text,
    total_cost_usd: 0.01 * turns,
    usage: { input_tokens: totals.in, output_tokens: totals.out, cache_read_input_tokens: totals.cacheRead, cache_creation_input_tokens: 0 },
    modelUsage: { [model]: { inputTokens: totals.in, outputTokens: totals.out, cacheReadInputTokens: totals.cacheRead, cacheCreationInputTokens: 0, costUSD: 0.01 * turns } },
    permission_denials: [],
    structured_output: structured,
    uuid: uuid(),
  });
}

function rateLimit(status = 'allowed', resetMs = null) {
  if (provider !== 'claude') return;
  const reset = Number(resetMs || accountSettings.resetMs || 3600_000);
  const util = Number(accountSettings.util ?? process.env.FAKE_CLAUDE_UTIL ?? 0.35);
  const util5 = Number(accountSettings.util5h ?? process.env.FAKE_CLAUDE_UTIL_5H ?? 0.1);
  emit({
    type: 'rate_limit_event',
    rate_limit_info: {
      status,
      resetsAt: Math.floor((Date.now() + reset) / 1000),
      rateLimitType: 'seven_day',
      utilization: util,
      isUsingOverage: false,
      // Newer engines add every window to each report, not only the one closest to its limit.
      unifiedWindows: {
        five_hour: { utilization: util5, resetsAt: Math.floor((Date.now() + reset) / 1000), status: 'allowed' },
        seven_day: { utilization: util, resetsAt: Math.floor((Date.now() + reset) / 1000), status: 'allowed' },
      },
    },
    uuid: uuid(),
  });
}

function defaultPlan(text) {
  const goal = (/GOAL \(from the user\)\n([\s\S]*?)\n\nREPOSITORY/.exec(text)?.[1] || 'Việc mẫu').trim();
  return {
    title: goal.split('\n')[0].slice(0, 50),
    summary: text.includes('THIS LINE OF WORK') ? 'Kế hoạch mẫu, có ghi nhớ của luồng.' : 'Kế hoạch mẫu của CLI giả lập.',
    context: 'Kiểm thử bằng lệnh npm test.',
    tasks: [
      { key: 'khao-sat', title: 'Khảo sát mã hiện có', role: 'scout', tier: 'light', brief: 'Đọc mã liên quan.', files: [], dependsOn: [] },
      { key: 'thuc-hien', title: 'Thực hiện thay đổi', role: 'build', tier: 'medium', brief: 'Sửa theo mục tiêu. [[write:fake-output.txt|done]]', files: ['fake-output.txt'], dependsOn: ['khao-sat'] },
      { key: 'ra-soat', title: 'Rà soát kết quả', role: 'review', tier: 'heavy', brief: 'Đọc thay đổi và báo cáo.', files: [], dependsOn: ['thuc-hien'] },
    ],
  };
}

/** Ask the host whether a tool may run, as the real CLI does under --permission-prompt-tool stdio. */
async function approval(tool, input) {
  if (!wantsApproval) return { behavior: 'allow' };
  const requestId = uuid();
  emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: tool, input, decision_reason: 'This command requires approval', tool_use_id: `toolu_${uuid()}` } });
  return (await new Promise((resolve) => waiting.set(requestId, resolve))) || { behavior: 'deny' };
}

/** Write a file through the Write tool. Returns a note for the report. */
async function writeFile(rel, content) {
  const id = `toolu_${uuid()}`;
  const file = path.join(cwd, rel);
  assistant([{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content } }]);
  const answer = await approval('Write', { file_path: file, content });
  if (answer.behavior !== 'allow') {
    toolResult(id, answer.message || 'denied', true);
    return `Không được ghi ${rel}: ${answer.message || 'bị từ chối'}`;
  }
  let before = null;
  try {
    before = fs.readFileSync(file, 'utf8');
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  toolResult(id, `File created successfully at: ${file}`, false, { type: 'create', filePath: file, content, structuredPatch: [] });
  transcript({ type: before === null ? 'create' : 'update', filePath: file, content, structuredPatch: [], originalFile: before });
  return null;
}

/**
 * What Claude Code writes to the session's transcript for a file edit; the board rebuilds the
 * diff of a folder without git from it. Only with FAKE_CLAUDE_TRANSCRIPTS=1, and only under a
 * CLAUDE_CONFIG_DIR the harness made, never the real one.
 */
function transcript(toolUseResult) {
  if (process.env.FAKE_CLAUDE_TRANSCRIPTS !== '1' || !process.env.CLAUDE_CONFIG_DIR) return;
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', cwd, sessionId, timestamp: new Date().toISOString(), toolUseResult })}\n`);
}

/** Resolve conflict markers: both sides kept, unless the file asks for the careless version. */
function resolveMarkers(text) {
  const careless = text.includes('DROP-THEIRS');
  const out = [];
  let side = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('<<<<<<< ')) side = 'ours';
    else if (/^=======\s*$/.test(line) && side) side = 'theirs';
    else if (line.startsWith('>>>>>>> ')) side = null;
    else if (side !== 'theirs' || !careless) out.push(line);
  }
  return out.join('\n');
}

async function turn(text) {
  busy = true;
  interrupted = false;
  demo = scripted(text);
  init();
  if (process.env.WORKBOARD_HOME) fs.appendFileSync(path.join(process.env.WORKBOARD_HOME, 'fake-claude-messages.log'), `${JSON.stringify({ kind: schemaKind || 'work', session: sessionId, provider, model, cwd, account: accountName(), text })}\n`);
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, isReplay: true, parent_tool_use_id: null, uuid: uuid() });
  await sleep(STEP);

  if (schemaKind === 'check' || schemaKind === 'final') {
    const round = Number(/Review round: (\d+)/.exec(text)?.[1] || 1);
    const memo = loadMemo();
    if (!memo.script) {
      const plain = text.replace(/<<plan>>[\s\S]*?<<end>>/g, '');
      // A task check reads the script from that task's brief only, never from the goal or another task.
      const from = plain.indexOf('# The task you gave');
      const to = plain.indexOf("# The member's report");
      const scope = schemaKind === 'check' ? plain.slice(Math.max(0, from), to > 0 ? to : undefined) : plain;
      memo.script = marksIn(scope);
      saveMemo(memo);
    }
    const mark = (name) => memo.script.find((m) => m.name === name);
    const limit = provider === 'claude' ? mark('checklimit') : null;
    assistant([{ type: 'thinking', thinking: 'Đọc thay đổi và đối chiếu.' }]);
    await sleep(STEP);
    // [[checkslow:ms]] keeps the check going long enough for a test to act while it runs.
    if (mark('checkslow')) await sleep(Number(mark('checkslow').arg || 300));
    rateLimit();
    if (limit) {
      rateLimit('rejected', limitReset(limit));
      result({ isError: true, text: 'Claude usage limit reached', apiStatus: 429 });
    } else if (mark('checkfail')) {
      result({ isError: true, text: 'Simulated check failure' });
    } else if (mark('checkbad')) {
      result({ text: 'Tôi nghĩ là ổn.' });
    } else if (schemaKind === 'check') {
      const reject = mark('reject');
      const [times, why = 'Chưa đạt yêu cầu.'] = cut(reject?.arg || '0');
      if (reject && round <= Number(times)) result({ text: 'fix', structured: { verdict: 'fix', summary: `Chưa đạt (lần soát ${round}).`, fix: toWorker(why) } });
      else result({ text: 'pass', structured: { verdict: 'pass', summary: demo.verdict || `Đạt yêu cầu (lần soát ${round}).`, fix: '' } });
    } else {
      const wants = demo.ask || (round === 1 && mark('finalask')?.arg);
      if (wants) {
        const id = `toolu_${uuid()}`;
        const input = { command: wants, description: 'fake command' };
        assistant([{ type: 'tool_use', id, name: 'Bash', input }]);
        const allowed = (await approval('Bash', input)).behavior === 'allow';
        toolResult(id, allowed ? 'ok' : 'The user denied this command', !allowed);
        await sleep(STEP);
      }
      const fixes = [];
      // A failed project check that Workboard reports is a reason to send work back.
      if (/`: FAILED \(exit code/.test(text)) {
        const key = /# (?:The tasks now|Tasks)\n- (\S+) \[/.exec(text)?.[1] || '';
        fixes.push({ task: key, fix: toWorker('Lệnh kiểm tra lỗi, tạo tệp còn thiếu {{write:ok.txt|ok}}') });
      }
      for (const m of memo.script) {
        if (m.name === 'finalalways' || (m.name === 'finalfix' && round === 1)) {
          const [task, why = 'Sửa lại.'] = cut(m.arg);
          fixes.push({ task, fix: toWorker(why) });
        } else if (m.name === 'finalnew' && round === 1) fixes.push({ fix: toWorker(m.arg) });
      }
      if (fixes.length) result({ text: 'fix', structured: { verdict: 'fix', summary: `Còn thiếu so với mục tiêu (lần soát ${round}).`, fixes } });
      else result({ text: 'pass', structured: { verdict: 'pass', summary: demo.verdict || `Kết quả đạt mục tiêu (lần soát ${round}).`, fixes: [] } });
    }
    busy = false;
    return;
  }

  if (schemaKind === 'followup') {
    assistant([{ type: 'thinking', thinking: 'Xem yêu cầu thêm thuộc việc nào.' }]);
    await sleep(STEP);
    rateLimit();
    const ask = (/THE USER'S MESSAGE\n([\s\S]*?)\n\nMISSION SO FAR/.exec(text)?.[1] || '').trim();
    const custom = /<<followup>>([\s\S]*?)<<end>>/.exec(ask);
    if (/\[\[followfail\]\]/.test(ask)) result({ isError: true, text: 'Simulated follow-up failure' });
    else if (custom) result({ text: 'ok', structured: JSON.parse(custom[1]) });
    else {
      result({
        text: 'ok',
        structured: {
          summary: 'Thêm một việc cho yêu cầu mới.',
          fixes: [],
          tasks: [{ key: 'viec-them', title: 'Việc thêm', role: 'build', tier: 'medium', brief: `${ask} [[write:extra.txt|more]]`, files: ['extra.txt'], dependsOn: [] }],
        },
      });
    }
    busy = false;
    return;
  }

  if (schema) {
    const marks = marksIn(text.replace(/<<plan>>[\s\S]*?<<end>>/g, ''));
    const planLimit = provider === 'claude' ? marks.find((m) => m.name === 'planlimit') : null;
    const planSlow = marks.find((m) => m.name === 'planslow');
    if (demo.wait || planSlow) {
      const until = Date.now() + (demo.wait || Number(planSlow.arg || 300));
      while (Date.now() < until && !interrupted) await sleep(20);
    }
    if (demo.fail || /\[\[planfail\]\]/.test(text)) {
      result({ isError: true, text: typeof demo.fail === 'string' ? demo.fail : 'Simulated planning failure' });
    } else if (planLimit) {
      rateLimit('rejected', limitReset(planLimit));
      result({ isError: true, text: 'Claude usage limit reached', apiStatus: 429 });
    } else {
      assistant([{ type: 'thinking', thinking: 'Đọc repo rồi chia việc.' }]);
      const id = `toolu_${uuid()}`;
      assistant([{ type: 'tool_use', id, name: 'Glob', input: { pattern: '**/*' } }]);
      toolResult(id, 'a.js\nb.js');
      await sleep(STEP);
      let plan = defaultPlan(text);
      const custom = /<<plan>>([\s\S]*?)<<end>>/.exec(text);
      if (custom) plan = JSON.parse(custom[1]);
      else if (demo.plan) plan = demo.plan;
      assistant([{ type: 'text', text: 'Đã có kế hoạch.' }]);
      rateLimit();
      result({ text: 'Đã có kế hoạch.', structured: plan });
    }
    busy = false;
    return;
  }

  if (text.startsWith('# Merge conflict')) {
    assistant([{ type: 'thinking', thinking: 'Gộp hai bên.' }]);
    const files = [...text.matchAll(/^- (.+)$/gm)].map((m) => m[1].trim()).filter((file) => fs.existsSync(path.join(cwd, file)));
    const notes = [];
    for (const file of files) {
      const merged = resolveMarkers(fs.readFileSync(path.join(cwd, file), 'utf8'));
      const note = await writeFile(file, merged);
      notes.push(note || `Đã gộp ${file}`);
    }
    const body = `${notes.join('\n')}\n\nSTATUS: DONE`;
    assistant([{ type: 'text', text: body }]);
    rateLimit();
    result({ text: body });
    busy = false;
    return;
  }

  let scope = text.replace(/<<plan>>[\s\S]*?<<end>>/g, '');
  if (scope.includes('# Your task')) {
    scope = scope.slice(scope.indexOf('# Your task'));
    const next = scope.indexOf('\n# ', 5);
    if (next > 0) scope = scope.slice(0, next);
  }
  const directives = demo.steps || marksIn(scope);
  const find = (name) => directives.find((d) => d.name === name);

  assistant([{ type: 'thinking', thinking: 'Xem việc được giao.' }]);
  await sleep(STEP);

  if (find('overload')) {
    result({ isError: true, text: 'API Error: 529 overloaded', apiStatus: 529 });
    busy = false;
    return;
  }

  /** A step that needs nobody's approval: the tool call, and what it gave back. */
  const step = async (name, input, output) => {
    const id = `toolu_${uuid()}`;
    assistant([{ type: 'tool_use', id, name, input }]);
    await sleep(STEP);
    toolResult(id, output);
    await sleep(STEP);
  };
  if (!demo.steps) await step('Read', { file_path: path.join(cwd, 'package.json') }, '{ "name": "fake" }');

  const notes = [];
  // Says so when the prompt carried what other members found out, so a test can see it arrived.
  if (text.includes('# Found out by other members while working')) notes.push('Đã đọc ghi chú của đội');
  // Says how many of the attached files it could really open: the file is there, and its folder was given with --add-dir.
  const attachedBlock = text.split('# Attached by the user')[1];
  if (attachedBlock) {
    const files = [...attachedBlock.matchAll(/^- (.+?) \((?:image, )?[\d.]+ (?:KB|MB)\)$/gm)].map((m) => m[1]);
    const inside = (file) => addDirs.some((dir) => path.resolve(file).toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep));
    notes.push(`Tệp đính kèm mở được: ${files.filter((file) => fs.existsSync(file) && inside(file)).length}/${files.length}`);
  }
  for (const directive of directives) {
    if (interrupted) break;
    if (directive.name === 'limit' && provider === 'claude') {
      rateLimit('rejected', limitReset(directive));
      result({ isError: true, text: 'Claude usage limit reached', apiStatus: 429 });
      busy = false;
      return;
    }
    if (directive.name === 'claudeauth' && provider === 'claude') {
      result({ isError: true, text: 'Not logged in. Please run /login to sign in again.', apiStatus: 401 });
      busy = false;
      return;
    }
    if (directive.name === 'read') await step('Read', { file_path: path.join(cwd, directive.arg) }, 'ok');
    else if (directive.name === 'grep') await step('Grep', { pattern: directive.arg }, directive.out || '');
    else if (directive.name === 'run') await step('Bash', { command: directive.arg }, directive.out || 'ok');
    else if (directive.name === 'say') {
      assistant([{ type: 'text', text: directive.arg }]);
      await sleep(STEP);
    } else if (directive.name === 'todo') {
      const [ready, items = ''] = cut(directive.arg);
      const todos = items.split(';').map((content, i) => ({ content, activeForm: content, status: i < Number(ready) ? 'completed' : i === Number(ready) ? 'in_progress' : 'pending' }));
      await step('TodoWrite', { todos }, 'ok');
    } else if (directive.name === 'slow' || directive.name === 'wait') {
      const until = Date.now() + Number(directive.arg || 200);
      while (Date.now() < until && !interrupted) {
        await sleep(20);
        while (queue.length) {
          const extra = queue.shift();
          emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: extra }] }, isReplay: true, parent_tool_use_id: null, uuid: uuid() });
          notes.push(`Đã nhận chỉ dẫn: ${extra}`);
        }
      }
    } else if (directive.name === 'pause') {
      // Unlike [[slow]], a pause does not look at incoming messages: one that arrives now starts a second turn.
      await sleep(Number(directive.arg || 200));
    } else if (directive.name === 'write') {
      const [rel, content = 'x'] = cut(directive.arg);
      const note = await writeFile(rel, content.replace(/\\n/g, '\n'));
      if (note) notes.push(note);
      await sleep(STEP);
    } else if (directive.name === 'rawwrite') {
      const [rel, content = 'x'] = directive.arg.split('|');
      const file = path.join(cwd, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content.replace(/\\n/g, '\n'));
      await sleep(STEP);
    } else if (directive.name === 'git') {
      const ran = spawnSync('git', directive.arg.split(' '), { cwd, encoding: 'utf8', windowsHide: true });
      notes.push(`git ${directive.arg}: ${ran.status === 0 ? 'xong' : (ran.stderr || ran.stdout || String(ran.error)).trim()}`);
      await sleep(STEP);
    } else if (directive.name === 'burn') {
      assistant([{ type: 'text', text: 'Đang đọc rất nhiều.' }], { input_tokens: Number(directive.arg || 100000) });
      await sleep(STEP * 4);
    } else if (directive.name === 'bash') {
      const id = `toolu_${uuid()}`;
      const input = { command: directive.arg, description: 'fake command' };
      assistant([{ type: 'tool_use', id, name: 'Bash', input }]);
      if (deniedByRule(directive.arg)) {
        // As the real CLI: a deny rule of the command line refuses the command without asking anybody.
        toolResult(id, 'Permission to use Bash with this command has been denied.', true);
        notes.push(`Luật cấm chặn ${directive.arg}`);
      } else {
        const answer = await approval('Bash', input);
        const allowed = answer.behavior === 'allow';
        toolResult(id, allowed ? 'ok' : answer.message || 'The user denied this command', !allowed);
        notes.push(allowed ? `Đã chạy ${directive.arg}` : `Không được chạy ${directive.arg}${answer.message ? `: ${answer.message}` : ''}`);
      }
      await sleep(STEP);
    }
  }

  if (interrupted) {
    result({ isError: true, subtype: 'error_during_execution' });
    busy = false;
    return;
  }
  if (find('fail')) {
    result({ isError: true, text: find('fail').arg || 'Simulated failure' });
    busy = false;
    return;
  }
  let closing = 'STATUS: DONE';
  if (find('ask')) closing = `STATUS: NEEDS_INPUT - ${find('ask').arg}`;
  else if (find('blocked')) closing = `STATUS: BLOCKED - ${find('blocked').arg}`;
  const team = directives.filter((d) => d.name === 'team').map((d) => `TEAM: ${d.arg}`);
  const body = `${demo.report || `Đã làm xong phần việc (${model}).`}${notes.length ? `\n${notes.join('\n')}` : ''}${team.length ? `\n${team.join('\n')}` : ''}\n\n${closing}`;
  assistant([{ type: 'text', text: body }]);
  rateLimit();
  result({ text: body });
  busy = false;
}

async function pump() {
  if (busy) return;
  while (queue.length && !busy) await turn(queue.shift());
}

const rl = oneShot ? { on() {} } : readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  if (obj.type === 'user') {
    const content = obj.message?.content;
    queue.push(typeof content === 'string' ? content : (content || []).map((b) => b.text || '').join('\n'));
    pump();
  } else if (obj.type === 'control_request' && obj.request?.subtype === 'interrupt') {
    interrupted = true;
    for (const resolve of waiting.values()) resolve({ behavior: 'deny' });
    waiting.clear();
    emit({ type: 'control_response', response: { subtype: 'success', request_id: obj.request_id } });
  } else if (obj.type === 'control_response') {
    const resolve = waiting.get(obj.response?.request_id);
    if (resolve) {
      waiting.delete(obj.response.request_id);
      resolve(obj.response.response);
    }
  }
});
rl.on('close', async () => {
  while (busy) await sleep(10);
  process.exit(0);
});
