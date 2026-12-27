// What the stand-in agents do on the demo board (npm run demo). The three fake CLIs in tests/ ask here
// for the part of the script a prompt is about. It is on only while FAKE_SCRIPT names the file that
// demo/start.mjs writes; the tests never set it.
import fs from 'node:fs';

const script = (() => {
  try {
    return process.env.FAKE_SCRIPT ? JSON.parse(fs.readFileSync(process.env.FAKE_SCRIPT, 'utf8')) : null;
  } catch {
    return null;
  }
})();

const WHERE = [
  [/^GOAL \(from the user\)\n(.+)$/m, 'goals', (entry) => ({ plan: entry.plan, wait: entry.wait, fail: entry.fail })],
  [/^# Goal \(from the user\)\n(.+)$/m, 'goals', (entry) => ({ verdict: entry.final, ask: entry.ask })],
  [/^# The task you gave\n(.+)$/m, 'tasks', (entry) => ({ verdict: entry.check })],
  [/^# Your task: (.+)$/m, 'tasks', (entry) => ({ steps: entry.steps, report: entry.report })],
];

/**
 * @returns {{ plan?, wait?, fail?, verdict?, ask?, steps?, report?, tokens? }} empty when the script has nothing for this prompt.
 *   plan     what the leader's planning run returns, after `wait` ms, or nothing with `fail`
 *   verdict  what the leader says when it accepts the work
 *   ask      the command it wants to run before that
 *   steps    what a worker does, in order: { name, arg, out? } with the same names as the [[markers]]
 *   report   what the worker writes at the end, before its STATUS line
 *   tokens   [input, output, cached] of one step
 */
export function scripted(text) {
  if (!script) return {};
  for (const [pattern, kind, pick] of WHERE) {
    const entry = script[kind]?.[pattern.exec(text)?.[1]?.trim()];
    if (entry) return { ...pick(entry), tokens: entry.tokens || script.tokens };
  }
  return { tokens: script.tokens };
}
