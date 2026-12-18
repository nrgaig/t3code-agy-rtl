// The webview document and its messages (contracts §7). No `vscode` import.

export type WebviewView =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "other-window" }
  | { readonly kind: "app"; readonly origin: string; readonly token: string };

export type WebviewRequest =
  | { readonly type: "t3fork:open-external"; readonly url: string }
  | { readonly type: "t3fork:retry" }
  | { readonly type: "fork:clipboard-write"; readonly text: string }
  | { readonly type: "fork:clipboard-read"; readonly id: string | number };

/** Validates a message from the webview. External links must be `http(s)`. */
export function parseWebviewMessage(message: unknown): WebviewRequest | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { type, url, text, id } = message as Record<string, unknown>;
  switch (type) {
    case "t3fork:open-external": {
      const parsed = typeof url === "string" ? URL.parse(url) : null;
      return parsed?.protocol === "http:" || parsed?.protocol === "https:"
        ? { type, url: parsed.href }
        : undefined;
    }
    case "t3fork:retry":
      return { type };
    case "fork:clipboard-write":
      return typeof text === "string" ? { type, text } : undefined;
    case "fork:clipboard-read":
      return typeof id === "string" || typeof id === "number" ? { type, id } : undefined;
    default:
      return undefined;
  }
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const scriptString = (value: string) => JSON.stringify(value).replaceAll("<", "\\u003c");

// Messages from the app must come from its frame and pinned origin; messages from the
// extension host carry the webview's own origin, which no nested frame has.
const relayScript = (origin: string) => `
const frame = document.getElementById("app");
// Only this document may read the clipboard, and vscode.env.clipboard carries no images.
const readImage = async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((name) => name.startsWith("image/"));
      if (type) return await item.getType(type);
    }
  } catch {
    // Refused or empty: nothing to paste.
  }
};
addEventListener("message", (event) => {
  const data = event.data;
  if (!data) return;
  if (event.source === frame.contentWindow) {
    if (event.origin !== ${scriptString(origin)}) return;
    if (data.type === "fork:clipboard-read-image") {
      void readImage().then((image) => {
        frame.contentWindow.postMessage(
          { type: "fork:clipboard-read-result", id: data.id, image },
          ${scriptString(origin)},
        );
      });
    } else if (
      data.type === "t3fork:open-external" ||
      data.type === "fork:clipboard-write" ||
      data.type === "fork:clipboard-read"
    ) {
      vscode.postMessage(data);
    }
  } else if (event.origin === window.origin && data.type === "fork:clipboard-read-result") {
    frame.contentWindow.postMessage(
      { type: data.type, id: data.id, text: data.text },
      ${scriptString(origin)},
    );
  }
});`;

const retryScript = `
document.getElementById("retry")?.addEventListener("click", () => {
  vscode.postMessage({ type: "t3fork:retry" });
});`;

const STATUS_TEXT = {
  loading: "Starting frosty-agy-rtl…",
  error: "frosty-agy-rtl could not start.",
  "other-window":
    "frosty-agy-rtl is open in another window. Close it there or close that window, then retry.",
};

export function renderWebview(view: WebviewView, nonce: string): string {
  const app = view.kind === "app" ? view : undefined;
  const csp = [
    "default-src 'none'",
    ...(app ? [`frame-src ${app.origin}`] : []),
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
  ].join("; ");
  const body =
    view.kind === "app"
      ? `<iframe id="app" title="frosty-agy-rtl" src="${escapeHtml(view.origin)}/#token=${encodeURIComponent(view.token)}" allow="clipboard-read; clipboard-write; local-network-access"></iframe>`
      : `<main>
<p>${escapeHtml(STATUS_TEXT[view.kind])}</p>
${view.kind === "error" ? `<p dir="auto">${escapeHtml(view.message)}</p>` : ""}
${view.kind === "loading" ? "" : `<button id="retry" type="button">Retry</button>`}
<small>An unofficial fork of T3 Code, not affiliated with or endorsed by T3 Tools, Inc.</small>
</main>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
iframe { display: block; border: 0; width: 100%; height: 100%; }
main { padding: 24px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); }
button { padding: 4px 14px; border: 0; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
small { display: block; margin-top: 24px; opacity: 0.7; }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();${app ? relayScript(app.origin) : retryScript}
</script>
</body>
</html>`;
}
