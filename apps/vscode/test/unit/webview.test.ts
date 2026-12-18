import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import { parseWebviewMessage, renderWebview } from "../../src/webview.ts";

const ORIGIN = "http://127.0.0.1:4100";
const HOST_ORIGIN = "vscode-webview://panel";

// Runs the document's inline script against a recording window.
function runRelay() {
  const html = renderWebview({ kind: "app", origin: ORIGIN, token: "secret" }, "n0nce");
  const script = html.split(`<script nonce="n0nce">`)[1]!.split("</script>")[0]!;
  const toHost: unknown[] = [];
  const toFrame: unknown[] = [];
  const frame = {
    postMessage: (data: unknown, origin: string) => {
      toFrame.push({ data, origin });
      replied.resolve();
    },
  };
  let listener: (event: unknown) => void = () => {};
  const image = { type: "image/png" };
  const item = { types: ["text/html", "image/png"], getType: async () => image };
  const replied = Promise.withResolvers<void>();
  NodeVM.runInNewContext(script, {
    acquireVsCodeApi: () => ({ postMessage: (data: unknown) => toHost.push(data) }),
    addEventListener: (_type: string, handler: typeof listener) => (listener = handler),
    document: { getElementById: (id: string) => (id === "app" ? { contentWindow: frame } : null) },
    window: { origin: HOST_ORIGIN },
    navigator: { clipboard: { read: async () => [item] } },
  });
  const receive = (source: unknown, origin: string, data: unknown) =>
    listener({ source, origin, data });
  return { html, frame, receive, toHost, toFrame, image, replied: replied.promise };
}

describe("webview", () => {
  it("frames only the pinned origin", () => {
    const { html } = runRelay();
    expect(html).toContain(`default-src 'none'; frame-src ${ORIGIN}; script-src 'nonce-n0nce';`);
    expect(html).toContain(`src="${ORIGIN}/#token=secret"`);
    expect(html).toContain(`allow="clipboard-read; clipboard-write; local-network-access"`);
  });

  it("forwards requests only from the app frame on the pinned origin", () => {
    const { frame, receive, toHost } = runRelay();
    const read = { type: "fork:clipboard-read", id: 1 };
    receive({}, ORIGIN, read);
    receive(frame, "http://evil.invalid", read);
    receive(frame, ORIGIN, { type: "t3fork:retry" });
    expect(toHost).toEqual([]);
    receive(frame, ORIGIN, read);
    expect(toHost).toEqual([read]);
  });

  it("passes clipboard results from the extension to the pinned origin only", () => {
    const { frame, receive, toFrame } = runRelay();
    const result = { type: "fork:clipboard-read-result", id: 1, text: "hi" };
    // The app frame and frames nested in it must not be able to forge a result.
    receive(frame, ORIGIN, result);
    receive({}, "http://preview.invalid", result);
    expect(toFrame).toEqual([]);
    receive({}, HOST_ORIGIN, result);
    expect(toFrame).toEqual([{ data: result, origin: ORIGIN }]);
  });

  it("reads a clipboard image itself and returns it to the pinned origin only", async () => {
    const { frame, receive, toHost, toFrame, image, replied } = runRelay();
    const request = { type: "fork:clipboard-read-image", id: 2 };
    receive(frame, "http://evil.invalid", request);
    receive(frame, ORIGIN, request);
    await replied;
    const data = { type: "fork:clipboard-read-result", id: 2, image };
    expect(toFrame).toEqual([{ data, origin: ORIGIN }]);
    expect(toHost).toEqual([]);
  });

  it("opens only http and https links", () => {
    const open = (url: string) => parseWebviewMessage({ type: "t3fork:open-external", url });
    expect(open("https://example.com/a?b=1")).toEqual({
      type: "t3fork:open-external",
      url: "https://example.com/a?b=1",
    });
    for (const url of ["file:///etc/passwd", "command:workbench.action.terminal.new", "nonsense"]) {
      expect(open(url)).toBeUndefined();
    }
  });

  it("offers retry and states the fork is unofficial when the app is not shown", () => {
    const html = renderWebview({ kind: "error", message: "<boom>" }, "n");
    expect(html).toContain(`id="retry"`);
    expect(html).toContain("unofficial fork");
    expect(html).toContain("&#60;boom&#62;");
    expect(html).not.toContain("<iframe");
  });
});
