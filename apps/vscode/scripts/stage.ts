#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- plain Node packaging script.
// Lays out the extension for one target in a directory outside the repo (contracts §1, §6).
// Expects a finished server build: APP_VERSION=<tag> vp run --filter t3 build
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import rootPackageJson from "../../../package.json" with { type: "json" };
import serverPackageJson from "../../server/package.json" with { type: "json" };
import {
  createStagePatchedDependencies,
  createStageWorkspaceConfig,
  resolveFffNativeDependencies,
} from "../../../scripts/build-desktop-artifact.ts";
import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "../../../scripts/lib/resolve-catalog.ts";
import { assertBranded, brandClient, brandServer } from "./brand.ts";

const REPO = NodeURL.fileURLToPath(new URL("../../../", import.meta.url));
const APP = NodePath.join(REPO, "apps/vscode");

const TARGETS = {
  "linux-x64": { platform: "linux", arch: "x64" },
  "darwin-arm64": { platform: "mac", arch: "arm64" },
} as const;
export type Target = keyof typeof TARGETS;

const CSP =
  "img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:";

export function run(command: string, args: ReadonlyArray<string>, cwd: string): void {
  const env = { ...process.env };
  // Set by an outer `npx -c`; a nested npx would read them as its own arguments.
  delete env.npm_config_call;
  delete env.npm_config_package;
  const result = NodeChildProcess.spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status ?? result.signal})`);
  }
}

function output(command: string, args: ReadonlyArray<string>, env = process.env): string {
  return NodeChildProcess.execFileSync(command, args, {
    cwd: REPO,
    env,
    encoding: "utf8",
  }).trim();
}

export function parseStageArgs(argv: ReadonlyArray<string>) {
  const { values } = NodeUtil.parseArgs({
    args: [...argv],
    options: { target: { type: "string" }, out: { type: "string" } },
  });
  const target = values.target;
  if (target !== "linux-x64" && target !== "darwin-arm64") {
    throw new Error("--target must be linux-x64 or darwin-arm64");
  }
  return { target: target satisfies Target, out: values.out };
}

export function releaseVersion(): string {
  const tag = output("git", [
    "describe",
    "--tags",
    "--abbrev=0",
    "--match",
    "v[0-9]*",
    "--exclude",
    "*-*",
  ]);
  return tag.slice(1);
}

async function prepareOutDir(requested: string | undefined, name: string): Promise<string> {
  if (requested === undefined) {
    return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${name}-stage-`));
  }
  const out = NodePath.resolve(requested);
  if (!NodePath.relative(REPO, out).startsWith("..")) {
    throw new Error("--out must be outside the repository");
  }
  const existing = await NodeFSP.readdir(out).catch(() => []);
  if (existing.length > 0) {
    // Only an earlier stage is replaced.
    const manifest = await NodeFSP.readFile(NodePath.join(out, "package.json"), "utf8").catch(
      () => "{}",
    );
    if (JSON.parse(manifest).name !== name) throw new Error(`--out is not empty: ${out}`);
    await NodeFSP.rm(out, { recursive: true, force: true });
  }
  await NodeFSP.mkdir(out, { recursive: true });
  return out;
}

/** The build stamps the version; a stale or unversioned one must not be packaged. */
async function checkServerBuild(version: string): Promise<void> {
  const entry = NodePath.join(REPO, "apps/server/dist/bin.mjs");
  await NodeFSP.access(NodePath.join(REPO, "apps/server/dist/client/index.html"));
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vscode-version-"));
  try {
    const reported = output(process.execPath, [entry, "--version"], {
      ...process.env,
      HOME: home,
      T3CODE_HOME: home,
    });
    if (!reported.includes(version)) {
      throw new Error(`Server build is ${reported}; rebuild with APP_VERSION=${version}`);
    }
  } finally {
    await NodeFSP.rm(home, { recursive: true, force: true });
  }
}

async function bundleExtension(out: string): Promise<void> {
  const dist = NodePath.join(out, "dist");
  run(
    NodePath.join(REPO, "node_modules/.bin/vp"),
    [
      "pack",
      NodePath.join(APP, "src/extension.ts"),
      "--no-config",
      "--format",
      "cjs",
      "--platform",
      "node",
      "--out-dir",
      dist,
      "--deps.never-bundle",
      "vscode",
    ],
    APP,
  );
  const files = await NodeFSP.readdir(dist);
  if (!files.includes("extension.js")) {
    await NodeFSP.rename(NodePath.join(dist, "extension.cjs"), NodePath.join(dist, "extension.js"));
  }
  const left = await NodeFSP.readdir(dist);
  if (left.join() !== "extension.js") throw new Error(`Unexpected bundle output: ${left.join()}`);
}

const copyWithoutSourceMaps = (from: string, to: string, skip?: string) =>
  NodeFSP.cp(from, to, {
    recursive: true,
    filter: (source) => !source.endsWith(".map") && source !== skip,
  });

async function installServerDependencies(serverDir: string, target: Target, version: string) {
  const { platform, arch } = TARGETS[target];
  // `yaml` belongs to the server package; this folder has no dependencies of its own.
  const requireFromServer = NodeModule.createRequire(
    NodePath.join(REPO, "apps/server/package.json"),
  );
  const workspace = requireFromServer("yaml").parse(
    await NodeFSP.readFile(NodePath.join(REPO, "pnpm-workspace.yaml"), "utf8"),
  );
  const dependencies = {
    ...selectCliRuntimeExternalDependencies(
      resolveCatalogDependencies(serverPackageJson.dependencies, workspace.catalog, "apps/server"),
    ),
    ...resolveFffNativeDependencies(
      platform,
      arch,
      serverPackageJson.dependencies["@ff-labs/fff-node"],
    ),
  };
  const patchedDependencies = createStagePatchedDependencies(
    workspace.patchedDependencies,
    dependencies,
  );
  const config = createStageWorkspaceConfig({
    platform,
    arch,
    allowBuilds: workspace.allowBuilds,
    patchedDependencies,
    overrides: resolveCatalogDependencies(workspace.overrides, workspace.catalog, "apps/server"),
  });
  const packageJson = {
    name: "server",
    version,
    private: true,
    type: "module",
    packageManager: rootPackageJson.packageManager,
    dependencies,
  };
  await NodeFSP.writeFile(
    NodePath.join(serverDir, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
  );
  // JSON is valid YAML. Hoisted, because a .vsix cannot carry pnpm's symlink layout.
  await NodeFSP.writeFile(
    NodePath.join(serverDir, "pnpm-workspace.yaml"),
    JSON.stringify({ ...config, nodeLinker: "hoisted" }, null, 2),
  );
  for (const patch of Object.values(patchedDependencies)) {
    await NodeFSP.mkdir(NodePath.join(serverDir, NodePath.dirname(patch)), { recursive: true });
    await NodeFSP.copyFile(NodePath.join(REPO, patch), NodePath.join(serverDir, patch));
  }
  run("npx", ["-y", "-p", rootPackageJson.packageManager, "pnpm", "install", "--prod"], serverDir);
  for (const leftover of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "patches"]) {
    await NodeFSP.rm(NodePath.join(serverDir, leftover), { recursive: true, force: true });
  }
}

/** The OS and CPU an executable file is built for, or undefined when it is not one. */
export function nativeTarget(header: Uint8Array): string | undefined {
  if (header.length < 20) return undefined;
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const magic = view.getUint32(0);
  if (magic === 0x7f454c46) {
    const machine = view.getUint16(18, true);
    return machine === 62 ? "linux-x64" : machine === 183 ? "linux-arm64" : "linux-other";
  }
  if (magic === 0xcffaedfe) {
    const cpu = view.getUint32(4, true);
    return cpu === 0x0100000c ? "darwin-arm64" : "darwin-x64";
  }
  // Java class files share the fat binary magic but carry a large version number here.
  if (magic === 0xcafebabe && view.getUint32(4) < 20) return "darwin-universal";
  return header[0] === 0x4d && header[1] === 0x5a ? "win32" : undefined;
}

const runsOn = (built: string, target: Target) =>
  built === target || (built === "darwin-universal" && target === "darwin-arm64");

async function readHeader(file: string): Promise<Uint8Array> {
  const handle = await NodeFSP.open(file);
  try {
    const { buffer, bytesRead } = await handle.read(new Uint8Array(20), 0, 20, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Drops symlinks, build metadata, typings and other platforms' binaries from the install. */
async function pruneNodeModules(nodeModules: string, target: Target): Promise<void> {
  for (const name of [".bin", ".pnpm", ".modules.yaml", ".pnpm-workspace-state-v1.json"]) {
    await NodeFSP.rm(NodePath.join(nodeModules, name), { recursive: true, force: true });
  }
  const entries = await NodeFSP.readdir(nodeModules, { recursive: true, withFileTypes: true });
  const kept: string[] = [];
  for (const entry of entries) {
    const file = NodePath.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) await NodeFSP.rm(file, { force: true });
    if (!entry.isFile()) continue;
    if (/\.(?:map|d\.ts|d\.mts|d\.cts|pdb)$/.test(entry.name)) {
      await NodeFSP.rm(file);
      continue;
    }
    const built = nativeTarget(await readHeader(file));
    if (built === undefined) continue;
    if (!runsOn(built, target)) {
      await NodeFSP.rm(file);
      continue;
    }
    // node-pty runs its macOS spawn helper directly.
    if (entry.name === "spawn-helper") await NodeFSP.chmod(file, 0o755);
    kept.push(NodePath.relative(nodeModules, file));
  }
  for (const needed of ["node-pty/", "@ff-labs/fff-bin-", "ffi-rs-", "koffi"]) {
    if (!kept.some((file) => file.includes(needed))) {
      throw new Error(`No ${target} binary for ${needed} in the staged install`);
    }
  }
}

async function editHtml(client: string): Promise<void> {
  const index = NodePath.join(client, "index.html");
  let html = await NodeFSP.readFile(index, "utf8");
  const insert = (marker: string, replacement: string) => {
    if (html.split(marker).length !== 2) throw new Error(`Expected one ${marker} in index.html`);
    html = html.replace(marker, () => replacement);
  };
  insert(
    "<head>",
    `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />\n    <script src="/fork-embed.js"></script>`,
  );
  insert("</head>", `  <link rel="stylesheet" href="/fork-rtl.css" />\n  </head>`);
  await NodeFSP.writeFile(index, html);
  for (const name of ["fork-embed.js", "fork-rtl.css"]) {
    await NodeFSP.copyFile(NodePath.join(APP, "overlay", name), NodePath.join(client, name));
  }
}

/** TRADEMARK.md: a fork has to say prominently that it is unofficial. */
async function assertAttribution(out: string): Promise<void> {
  for (const file of ["package.json", "README.md"]) {
    const text = (await NodeFSP.readFile(NodePath.join(out, file), "utf8")).replace(/[*\s]+/g, " ");
    if (!/unofficial fork/i.test(text) || !/not affiliated/i.test(text)) {
      throw new Error(`${file} no longer says this is an unofficial, unaffiliated fork`);
    }
  }
}

export async function stage(input: { readonly target: Target; readonly out?: string | undefined }) {
  const manifest = JSON.parse(
    await NodeFSP.readFile(NodePath.join(APP, "extension.manifest.json"), "utf8"),
  );
  const version = releaseVersion();
  await checkServerBuild(version);
  const out = await prepareOutDir(input.out, manifest.name);

  await NodeFSP.writeFile(
    NodePath.join(out, "package.json"),
    `${JSON.stringify({ ...manifest, version, icon: "media/icon.png" }, null, 2)}\n`,
  );
  await NodeFSP.copyFile(NodePath.join(REPO, "LICENSE"), NodePath.join(out, "LICENSE"));
  await NodeFSP.copyFile(NodePath.join(APP, "README.md"), NodePath.join(out, "README.md"));
  await NodeFSP.cp(NodePath.join(APP, "media"), NodePath.join(out, "media"), { recursive: true });
  // Without this vsce leaves every node_modules folder out.
  await NodeFSP.writeFile(NodePath.join(out, ".vscodeignore"), "!server/node_modules/**\n");
  await bundleExtension(out);

  const serverDir = NodePath.join(out, "server");
  const serverDist = NodePath.join(REPO, "apps/server/dist");
  const client = NodePath.join(serverDir, "dist/client");
  await copyWithoutSourceMaps(
    serverDist,
    NodePath.join(serverDir, "dist"),
    NodePath.join(serverDist, "client"),
  );
  await copyWithoutSourceMaps(NodePath.join(serverDist, "client"), client);
  const branded = await brandClient(client, NodePath.join(APP, "overlay/brand"));
  const server = await brandServer(NodePath.join(serverDir, "dist"));
  await editHtml(client);
  // After the overlays, so that nothing staged says the upstream name.
  await assertBranded(NodePath.join(serverDir, "dist"));
  await assertBranded(NodePath.join(out, "dist"));
  await assertAttribution(out);
  process.stdout.write(
    `Renamed ${branded.texts} client and ${server.texts} server texts; re-keyed ${branded.translations} translations\n`,
  );

  await installServerDependencies(serverDir, input.target, version);
  await pruneNodeModules(NodePath.join(serverDir, "node_modules"), input.target);
  return { out, version, name: manifest.name as string };
}

if (import.meta.main) {
  const result = await stage(parseStageArgs(process.argv.slice(2)));
  process.stdout.write(`Staged ${result.name} ${result.version} in ${result.out}\n`);
}
