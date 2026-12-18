// Added to the staged client by scripts/stage.ts; a classic script that runs before the app.
(() => {
  const SETTINGS_KEY = "t3code:client-settings:v1";
  try {
    if (localStorage.getItem(SETTINGS_KEY) === null) {
      const settings = { onboardingCompletedAt: new Date().toISOString() };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    }
  } catch {
    // Storage is unavailable; the app shows its own welcome screen.
  }

  if (window.parent === window) return;

  // The parent's vscode-webview origin is unknown here; the server's frame-ancestors limits it.
  const post = (message) => window.parent.postMessage(message, "*");

  const openExternal = (url) => {
    let parsed;
    try {
      parsed = new URL(String(url), window.location.href);
    } catch {
      return;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      post({ type: "t3fork:open-external", url: parsed.href });
    }
  };

  // The sandbox has no allow-popups, so the native default does nothing. Deciding after dispatch
  // lets the app's handlers cancel first, and still sees clicks whose propagation they stopped.
  window.addEventListener(
    "click",
    (event) => {
      const anchor = event.target?.closest?.('a[target="_blank"]');
      if (!anchor) return;
      setTimeout(() => {
        if (!event.defaultPrevented) openExternal(anchor.href);
      }, 0);
    },
    true,
  );

  // Covers what the web app's openExternal does with a blank tab before navigating it.
  const blankTab = () => ({
    opener: null,
    closed: false,
    close() {
      this.closed = true;
    },
    location: {
      set href(url) {
        openExternal(url);
      },
      assign: openExternal,
      replace: openExternal,
    },
    document: {
      createElement: () => ({
        href: "",
        rel: "",
        click() {
          openExternal(this.href);
        },
      }),
      body: { append() {} },
    },
  });
  window.open = (url) => {
    if (url === undefined || url === "") return blankTab();
    openExternal(url);
    return null;
  };

  // VS Code grants clipboard permission only to the parent frame.
  const reads = new Map();
  let readCount = 0;
  const writeText = (text) => {
    post({ type: "fork:clipboard-write", text: String(text) });
    return Promise.resolve();
  };
  const read = (type) =>
    new Promise((resolve, reject) => {
      const id = ++readCount;
      const timer = setTimeout(() => {
        reads.delete(id);
        reject(new Error("Clipboard read timed out"));
      }, 5000);
      reads.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      post({ type, id });
    });
  const readText = async () => {
    const { text } = await read("fork:clipboard-read");
    return typeof text === "string" ? text : "";
  };
  // Only text can be written through the parent; images are refused like any blocked write.
  const write = async (items) => {
    const item = [...items].find((entry) => entry.types.includes("text/plain"));
    if (!item) throw new Error("Only text can be copied here");
    await writeText(await (await item.getType("text/plain")).text());
  };
  if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: {} });
  for (const [name, value] of Object.entries({ writeText, readText, write })) {
    Object.defineProperty(navigator.clipboard, name, { configurable: true, value });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (data?.type !== "fork:clipboard-read-result") return;
    const settle = reads.get(data.id);
    if (!settle) return;
    reads.delete(data.id);
    settle(data);
  });

  // On macOS the edit shortcuts belong to VS Code's menu and never reach this frame.
  // Elsewhere the browser handles them natively.
  if (!/Mac/.test(navigator.platform)) return;

  const selectedText = (target) =>
    typeof target?.selectionStart === "number"
      ? target.value.slice(target.selectionStart, target.selectionEnd)
      : String(window.getSelection() ?? "");

  const paste = async (target) => {
    const text = await readText();
    if (!target) return;
    const clipboardData = new DataTransfer();
    if (text) {
      clipboardData.setData("text/plain", text);
    } else {
      // A screenshot has no text. Text wins otherwise: a copied file also carries its icon.
      const { image } = await read("fork:clipboard-read-image");
      if (!image) return;
      const name = `image.${image.type.slice("image/".length)}`;
      clipboardData.items.add(new File([image], name, { type: image.type }));
    }
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    // Editors take the event themselves; plain fields need the text inserted.
    if (target.dispatchEvent(event) && text && document.activeElement === target) {
      document.execCommand("insertText", false, text);
    }
  };

  // The terminal reads the clipboard in its own keydown handler; pasting again would double it.
  let readsBeforeKey = 0;
  window.addEventListener(
    "keydown",
    () => {
      readsBeforeKey = readCount;
    },
    true,
  );
  window.addEventListener("keydown", (event) => {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    const code = event.code;
    // `code` covers layouts such as Hebrew, where `key` is not a Latin letter.
    const is = (letter) =>
      key === letter || (!/^[a-z]$/.test(key) && code === `Key${letter.toUpperCase()}`);
    const command = is("c") ? "copy" : is("x") ? "cut" : is("v") ? "paste" : null;
    if (!command || event.defaultPrevented) return;
    event.preventDefault();
    const target = document.activeElement;
    if (command === "paste") {
      if (readCount === readsBeforeKey) void paste(target).catch(() => {});
      return;
    }
    // execCommand runs the app's own copy handlers and keeps rich formats.
    if (document.execCommand(command)) return;
    const text = selectedText(target);
    if (!text) return;
    void writeText(text);
    if (command === "cut") document.execCommand("delete");
  });
})();
