#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- plain Node packaging script.
// Stages one target and packs it into apps/vscode/dist/<name>-<version>-<target>.vsix.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { parseStageArgs, run, stage } from "./stage.ts";

const REQUIRED = [
  "package.json",
  "readme.md",
  "LICENSE.txt",
  "dist/extension.js",
  "server/dist/bin.mjs",
  "server/dist/client/index.html",
  "server/dist/client/fork-embed.js",
  "server/dist/client/fork-rtl.css",
  "server/node_modules/node-pty/package.json",
  "server/node_modules/@ff-labs/fff-node/package.json",
];

const args = parseStageArgs(process.argv.slice(2));
const { out, version, name } = await stage(args);
const dist = NodeURL.fileURLToPath(new URL("../dist/", import.meta.url));
const vsix = NodePath.join(dist, `${name}-${version}-${args.target}.vsix`);
await NodeFSP.mkdir(dist, { recursive: true });

run(
  "npx",
  [
    "-y",
    "@vscode/vsce@4",
    "package",
    "--target",
    args.target,
    "--no-dependencies",
    "--allow-missing-repository",
    "--out",
    vsix,
  ],
  out,
);

const packed = new Set(
  NodeChildProcess.execFileSync("unzip", ["-Z1", vsix], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\n"),
);
const missing = REQUIRED.filter((file) => !packed.has(`extension/${file}`));
if (missing.length > 0) throw new Error(`Missing from ${vsix}: ${missing.join(", ")}`);
const { size } = await NodeFSP.stat(vsix);
process.stdout.write(`${vsix} (${(size / 1024 / 1024).toFixed(1)} MiB), stage in ${out}\n`);
