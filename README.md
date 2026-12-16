# 🏢 My Office

A 3D office for your **Claude Code** agents. Each of your projects is a room, each agent is a person at a desk. You give a task to the Boss, the Boss picks the right worker, and that worker gets to work. You watch them work, answer their questions, and stop or rewind them from the office.

- **Boss** — one for the whole office: reads your task and hands it to the right worker.
- **Workers** — Claude Code agents, each with their own folder, rules and limits.
- **🕸 Map** — who reports to whom, every rule, limit and access, live — and you can edit it right there.
- **Agent Activity** — every worker grouped by project: busy projects and busy workers on top, each group folds away with a click.

![The office on first start: the Demo Studio team in the built-in demo design](docs/screenshots/office.jpg)

| 🕸 Map: who reports to whom | ✏️ Edit rules and limits right in the map |
|---|---|
| ![Map](docs/screenshots/map.jpg) | ![Editing an agent](docs/screenshots/map-edit.jpg) |

> Azərbaycanca: [README.az.md](README.az.md)
>
> Note: the office interface is in Azerbaijani for now; an English interface is planned.

## Quick start (no coding needed)

You need:
1. **Node.js** (LTS) — https://nodejs.org
2. **Claude Code**, logged in with your Claude account — https://claude.com/claude-code (run `claude` once and log in)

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
| Add my own project (a room) | `npm run office` → **Add a project**, and drag your project folder into the terminal |
| Add an agent | `npm run office` → **Add an agent** (pick a template: frontend, backend, iOS, Android, marketing, lead…) — or in the 🕸 Map: select a project → ✏️ Edit |
| Change an agent's rules or limits | 🕸 Map → click the person → ✏️ Edit, or `npm run office` |
| Rename the office or the Boss | 🕸 Map → click your own card (top) → ✏️ Edit, or `npm run office` |
| Change the Boss's own rules | 🕸 Map → click the Boss → ✏️ Edit (or edit `office/rehber.md`) |
| Change how the Boss routes work | 🕸 Map → click a project → ✏️ Edit (or edit `office/rehber.md`) |
| Use my own 3D design | see [docs/DESIGN.md](docs/DESIGN.md) |
| Keep it running in the background (Mac) | `npm run service:install` |

### Where things live

Two kinds of files: **yours** and **the engine's**. Git only ever holds the engine.

```
YOURS (never in git; updates never touch them)
office.json                your office: name, your name, the Boss's name, design, model, port
office/rehber.md           the Boss's rules and routing ({{boss}}, {{owner}} are filled from office.json)
projects/<id>/project.json a room: its name and its people (name, role, colors, work folder)
                           optional "portal": { "title", "dir", "agent" }: a local page of the project at /portal/<id>/,
                           whose feedback goes to that agent
projects/<id>/agents/*.md  each agent's description, rules and limits (Claude Code sub-agent files)
workspace/demo-app/        the sample project the Demo Studio works on
designs/<name>/            your own 3D design packs (see docs/DESIGN.md)
.runtime/                  chats, history, tokens, links to your project folders

THE ENGINE (in git; updated by npm run update)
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
npm run service:restart     # after updating
npm run service:uninstall
```

Several offices on one computer are fine: each folder gets its own service name, and setup picks a free port.

## Updating

```bash
npm run update
```

It pulls the new version, installs and builds only what changed, and tells you to restart. Your office (agents, rooms, rules, limits, names, design) is not in git, so it is never overwritten and never conflicts. If an update improves the default rules in `defaults/`, your own copy stays as it is; the update tells you, and `diff defaults/office/rehber.md office/rehber.md` shows the difference.

Only if you edited **engine** files by hand does the update stop and list them (nothing is changed). Send those edits as a pull request, or `git stash` them.

## Security

- The server listens only on `127.0.0.1` (not reachable from the network), checks the `Host` header and sends no CORS headers, so other websites cannot read or drive it.
- Hook events need a per-computer token (`.runtime/token`).
- Agents run with your Claude Code account in your project folders. Their limits live in their rules files: read them in the 🕸 Map before giving an agent a new project.
- On a server, reach it through an SSH tunnel: `ssh -L 4800:127.0.0.1:4800 your-server`.

## Contributing

Ideas, bugs and improvements are welcome: open an [issue](../../issues) or a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and license

MIT — see [LICENSE](LICENSE). The 3D office page and the design-pack build scripts are adapted from [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT). Details, including the npm packages and the Claude Agent SDK's terms: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). No paid 3D assets are included.
