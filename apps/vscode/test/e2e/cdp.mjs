// A small Chrome DevTools Protocol client over Node's WebSocket; no dependencies.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `probe` until it returns a truthy value. */
export async function until(what, probe, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let failure;
  while (Date.now() < end) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      failure = error;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}${failure ? `: ${failure.message}` : ""}`);
}

async function open(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`Could not connect to ${url}`));
  });
  let lastId = 0;
  const pending = new Map();
  const listeners = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) {
      for (const listener of listeners) listener(message);
      return;
    }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request?.reject(new Error(`${request.method}: ${message.error.message}`));
    else request?.resolve(message.result);
  };
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(new Error("DevTools closed"));
    pending.clear();
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`No reply to ${method}`));
      }, 30_000);
      pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, listeners, close: () => socket.close() };
}

const KEYS = {
  Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { code: "Tab", windowsVirtualKeyCode: 9 },
  Backspace: { code: "Backspace", windowsVirtualKeyCode: 8 },
};

/** Drives one target: a page, or a frame that has its own target. */
export async function attach(connection, targetId) {
  const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
  const events = [];
  // The target and its workers.
  const sessions = new Set([sessionId]);
  connection.listeners.push((message) => {
    if (!sessions.has(message.sessionId)) return;
    events.push(message);
    if (message.method === "Target.attachedToTarget") {
      sessions.add(message.params.sessionId);
      connection.send("Network.enable", {}, message.params.sessionId).catch(() => {});
    }
  });
  const send = (method, params) => connection.send(method, params, sessionId);
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Log.enable");

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  };

  // The first visible element matching `selector`, and `text` in its label when given.
  const find = (
    selector,
    text,
  ) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(
    (element) => element.getBoundingClientRect().width > 0 && element.checkVisibility() &&
      (${JSON.stringify(text ?? null)} === null ||
        (element.getAttribute("aria-label") || element.innerText || "").trim().includes(${JSON.stringify(text ?? "")})))`;

  const click = async (selector, text, timeoutMs) => {
    const point = await until(
      `${selector}${text ? ` "${text}"` : ""}`,
      () =>
        evaluate(`(() => {
          const element = ${find(selector, text)};
          if (!element) return null;
          element.scrollIntoView({ block: "center", inline: "center" });
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 };
        })()`),
      timeoutMs,
    );
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
  };

  return {
    send,
    events,
    evaluate,
    click,
    waitFor: (what, expression, timeoutMs) => until(what, () => evaluate(expression), timeoutMs),
    hasText: (text) => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`),
    type: (text) => send("Input.insertText", { text }),
    press: async (key, modifiers = 0) => {
      const definition = KEYS[key] ?? {
        code: `Key${key.toUpperCase()}`,
        windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
      };
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, modifiers, ...definition });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers, ...definition });
    },
    screenshot: async (file) => {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      await NodeFSP.writeFile(file, Buffer.from(data, "base64"));
    },
  };
}

export async function connect(port) {
  const version = await until("DevTools", async () =>
    (await fetch(`http://127.0.0.1:${port}/json/version`)).json(),
  );
  const connection = await open(version.webSocketDebuggerUrl);
  const targets = async () =>
    (await connection.send("Target.getTargets", { filter: [{}] })).targetInfos;
  return { connection, targets, attach: (targetId) => attach(connection, targetId) };
}

const BROWSERS = [
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
];

/**
 * Starts a headless Chromium with its own profile. Every host but loopback resolves to nothing,
 * so a request the app's policy lets through fails instead of leaving the machine.
 */
export async function launchBrowser({
  binary = process.env.CHROME_BINARY,
  directory,
  width = 1280,
  height = 860,
}) {
  binary ??= BROWSERS.find((file) => NodeFS.existsSync(file));
  if (!binary) throw new Error("Set CHROME_BINARY to a Chromium or Chrome executable");
  const profile = NodePath.join(directory, "browser-profile");
  // A previous run's file would name a port nobody listens on.
  const portFile = NodePath.join(profile, "DevToolsActivePort");
  await NodeFSP.rm(portFile, { force: true });
  const child = NodeChildProcess.spawn(
    binary,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--use-mock-keychain",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { env: { ...process.env, HOME: directory }, stdio: "ignore" },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const close = async () => {
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(force);
  };
  try {
    const port = await until("the browser's DevTools port", async () =>
      Number((await NodeFSP.readFile(portFile, "utf8")).split("\n")[0]),
    );
    const browser = await connect(port);
    const target = await until("a page", async () =>
      (await browser.targets()).find((info) => info.type === "page"),
    );
    const page = await browser.attach(target.targetId);
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    return {
      page,
      close: async () => {
        browser.connection.close();
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
