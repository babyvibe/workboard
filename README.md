<h1 align="center">Workboard</h1>

<p align="center">
  A control board on your own machine for a whole team of coding agents:<br />
  <b>Claude Code</b>, <b>Google Gemini</b>, <b>ChatGPT Codex</b> and <b>DeepSeek</b> on one project.
</p>

<p align="center">
  <b>English</b> · <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <a href="#install-and-run">Install</a> ·
  <a href="#connect-the-providers">Connect</a> ·
  <a href="#the-first-request">First request</a> ·
  <a href="#whats-included">Features</a> ·
  <a href="docs/huong-dan.md">Detailed guide (VI)</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/tong-quan-sang.png" />
  <img src="docs/images/tong-quan-toi.png" alt="Overview: projects on the left, the four providers on the right, ribbons scaled to the work between them" />
</picture>

You write down what you want. One model, the **leader**, reads the project, splits the work into tasks, hands each task to a
model that fits how hard it is, checks the result, and puts the changes into your project folder. You watch and step in on a workflow. It runs on
the subscriptions you already have instead of API keys.

- **English & Vietnamese UI.** Defaults to English; switch between English and Vietnamese anytime from the top bar or **Settings > App**.
- **One board, four providers.** When one gets close to its limit, new work moves to the next one. Multi-account support for Claude, Google, and ChatGPT.
- **Many agents at once without overwriting each other.** Every task has its own git branch and declares which files it owns beforehand. Dependency-blocking tasks are prioritized automatically.
- **A workflow at all three levels.** Project, line of work, mission: connected boxes from top to bottom, readable even with hundreds of tasks, plus a list view.
- **Step in at any time.** Message a running agent, approve commands, switch models, add tasks, rewire dependencies, let an agent resolve merge conflicts, or redo a part or everything.
- **Never pushes by itself.** Changes arrive in your project uncommitted. Agents are refused `git push` and opening pull requests.
- **Runs on your machine.** Plain Node.js, zero dependencies, no build step, no relay server. Tested in CI on Windows, macOS, and Linux.

| Workflow of one mission | A whole project in one picture |
|---|---|
| ![Workflow of a mission](docs/images/workflow-nhiem-vu.png) | ![Workflow of a project](docs/images/workflow-du-an.png) |
| **What an agent is doing, step by step** | **Changes, with a comment on any line** |
| ![Steps of a task](docs/images/dien-bien.png) | ![Changes of a mission](docs/images/thay-doi.png) |
| **Do it again, from where you choose** | **Who does what** |
| ![The dialog for doing a mission again](docs/images/lam-lai.png) | ![How work is given out: the order of the providers and their thresholds](docs/images/dieu-phoi.png) |

Projects, accounts, and numbers in the screenshots are the sample data from `npm run demo`.

## Try it without any account

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm run demo
```

Open http://127.0.0.1:7792. The demo uses sample projects and stand-in agents: no real AI is called, no tokens are spent, and none of your data is read.

## Requirements

- [Node.js](https://nodejs.org) 22 or newer. On Windows, avoid 24.0 to 24.15: a [Node bug](https://github.com/nodejs/node/issues/63620) there can terminate a process unexpectedly.
- [Git](https://git-scm.com) 2.26 or newer.
- At least one of the four providers below.

CI runs on Windows, macOS, and Linux with Node 22. If you hit a platform-specific issue, please open an issue.

## Install and run

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm start
```

The board opens at http://127.0.0.1:7790. There is no `npm install`, because Workboard has zero runtime dependencies.

| Command | What it does |
|---|---|
| `node launch.mjs` | Starts the server in the background if needed and opens the board in its own window |
| `node launch.mjs --status` / `--stop` | Checks whether the server is running / stops it |
| `node scripts/shortcuts.mjs` | Creates Desktop and Start menu shortcuts (Windows) |

## Connect the providers

**One** provider is enough. Open **Settings > Connections** to see what is connected or missing.

| | Needs | Install and sign in |
|---|---|---|
| **Claude** | A Claude plan with Claude Code | `npm install -g @anthropic-ai/claude-code`, then `claude auth login` ([docs](https://code.claude.com/docs/en/setup)) |
| **Google** | Google AI Pro or Ultra | Windows: `winget install Google.AntigravityCLI`<br>macOS, Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`<br>Then click **Sign in** on the board |
| **ChatGPT** | A ChatGPT plan with Codex | `npm install -g @openai/codex`, then `codex login` |
| **DeepSeek** | An API key, billed per token | Needs Claude Code as above. Create a key at [platform.deepseek.com](https://platform.deepseek.com/api_keys) and paste it under **Settings > Connections** |

CLIs you are already signed in to work immediately; if you install one while the board is open, click **Reload** on its card.
Claude, Google, and ChatGPT all support multiple accounts.

## The first request

1. Click **Add project** and choose a source folder.
2. Describe what you want in the composer, as concretely as you can.
3. Click **Assign**. The leader reads the project, splits the work, and starts the team. For a small change, choose **Single task**.
4. Click any node in the workflow to watch its agent step by step. The bell in the top bar highlights anything waiting on you.
5. Finished changes land in your project folder **uncommitted**. Review and commit yourself, or click **Commit** on the mission.

Not quite right? Write a follow-up in the box at the bottom of the mission and the agent that wrote that part continues in its session. Wrong direction? Click **Redo** and choose unfinished tasks only, the same plan from scratch, or a brand-new plan.

## What's included

- **Operating presets.** Pick **Economy**, **Balanced**, or **Thorough** in one click from Settings or the composer.
- **Smarter quality checks.** Baseline-aware project checks separate pre-existing failures from new regressions, optional fast per-task quick checks catch bugs early, repeated identical error loops stop automatically, and clipped logs preserve the first root-cause error.
- **Risk-based review.** Keep routine edits lightweight while requiring strict per-task leader review on sensitive paths (payments, auth, security).
- **Reliability & merge recovery.** Stalled agents are flagged automatically after a configurable idle threshold; final merge conflicts offer a one-click **Ask agent to resolve conflicts** action.
- **Token & cost visibility.** Per-mission token caps, a lean Codex profile (stripping unused MCP/plugins), and an approved-task ledger on the Overview (approved tasks, first-pass rate, tokens/task, cost/task).
- **Project memory & pinned contracts.** Share conventions across all lines of work with Git SHA staleness badges, and pin API/interface contracts in the plan so frontend and backend tasks stay in sync.

## Performance: Desktop App vs Workboard

Every turn an agent takes re-sends its system prompt, tool definitions, and conversation history. Workboard reduces both **token usage** and **wall-clock time** as tasks grow by combining:
- **Lean worker profile:** 6 core tools (no MCP servers, skills, or plugins unless a task needs them) cuts fixed per-step overhead from **~25K → ~9K tokens** on Claude (and **~16K → ~5K** on DeepSeek; leader read-only is **~6K / ~4K**).
- **Short isolated contexts + shared prompt cache:** Instead of one long session whose re-sent context grows quadratically ($O(N^2)$), each parallel worker runs in a short focused context and reuses the shared `WORKER_SYSTEM` prefix cache.
- **Parallel git worktrees:** Independent tasks execute concurrently across isolated branches and merge back automatically.

### Estimated performance by workload size

Measured with `npm run benchmark` (running Workboard's real dispatcher, git worktree setup, parallel scheduling, and merging, combined with calibrated Claude Code per-step token profiles at 25K full desktop vs 9K lean worker / 6K leader and ~4s/turn):

| Workload | Mode | Total Tokens | Full-Price Tokens | Est. Wall Time | Orchestration Overhead | vs Desktop App (Tokens / Time) |
|---|---|---:|---:|---:|---:|---|
| **Small** (1 task, 4 turns) | Desktop App (1 session, full) | 128K | 39K | 16s | 0s | baseline |
| | Workboard — Single task (1 agent, lean) | 64K | 23K | 20s | 3.8s | **-50% tokens** / +24% time |
| | Workboard — Team (leader + 1 agent) | 87K | 37K | 28s | 4.4s | -32% tokens / +77% time |
| **Medium** (3 parallel tasks, 15 turns) | Desktop App (1 session, full) | 726K | 82K | 60s | 0s | baseline |
| | Workboard — Single task (1 agent, lean) | 486K | 66K | 64s | 4.0s | -33% tokens / +7% time |
| | Workboard — Team (3 parallel agents) | **310K** | 85K | **43s** | 7.4s | **-57% tokens / -28% time** |
| **Large** (6 parallel tasks, 36 turns) | Desktop App (1 session, full) | 2,876K | 164K | 144s | 0s | baseline |
| | Workboard — Single task (1 agent, lean) | 2,300K | 148K | 149s | 5.0s | -20% tokens / +3% time |
| | Workboard — Team (4 parallel agents) | **736K** | 163K | **72s** | 7.8s | **-74% tokens / -50% time** |

> On a real sample repository run with Claude Code (adding two functions, tests, and updating docs), a single standard Claude session used **445K total tokens (60K full-price) in 35s**, whereas Workboard **Single task** used **120K total (7K full-price) in 29s**, and Workboard **Team (3 tasks)** used **234K total (19K full-price) in 65s**.

### Pros & cons: when to use which

| Approach | Strengths | Trade-offs | Best for |
|---|---|---|---|
| **Desktop App (direct)** | Zero startup/worktree overhead; immediate back-and-forth; full access to browser, MCPs, and skills in one chat. | Re-sends ~25K tool overhead + entire growing history every turn; strictly sequential; single provider/quota at a time. | Quick 1-file tweaks, exploratory Q&A, interactive UI/browser debugging. |
| **Workboard — Single task** | Cuts total tokens by **~20–50%** via the lean profile; isolated git branch with easy rollback. | Adds ~3–5s git worktree setup/merge overhead; still sequential. | Small, well-defined changes where you want lower token cost and clean git isolation. |
| **Workboard — Team (multi-agent)** | Cuts total tokens by **~55–75%** and wall-clock time by **~30–50%** on medium/large work; built-in leader review, scope guards, and multi-provider failover across Claude, Google, ChatGPT, and DeepSeek. | Leader planning + final review adds ~12–20s fixed overhead, so it is slower than direct chat on tiny 1-file edits. | Multi-file features, refactors, parallel frontend/backend/test work, and large backlogs. |

## From inside Claude Code

Under **Settings > App**, click **Install into Claude Code** and reopen your Claude session. Then simply say:

> Give this to the team: add an Excel export to the report page, then open the app and check it.

Claude delegates the request, waits for completion, tests the result with its own browser and skills, and sends back any remaining issues.
For a `/workboard` slash command, copy [`skill/workboard`](skill/workboard) into `~/.claude/skills/` and set the folder path at the top of `SKILL.md`.

## Safety and privacy

- The server binds to `127.0.0.1` only and rejects cross-origin requests from other web pages.
- Workboard has no telemetry and no relay server. Your code goes only to the providers you enable, through their official CLIs.
- **OS keychain storage.** Your DeepSeek API key is stored via the OS keychain (Windows DPAPI, macOS Keychain, Linux `secret-tool`) rather than plain text.
- **Environment isolation.** Sensitive environment variables (cloud, VCS, database, and API secrets) are filtered out of agent subprocesses, and `.env` sharing per project can be set to **copy `.env`**, **use `.env.example`**, or **none**.
- **Scope & git guards.** Lines of work can restrict editable paths (blocking merges outside scope until you explicitly approve), and `git push`, pull requests, repo creation, and releases are blocked for all agents.
- Each provider's own subscription terms apply. Do not use accounts that belong to somebody else.

## Configuration via `.env`

Copy `.env.example` to `.env`:

| Variable | Default |
|---|---|
| `WORKBOARD_PORT` | `7790` |
| `WORKBOARD_HOME` | `~/.workboard` |
| `WORKBOARD_BROWSER` | Chrome or Edge app window (Windows), default browser elsewhere |
| `WORKBOARD_CLAUDE_BIN`, `WORKBOARD_AGY_BIN`, `WORKBOARD_CODEX_BIN` | Auto-detected |

A second instance on the same machine needs both its own port and its own `WORKBOARD_HOME` folder.

## Development

```bash
npm test
npm run demo -- --all
```

Tests run against stand-ins for Claude Code, Antigravity CLI, and Codex: no real tokens are spent, and each test file uses an isolated temporary data folder. The second command launches a demo board showcasing every UI state.

## License

[MIT](LICENSE). For third-party logos and design tokens used here, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Claude, Gemini, ChatGPT, DeepSeek and their logos are trademarks of their respective owners. This project is independent and is not affiliated with or endorsed by them.
