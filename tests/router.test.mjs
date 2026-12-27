// The routing policy and the stream helpers, as pure functions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { decideRoute, nextTier, parseAssign } from '../src/router.mjs';
import { classifyFailure, parseStatus, stripStatus, summarizeResult, summarizeTool, todosFrom } from '../src/stream.mjs';

// The defaults come from settings.mjs, which reads the settings file as it loads and brings an older
// one up to date: here a folder of its own, never the user's.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-router-'));
process.env.WORKBOARD_HOME = home;
const { DEFAULTS } = await import('../src/settings.mjs');
after(() => fs.rmSync(home, { recursive: true, force: true }));

const up = { claude: { ok: true }, deepseek: { ok: true } };
const route = (o) => decideRoute({ settings: DEFAULTS, availability: up, ...o });

test('auto mode keeps Claude while the limit has room', () => {
  for (const tier of ['light', 'medium', 'heavy']) {
    assert.equal(route({ tier, claudeUsed: 40 }).provider, 'claude');
  }
  assert.equal(route({ tier: 'heavy', claudeUsed: 40 }).model, 'claude-opus-5-6');
  assert.equal(route({ tier: 'light', claudeUsed: 40 }).model, 'claude-haiku-5-5');
  assert.equal(route({ tier: 'medium', claudeUsed: 40 }).effort, 'medium');
});

test('each provider of a seat has its own effort level', () => {
  const settings = structuredClone(DEFAULTS);
  settings.team.tiers.medium = { claude: 'claude-sonnet-5-6', claudeEffort: 'xhigh', deepseek: 'deepseek-flash', deepseekEffort: '' };
  const on = (claudeUsed) => decideRoute({ settings, availability: up, tier: 'medium', claudeUsed });
  assert.equal(on(10).effort, 'xhigh');
  assert.equal(on(95).provider, 'deepseek');
  assert.equal(on(95).effort, undefined, 'an empty effort leaves the model at its default');
  // settings written before efforts were split still work
  settings.team.tiers.medium = { claude: 'claude-sonnet-5-6', deepseek: 'deepseek-flash', effort: 'high' };
  assert.equal(on(10).effort, 'high');
});

test('auto mode sheds light work first, heavy work last', () => {
  const at = (tier, used) => route({ tier, claudeUsed: used }).provider;
  assert.deepEqual([at('light', 70), at('medium', 70), at('heavy', 70)], ['deepseek', 'claude', 'claude']);
  assert.deepEqual([at('light', 80), at('medium', 80), at('heavy', 80)], ['deepseek', 'deepseek', 'claude']);
  assert.deepEqual([at('light', 90), at('medium', 90), at('heavy', 90)], ['deepseek', 'deepseek', 'deepseek']);
  assert.equal(route({ tier: 'medium', claudeUsed: 80 }).model, 'deepseek-flash');
  assert.match(route({ tier: 'light', claudeUsed: 72 }).reasons.join(' '), /72%.*70%/);
});

test('with no limit reading yet, Claude goes first', () => {
  assert.equal(route({ tier: 'light', claudeUsed: null }).provider, 'claude');
});

test('save mode spends Claude only on hard work and on planning', () => {
  assert.equal(route({ tier: 'heavy', mode: 'save' }).provider, 'claude');
  assert.equal(route({ tier: 'medium', mode: 'save' }).provider, 'deepseek');
  assert.equal(route({ tier: 'light', mode: 'save' }).provider, 'deepseek');
  assert.equal(route({ mode: 'save', isLeader: true }).provider, 'claude');
});

test('single-provider modes never switch; they wait', () => {
  const down = { claude: { ok: false, reason: 'Claude đã chạm giới hạn', until: 123 }, deepseek: { ok: true } };
  const waiting = decideRoute({ settings: DEFAULTS, availability: down, tier: 'medium', mode: 'claude' });
  assert.equal(waiting.provider, 'claude');
  assert.deepEqual(waiting.wait, { reason: 'Claude đã chạm giới hạn', until: 123 });
  assert.equal(route({ tier: 'heavy', mode: 'deepseek' }).model, 'deepseek-v4-pro');
});

test('an unavailable provider hands over to the other one, unless failover is off', () => {
  const down = { claude: { ok: false, reason: 'Claude chưa đăng nhập' }, deepseek: { ok: true } };
  const moved = decideRoute({ settings: DEFAULTS, availability: down, tier: 'heavy' });
  assert.equal(moved.provider, 'deepseek');
  assert.match(moved.reasons.at(-1), /chưa đăng nhập: chuyển DeepSeek/);
  const strict = { ...DEFAULTS, routing: { ...DEFAULTS.routing, failover: false } };
  assert.ok(decideRoute({ settings: strict, availability: down, tier: 'heavy' }).wait);
});

test('with nobody in the team, work waits for whichever is connected first and none is named', () => {
  const off = (reason) => ({ ok: false, off: true, reason });
  const nobody = { claude: off('Chưa cài Claude Code'), google: off('Chưa cài Antigravity CLI (agy)'), chatgpt: off('Chưa cài Codex CLI (ChatGPT)'), deepseek: off('Chưa có khoá API DeepSeek') };
  const wait = (o, availability = nobody) => decideRoute({ settings: DEFAULTS, availability, ...o }).wait;
  for (const o of [{ tier: 'light' }, { tier: 'heavy' }, { isLeader: true }, { mode: 'save' }, { mode: 'save', isLeader: true }]) {
    assert.deepEqual(wait(o), { reason: 'Chưa kết nối nhà cung cấp nào', until: undefined, nobody: true }, JSON.stringify(o));
  }
  // One the user has chosen is still the one the work is for.
  assert.deepEqual(wait({ mode: 'google' }), { reason: 'Chưa cài Antigravity CLI (agy)', until: undefined });
  assert.deepEqual(wait({ assign: 'deepseek:deepseek-flash' }), { reason: 'Chưa có khoá API DeepSeek', until: undefined });
  // Signed out is in the team all the same: that is the one to wait for.
  assert.deepEqual(wait({}, { ...nobody, claude: { ok: false, reason: 'Claude chưa đăng nhập' } }), { reason: 'Claude chưa đăng nhập', until: undefined });
});

test('a provider that is full is passed over for the next one, and waited for when it is the only one', () => {
  const shut = { ok: false, reason: 'Google (Gemini) đã hết hạn mức', until: 123 };
  const availability = { claude: { ok: true }, google: { ok: true, groups: { gemini: shut, '3p': { ok: true } } }, deepseek: { ok: true } };
  const settings = structuredClone(DEFAULTS);
  settings.routing.order = ['google', 'deepseek', 'claude'];
  const on = (o) => decideRoute({ settings, tier: 'medium', availability, ...o });

  assert.equal(on({}).provider, 'deepseek');
  assert.deepEqual(on({ mode: 'google' }).wait, { reason: shut.reason, until: 123 });
  assert.deepEqual(on({ assign: 'google:gemini-4-neon' }).wait, { reason: shut.reason, until: 123 }, 'pinned work waits for its model');
});

test('a pinned model overrides the policy', () => {
  const pinned = route({ tier: 'light', assign: 'deepseek:deepseek-v4-pro', mode: 'claude' });
  assert.equal(pinned.provider, 'deepseek');
  assert.equal(pinned.model, 'deepseek-v4-pro');
  assert.deepEqual(parseAssign('claude:opus'), { provider: 'claude', model: 'opus' });
  assert.deepEqual(parseAssign('claude:claude-fable-5-2@max'), { provider: 'claude', model: 'claude-fable-5-2', effort: 'max' });
  assert.equal(route({ tier: 'light', assign: 'claude:claude-sonnet-5-6@xhigh' }).effort, 'xhigh', 'a pinned effort wins over the seat');
  assert.equal(route({ tier: 'light', assign: 'claude:claude-sonnet-5-6' }).effort, 'low', 'without one, the seat decides');
  const older = route({ tier: 'light', assign: 'claude:claude-sonnet-5-5@high' });
  assert.equal(older.model, 'claude-sonnet-5-5', 'a pin holds after a newer model took over');
  assert.deepEqual(older.reasons, ['Bạn ghim: Claude Sonnet 5.5, effort high']);
  assert.equal(parseAssign('claude:x@silly'), null);
  assert.equal(parseAssign('auto'), null);
  assert.equal(nextTier('light'), 'medium');
  assert.equal(nextTier('heavy'), null);
});

test('the leader uses the leader seat', () => {
  const lead = route({ isLeader: true, claudeUsed: 85 });
  assert.equal(lead.provider, 'claude');
  assert.equal(lead.model, 'claude-opus-5-6');
  assert.equal(route({ isLeader: true, claudeUsed: 95 }).model, 'deepseek-v4-pro');
});

test('a mission can name its own leader', () => {
  const small = route({ isLeader: true, assign: 'claude:claude-sonnet-5-6@medium', claudeUsed: 10 });
  assert.deepEqual([small.provider, small.model, small.effort], ['claude', 'claude-sonnet-5-6', 'medium']);
  const cheap = route({ isLeader: true, assign: 'deepseek:deepseek-flash', mode: 'claude' });
  assert.deepEqual([cheap.provider, cheap.model, cheap.effort], ['deepseek', 'deepseek-flash', 'high'], 'the effort comes from the leader seat');
});

test('tool calls become one readable line', () => {
  const cwd = 'D:\\repo';
  assert.deepEqual(summarizeTool('Edit', { file_path: 'D:\\repo\\src\\a.js' }, cwd), { kind: 'edit', label: 'Sửa src/a.js', file: 'src/a.js' });
  assert.equal(summarizeTool('Bash', { command: 'npm test\necho done' }, cwd).label, 'Chạy: npm test');
  assert.equal(summarizeTool('mcp__postman__run_collection', {}, cwd).label, 'postman: run collection');
  assert.equal(summarizeTool('Task', { subagent_type: 'Explore', description: 'find routes' }, cwd).label, 'Giao cho Explore: find routes');
});

test('tool results carry line counts for edits', () => {
  const edit = summarizeResult({ content: 'ok' }, { structuredPatch: [{ lines: ['+a', '+b', '-c', ' d'] }] });
  assert.deepEqual([edit.ok, edit.added, edit.removed], [true, 2, 1]);
  assert.equal(summarizeResult({ content: [{ type: 'text', text: 'boom' }], is_error: true }).ok, false);
  assert.deepEqual(todosFrom({ todos: [{ content: 'A', status: 'completed' }, { content: 'B', activeForm: 'Doing B', status: 'in_progress' }] }), [
    { text: 'A', status: 'done' },
    { text: 'Doing B', status: 'doing' },
  ]);
});

test('the closing status line is read and removed', () => {
  assert.deepEqual(parseStatus('Xong việc.\n\nSTATUS: DONE'), { state: 'done', detail: '' });
  assert.deepEqual(parseStatus('…\n**STATUS: NEEDS_INPUT - Dùng cổng nào?**'), { state: 'needs_input', detail: 'Dùng cổng nào?' });
  assert.deepEqual(parseStatus('STATUS: BLOCKED - thiếu quyền ghi'), { state: 'blocked', detail: 'thiếu quyền ghi' });
  assert.equal(parseStatus('không có dòng trạng thái').state, null);
  assert.equal(stripStatus('Báo cáo.\n\nSTATUS: DONE'), 'Báo cáo.');
});

test('failures are sorted by what the router can do about them', () => {
  assert.equal(classifyFailure({ apiStatus: 429 }), 'limit');
  assert.equal(classifyFailure({ text: "You've hit your limit · resets 3pm" }), 'limit');
  assert.equal(classifyFailure({ apiStatus: 402 }), 'balance');
  assert.equal(classifyFailure({ text: 'Not logged in · Please run /login' }), 'auth');
  assert.equal(classifyFailure({ text: "There's an issue with the selected model (deepseek-flash)." }), 'model');
  assert.equal(classifyFailure({ apiStatus: 529 }), 'overload');
  assert.equal(classifyFailure({ text: 'something else' }), 'other');
});
