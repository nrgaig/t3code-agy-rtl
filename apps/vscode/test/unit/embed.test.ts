// oxlint-disable effecttsgo/node-builtin-import -- the extension host side bundles no Effect.
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

// `effect` only resolves from a workspace package, and apps/vscode is not one.
import * as Schema from "../../../../packages/contracts/node_modules/effect/dist/Schema.js";
import { ClientSettingsSchema } from "../../../../packages/contracts/src/settings.ts";

const SCRIPT = NodeFS.readFileSync(new URL("../../overlay/fork-embed.js", import.meta.url), "utf8");
const SETTINGS_KEY = "t3code:client-settings:v1";

type Listener = (event: any) => void;
const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

/** Runs the script against a window that records what it sends to its parent. */
function load({ framed = true, platform = "MacIntel", stored = null as string | null } = {}) {
  const storage = new Map(stored === null ? [] : [[SETTINGS_KEY, stored]]);
  const listeners: Array<{ type: string; capture: boolean; listener: Listener }> = [];
  const posted: any[] = [];
  const commands: unknown[][] = [];
  const pasted: string[] = [];
  const pastedFiles: unknown[] = [];
  const firstPaste = Promise.withResolvers<void>();
  const imageRequest = Promise.withResolvers<void>();
  const timers = new Map<number, () => void>();
  let timerCount = 0;
  const commandResults = new Map<string, boolean>();
  const parent = {
    postMessage: (data: any) => {
      posted.push(data);
      if (data.type === "fork:clipboard-read-image") imageRequest.resolve();
    },
  };
  const window: any = {
    location: { href: "http://127.0.0.1:4100/chat" },
    getSelection: () => "selected words",
    addEventListener: (type: string, listener: Listener, capture = false) =>
      listeners.push({ type, capture, listener }),
    open: () => "native",
  };
  window.parent = framed ? parent : window;
  const activeElement = {
    // An editor that handles paste cancels it; a plain field does not.
    handlesPaste: false,
    dispatchEvent(event: any) {
      pasted.push(event.clipboardData.getData("text/plain"));
      pastedFiles.push(...event.clipboardData.files);
      firstPaste.resolve();
      return !this.handlesPaste;
    },
  };
  const navigator: any = { platform, clipboard: {} };

  NodeVM.runInNewContext(SCRIPT, {
    window,
    navigator,
    URL,
    setTimeout: (callback: () => void) => {
      timers.set(++timerCount, callback);
      return timerCount;
    },
    clearTimeout: (id: number) => timers.delete(id),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    document: {
      activeElement,
      execCommand: (...args: unknown[]) => {
        commands.push(args);
        return commandResults.get(args[0] as string) ?? true;
      },
    },
    File: class {
      name: string;
      type: string;
      constructor(_parts: unknown[], name: string, init: { type: string }) {
        this.name = name;
        this.type = init.type;
      }
    },
    DataTransfer: class {
      private text = "";
      files: unknown[] = [];
      items = { add: (file: unknown) => this.files.push(file) };
      setData(_type: string, value: string) {
        this.text = value;
      }
      getData() {
        return this.text;
      }
    },
    ClipboardEvent: class {
      clipboardData: unknown;
      constructor(_type: string, init: { clipboardData: unknown }) {
        this.clipboardData = init.clipboardData;
      }
    },
  });

  const emit = (type: string, event: any) => {
    for (const capture of [true, false]) {
      for (const entry of listeners) {
        if (entry.type === type && entry.capture === capture) entry.listener(event);
      }
    }
    return event;
  };
  const press = (key: string, extra: Record<string, unknown> = {}) => {
    const event = {
      key,
      code: `Key${key.toUpperCase()}`,
      metaKey: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    return emit("keydown", event);
  };
  const click = (href: string | null) => {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      target: { closest: () => (href === null ? null : { href }) },
    };
    return emit("click", event);
  };
  const reply = (text: string, source: unknown = parent) => {
    const id = posted.findLast((message) => message.type === "fork:clipboard-read").id;
    emit("message", { source, data: { type: "fork:clipboard-read-result", id, text } });
  };
  const replyImage = (image: { type: string }) => {
    const id = posted.findLast((message) => message.type === "fork:clipboard-read-image").id;
    emit("message", { source: parent, data: { type: "fork:clipboard-read-result", id, image } });
  };
  const runTimers = () => {
    for (const callback of timers.values()) callback();
    timers.clear();
  };
  return {
    activeElement,
    click,
    commandResults,
    commands,
    // Resolves in a later turn than the insertion that follows the paste event.
    firstPaste: firstPaste.promise,
    imageRequest: imageRequest.promise,
    listeners,
    navigator,
    pasted,
    pastedFiles,
    posted,
    press,
    reply,
    replyImage,
    runTimers,
    storage,
    window,
  };
}

describe("fork-embed onboarding", () => {
  it("marks the welcome wizard done with settings the app decodes", () => {
    const { storage } = load({ framed: false });
    const settings = decodeClientSettings(JSON.parse(storage.get(SETTINGS_KEY)!));
    expect(settings.onboardingCompletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("leaves saved settings alone", () => {
    expect(load({ stored: "{}" }).storage.get(SETTINGS_KEY)).toBe("{}");
  });

  it("changes nothing else outside a frame", () => {
    const { listeners, window } = load({ framed: false });
    expect(listeners).toEqual([]);
    expect(window.open()).toBe("native");
  });
});

describe("fork-embed links", () => {
  it("sends blank-target clicks to the parent unless the app cancels them", () => {
    const { click, posted, runTimers } = load();
    click("https://example.com/a");
    click("https://example.com/handled").preventDefault();
    click("blob:http://127.0.0.1:4100/file");
    click(null);
    runTimers();
    expect(posted).toEqual([{ type: "t3fork:open-external", url: "https://example.com/a" }]);
  });

  it("forwards only web URLs from window.open", () => {
    const { posted, window } = load();
    window.open("https://example.com/b", "_blank", "noopener");
    window.open("about:blank", "popout", "popup");
    window.open("javascript:alert(1)");
    expect(posted).toEqual([{ type: "t3fork:open-external", url: "https://example.com/b" }]);
  });

  // The steps of `openExternal` in apps/web/src/localApi.ts.
  it("supports the blank tab the app opens before navigating", () => {
    const { posted, window } = load();
    const opened = window.open("", "_blank");
    opened.opener = null;
    const link = opened.document.createElement("a");
    link.href = "https://example.com/c";
    link.rel = "noreferrer";
    opened.document.body.append(link);
    link.click();
    window.open("", "_blank").location.href = "https://example.com/d";
    expect(posted.map((message) => message.url)).toEqual([
      "https://example.com/c",
      "https://example.com/d",
    ]);
  });
});

describe("fork-embed clipboard", () => {
  it("writes and reads through the parent only", async () => {
    const { navigator, posted, reply } = load();
    await navigator.clipboard.writeText("out");
    const read = navigator.clipboard.readText();
    reply("forged", {});
    reply("in");
    await expect(read).resolves.toBe("in");
    expect(posted).toEqual([
      { type: "fork:clipboard-write", text: "out" },
      { type: "fork:clipboard-read", id: 1 },
    ]);
  });

  it("writes the plain text of a rich item", async () => {
    const { navigator, posted } = load();
    const item = {
      types: ["text/html", "text/plain"],
      getType: async () => ({ text: async () => "plain" }),
    };
    await navigator.clipboard.write([item]);
    await expect(navigator.clipboard.write([{ types: ["image/png"] }])).rejects.toThrow("text");
    expect(posted).toEqual([{ type: "fork:clipboard-write", text: "plain" }]);
  });

  it("runs copy and cut in the frame and falls back to the parent", () => {
    const { commandResults, commands, posted, press } = load();
    expect(press("c").defaultPrevented).toBe(true);
    commandResults.set("cut", false);
    press("x");
    expect(commands).toEqual([["copy"], ["cut"], ["delete"]]);
    expect(posted).toEqual([{ type: "fork:clipboard-write", text: "selected words" }]);
  });

  it("pastes into a plain field once", async () => {
    const { commands, firstPaste, pasted, press, reply } = load();
    // A Hebrew layout reports the Hebrew letter; the physical key still pastes.
    press("ה", { code: "KeyV" });
    reply("shalom");
    await firstPaste;
    expect(pasted).toEqual(["shalom"]);
    expect(commands).toEqual([["insertText", false, "shalom"]]);
  });

  it("pastes a screenshot as a file when the clipboard holds no text", async () => {
    const { commands, firstPaste, imageRequest, pastedFiles, press, reply, replyImage } = load();
    press("v");
    reply("");
    await imageRequest;
    replyImage({ type: "image/png" });
    await firstPaste;
    expect(pastedFiles).toMatchObject([{ name: "image.png", type: "image/png" }]);
    expect(commands).toEqual([]);
  });

  it("leaves insertion to an editor that handles the paste", async () => {
    const { activeElement, commands, firstPaste, press, reply } = load();
    activeElement.handlesPaste = true;
    press("v");
    reply("text");
    await firstPaste;
    expect(commands).toEqual([]);
  });

  it("does not paste again when the app read the clipboard for the same key", async () => {
    const { listeners, navigator, posted, press } = load();
    // The terminal's own handler runs on the element, before the window's bubble listener.
    listeners.splice(listeners.length - 1, 0, {
      type: "keydown",
      capture: false,
      listener: () => void navigator.clipboard.readText().catch(() => {}),
    });
    press("v");
    expect(posted.filter((message) => message.type === "fork:clipboard-read")).toHaveLength(1);
  });

  it("leaves shortcuts to the browser outside macOS", () => {
    const { commands, press } = load({ platform: "Linux x86_64" });
    expect(press("c", { metaKey: false, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(commands).toEqual([]);
  });
});
