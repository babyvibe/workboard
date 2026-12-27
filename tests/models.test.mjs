// A newer Claude model takes over from the one before it: in the seats, on the list and in saved
// requests. Once, and on Claude itself only; what ran earlier keeps the name of its model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { assignLabel, assignOptions, modelLabel, seatLabel } from '../public/js/format.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-models-'));
const file = path.join(home, 'settings.json');
const savedHome = process.env.WORKBOARD_HOME;
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));

before(() => {
  process.env.WORKBOARD_HOME = home;
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 5,
      routing: { mode: 'google' },
      team: {
        leader: { claude: 'claude-opus-5-5', claudeEffort: 'max', google: 'claude-opus-5-5', googleEffort: 'high' },
        tiers: {
          heavy: { claude: 'claude-opus-5-5', claudeEffort: 'medium', google: 'gemini-4-neon' },
          medium: { claude: 'claude-sonnet-5-5', claudeEffort: '', google: 'claude-sonnet-5-5' },
          light: { claude: 'claude-opus-4-8', claudeEffort: 'low' },
        },
      },
      models: {
        claude: [
          { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', vision: false },
          { id: 'claude-opus-4-8', label: 'Opus của tôi' },
          { id: 'claude-opus-5-5', label: 'Opus 5.5' },
          { id: 'claude-opus-5-6', label: 'Opus 5.6 tự thêm' },
        ],
        google: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (qua Google)' }],
      },
      templates: [
        { id: 'tp_aaaa', name: 'Một', text: 'Việc một', mode: 'plan', leader: 'claude:claude-opus-5-5@high' },
        { id: 'tp_bbbb', name: 'Hai', text: 'Việc hai', mode: 'plan', leader: 'google:claude-opus-5-5@high' },
        { id: 'tp_cccc', name: 'Ba', text: 'Việc ba', mode: 'single', leader: '' },
      ],
      run: { toolset: 'lean' },
    }),
  );
});
after(() => {
  if (savedHome === undefined) delete process.env.WORKBOARD_HOME;
  else process.env.WORKBOARD_HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});

test('Opus 5.6 and Sonnet 5.6 take the places of 5.5, with everything else as the user left it', async () => {
  const { getSettings } = await import('../src/settings.mjs');
  const s = getSettings();
  assert.equal(s.version, 7);
  const { leader, tiers } = s.team;
  assert.deepEqual([leader.claude, leader.claudeEffort], ['claude-opus-5-6', 'max'], 'the effort stays what it was');
  assert.deepEqual([tiers.heavy.claude, tiers.heavy.claudeEffort], ['claude-opus-5-6', 'medium']);
  assert.deepEqual([tiers.medium.claude, tiers.medium.claudeEffort], ['claude-sonnet-5-6', '']);
  assert.deepEqual([tiers.light.claude, tiers.light.claudeEffort], ['claude-opus-4-8', 'low'], 'an older model the user chose is not moved');
  assert.deepEqual([leader.google, tiers.heavy.google, tiers.medium.google], ['claude-opus-5-5', 'gemini-4-neon', 'claude-sonnet-5-5'], 'Google runs what agy offers');
  assert.deepEqual(
    s.models.claude,
    [
      { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', vision: false },
      { id: 'claude-opus-4-8', label: 'Opus của tôi' },
      { id: 'claude-opus-5-6', label: 'Opus 5.6' },
    ],
    'each in its place on the list, and none twice',
  );
  assert.deepEqual(s.models.google, [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (qua Google)' }]);
  assert.deepEqual(s.templates.map((t) => t.leader), ['claude:claude-opus-5-6@high', 'google:claude-opus-5-5@high', ''], 'a saved request names its leader');
  assert.deepEqual([s.routing.mode, s.run.toolset], ['google', 'lean']);
  assert.deepEqual(onDisk(), s, 'and it is on disk');
});

test('a 5.5 the user puts back stays', async () => {
  const { updateSettings } = await import('../src/settings.mjs');
  updateSettings({
    team: { leader: { claude: 'claude-opus-5-5' } },
    models: { claude: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-opus-5-6', label: 'Opus 5.6' }] },
  });
  const again = (await import('../src/settings.mjs?started-again')).getSettings();
  assert.equal(again.version, 7);
  assert.equal(again.team.leader.claude, 'claude-opus-5-5');
  assert.deepEqual(again.models.claude.map((m) => m.id), ['claude-opus-5-5', 'claude-opus-5-6']);
});

test('a model that left the list is still called by its name', async () => {
  const { getSettings, modelName, updateSettings } = await import('../src/settings.mjs');
  updateSettings({ models: { claude: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'claude-opus-4-8', label: 'Opus của tôi' }] } });
  const settings = getSettings();
  const names = [
    ['claude', 'claude-opus-5-6', 'Opus 5.6'],
    ['claude', 'claude-opus-4-8', 'Opus của tôi'],
    ['claude', 'claude-opus-5-5', 'Opus 5.5'],
    ['claude', 'claude-sonnet-5-5-20260914', 'Sonnet 5.5'],
    ['claude', 'claude-haiku-5', 'Haiku 5'],
    ['claude', 'claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022'],
    ['claude', 'opus', 'opus'],
    ['google', 'claude-opus-5-5', 'Claude Opus 5.5 (qua Google)'],
    ['google', 'gemini-0-old', 'gemini-0-old'],
    ['deepseek', 'deepseek-old', 'deepseek-old'],
    ['claude', undefined, ''],
  ];
  for (const [provider, id, name] of names) {
    assert.equal(modelName(provider, id), name, `the server on ${id}`);
    assert.equal(modelLabel(settings, provider, id), name, `the page on ${id}`);
  }
  assert.equal(seatLabel(settings, { claude: 'claude-sonnet-5-5', claudeEffort: 'medium' }), 'Sonnet 5.5 · Medium');
  assert.equal(assignLabel(settings, 'claude:claude-sonnet-5-5@medium'), 'Claude Sonnet 5.5 · Medium');
  // the picker keeps a pinned model selectable, under the same name
  const options = assignOptions(settings, { current: 'claude:claude-sonnet-5-5@medium' });
  assert.deepEqual(options.at(-1), { value: 'claude:claude-sonnet-5-5', label: 'Claude Sonnet 5.5' });
});
