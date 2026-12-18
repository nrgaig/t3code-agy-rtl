// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- test harness.
// Hebrew reads right to left where upstream left no `dir`, and code does not (quickstart §2, row rtl.ts).
//   node apps/vscode/test/e2e/rtl.ts --stage <darwin stage dir>
import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";

import { launchBrowser } from "./cdp.mjs";
import { hostEnvironment, makeSandbox, stageArgument, startServer } from "./harness.ts";

const stage = await stageArgument();
const TOOL = `קריאת קובץ ההגדרות של הפרויקט${" לפני שמתחילים לעבוד על השינוי".repeat(6)}`;
const REPLY = [
  "זוהי תשובה בעברית עם מונח באנגלית TypeScript.",
  "",
  "```ts",
  'const greeting = "שלום";',
  "```",
].join("\n");

// The element that directly holds the text, with what the browser computed for it.
const describe = (find: string) => `(() => {
  const element = ${find};
  if (!element) return null;
  const style = getComputedStyle(element);
  return {
    dir: element.getAttribute("dir"),
    directedBelowRoot: !!element.parentElement.closest("[dir]:not(:root)"),
    unicodeBidi: style.unicodeBidi,
    direction: style.direction,
  };
})()`;
const holding = (text: string) =>
  `[...document.querySelectorAll("body *")].find((element) => element.checkVisibility() &&
    [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.includes(${JSON.stringify(text)})))`;

const sandbox = await makeSandbox("rtl");
try {
  const env = hostEnvironment(sandbox, { FAKE_AGY_TOOL: TOOL, FAKE_AGY_REPLY: REPLY });
  const server = await startServer(stage, sandbox, env);
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    // Wide enough for the desktop layout, narrow enough to truncate the tool title.
    browser = await launchBrowser({ directory: sandbox.root, width: 820 });
    const { page } = browser;
    await page.send("Page.navigate", { url: server.url() });
    await page.waitFor("the composer", `!!document.querySelector('[contenteditable="true"]')`);
    await page.click('[contenteditable="true"]');
    await page.type("תריץ את זה");
    await page.waitFor(
      "the send button",
      `document.querySelector('button[aria-label="Submit message"]')?.disabled === false`,
    );
    await page.press("Enter");
    await page.waitFor("the reply", `document.body.innerText.includes("זוהי תשובה")`);
    await page.click("button", "Worked for");
    await page.waitFor("the tool title", `!!(${holding("קריאת")})`);

    const label = await page.evaluate(describe(holding("קריאת")));
    NodeAssert.equal(label.dir, null);
    NodeAssert.equal(label.directedBelowRoot, false, "upstream now directs this label itself");
    NodeAssert.equal(label.unicodeBidi, "plaintext");

    // Truncated, the label still starts at its right edge with its first word.
    const first = await page.evaluate(`(() => {
      const element = ${holding("קריאת")};
      const range = document.createRange();
      range.setStart(element.firstChild, 0);
      range.setEnd(element.firstChild, 1);
      const letter = range.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        truncated: element.scrollWidth > element.clientWidth,
        fromRight: Math.round(box.right - letter.right),
      };
    })()`);
    NodeAssert.equal(first.truncated, true, "the label is not truncated at this width");
    NodeAssert.ok(
      first.fromRight >= -1 && first.fromRight <= 2,
      `the first letter is ${first.fromRight}px from the right edge`,
    );

    const code = await page.evaluate(describe(holding("const")));
    NodeAssert.ok(code, "no code block");
    NodeAssert.notEqual(code.unicodeBidi, "plaintext");
    NodeAssert.equal(code.direction, "ltr");

    // The command palette's search box.
    await page.press("k", process.platform === "darwin" ? 4 : 2);
    await page.waitFor(
      "the command palette",
      `document.activeElement?.tagName === "INPUT" && !document.activeElement.hasAttribute("dir")`,
    );
    await page.type("שלום search");
    const input = await page.evaluate(describe("document.activeElement"));
    NodeAssert.equal(input.unicodeBidi, "plaintext");

    if (process.env.E2E_SHOTS) {
      await page.screenshot(NodePath.join(process.env.E2E_SHOTS, "rtl.png"));
    }
    process.stdout.write("rtl: pass\n");
  } catch (error) {
    if (process.env.E2E_SHOTS) {
      await browser?.page.screenshot(NodePath.join(process.env.E2E_SHOTS, "rtl-failure.png"));
    }
    throw error;
  } finally {
    await browser?.close();
    await server.stop();
  }
} finally {
  await sandbox.remove();
}
