# Contributing

Thanks for helping! This project is maintained by its owner, who reviews and merges every change.

## Found a bug or have an idea?
Open an **issue** (Bug report or Feature request). Screenshots and the steps to reproduce help a lot. You don't need to write code to contribute: good ideas and clear bug reports are contributions too.

## Sending a change (pull request)
1. Fork the repo and create a branch: `git checkout -b my-change`.
2. Run `npm run setup`, make your change, and check it in the office (`npm start`).
3. Keep it focused: one change per pull request.
4. Open a pull request and fill in the template. The owner reviews it; changes to `main` only land through reviewed pull requests.

### Rules for every pull request
- **No personal data**: never commit your `office.json`, your `office/`, `projects/`, `workspace/`, `.runtime/`, tokens, emails or paths from your computer.
- **No paid or licensed 3D models**: only `designs/demo` is in git. See [docs/DESIGN.md](docs/DESIGN.md).
- **Keep it usable without coding**: if you add a feature, make it reachable from the office page, the 🕸 Map or `npm run office`, and document it in the README.
- **Raise the version**: an engine change raises the number in `server/version.mjs`: patch for a fix, minor for a new feature, major when users must know or do something. The first line of the commit is what users read on the Update button.
- **Security stays**: the server listens on 127.0.0.1 only, checks Host/Origin and sends no CORS headers. Don't weaken that.

### Where things are
- `server/` — the local server (Claude Agent SDK sessions, hooks, the org map and its editing: `org.mjs`, `orgedit.mjs`)
- `server/providers/` — one file per AI (`claude.mjs`, `codex.mjs` for ChatGPT, `gemini.mjs` for Gemini), `officemcp.mjs` gives the office tools to non-Claude AIs, `accounts.mjs` shows who is signed in; `index.mjs` picks one by model id and describes what a provider must offer
- `premium-app/` — the 3D office page (React + three.js), built into `web-premium/`
- `web/` — the task/chat panel used inside the page
- `scripts/` — `setup`, `office` (menu), `connect`, `service`
- `defaults/` (the Boss's default rules, the Demo Studio, its sample app) and `templates/agents/` — starting points copied into each user's own office. Users keep their own copies, so a change here reaches new offices; mention it in the PR so existing users can compare.
