// oxlint-disable effecttsgo/node-builtin-import -- the extension host side bundles no Effect.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as vscode from "vscode";

import { launchServer, type ServerHandle } from "./launcher.ts";
import { parseWebviewMessage, renderWebview, type WebviewView } from "./webview.ts";

let server: ServerHandle | undefined;

export function activate(context: vscode.ExtensionContext): void {
  // One panel only: each sign-in replaces the previous desktop session.
  let panel: vscode.WebviewPanel | undefined;

  const render = (target: vscode.WebviewPanel, view: WebviewView) => {
    target.webview.html = renderWebview(view, NodeCrypto.randomBytes(16).toString("hex"));
  };

  const start = () => {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const handle: ServerHandle = launchServer({
      serverEntry: NodePath.join(context.extensionPath, "server", "dist", "bin.mjs"),
      storageDir: context.globalStorageUri.fsPath,
      workspaceDir: folder?.scheme === "file" ? folder.fsPath : undefined,
      hostEnv: process.env,
      onCrash: (message) => {
        if (server !== handle) return;
        server = undefined;
        if (panel) render(panel, { kind: "error", message });
        void vscode.window.showErrorMessage(`frosty-agy-rtl: ${message}`);
      },
    });
    void handle.result.then((result) => {
      if (result.kind !== "ready") {
        if (server === handle) server = undefined;
      } else if (result.portChanged) {
        void vscode.window.showWarningMessage(
          "frosty-agy-rtl: its usual local port was taken. Drafts and view settings start empty on the new one.",
        );
      }
    });
    return handle;
  };

  const load = async (target: vscode.WebviewPanel) => {
    render(target, { kind: "loading" });
    try {
      server ??= start();
      const result = await server.result;
      if (panel !== target) return;
      if (result.kind === "other-window") render(target, result);
      else if (result.kind === "failed") render(target, { kind: "error", message: result.message });
      else {
        const external = await vscode.env.asExternalUri(
          vscode.Uri.parse(`http://127.0.0.1:${result.port}`),
        );
        if (panel !== target) return;
        const { origin } = new URL(external.toString(true));
        render(target, { kind: "app", origin, token: result.token() });
      }
    } catch (error) {
      if (panel === target) render(target, { kind: "error", message: String(error) });
    }
  };

  const receive = async (target: vscode.WebviewPanel, message: unknown) => {
    const request = parseWebviewMessage(message);
    switch (request?.type) {
      case "t3fork:open-external":
        await vscode.env.openExternal(vscode.Uri.parse(request.url));
        break;
      case "t3fork:retry":
        await load(target);
        break;
      case "fork:clipboard-write":
        await vscode.env.clipboard.writeText(request.text);
        break;
      case "fork:clipboard-read": {
        const text = await vscode.env.clipboard.readText();
        if (panel !== target) break;
        const reply = { type: "fork:clipboard-read-result", id: request.id, text };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- VS Code API, not the DOM.
        await target.webview.postMessage(reply);
        break;
      }
    }
  };

  const open = () => {
    if (panel) {
      panel.reveal();
      return;
    }
    const created = vscode.window.createWebviewPanel(
      "frosty-agy-rtl",
      "frosty-agy-rtl",
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    panel = created;
    // Closing the panel leaves the server and its agent sessions running.
    created.onDidDispose(() => (panel = undefined));
    created.webview.onDidReceiveMessage((message) => void receive(created, message));
    void load(created);
  };

  context.subscriptions.push(vscode.commands.registerCommand("frosty-agy-rtl.open", open));
}

export function deactivate(): Promise<void> | undefined {
  const running = server;
  server = undefined;
  return running?.stop();
}
