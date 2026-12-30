<h1 align="center">Workboard</h1>

<p align="center">
  <b>Local control board for a team of coding agents</b><br />
  Claude Code · Google Gemini · ChatGPT Codex · DeepSeek — working together on one repo.
</p>

<p align="center">
  <b>English</b> · <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img alt="Node 22+" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" />
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-blue" />
  <img alt="UI EN/VI" src="https://img.shields.io/badge/UI-English%20%7C%20Ti%E1%BA%BFng%20Vi%E1%BB%87t-6f42c1" />
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-green" />
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-to-use">How to use (UI / MCP / Skill)</a> ·
  <a href="#practical-value-for-developers">Why it helps</a> ·
  <a href="#desktop-app-vs-workboard">Benchmarks</a> ·
  <a href="#providers">Providers</a> ·
  <a href="#architecture">Architecture</a>
</p>

<p align="center">
  <img src="docs/images/workboard-intro.webp" alt="Workboard 42s animated intro" />
  <br />
  <sub><a href="https://github.com/babyvibe/workboard/raw/main/docs/workboard-intro.mp4">▶ Download / play 1080p MP4 with audio (6.5 MB)</a></sub>
</p>

---

> [!NOTE]
> Workboard is a **local-first** orchestrator that drives official coding CLIs installed on your machine — **Claude Code**, **Antigravity CLI (`agy`)**, and **Codex CLI (`codex`)** — alongside **DeepSeek's API**. The server listens on `127.0.0.1` only, sends no telemetry, stores DeepSeek keys in the OS keychain, isolates tasks in git worktrees, blocks `git push`/PR creation for agents, and lands changes uncommitted for your review (see [Key Features & Safety](#key-features--safety)).

> [!WARNING]
> **Account, Quota & Local Execution Risks:** Workboard is an independent, unofficial tool and is not affiliated with, endorsed by, or supported by Anthropic, Google, OpenAI, or DeepSeek, whose CLIs and terms can change at any time. Running automated parallel agents or switching across multiple subscription accounts may exhaust quotas quickly, incur API charges (DeepSeek), or trigger rate limits, verification, temporary restrictions, or account suspension under a provider's Terms of Service. In addition, agents edit local files and can run shell commands outside a full OS container/sandbox — always review diffs before committing, keep git backups, avoid "Auto-allow" on untrusted repositories, and configure token caps. Workboard and its contributors are not responsible for account restrictions, billing/quota overruns, unintended code changes, or data loss. Use only accounts you own or are authorized to use. **Use at your own risk.**

## Why Workboard

- **4 providers, 1 board** — Auto-failover across **Claude, Google, ChatGPT, and DeepSeek** using your existing subscriptions (multi-account supported).
- **Parallel & conflict-free** — Each task runs on its own git worktree with declared file ownership and automatic dependency scheduling.
- **Lower token cost** — Lean 6-tool worker profile (~9K vs ~25K tokens/step on Claude) + shared prompt cache.
- **Full control** — Live top-down workflow, steer running agents mid-turn, approve commands, resolve merge conflicts, or redo from any point.
- **Safe by default** — Changes land **uncommitted**; `git push`, PR creation, and releases are blocked for all agents.
- **Zero dependencies** — Pure Node.js 22+ ESM, no build step, `127.0.0.1` only, CI tested on Windows/macOS/Linux. **English default UI** (toggle EN/VI anytime).

## How it works

```mermaid
flowchart LR
  User["You / Claude Code (MCP)"] --> Leader["Leader Agent<br/>(Plan & Review)"]
  Leader --> W1["Worker 1<br/>git worktree"]
  Leader --> W2["Worker 2<br/>git worktree"]
  Leader --> W3["Worker N<br/>git worktree"]
  W1 & W2 & W3 --> Merge["Auto-merge +<br/>Project Checks"]
  Merge --> Repo["Your Repo<br/>(uncommitted)"]
```

1. **Describe the goal** → Leader reads the repo, pins shared API contracts, and splits independent tasks.
2. **Parallel execution** → Workers run concurrently in isolated branches, routed across providers by difficulty and quota.
3. **Verify & deliver** → Baseline-aware checks & leader review run before changes land cleanly in your folder for you to commit.

## Quick start

**Try the demo first** (no account, no tokens, opens `http://127.0.0.1:7792`):

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm run demo
```

**Run for real** (Node 22+ & Git 2.26+, opens `http://127.0.0.1:7790`, no `npm install` needed):

```bash
npm start
```

| Command | Purpose |
|---|---|
| `node launch.mjs` | Start in background & open app window (`--status`, `--stop`) |
| `node scripts/shortcuts.mjs` | Create Desktop / Start Menu shortcuts (Windows) |
| `npm run demo -- --all` | Demo board showing every UI state |

> **Windows note:** Avoid Node.js `24.0–24.15` due to an upstream [Node crash bug](https://github.com/nodejs/node/issues/63620).

## Providers

Connect **at least one** under **Settings > Connections** (already-signed-in CLIs are auto-detected):

| Provider | Requirement | Setup |
|---|---|---|
| **Claude** | Claude subscription | `npm i -g @anthropic-ai/claude-code` → `claude auth login` |
| **Google** | Google AI Pro / Ultra | Win: `winget install Google.AntigravityCLI` · Mac/Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash` → **Sign in** on board |
| **ChatGPT** | ChatGPT subscription | `npm i -g @openai/codex` → `codex login` |
| **DeepSeek** | API key (pay-per-token) | Needs Claude Code → paste key from [platform.deepseek.com](https://platform.deepseek.com/api_keys) (stored in OS keychain) |

## How to use

> **💡 Recommended for lowest token cost:** Plan the full architecture, files, and edge cases first in **Claude**, **ChatGPT (GPT)**, or **Google Antigravity**, then hand the finished plan to Workboard via the `/workboard` skill or MCP. Skipping back-and-forth discovery lets Workboard dispatch lean parallel workers immediately with minimal tokens.

### 1. On the Workboard UI
1. Click **Add project** and pick your repository folder.
2. Describe the goal in the composer and pick a preset (**Economy / Balanced / Thorough**).
3. Click **Assign** (leader splits into parallel tasks) or **Single task** (1 lean agent for small edits).
4. Watch live steps on the workflow, answer any bell notifications, then review and **Commit**.

### 2. Inside Claude Code (MCP)
Let your Claude Desktop / CLI session delegate coding to the team while keeping its browser, skills, and MCP tools for testing:

1. Open **Settings > App** → click **Install into Claude Code**.
2. Reopen your Claude session.
3. Ask naturally:
   > *"Give this to the team: add an Excel export to the report page, then open the app and verify it."*
4. **Loop:** Claude calls `delegate` → `wait` (wakes only when done or needing input) → tests the result with its own tools → sends follow-up fixes if needed.

### 3. `/workboard` Skill (quick shortcut)
1. Copy [`skill/workboard`](skill/workboard) into `~/.claude/skills/workboard`.
2. Set your local Workboard path at the top of `SKILL.md`.
3. Run `/workboard` to open the board beside chat, or `/workboard <what to build>` to open and assign immediately.

## Desktop App vs Workboard

> **Large workload (6 tasks · Workboard Team vs Desktop App):** **`−74%` tokens** · **`−50%` elapsed time** (`2× faster`)

| Workload | Setup | Tokens | | Elapsed time | |
|---|---|---|---:|---|---:|
| **Small**<br><sub>1 task · 4 turns</sub> | Desktop App | `██████████` | `128K` | `██████░░░░` **✓** | **`16 s`** |
| | **Workboard Single** | `█████░░░░░` **✓** | **`64K`** | `███████░░░` | `20 s` |
| | Workboard Team | `███████░░░` | `87K` | `██████████` | `28 s` |
| **Medium**<br><sub>3 tasks · 15 turns</sub> | Desktop App | `██████████` | `726K` | `█████████░` | `60 s` |
| | Workboard Single | `███████░░░` | `486K` | `██████████` | `64 s` |
| | **Workboard Team** | `████░░░░░░` **✓** | **`310K`** | `███████░░░` **✓** | **`43 s`** |
| **Large**<br><sub>6 tasks · 36 turns</sub> | Desktop App | `██████████` | `2,876K` | `██████████` | `144 s` |
| | Workboard Single | `████████░░` | `2,300K` | `██████████` | `149 s` |
| | **Workboard Team** | `███░░░░░░░` **✓** | **`736K`** | `█████░░░░░` **✓** | **`72 s`** |

<sub>**✓** Best in each workload · Shorter is better (bars scaled within each workload) · Reproducible via `npm run benchmark`</sub>

> **Why?** In one long Desktop session, re-sent history grows quadratically ($O(N^2)$) on top of ~25K tool overhead per turn. Workboard Team keeps each worker's context short (~9K lean profile), shares the `WORKER_SYSTEM` prompt cache, and runs in parallel git worktrees.

<details>
<summary>Full benchmark table &amp; real Claude Code sample run</summary>

| Workload | Mode | Total Tokens | Full-Price | Est. Time | Orchestration | vs Desktop |
|---|---|---:|---:|---:|---:|---|
| Small (1 task, 4 turns) | Desktop App (1 session, full) | 128K | 39K | 16s | 0s | baseline |
| Small (1 task, 4 turns) | Workboard — Single (1 agent, lean) | 64K | 23K | 20s | 3.8s | -50% tokens / +24% time |
| Small (1 task, 4 turns) | Workboard — Team (leader + 1 agent) | 87K | 37K | 28s | 4.4s | -32% tokens / +77% time |
| Medium (3 tasks, 15 turns) | Desktop App (1 session, full) | 726K | 82K | 60s | 0s | baseline |
| Medium (3 tasks, 15 turns) | Workboard — Single (1 agent, lean) | 486K | 66K | 64s | 4.0s | -33% tokens / +7% time |
| Medium (3 tasks, 15 turns) | Workboard — Team (3 parallel agents) | 310K | 85K | 43s | 7.4s | -57% tokens / -28% time |
| Large (6 tasks, 36 turns) | Desktop App (1 session, full) | 2,876K | 164K | 144s | 0s | baseline |
| Large (6 tasks, 36 turns) | Workboard — Single (1 agent, lean) | 2,300K | 148K | 149s | 5.0s | -20% tokens / +3% time |
| Large (6 tasks, 36 turns) | Workboard — Team (4 parallel agents) | 736K | 163K | 72s | 7.8s | -74% tokens / -50% time |

Real-world Claude Code run (2 functions + tests + docs): Desktop App **445K total (60K full-price) in 35s** vs Workboard Single **120K (7K full-price) in 29s** vs Workboard Team 3 tasks **234K (19K full-price) in 65s**.

</details>

## Screenshots

| Overview & Quotas | Mission Workflow |
|---|---|
| ![Overview](docs/images/en/overview.png) | ![Mission workflow](docs/images/en/workflow-mission.png) |
| **Project Workflow** | **Agent Report & Review** |
| ![Project workflow](docs/images/en/workflow-project.png) | ![Agent report](docs/images/en/agent-steps.png) |
| **Redo Controls** | **Routing & Overflow Thresholds** |
| ![Redo dialog](docs/images/en/redo-dialog.png) | ![Routing settings](docs/images/en/routing.png) |

## Practical Value for Developers

Rather than just listing features, here is **which developer problem** each group solves, **how it changes your workflow**, and **what practical benefit** it delivers when working with multiple AI agents at once.

### 1. AI Orchestration & Coding Automation

| Feature | Practical value for developers |
|---|---|
| **Multi-agent orchestration** | Hand over one large goal instead of micromanaging each AI. The leader analyzes, splits, and coordinates the work — shifting you from manual prompting to technical oversight. |
| **Multi-provider integration** | Combine Claude Code, Google Antigravity, ChatGPT Codex, and DeepSeek in one workspace so you never depend on a single provider's limits, strengths, or uptime. |
| **Automatic task decomposition** | Breaks complex goals into small, verifiable tasks with pinned API contracts, reducing missed requirements, scope drift, and overloaded contexts. |
| **Smart model routing** | Sends hard work (architecture, planning) to stronger models and lighter work (tests, small fixes, docs) to cheaper ones. Includes one-click **Economy / Balanced / Thorough** presets. |
| **Parallel execution & adjustable concurrency** | Run independent parts (e.g. backend and frontend) concurrently instead of sequentially. Scale active agents from **1 to 50** (default 2) to balance speed, local resources, and quota. |
| **Single task mode** | For quick bug fixes, UI tweaks, or validations, dispatch one lean agent directly instead of paying for full planning and orchestration overhead. |
| **Provider fallback** | When one provider hits its quota limit, eligible tasks automatically shift to another available provider (respecting each platform's own limits) so progress doesn't stall. |

### 2. Source Code Management & Conflict Prevention

The highest-value layer when moving from **one AI** to **a team of AIs editing the same repository**:

```mermaid
flowchart LR
  subgraph NoWT["Without Git Worktree"]
    A1["Agent 1"] & A2["Agent 2"] & A3["Agent 3"] --> Direct["Direct edits in 1 folder<br/>⚠️ Overwrite & conflict risk"]
  end
  subgraph WithWT["With Git Worktree (Workboard)"]
    B1["Agent 1<br/>isolated worktree"] & B2["Agent 2<br/>isolated worktree"] & B3["Agent 3<br/>isolated worktree"] --> Merge["Review & controlled merge<br/>✅ Your repo (uncommitted)"]
  end
```

| Feature | Practical value for developers |
|---|---|
| **Git worktree isolation** | Each agent works in its own branch and directory (with shadow git support for non-git folders). A feature agent never overwrites a bug-fix agent's changes. |
| **Task & scope isolation** | Upfront file-ownership claims and thread path guards keep agents inside their assigned area instead of touching unrelated modules. Includes one-click **Ask agent to resolve conflicts** on merge conflicts. |
| **Git push protection** | Changes land **uncommitted**; `git push`, PR creation, and releases are blocked for all agents. You decide when code leaves your machine. |
| **Rollback & selective retry** | Undo or redo supported changes when an approach goes wrong instead of manually untangling diffs, and retry a single failed task without restarting the whole team. |
| **Local-first security** | Bound to `127.0.0.1` only; DeepSeek keys stored in OS keychain (DPAPI / macOS Keychain / `secret-tool`); sensitive env vars stripped; configurable `.env` sharing (`copy` / `example` / `none`). |

### 3. Code Quality & Control

| Feature | Practical value for developers |
|---|---|
| **AI code review & baseline-aware checks** | Adds a post-task review layer (with stricter risk review for sensitive paths), compares checks against a baseline to separate **pre-existing failures** from **new regressions**, retains the first root-cause error in logs, and stops repeated-error loops early. |
| **Review & fix loop** | Sends review feedback straight back to the agent automatically — no copying review notes across windows. |
| **Human-in-the-loop** | You keep final authority over architecture, business logic, and important changes while still benefiting from AI speed. |
| **Command approval** | Gate shell commands (scripts, package installs, environment-altering actions) before an agent executes them locally. |
| **Live steering** | Redirect an agent mid-turn the moment you spot a misunderstanding, saving both time and wasted tokens. |

### 4. Cost, Token & Quota Optimization

| Feature | Practical value for developers |
|---|---|
| **Subscription integration** | Reuses existing AI subscriptions through official, provider-permitted CLI flows, reducing the need for separate API spend (subject to each provider's terms). |
| **Quota monitoring & budget ledger** | Tracks usage windows, enforces a **per-mission token cap**, and logs **tokens & cost per approved task** so simple work doesn't drain quota needed for hard problems. |
| **Claude saving mode** | Reserves Claude for complex tasks and leadership while routing suitable work to other models/providers to stretch your budget. |
| **Multi-model distribution & lean profiles** | Spreads workload across providers; the lean worker profile (~9K tokens/step on Claude, plus lean Codex profile) and shared prompt cache cut token overhead sharply. |
| **Selective task retry** | Spends extra tokens only on the failed task, especially valuable in long multi-step workflows. |
| **Demo mode** | Run `npm run demo` to explore the UI and orchestration workflow before connecting real accounts — zero tokens, zero risk. |

### 5. Progress Tracking & Developer Experience

| Feature | Practical value for developers |
|---|---|
| **Centralized workspace** | Replace dozens of scattered terminals with one board to dispatch, observe, and manage every agent — minimizing context switching. |
| **Visual workflow** | See at a glance which stage a mission is in, what is running, what is blocked by dependencies, and what needs your attention. |
| **Agent status tracking & stall detection** | Monitor active, completed, and failed agents with automatic **stall alerts** for silent agents without checking terminals one by one. |
| **Centralized task management & memory** | Keep all tasks for a goal in one thread, backed by project-wide memory with Git SHA staleness badges. |
| **Task-level control** | Stop, retry, edit instructions, or chat with a single problematic task instead of disrupting the whole team. |
| **Claude Code MCP & skill** | Click **Settings > App > Install into Claude Code** to delegate right from Claude chat (`delegate` / `wait`), or copy [`skill/workboard`](skill/workboard) to `~/.claude/skills/` for `/workboard`. |

## Architecture

> Concise system map for developers and AI agents.

```text
server.mjs              HTTP + SSE entrypoint (default 127.0.0.1:7790)
src/
  dispatcher.mjs        Core orchestrator: workspaces, threads, missions, tasks, scheduling, reviews, merges
  router.mjs            Provider/model/effort routing & quota failover policy
  providers.mjs         Provider status, limits, costs, and approved-task ledger
  quality.mjs           Baseline check comparison, error signatures, log clipping, risk review, task priority
  prompts.mjs           Leader & worker prompts, JSON schemas, contract & memory formatting
  git.mjs               Worktree lifecycle, diffs, safe merges, shadow git for non-git folders
  claims.mjs            File-ownership glob overlap detection
  engine.mjs            Claude Code & DeepSeek subprocess runner (stream-json)
  agyEngine.mjs         Google Antigravity CLI (agy) runner
  codexEngine.mjs       ChatGPT Codex app-server runner (with lean profile)
  keychain.mjs          OS keychain secret storage (DPAPI / security / secret-tool)
  settings.mjs          Persisted settings, presets, schema sanitization
  api.mjs               REST + SSE endpoints & static file serving
mcp/server.mjs          MCP server for Claude Code integration
public/                 Zero-build ESM frontend (public/js/i18n.js for EN/VI, public/js/views/*)
scripts/benchmark.mjs   Reproducible Small/Medium/Large performance benchmark
tests/                  Full test suite using stand-in CLIs (0 real tokens spent)
```

- **State & data dir:** `~/.workboard` (override with `WORKBOARD_HOME`). Never written inside target repos.
- **Environment config:** Copy `.env.example` → `.env` (`WORKBOARD_PORT`, `WORKBOARD_HOME`, `WORKBOARD_BROWSER`, `WORKBOARD_*_BIN`).
- **Testing:** `npm test` (285 tests, isolated temp homes, zero tokens) · `npm run benchmark`.
- **Detailed docs (VI):** [docs/huong-dan.md](docs/huong-dan.md).

## License

[MIT](LICENSE) · Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Independent project, not affiliated with Anthropic, Google, OpenAI, or DeepSeek.
