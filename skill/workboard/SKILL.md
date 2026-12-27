---
name: workboard
description: Mở nhanh bảng Workboard (đội agent Claude, Google Gemini, ChatGPT, DeepSeek) và giao việc cho đội. Dùng khi người dùng gõ /workboard, nói "mở workboard", "mở bảng", "giao việc cho đội", "chia việc cho đội", "cho đội làm", "làm lại nhiệm vụ", muốn Google (Gemini, Antigravity), ChatGPT (Codex) hoặc DeepSeek làm cùng Claude để đỡ tốn hạn mức, hoặc hỏi, chọn, thêm tài khoản Google hay ChatGPT của đội. Also for "open Workboard" and "give this to the team".
---

# Workboard

WORKBOARD_DIR: `~/workboard`

Sửa dòng trên thành thư mục bạn đặt Workboard. (Change the line above to the folder Workboard is in. The commands below write it as
`<WORKBOARD_DIR>`.)

Workboard runs coding tasks on a team of agents and shows them on a live board on this machine. Reply in the user's language; the
board itself is in Vietnamese. The team has up to four providers:

- Claude (Claude Code, on the account it is signed in to on this machine)
- Google: Gemini models, and Claude models through Google, on a Google AI subscription, run through Antigravity CLI (`agy`)
- ChatGPT: on a ChatGPT plan, run through Codex CLI
- DeepSeek (paid per token)

Which provider takes a task is the user's routing setting: a mode (automatic, save Claude, or one provider only) and an order the
providers are tried in. `team` shows both, with each provider's quota.

## 1. Open the board (always first)

Make sure the server is running. This starts it in the background when needed and opens nothing:

```bash
node "<WORKBOARD_DIR>/launch.mjs" --no-open
```

It prints the board's address (normally `http://127.0.0.1:7790`). Then show the board:

- If this session has the built-in Browser pane tools (`mcp__Claude_Browser__*`): open the address there (`preview_start` with `url`,
  or `navigate` a Workboard tab that is already open), so the board sits beside the chat.
- Otherwise run `node "<WORKBOARD_DIR>/launch.mjs"`: it opens the board in a window of its own.

If the user only asked to open it, stop here and say in one line that it is open.

## 2. Give the team work (when the message carries a request)

Use the Workboard tools (`mcp__workboard__*`) and follow the instructions that server gives. In short:

1. `delegate` with `workspace_path` = the repository the user is working in (the current folder unless they name another) and
   `request` = what they asked, in full, plus what you already know. Tell the user the board address.
2. `wait` until the mission needs you. It does not come back for every step of the team, but it does when everything left waits for a
   provider whose limit is used up (section 4).
3. Test the result yourself with the tools only you have (browser, skills, the project's own commands; `verify` runs the project's
   check commands at no token cost).
4. Anything wrong: `feedback` with exactly what you saw. Wait, test again. Stop after three rounds without progress and tell the user
   what is stuck.

If the `mcp__workboard__*` tools are missing, they are not installed yet, or this session started before they were: they are installed
on the board under Cài đặt > Ứng dụng > "Cài vào Claude Code", and a new session has them. Meanwhile the user can give the work on the
board itself.

## 3. Correct it, or do it again

- The result is nearly right: `feedback`. The agent that wrote that part goes on in its own session, which is cheap.
- The user says it went the wrong way and wants it done again ("làm lại", "làm lại từ đầu"): `mission_action` with `action: "redo"` and
  a `scope`. `open`: only the tasks that have begun and are not finished. `all`: every task of the same plan. `plan`: drop the plan and
  let the leader write a new one, with `request` when the goal changes. Put what went wrong last time into `note`.
  `all` and `plan` take what was handed over and not committed out of the project folder first. Do it only when the user asked for it.

## 4. Accounts and limits

Google and ChatGPT can each have several accounts signed in side by side. One is in use at a time and **the user chooses which**, on the
board (Cài đặt > Kết nối) or by asking you. Never change it on your own. The `google_accounts` and `chatgpt_accounts` tools:

- `list` (default): every account by the name the board shows (Tài khoản 1, Tài khoản 2) and its email, which is in use, how full its
  limits are, and whether a short trial run worked on it.
- `use` with `account`: when the user asks for another one. Work that waits goes on with it at once; a run under way finishes on the
  account it began with.
- `add`: starts signing one more account in. Google: give the user the address as a link; they sign in and paste the code Google shows
  into the board. ChatGPT: give the user the address and the code to type there. Never ask for a password or a code in the chat, and
  never fill in a sign-in form yourself.
- `refresh`, `try`, `remove`: read the limits again, a one-word run, sign an added account out (only when the user asks).

When the limit of a provider is used up, the routing mode decides: in automatic and save the work goes on to the next provider in the
order; in a one-provider mode it waits, and goes on by itself once the limit opens. `wait` then returns `waiting_for_provider`. Tell the
user in a line or two what waits and until when, and ask what they prefer. If they wait, end your turn; do not keep calling `wait`.

A Google worker cannot ask for approval mid-run. A command it would have needed approval for stops it with a blocked report. Then either
the user lets the project run that command, or the task goes to another provider (`task_action` retry, only if the user agrees).

## Rules

- Finished work arrives in the project folder as uncommitted edits, on the branch the user has checked out. Never commit, push, merge or
  open a pull request unless the user asks.
- Say plainly what the team changed and what you tested. Do not describe work as verified when you did not run it.
- Plan by tier and leave the choice of provider and model to the routing setting. Pin one (`task_action` retry with `model`, for example
  `google:gemini-4-neon@high`) only when the user asks.

## Other commands

```bash
node "<WORKBOARD_DIR>/launch.mjs" --status
```

```bash
node "<WORKBOARD_DIR>/launch.mjs" --stop
```
