<h1 align="center">Workboard</h1>

<p align="center">
  A control board on your own machine for a whole team of coding agents:<br />
  <b>Claude Code</b>, <b>Google Gemini</b>, <b>ChatGPT Codex</b> and <b>DeepSeek</b> on one project.
</p>

<p align="center">
  <b>English</b> · <a href="README.md">Tiếng Việt</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/tong-quan-sang.png" />
  <img src="docs/images/tong-quan-toi.png" alt="Home page: the projects on the left, the four providers on the right, ribbons as wide as the work between them" />
</picture>

> **The interface is in Vietnamese only.** This page gives the Vietnamese name of each button you need.

You write down what you want. One model, the **leader** (*Trưởng nhóm*), reads the project, splits the work into tasks, hands each task to a
model that fits how hard it is, checks the result and puts the changes into your project folder. You watch and step in on a workflow. It runs on
the subscriptions you already have instead of API keys.

- **One board, four providers.** When one gets close to its limit, new work goes to the next one.
- **Many agents at once without overwriting each other.** Every task has its own git branch, and says beforehand which files it owns.
- **A workflow at all three levels.** Project, line of work, mission: connected boxes from top to bottom, readable with hundreds of tasks. There is a list view too.
- **Step in at any time.** Talk to a running agent, approve commands, change the model, add tasks, rewire dependencies, redo a part or everything.
- **Never pushes by itself.** Changes arrive in your project uncommitted. Agents are refused `git push` and opening pull requests.
- **Runs on your machine.** Plain Node, no dependencies, no build step, no server in between.

| Workflow of one mission | A whole project in one picture |
|---|---|
| ![Workflow of a mission](docs/images/workflow-nhiem-vu.png) | ![Workflow of a project](docs/images/workflow-du-an.png) |
| **What an agent is doing, step by step** | **Changes, with a comment on any line** |
| ![Steps of a task](docs/images/dien-bien.png) | ![Changes of a mission](docs/images/thay-doi.png) |
| **Do it again, from where you choose** | **Who does what** |
| ![The dialog for doing a mission again](docs/images/lam-lai.png) | ![How work is given out: the order of the providers and their thresholds](docs/images/dieu-phoi.png) |

Projects, accounts and numbers in the pictures are the made-up data of `npm run demo`.

## Try it without any account

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm run demo
```

Open http://127.0.0.1:7792. The demo has made-up projects and stand-in agents: no real AI is called, no tokens are spent, none of your data is read.

## Requirements

- [Node.js](https://nodejs.org) 22 or newer. On Windows avoid 24.0 to 24.15: a [bug](https://github.com/nodejs/node/issues/63620) there ends a program without a word now and then
- [Git](https://git-scm.com) 2.26 or newer
- At least one of the four providers below

Only tried on Windows 11 so far. The code has paths for macOS and Linux that nobody has verified yet: please open an issue when something breaks.

## Install and run

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm start
```

The board opens at http://127.0.0.1:7790. There is no `npm install`, because there are no dependencies.

| Command | What it does |
|---|---|
| `node launch.mjs` | Starts the server in the background if needed and opens the board in its own window |
| `node launch.mjs --status` / `--stop` | Says whether it runs / stops it |
| `node scripts/shortcuts.mjs` | Desktop and Start menu icons (Windows) |

## Connect the providers

**One** is enough. Open *Cài đặt > Kết nối* (Settings > Connections) to see what is missing.

| | Needs | Install and sign in |
|---|---|---|
| **Claude** | A Claude plan with Claude Code | `npm install -g @anthropic-ai/claude-code`, then `claude auth login` ([docs](https://code.claude.com/docs/en/setup)) |
| **Google** | Google AI Pro or Ultra | Windows: `winget install Google.AntigravityCLI`<br>macOS, Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`<br>Then press **Đăng nhập** (sign in) on the board |
| **ChatGPT** | A ChatGPT plan with Codex | `npm install -g @openai/codex`, then `codex login` |
| **DeepSeek** | An API key, billed per token | Needs Claude Code as above. Create a key at [platform.deepseek.com](https://platform.deepseek.com/api_keys) and paste it under *Cài đặt > Kết nối* |

Programs you are already signed in to are used as they are; for one you install while the board is open press **Đọc lại** (read again) on its card.
Google and ChatGPT can have several accounts; one is in use at a time and changes only when you choose. Claude runs on the account Claude Code is
signed in to on this machine.

## The first request

1. **Thêm dự án** (add a project): choose a source folder.
2. Write what you want into the box, as concretely as you can.
3. **Giao việc** (give the work). The leader reads the project and splits the work, then the team starts. For a small change choose **Một việc** (one task).
4. Click a box in the workflow to see what its agent does. The bell on top says when something needs you.
5. The result lands in your project folder, **uncommitted**. Look at it and commit yourself, or press **Commit** on the mission.

Not quite right: write what to change into the box at the foot of the mission, and the agent that wrote that part goes on with it. Wrong direction: press
**Làm lại** (do it again) and choose only the unfinished part, the same plan from the start, or a new plan.

## From inside Claude Code

Under *Cài đặt > Ứng dụng* (Settings > App) press **Cài vào Claude Code** (install into Claude Code) and reopen your Claude session. Then just say:

> Give this to the team: add an Excel export to the report page, then open the app and check it.

Claude passes the request on, waits, tries the result with its own browser and skills, and sends back what is still wrong.
For a `/workboard` command copy [`skill/workboard`](skill/workboard) into `~/.claude/skills/` and set the folder at the top of `SKILL.md`.

## Safety and privacy

- The server listens on `127.0.0.1` only and refuses requests that come from other web pages.
- Workboard has no server of its own and sends no statistics. Your code goes to the providers you let take work, through their official programs, as when you
  use those programs yourself.
- It never reads a password. The DeepSeek key is kept in plain text in `~/.workboard/secrets.json` on your machine.
- Agents edit in the team's own folders. Commands that need approval ask you; change that under *Cài đặt > An toàn* (Settings > Safety).
- `git push`, opening or merging pull requests, creating repositories and releases are refused to every agent. They happen only when you press the button.
- The terms of each subscription apply. Do not use accounts that belong to somebody else.

## Settings by file

Copy `.env.example` to `.env`: `WORKBOARD_PORT` (default 7790), `WORKBOARD_HOME` (data folder, default `~/.workboard`), `WORKBOARD_BROWSER`, and
`WORKBOARD_CLAUDE_BIN`, `WORKBOARD_AGY_BIN`, `WORKBOARD_CODEX_BIN` when a program is not found. A second copy on the same machine needs both a port and a data
folder of its own: one data folder has one server, and starting it again only opens the board that is up.

## Development

```bash
npm test
npm run demo -- --all
```

The tests run against stand-ins for Claude Code, Antigravity CLI and Codex: no tokens, and a temporary data folder for every file. The second command starts a
board that shows every situation there is. The full guide is in Vietnamese: [docs/huong-dan.md](docs/huong-dan.md).

## License

[MIT](LICENSE). For the logos and the design rules used here see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Claude, Gemini, ChatGPT, DeepSeek and their logos are trademarks of their owners. This project is independent: it is not affiliated with or endorsed by them.
