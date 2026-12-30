// Reading Claude's limit windows on request.
//
// Claude Code reports how full the five-hour and the weekly window are with every
// reply, and Workboard keeps the latest report (providers.recordRateLimit). Those
// numbers only move when a Claude run goes through Workboard, while the windows fill
// with everything the account does elsewhere. So the board can ask for a fresh
// reading: one very short question to the model for light work, whose answer does
// not matter.
import { RunProcess } from './engine.mjs';
import * as claude from './claudeAccounts.mjs';
import { paths } from './paths.mjs';
import * as providers from './providers.mjs';
import { getSettings } from './settings.mjs';
import { HttpError, fail } from './util.mjs';

let measuring = null;

export function measureClaude() {
  if (measuring) return measuring;
  const ready = providers.availability('claude');
  // A window that is full says so by itself; asking again would only fail.
  if (!ready.ok) fail(409, `Claude chưa dùng được: ${ready.reason}`);
  const seat = getSettings().team.tiers.light;
  const account = claude.runAs();
  measuring = new Promise((resolve, reject) => {
    let got = false;
    const proc = new RunProcess({
      provider: 'claude',
      model: seat.claude,
      effort: seat.claudeEffort || undefined,
      cwd: paths.providers,
      prompt: 'Reply with the single word: ok',
      // No tools and the lean profile: the smallest request Claude Code can make.
      tools: '',
      toolset: 'lean',
      decide: () => 'deny',
      maxTokens: 200_000,
      account: account.id,
      env: claude.envFor(account),
    });
    proc.on('ratelimit', (info) => {
      got = true;
      providers.recordRateLimit(info, account.id);
    });
    proc.on('exit', (out) => {
      if (out.status === 'done') providers.recordSuccess('claude', { account: account.id });
      if (got) resolve(providers.publicProviders());
      else if (out.status === 'done') reject(new HttpError(502, 'Claude trả lời nhưng không kèm số liệu hạn mức. Bản Claude Code này có thể chưa báo các cửa sổ hạn mức.'));
      else reject(new HttpError(502, `Không đo được: ${out.error || 'Claude không trả lời'}`));
    });
    proc.start();
  }).finally(() => {
    measuring = null;
  });
  return measuring;
}
