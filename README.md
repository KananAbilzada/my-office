# 🏢 My Office

A 3D office for your AI agents: **Claude**, **ChatGPT** and **Gemini**, each on its own official engine and your own account. Each of your projects is a room, each agent is a person at a desk. You give a task to the Boss, the Boss picks the right worker, and that worker gets to work. You watch them work, answer their questions, and stop or rewind them from the office.

- **Boss** — one for the whole office: reads your task and hands it to the right worker.
- **Workers** — AI agents, each with their own folder, rules, limits and, if you like, their own AI.
- **🕸 Map** — who reports to whom, every rule, limit and access, live — and you can edit it right there.
- **Agent Activity** — every worker grouped by project: busy projects and busy workers on top, each group folds away with a click. A blue dot marks a worker who finished something you have not opened yet; it goes away once you look.

![The office on first start: the Demo Studio team in the built-in demo design](docs/screenshots/office.jpg)

| 🕸 Map: who reports to whom | ✏️ Edit rules and limits right in the map |
|---|---|
| ![Map](docs/screenshots/map.jpg) | ![Editing an agent](docs/screenshots/map-edit.jpg) |

🎬 **1-minute demo:** [watch the video](docs/video/my-office-promo.mp4) (vertical, for phones: [here](docs/video/my-office-promo-vertical.mp4)). Music: "Christmas Spirit" by Shane Ivers (edited), https://www.silvermansound.com, CC BY 4.0.

> Azərbaycanca: [README.az.md](README.az.md)

## Quick start (no coding needed)

You need:
1. **Node.js** (LTS) — https://nodejs.org
2. **An account with one AI**: Claude, ChatGPT or Gemini. Nothing to install for it: when the office opens for the first time it asks which one to connect, and you sign in from there. See [Choosing the AI](#choosing-the-ai).

Then:

- **Mac:** download or clone this folder and double-click **`Start.command`**. It sets everything up, asks for your name and opens the office.
- **Any computer, in a terminal:**
  ```bash
  npm run setup
  npm start
  ```
  Then open the address it prints (usually http://127.0.0.1:4800).

The office opens with a **Demo Studio** team (Max the lead, Ada on frontend, Leo on backend) working in `workspace/demo-app/`. Click the Boss and write: *"Add a dark mode toggle to the demo web page"*.

## Make it yours

Everything is plain files; you never have to touch code.

| I want to… | Do this |
|---|---|
| Add my own project (a room) | 🕸 Map → **＋ Project**: a new empty folder or a folder already on your computer (**Choose…**). Or `npm run office` → **Add a project**. Every project gets its own team room: with more than three, the building grows to the east |
| Add an agent | `npm run office` → **Add an agent** (pick a template: copywriter, designer, analyst, support, marketing, frontend, backend, iOS, Android, lead… or **✎ Custom** to write its instructions yourself) — or in the 🕸 Map: select a project → ✏️ Edit |
| Change an agent's rules or limits | 🕸 Map → click the person → ✏️ Edit, or `npm run office` |
| Rename the office or the Boss | 🕸 Map → click your own card (top) → ✏️ Edit, or `npm run office` |
| Change the Boss's own rules | 🕸 Map → click the Boss → ✏️ Edit (or edit `office/rehber.md`) |
| Change how the Boss routes work | 🕸 Map → click a project → ✏️ Edit (or edit `office/rehber.md`) |
| Change how long an agent waits for my answer | `"askTimeoutMinutes"` in `office.json` (default 10). When the time is up, a question or permission request is refused, never allowed: the agent skips that step, finishes the rest and tells you what was skipped. `0` waits forever |
| Use my own 3D design | see [docs/DESIGN.md](docs/DESIGN.md) |
| Keep it running in the background (Mac) | `npm run service:install` |

### Choosing the AI

Every agent can run on a different AI, at the same time. Each AI runs on its maker's own official engine and your own account, the way Claude runs on Claude Code: you sign in once, the chat stays the same.

| AI | Engine | Sign-in | Paid from |
|---|---|---|---|
| Claude | Claude Code (Claude Agent SDK) | your Claude account | your Claude plan |
| ChatGPT | OpenAI's [Codex App Server](https://developers.openai.com/codex/app-server) | "Sign in with ChatGPT" in the browser | your ChatGPT plan |
| Gemini | Google's [Antigravity CLI](https://antigravity.google/docs/cli/acp/) (`agy acp`) | "Continue with Google" in the browser | your Google AI plan (Free, Pro, Ultra) |

An agent with no AI of its own uses the office default: the first AI you connect.

- **One agent:** 🕸 Map → click the agent → **AI** at the top of its panel (the Boss too). Or `model:` in its file (the Boss: `"agentModels": { "main": ... }` in `office.json`): `claude-opus-5-5`, `chatgpt/gpt-6.3-astra`, `gemini/gemini-4-neon`, or `inherit` for the office default.
- **Whole office:** 🕸 Map → the office → edit → default AI. Or `"model"` in `office.json`.
- **One chat:** the model list at the top of the chat. Switching between AIs starts a new session that gets the chat so far as text.

To connect ChatGPT, choose **＋ Add AI…** at the end of a chat's model list or of any AI list in the 🕸 Map: it opens the AI accounts window (also under **AI accounts** below). It downloads OpenAI's Codex (`@openai/codex`, about 370 MB) into `.runtime/codex` and opens the ChatGPT sign-in page in your browser.

To connect Gemini, choose **＋ Add AI…** the same way. It downloads Google's Antigravity CLI (`agy`, about 110 MB, checked against Google's SHA-512) into `.runtime/gemini` and opens the Google sign-in page. Google allows running the unmodified `agy` from another app through ACP ([FAQ](https://antigravity.google/docs/faq/)). The sign-in is stored by `agy` itself (Keychain, `~/.gemini`), so other apps on this computer that use `agy` see the same account.

Know before you use ChatGPT or Gemini:

- Going back to an earlier message rewinds the chat, not the files.
- These agents do not start sub-agents and do not read the project's `CLAUDE.md` (Codex reads `AGENTS.md`).
- ChatGPT, "default" mode: the agent reads freely and asks before it writes a file, runs a command that writes, or uses the network. Gemini, "default" mode: it asks before every command and file change. "Accept edits" and "auto" let them write inside the project folder.
- A message sent while a Gemini agent is answering waits until the answer ends (ChatGPT reads it at once).
- OpenAI and Google allow these sign-ins for your own use, not for a hosted service you offer to others or a shared account.

### New models and versions

Model lists are not written in the office's code: each AI's own engine reports them. The office reads the lists and updates the engines **when it starts**, so after a new model or version comes out, restart the office (`npm run service:restart`, or stop it and `npm start`). An open page gets the new list by itself. No tokens are spent.

| AI | At every start |
|---|---|
| Claude | uses the newest Claude Code on this computer: the office's own copy (updated by `git pull`), `claude` in your terminal, or the Claude desktop app's copy (macOS). It does not download one |
| ChatGPT | if you are signed in and OpenAI has released a newer Codex, downloads it in the background (about 370 MB) |
| Gemini | if you are signed in and Google has released a newer `agy`, downloads it in the background (about 110 MB) |

The office opens at once and works with the old version until the new one is ready. If a new version does not pass the check, the old one stays. If a ChatGPT chat is running at that moment, the new version is used from the next restart. The result is in the server's log (`.runtime/server.log` for the background service).

### AI accounts

🕸 Map → **You** → edit → **AI accounts** shows which account each AI uses in the office, and has a button to sign in or switch. Claude signs in in Terminal, ChatGPT and Gemini in the browser: you type the password and codes yourself.

The office has its own sign-in, separate from the Claude app and the Chrome extension. Claude in Chrome and the claude.ai connectors belong to the Claude account, so the extension must be signed in to the same account as the office. When the account changes, the office tells you in the chat and tells the agent, so it names the cause instead of saying it has no access. The check reads a local file and costs no tokens.

### Where things live

Two kinds of files: **yours** and **the engine's**. Git only ever holds the engine.

```
YOURS (never in git; updates never touch them)
office.json                your office: name, your name, the Boss's name, design, model, port
office/rehber.md           the Boss's rules and routing ({{boss}}, {{owner}} are filled from office.json)
projects/<id>/project.json a room: its name and its people (name, role, colors, work folder)
projects/<id>/agents/*.md  each agent's description, rules and limits (Claude Code sub-agent files)
projects/<id>/team-rules.md  rules for everyone in that room (workers write them here when you say "nobody should...")
projects/<id>/memory/      facts that room's workers remember (MEMORY.md is the index; logins only in its private/ folder)
office/office-rules.md     rules for everyone in every room, the Boss too
workspace/demo-app/        the sample project the Demo Studio works on
designs/<name>/            your own 3D design packs (see docs/DESIGN.md)
.runtime/                  chats, history, tokens, links to your project folders

THE ENGINE (in git; updated by git pull)
server/ web/ premium-app/ scripts/   the office itself
templates/agents/          starting points for new agents
designs/demo/              the free built-in design
defaults/                  starting copies: the Boss's rules, the Demo Studio, its sample app
```

On the first run your files are copied from `defaults/`. From then on they are yours: change them, add rooms and agents, delete the Demo Studio — every office can be completely different, and updates still apply cleanly.

### Connecting a project folder

```bash
npm run connect -- <id> "/path/to/your/project" --room "Room name"   # connect
npm run connect -- <id> --off                                         # disconnect
```

Only two things are created in your project: a `.claude/agents` shortcut to this office's agent files and the office hooks in `.claude/settings.local.json` (a private file git ignores). `--off` removes both.

## Running in the background (macOS)

```bash
npm run service:install     # starts with your Mac, restarts if it crashes; adds an app to ~/Applications
npm run service:status
npm run service:restart
npm run service:uninstall
```

Several offices on one computer are fine: each folder gets its own service name, and setup picks a free port.

## Updating

When there is a new version, the office shows a green **⬆ Update** button at the top right. Click it: that is all, no terminal needed. Hover over it to see what is new. The office looks for a new version when it starts and when you open or reload the page, never on a timer.

**⚙ → Version** always shows where you are: the version number (such as `1.2.0`) and `✓ Up to date`, or the same **⬆ Update** button. ↻ next to it looks for a new version now.

The same from a terminal:

```bash
git pull
```

Both ways the office notices the new version, waits until no chat is working, installs and builds only what changed, and restarts by itself; open pages reload. If the office was closed, the same happens at the next `npm start`. `npm run update` is the same pull with a few checks first.

> Installed before 23 December 2026? Your office has no button yet: run `git pull` once and restart the office. From then on the button does it.

Your office (agents, rooms, rules, limits, names, design) is not in git, so it is never overwritten and never conflicts. If an update improves the default rules in `defaults/`, your own copy stays as it is; the update tells you, and `diff defaults/office/rehber.md office/rehber.md` shows the difference.

Only if you edited **engine** files by hand can the update stop (the button and `npm run update` list them; nothing is changed). Send those edits as a pull request, or `git stash` them.

## Security

- The server listens only on `127.0.0.1` (not reachable from the network), checks the `Host` header and sends no CORS headers, so other websites cannot read or drive it.
- Hook events need a per-computer token (`.runtime/token`).
- Agents run in your project folders, with your Claude Code account or, if you chose one, another AI. What an agent reads goes to the company behind its AI.
- Codex (ChatGPT) talks to the office over a pipe, keeps its sign-in and chats in `.runtime/codex`, and is not given your `~/.claude` or `~/.codex` files or the API keys in your environment. Its office tools are reached through a secret per-chat address on `127.0.0.1`.
- Each agent's limits live in its rules file: read them in the 🕸 Map before giving an agent a new project.
- On a server, reach it through an SSH tunnel: `ssh -L 4800:127.0.0.1:4800 your-server`.

## Contributing

Ideas, bugs and improvements are welcome: open an [issue](../../issues) or a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and license

MIT — see [LICENSE](LICENSE). The 3D office page and the design-pack build scripts are adapted from [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT). Details, including the npm packages and the Claude Agent SDK's terms: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). No paid 3D assets are included.
