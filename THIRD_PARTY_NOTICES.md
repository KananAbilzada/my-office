# Third-party notices

My Office is MIT-licensed (see [LICENSE](LICENSE)). It includes code adapted from the project below, used under its MIT License.

## GENERAL009/Agent-Office

- Source: https://github.com/GENERAL009/Agent-Office
- License: MIT, Copyright (c) 2026 GENERAL009. The full license text is in [premium-app/LICENSE.agent-office](premium-app/LICENSE.agent-office) and below.
- What came from it, and was changed for My Office:
  - `premium-app/`: the 3D office page (React three fiber scene, office layout, people, cameras, dashboard).
  - `scripts/synty/premium/`: the scripts that turn a design pack you bought into web models (`build.mjs`, `synty_to_gltf.py`, `mixamo_to_synty.py`, `props.txt`).
  - `server/hook.mjs`: how a Claude Code hook event is read and slimmed before it is sent to the office.

```
MIT License

Copyright (c) 2026 GENERAL009

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Packages installed by npm

No third-party package is stored in this repository. `npm install` downloads them, each under its own license (mostly MIT, ISC, BSD and Apache-2.0; see `package-lock.json` and `premium-app/package-lock.json`).

- `@anthropic-ai/claude-agent-sdk` runs your agents. It is not open source: it is covered by Anthropic's terms (see its `LICENSE.md` after install), and using it with your Claude account follows your Claude plan's terms.
- `@openai/codex` (Apache-2.0, https://github.com/openai/codex) is downloaded into `.runtime/codex` only if you connect ChatGPT. Using it with your ChatGPT account follows OpenAI's terms for your plan.
- Google's Antigravity CLI (`agy`, proprietary, https://antigravity.google) is downloaded from Google into `.runtime/gemini` only if you connect Gemini. Using it follows Google's Antigravity terms for your plan.
- Build-only tools such as `lightningcss` (MPL-2.0) and `caniuse-lite` (CC-BY-4.0, browser data) are used while building the page and are not part of this repository.

## 3D models

No 3D models, textures or animations from paid packs are included. The built-in demo design draws simple shapes in code. Any design pack you add under `designs/` stays on your computer (it is git-ignored) and keeps its own license.
