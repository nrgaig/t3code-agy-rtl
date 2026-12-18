# Quickstart: build and validate

Contracts: [contracts/extension-server.md](contracts/extension-server.md). The scripts below are
created by [tasks.md](tasks.md).

## 1. Build

Prerequisites: macOS arm64 or Linux with network (build machine only), Node 26.14.0, pnpm 12.26.0,
no `.env` in the repo, Docker for the Linux checks.

```sh
pnpm install --frozen-lockfile
pnpm exec vp run --filter t3 build
node apps/vscode/scripts/package.ts --target darwin-arm64     # local testing only
node apps/vscode/scripts/package.ts --target linux-x64        # the shipped file
```

Expected: `apps/vscode/dist/frosty-agy-rtl-0.1.16-<target>.vsix`; its file list contains
`server/dist/bin.mjs`, `server/dist/client/index.html` and `server/node_modules/node-pty`.

## 2. Automated checks

```sh
vp test run apps/vscode/test/unit
vp run check:changed
export CHROME_BINARY=<Chromium or Chrome executable>
node apps/vscode/test/e2e/agy.ts --stage <darwin stage dir>
node apps/vscode/test/e2e/egress.ts --stage <darwin stage dir>
node apps/vscode/test/e2e/rtl.ts --stage <darwin stage dir>
VSCODE_TEST_BINARY="$HOME/Applications/Visual Studio Code.app/Contents/MacOS/Code" \
  node apps/vscode/test/e2e/activation.ts --stage <darwin stage dir>
sh apps/vscode/test/e2e/linux-smoke.sh <linux vsix>
```

| Script           | Passes when                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy.ts`         | fake `agy` argv is `acp`; its env equals the harness env (except the residue and upstream's variables, contracts §5); `session/new` offers T3's MCP server, which lists its tools, and the user's; the first prompt has upstream's instructions; with auth required it authenticates, answers, and settings can sign in |
| `egress.ts`      | no non-loopback connect or DNS lookup by the server or T3's MCP bridge; every non-loopback browser request is blocked by CSP                                                                                                                                                                                            |
| `rtl.ts`         | Hebrew label and input compute `unicode-bidi: plaintext`; code does not                                                                                                                                                                                                                                                 |
| `activation.ts`  | activation returns under 1 s; the panel loads signed in; data is under global storage; no `.t3` in the test `HOME`                                                                                                                                                                                                      |
| `linux-smoke.sh` | in an amd64 container with `--network none`, the server boots, a terminal opens, file search works; a traced run shows no off-loopback connect                                                                                                                                                                          |

The VS Code binary is cached on disk; the activation script downloads nothing.

## 3. Manual pass (local, fake `agy` on `PATH`)

Run VS Code with `--user-data-dir` and `--extensions-dir` under a temporary folder.

1. Install the darwin `.vsix`, run "frosty-agy-rtl: Open". No welcome wizard, no pairing, Antigravity
   selected.
2. Send a message; pin, snooze, settle, mark unread. Restart VS Code: all kept, same draft.
3. Narrow the panel below 768 px: the session list is a slide-over.
4. Click a link in a reply: it opens in the system browser. Copy and paste in the composer.
5. Settings: Antigravity has a sign-in button only if the agent advertises a method; other providers
   are off and can be enabled.
6. Open a second window: "open in another window", Retry works after closing the first.
7. No T3 logo or "T3 Code" name; the unofficial-fork statement is visible.

## 4. Right-to-left pass

In narrow and wide panels:

1. Hebrew reply with English terms, a list and a code block.
2. Composer: Hebrew and English on two lines, arrow keys.
3. Long Hebrew session title in sidebar and header; rename it.
4. Hebrew question prompt; answer and expand it.
5. Hebrew reasoning and tool preview, failure message, sidebar search, path with a Hebrew folder.
6. English-only session looks unchanged.

## 5. Only verifiable on a real `agy` machine (linux-x64, VS Code over Remote-SSH)

1. `agy acp` creates a session when already signed in. If it asks for authentication, check what the
   advertised method does on a headless host, and sign-in from Settings.
2. Its version accepts client name `t3-code` (needs 1.5.1+ per upstream).
3. Models and options offered without extra flags; how the `default` model is labelled.
   `agy` accepts T3's MCP server and can call its tools.
4. Where sign-in is read on a headless host; an expired sign-in shows `agy`'s message.
5. Permission prompts, tool calls, cancel, resume after restart.
6. Whether probe and title sessions pile up in `agy`'s history.
7. `agy`'s own network behaviour and self-update with no internet.
8. Install the linux `.vsix` in a Remote-SSH window and a dev container: cookie, links, clipboard,
   port mapping across reconnects, terminal, file search.
