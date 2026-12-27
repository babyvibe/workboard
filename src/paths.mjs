// Where Workboard keeps its files. Everything mutable lives under the user's
// profile (WORKBOARD_HOME overrides it, which the tests use), never in the app folder.
import './env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Loading this app is enough to touch these files (settings saved by an earlier version are brought
// up to date), so a test or a demo that has not set its own folder yet stops here instead of working
// on the user's data.
if ((process.env.NODE_TEST_CONTEXT || process.env.WORKBOARD_DEMO) && !process.env.WORKBOARD_HOME) throw new Error('Tests and the demo have to set WORKBOARD_HOME to a folder of their own before they load src/.');

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.WORKBOARD_HOME || path.join(os.homedir(), '.workboard');

export const paths = {
  state: path.join(HOME, 'state.json'),
  settings: path.join(HOME, 'settings.json'),
  secrets: path.join(HOME, 'secrets.json'),
  providerState: path.join(HOME, 'providers', 'state.json'),
  providers: path.join(HOME, 'providers'),
  runs: path.join(HOME, 'runs'),
  worktrees: path.join(HOME, 'worktrees'),
  // Files the user attached to a request: screenshots, logs, documents.
  attachments: path.join(HOME, 'attachments'),
  // Workboard's own git repositories for project folders that are not git repositories.
  shadow: path.join(HOME, 'shadow'),
  public: path.join(APP_ROOT, 'public'),
  claudeConfig: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  // The file with Claude Code's projects and MCP servers: beside its config folder, or inside it when that folder was set by hand.
  claudeUser: path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'),
};

for (const dir of [HOME, paths.providers, paths.runs, paths.worktrees, paths.attachments]) {
  fs.mkdirSync(dir, { recursive: true });
}
