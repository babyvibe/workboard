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

Measured with `npm run benchmark` (real Workboard orchestration + calibrated Claude Code profiles: 25K full desktop vs 9K lean worker / 6K leader, ~4s/turn):

### Side-by-side comparison

| Workload | Desktop App (1 session) | Workboard Single (1 agent) | Workboard Team (parallel) | Verdict |
|---|---|---|---|---|
| **Small**<br>1 task · 4 turns | **128K** tok · **16s** | **64K** tok · **20s**<br>🟢 `-50% tok` · `+4s` | 87K tok · 28s<br>🟡 `-32% tok` · `+12s` | **Desktop** for speed<br>**Single** for ½ tokens |
| **Medium**<br>3 tasks · 15 turns | **726K** tok · **60s** | 486K tok · 64s<br>🟡 `-33% tok` · `+4s` | **310K** tok · **43s** *(3 agents)*<br>🟢 **`-57% tok` · `-28% time`** | **Workboard Team** wins both |
| **Large**<br>6 tasks · 36 turns | **2,876K** tok · **144s** | 2,300K tok · 149s<br>🟡 `-20% tok` · `+5s` | **736K** tok · **72s** *(4 agents)*<br>🟢 **`-74% tok` · `2× faster`** | **Workboard Team** wins big |

### Visual scale (Large workload: 6 tasks, 36 turns)

```text
Tokens (lower is better)
Desktop App (full, 1 session)   ████████████████████  2,876K
Workboard Single (lean, 1 ag.)  ████████████████      2,300K  (-20%)
Workboard Team (4 agents)       █████                   736K  (-74%)

Wall time (lower is better)
Desktop App (sequential)        ████████████████████    144s
Workboard Single (sequential)   █████████████████████   149s  (+3%)
Workboard Team (4 parallel)     ██████████               72s  (-50%, 2× faster)
```

> **Why?** In one long Desktop session, re-sent history grows quadratically ($O(N^2)$) on top of ~25K tool overhead per turn. Workboard Team keeps each worker's context short, shares the `WORKER_SYSTEM` prompt cache, and executes in parallel worktrees.

<details>
<summary>Full benchmark table & real Claude Code sample run</summary>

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

## Key Features & Safety

| Area | Capabilities |
|---|---|
| **Controls** | One-click **Economy / Balanced / Thorough** presets; per-mission token cap; approved-task ledger (tokens & cost per approved task); lean Codex profile. |
| **Quality** | Baseline-aware project checks (separates pre-existing failures from new regressions); optional per-task quick checks; risk-based review for sensitive paths; repeated-error loop stop; first-error log retention. |
| **Reliability** | Stall detection for silent agents; one-click **Ask agent to resolve conflicts** on merge conflicts; project-wide memory with Git SHA staleness badges; pinned API contracts in plans. |
| **Security** | Localhost `127.0.0.1` only; DeepSeek key in OS keychain (DPAPI / macOS Keychain / `secret-tool`); sensitive env vars stripped from agents; configurable `.env` sharing (`copy` / `example` / `none`); thread path scope guard; `git push`/PR blocked. |
| **Claude MCP** | Click **Settings > App > Install into Claude Code** to delegate tasks straight from Claude chat (`delegate` / `wait` loop). Copy [`skill/workboard`](skill/workboard) to `~/.claude/skills/` for `/workboard`. |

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
