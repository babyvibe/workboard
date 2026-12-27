// A stand-in for Antigravity CLI (agy) that speaks its headless stream-json protocol, so the
// Google side of the board can be tested without a Google account. Every call is logged
// (arguments and the account folder) to <WORKBOARD_HOME>/fake-agy.log.
//
// Sign-ins: the machine's own in the file FAKE_AGY_MACHINE ({ "email": ... }, missing file:
// not signed in); a further account's in its own folder (USERPROFILE), as the real agy keeps it
// with AGY_CLI_FORCE_FILE_TOKEN_STORAGE. `login --no-browser` takes "code-<name>" and signs in
// <name>@example.com; it gives up after FAKE_AGY_LOGIN_WAIT ms (the real one after five minutes).
// "cut" in an account's file ("2h") makes every run on it end in agy's own limit message,
// "mergecut" the same for a run that merges two sides, half-way through, and "refused" (a text)
// makes agy refuse the account. Quota: FAKE_AGY_REMAINING (Gemini group, 0-1) or "remaining" in the account's file.
//
// A "# Merge conflict" prompt makes it resolve the listed files by keeping both sides.
//
// Markers in the first message of a run (the standing instructions are left out):
//   <<plan>>{...}<<end>>   the plan the leader returns (runs with --json-schema)
//   [[write:path|text]]    write a file through write_to_file (refused by a write_file deny rule)
//   [[bash:command]]       run a command through run_command (refused by a matching command rule);
//                          with --mode auto, a command containing "needs-approval" is soft-denied
//   [[quota]]              the account's Gemini quota is spent ([[limit]] is Claude's, in fake-claude)
//   [[cut:2h|machine]]     the quota runs out here, after the markers before it; with a name, only on
//                          that account (machine, or <name> of <name>@example.com)
//   [[checkcut:2h|machine]]  the same, when the leader reads the finished work (one task's, or the mission's),
//                          until a message with [[checkok]] has been added to it
//   [[auth]]               the sign-in is gone: agy asks for one and waits
//   [[slow:ms]]            pause mid-turn
//   [[read:path]] [[run:command]] [[say:text]] [[wait:ms]]  steps for the demo board, in order
//   [[fail]]               the turn ends in an error
//   [[ask:question]]       finish with STATUS: NEEDS_INPUT
//   [[blocked:reason]]     finish with STATUS: BLOCKED
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { scripted } from '../demo/script.mjs';

const argv = process.argv.slice(2);
const flag = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
};
const has = (name) => argv.includes(name);
const home = process.env.WORKBOARD_HOME || os.tmpdir();
const profile = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1' ? process.env.USERPROFILE : null;

fs.mkdirSync(home, { recursive: true });
fs.appendFileSync(path.join(home, 'fake-agy.log'), `${JSON.stringify({ argv, profile, cwd: process.cwd() })}\n`);

const tokenFile = profile ? path.join(profile, '.gemini', 'antigravity-cli', 'fake-token.json') : process.env.FAKE_AGY_MACHINE;
const readToken = () => {
  try {
    return JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
  } catch {
    return null;
  }
};
const writeToken = (data) => {
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  fs.writeFileSync(tokenFile, JSON.stringify(data));
};
const out = (text) => process.stdout.write(text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STEP = Number(process.env.FAKE_CLAUDE_DELAY || 8);
const clip = (text, n) => (text.length > n ? `${text.slice(0, n)}…` : text);

// ---------------------------------------------------------------- subcommands

if (argv[0] === 'login' && has('--status')) {
  const token = readToken();
  if (token?.email) {
    out(`Signed in as ${token.email} (Google OAuth).\n`);
    process.exit(0);
  }
  process.stderr.write("Error: not signed in; run 'agy.exe login' to sign in\n");
  process.exit(1);
}

if (argv[0] === 'login') {
  out('Open this URL in a browser to sign in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=fake&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=' + process.pid + '\n\nPaste the authorization code (or full callback URL) and press Enter: ');
  setTimeout(() => {
    process.stderr.write('\nError: login timed out after 5m0s waiting for authorization code\n');
    process.exit(1);
  }, Number(process.env.FAKE_AGY_LOGIN_WAIT || 300_000));
  const rl = readline.createInterface({ input: process.stdin });
  let answered = false;
  rl.on('line', (line) => {
    answered = true;
    const m = /code-([\w.]+)/.exec(line.trim());
    if (!m) {
      process.stderr.write('Error: login failed: invalid authorization code\n');
      process.exit(1);
    }
    writeToken({ email: `${m[1]}@example.com` });
    out(`\nSigned in as ${m[1]}@example.com (Google OAuth).\n`);
    process.exit(0);
  });
  rl.on('close', () => {
    if (answered) return;
    process.stderr.write('Error: login cancelled: no authorization code was entered\n');
    process.exit(1);
  });
} else if (argv[0] === 'logout') {
  try {
    fs.rmSync(tokenFile, { force: true });
  } catch {}
  out('Signed out.\n');
  process.exit(0);
} else if (argv[0] === 'usage') {
  if (!readToken()?.email) {
    process.stderr.write("Error: not signed in; run 'agy.exe login' to sign in\n");
    process.exit(1);
  }
  const remaining = Number(readToken()?.remaining ?? process.env.FAKE_AGY_REMAINING ?? 0.8);
  const reset = new Date(Date.now() + 3 * 3600_000).toISOString();
  const week = new Date(Date.now() + 5 * 86400_000).toISOString();
  const bucket = (id, window, fraction, time) => ({ id, name: `${window} Limit Remaining`, window, remaining_fraction: fraction, reset_time: time });
  out(
    `${JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          description: 'Quota usage',
          groups: [
            { name: 'Gemini Models', description: 'Models within this group: Gemini Neon, Gemini Helium', buckets: [bucket('gemini-weekly', 'weekly', Math.min(1, remaining + 0.1), week), bucket('gemini-5h', '5h', remaining, reset)] },
            { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5', buckets: [bucket('3p-weekly', 'weekly', 1, week), bucket('3p-5h', '5h', 1, reset)] },
          ],
        },
      },
    })}\n`,
  );
  process.exit(0);
} else if (argv[0] === 'models') {
  out(['gemini-4-neon-low\tGemini Neon (Low)', 'gemini-4-neon-high\tGemini Neon (High)', 'gemini-helium-low\tGemini Helium (Low)', 'gemini-helium-medium\tGemini Helium (Medium)', 'gemini-pro-orchestrator\tOrchestrator (Carbon)'].join('\n') + '\n');
  process.exit(0);
} else if (argv[0] === '-p' && !argv[1]?.startsWith('-')) {
  // One-shot question (the model check).
  if (!readToken()?.email) {
    process.stderr.write('Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/o/oauth2/auth?fake\n');
    setInterval(() => {}, 1000);
  } else {
    const refused = readToken().refused;
    const ok = !refused && !/unknown/.test(flag('--model') || '');
    out(`${JSON.stringify(ok ? { conversation_id: crypto.randomUUID(), status: 'SUCCESS', response: 'OK\n', usage: { input_tokens: 11000, output_tokens: 3 } } : { status: 'ERROR', error: { message: refused || `invalid model selection: ${flag('--model')}` } })}\n`);
    process.exit(0);
  }
} else if (argv[0] === '-p=') {
  stream();
} else {
  process.stderr.write(`fake agy: unknown call ${argv.join(' ')}\n`);
  process.exit(2);
}

// ---------------------------------------------------------------- headless runs

function stream() {
  const conversation = flag('--conversation') || crypto.randomUUID();
  const model = flag('--model');
  const settings = JSON.parse(flag('--settings') || '{}');
  const deny = settings.permissions?.deny || [];
  const auto = flag('--mode') === 'auto';
  const schema = flag('--json-schema');
  const memoFile = path.join(home, 'fake-agy', `${conversation}.json`);
  const memo = (() => {
    try {
      return JSON.parse(fs.readFileSync(memoFile, 'utf8'));
    } catch {
      return { turns: 0, steps: 0 };
    }
  })();
  let step = memo.steps;
  const emit = (event) => out(`${JSON.stringify(event)}\n`);
  const update = (fields) => emit({ event: 'step_update', step_update: { conversation_id: conversation, ...fields } });
  let demo = {};
  let usage = { input_tokens: 12000, output_tokens: 60, thinking_tokens: 20, cache_read_tokens: 8000, total_tokens: 12060 };

  const commandDenied = (line) =>
    deny.some((rule) => {
      if (rule === 'command(*)') return true;
      const m = /^command\(regex:(.*)\)$/.exec(rule);
      if (!m) return false;
      const flags = /^\(\?([is]+)\)/.exec(m[1]);
      return new RegExp(`^(?:${m[1].replace(/^\(\?[is]+\)/, '')})$`, flags ? flags[1] : '').test(line);
    });
  const writeDenied = (file) => deny.some((rule) => rule === 'write_file(*)' || (rule.startsWith('write_file(') && path.resolve(rule.slice(11, -1)).toLowerCase() === path.resolve(file).toLowerCase()));

  let started = false;
  const queue = [];
  let busy = false;
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    queue.push(JSON.parse(line));
    pump();
  });
  rl.on('close', () => {
    const finish = () => (busy || queue.length ? setTimeout(finish, 20) : process.exit(0));
    finish();
  });

  async function pump() {
    if (busy || !queue.length) return;
    busy = true;
    const message = queue.shift();
    await turn(String(message.message?.content || ''));
    busy = false;
    pump();
  }

  function result(status, response, extra = {}) {
    memo.turns += 1;
    memo.steps = step;
    fs.mkdirSync(path.dirname(memoFile), { recursive: true });
    fs.writeFileSync(memoFile, JSON.stringify(memo));
    emit({ event: 'result', result: { conversation_id: conversation, status, response, duration_seconds: 0.2, num_turns: memo.turns, usage, ...extra } });
  }

  async function say(text) {
    const index = step++;
    for (const part of text.match(/[\s\S]{1,24}/g) || []) update({ step_index: index, state: 'ACTIVE', step_type: 'agent_response', text_delta: part });
    update({ step_index: index, state: 'DONE', step_type: 'agent_response', usage });
  }

  async function turn(text) {
    demo = scripted(text);
    if (demo.tokens) usage = { input_tokens: demo.tokens[0] + demo.tokens[2], output_tokens: demo.tokens[1], thinking_tokens: 0, cache_read_tokens: demo.tokens[2], total_tokens: demo.tokens[0] + demo.tokens[1] + demo.tokens[2] };
    if (!started) {
      started = true;
      if (!readToken()?.email) {
        process.stderr.write('Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/o/oauth2/auth?fake\n');
        setInterval(() => {}, 1000);
        await new Promise(() => {});
      }
      emit({ event: 'init', conversation_id: conversation, init: { model, cwd: process.cwd(), tools: ['view_file', 'write_to_file', 'run_command'], permission_mode: has('--dangerously-skip-permissions') ? 'always-proceed' : 'request-review' } });
    }
    update({ step_index: step++, state: 'DONE', step_type: 'user_input' });
    const me = profile ? readToken()?.email?.split('@')[0] : 'machine';
    fs.appendFileSync(path.join(home, 'fake-agy-messages.log'), `${JSON.stringify({ conversation, account: me, text })}\n`);
    await sleep(STEP);
    const cutOff = (when) => result('ERROR', '', { error: { message: `Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ${when || '1h54m39s'}.` } });
    const cutHere = (m) => m?.name === 'cut' && (!m.arg.includes('|') || m.arg.split('|')[1] === me);
    if (readToken()?.cut) return cutOff(readToken().cut);
    let plain = text.replace(/<workboard_instructions>[\s\S]*?<\/workboard_instructions>/, '').replace(/<<plan>>[\s\S]*?<<end>>/g, '');
    // A worker acts on its own task only, never on markers in the goal or another task's brief.
    if (!schema && plain.includes('# Your task')) {
      plain = plain.slice(plain.indexOf('# Your task'));
      const next = plain.indexOf('\n# ', 5);
      if (next > 0) plain = plain.slice(0, next);
    }
    const marks = demo.steps || [...plain.matchAll(/\[\[(\w+)(?::([^\]]*))?\]\]/g)].map((m) => ({ name: m[1], arg: m[2] || '' }));
    const mark = (name) => marks.find((m) => m.name === name);

    if (mark('auth')) {
      process.stderr.write('Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/o/oauth2/auth?fake\n');
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }
    if (mark('slow')) await sleep(Number(mark('slow').arg || 300));
    if (mark('quota')) return result('ERROR', '', { error: { message: 'RESOURCE_EXHAUSTED: You have exhausted your quota for Gemini models. It resets in 2h.' } });
    if (mark('fail')) return result('ERROR', '', { error: { message: 'Simulated failure' } });

    if (schema && cutHere(mark('cut'))) return cutOff(mark('cut').arg.split('|')[0]);
    if (schema) {
      const props = Object.keys(JSON.parse(schema).properties || {});
      const spent = mark('checkcut');
      if (props.includes('verdict') && spent && !mark('checkok') && cutHere({ name: 'cut', arg: spent.arg })) return cutOff(spent.arg.split('|')[0]);
      let structured;
      if (props.includes('fixes') && props.includes('tasks')) structured = { summary: 'Không thêm việc.', fixes: [], tasks: [] };
      else if (props.includes('fixes')) structured = { verdict: 'pass', summary: demo.verdict || 'Đạt (Google).', fixes: [] };
      else if (props.includes('fix')) structured = { verdict: 'pass', summary: demo.verdict || 'Đạt (Google).', fix: '' };
      else {
        const given = /<<plan>>([\s\S]*?)<<end>>/.exec(text)?.[1];
        structured = given
          ? JSON.parse(given)
          : demo.plan || { title: 'Kế hoạch Google', summary: 'Kế hoạch của agy giả lập.', tasks: [{ key: 'mot', title: 'Một việc', role: 'build', tier: 'light', brief: 'Ghi tệp. [[write:google-plan.txt|plan]]', files: ['google-plan.txt'], dependsOn: [] }] };
      }
      await say(JSON.stringify(structured));
      update({ step_index: step++, state: 'DONE', step_type: 'finish' });
      return result('SUCCESS', JSON.stringify(structured), { structured_output: structured });
    }

    const notes = [];
    if (plain.trim().startsWith('# Merge conflict')) {
      if (readToken()?.mergecut) {
        fs.writeFileSync(path.join(process.cwd(), [...plain.matchAll(/^- (.+)$/gm)][0][1].trim()), 'half merged\n');
        return cutOff(readToken().mergecut);
      }
      for (const [, name] of plain.matchAll(/^- (.+)$/gm)) {
        const file = path.join(process.cwd(), name.trim());
        if (!fs.existsSync(file)) continue;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^(<{7} |={7}\s*$|>{7} )/.test(line)).join('\n'));
        notes.push(`đã gộp ${name.trim()}`);
      }
    }
    for (const m of marks) {
      if (cutHere(m)) {
        await say('Đang làm dở: còn phần sau chưa ghi.');
        return cutOff(m.arg.split('|')[0]);
      }
      if (m.name === 'wait') await sleep(Number(m.arg || 200));
      else if (m.name === 'say') await say(m.arg);
      else if (m.name === 'read' || m.name === 'run') {
        const index = step++;
        const [tool, parameters, output] = m.name === 'read' ? ['view_file', { AbsolutePath: path.join(process.cwd(), m.arg) }, 'ok'] : ['run_command', { CommandLine: m.arg }, m.out || 'Command exited with code 0.'];
        update({ step_index: index, state: 'ACTIVE', step_type: 'tool', tool_name: tool, tool_info: { name: tool, parameters } });
        await sleep(STEP);
        update({ step_index: index, state: 'DONE', step_type: 'tool', tool_name: tool, tool_info: { name: tool, parameters, output }, usage });
      } else if (m.name === 'write') {
        const at = m.arg.indexOf('|');
        const [rel, content] = at < 0 ? [m.arg, ''] : [m.arg.slice(0, at), m.arg.slice(at + 1)];
        const file = path.join(process.cwd(), rel);
        const index = step++;
        update({ step_index: index, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: file, CodeContent: content } } });
        await sleep(STEP);
        if (writeDenied(file)) {
          update({ step_index: index, state: 'ERROR', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: file }, error: { type: 'TOOL_ERROR', message: 'Permission denied: Matches user-configured deny rule.' } }, usage });
          notes.push(`không ghi được ${rel}`);
        } else {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, content);
          update({ step_index: index, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: file }, output: `Created file ${file}` }, usage });
        }
      } else if (m.name === 'bash') {
        const line = m.arg;
        const index = step++;
        update({ step_index: index, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: line } } });
        await sleep(STEP);
        if (commandDenied(line)) {
          update({ step_index: index, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: line }, error: { type: 'TOOL_ERROR', message: `Permission denied: ${line}. Matches user-configured deny rule.` } }, usage });
          notes.push(`lệnh bị chặn: ${line}`);
        } else if (auto && /needs-approval/.test(line)) {
          process.stderr.write('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied\n');
          return result('SUCCESS', '');
        } else {
          update({ step_index: index, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: line }, output: 'Command exited with code 0.' }, usage });
        }
      }
    }
    const closing = mark('ask') ? `STATUS: NEEDS_INPUT - ${mark('ask').arg}` : mark('blocked') ? `STATUS: BLOCKED - ${mark('blocked').arg}` : 'STATUS: DONE';
    const heard = memo.turns ? ` Đã nhận: ${clip(plain.trim(), 80)}.` : '';
    const reply = demo.report && !memo.turns ? `${demo.report}\n\n${closing}` : `Đã làm xong trên Google (lượt ${memo.turns + 1})${notes.length ? `; ${notes.join('; ')}` : ''}.${heard}\n${closing}`;
    await say(reply);
    return result('SUCCESS', reply);
  }
}
