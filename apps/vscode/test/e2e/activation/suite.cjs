// Runs inside the VS Code extension host, started by ../activation.ts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

exports.run = async () => {
  const directory = process.env.E2E_ACTIVATION_DIRECTORY;
  const extension = vscode.extensions.getExtension("internal.frosty-agy-rtl");
  assert.ok(extension, "the extension is not loaded");
  assert.equal(extension.isActive, false, "the extension activated before it was asked for");

  const started = performance.now();
  await extension.activate();
  const activationMs = performance.now() - started;
  await vscode.commands.executeCommand("frosty-agy-rtl.open");
  fs.writeFileSync(path.join(directory, "opened.json"), JSON.stringify({ activationMs }));

  // The driver inspects the panel over DevTools; returning closes VS Code.
  const done = path.join(directory, "done");
  for (let waited = 0; !fs.existsSync(done) && waited < 120_000; waited += 200) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
