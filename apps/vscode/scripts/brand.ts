// oxlint-disable effecttsgo/node-builtin-import -- plain Node packaging script.
// Gives the built web client and server this fork's name and icons (contracts §6.3).
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { parseSync } from "vite-plus";

import { mentioning, PRODUCT_NAME, renameText, renameTree, splice } from "./brand-text.ts";

export { assertBranded, PRODUCT_NAME, renameText } from "./brand-text.ts";

const WEB = NodeURL.fileURLToPath(new URL("../../web/", import.meta.url));
/** The English message behind each catalog key. */
const ENGLISH = NodePath.join(WEB, "src/i18n/translations/en.json");

const ICON_FILES = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "icon-192x192.png",
  "icon-512x512.png",
];
// Upstream artwork the app imports, which the build emits under a hashed name.
const BUNDLED_ICON = /^t3-.*apple-touch-180-.*\.png$/;

interface Mark {
  readonly label: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

/** The wordmark and the text drawn beside it: code shapes, so matched as written. */
function markRules(glyph: { readonly viewBox: string; readonly path: string }): Mark[] {
  return [
    {
      label: "wordmark path",
      pattern: /M33\.4509 93V47\.56[\d A-Za-z.]*Z/g,
      replacement: glyph.path,
    },
    {
      label: "wordmark viewBox",
      pattern: /15\.5309 37 94\.3941 56\.96/g,
      replacement: glyph.viewBox,
    },
    {
      label: "wordmark label",
      pattern: /"aria-label":`T3`/g,
      replacement: `"aria-label":\`${PRODUCT_NAME}\``,
    },
    // The two places that spell the second half of the name beside the wordmark.
    {
      label: "sidebar wordmark text",
      pattern:
        /(items-baseline gap-1 text-sm font-medium tracking-tight`,children:\[[^\]]{0,200}?children:)`Code`/g,
      replacement: `$1\`${PRODUCT_NAME}\``,
    },
    {
      label: "page wordmark text",
      pattern: /(className:`text-lg font-medium tracking-tight`,children:)`Code`/g,
      replacement: `$1\`${PRODUCT_NAME}\``,
    },
  ];
}

async function readGlyph(brandDir: string) {
  const svg = await NodeFSP.readFile(NodePath.join(brandDir, "glyph.svg"), "utf8");
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  const path = /\sd="([^"]+)"/.exec(svg)?.[1];
  if (!viewBox || !path) throw new Error("glyph.svg needs a viewBox and one path");
  return { viewBox, path };
}

/** The catalog hash function the web app's own translation library uses. */
async function catalogHash(): Promise<(message: unknown) => string> {
  const web = NodeModule.createRequire(NodePath.join(WEB, "package.json"));
  const gt = NodeModule.createRequire(web.resolve("gt-react"));
  const { hashSource } = await import(
    NodeURL.pathToFileURL(gt.resolve("generaltranslation/id")).href
  );
  return (message) => hashSource({ source: message, dataFormat: "MESSAGE_TREE" });
}

const renameMessage = (message: unknown): unknown => {
  if (typeof message === "string") return renameText(message);
  if (Array.isArray(message)) return message.map(renameMessage);
  if (message && typeof message === "object") {
    return Object.fromEntries(
      Object.entries(message).map(([key, value]) => [key, renameMessage(value)]),
    );
  }
  return message;
};

/** Old catalog key to new, for the messages that are looked up by hashing the English text. */
export async function renamedKeys(english = ENGLISH): Promise<Map<string, string>> {
  const hash = await catalogHash();
  const messages: Record<string, unknown> = JSON.parse(await NodeFSP.readFile(english, "utf8"));
  const keys = new Map<string, string>();
  for (const [key, message] of Object.entries(messages)) {
    const renamed = renameMessage(message);
    // Other keys are fixed in the code at build time and do not change with the text.
    if (JSON.stringify(renamed) === JSON.stringify(message) || hash(message) !== key) continue;
    keys.set(key, hash(renamed));
  }
  return keys;
}

/** Files each translation under the renamed English too, so it is still found. */
async function addCatalogKeys(clientDir: string, keys: ReadonlyMap<string, string>) {
  const added = new Set<string>();
  const anyKey = new RegExp([...keys.keys()].join("|"));
  for await (const { file, source } of mentioning(clientDir)) {
    if (!file.endsWith(".js") || !anyKey.test(source)) continue;
    const edits: Array<{ start: number; end: number; text: string }> = [];
    const visit = (node: any): void => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (node.type === "Property" && !node.computed) {
        const next = keys.get(node.key.name ?? node.key.value);
        if (next !== undefined) {
          const value = source.slice(node.value.start, node.value.end);
          edits.push({ start: node.start, end: node.start, text: `"${next}":${value},` });
          added.add(next);
        }
      }
      for (const child of Object.values(node)) visit(child);
    };
    visit(parseSync(NodePath.basename(file), source).program);
    if (edits.length > 0) await NodeFSP.writeFile(file, splice(source, edits));
  }
  return added.size;
}

function expect(what: string, labels: ReadonlyArray<string>, seen: ReadonlySet<string>) {
  const missing = labels.filter((label) => !seen.has(label));
  if (missing.length > 0) {
    throw new Error(`Branding found nothing to replace for: ${missing.join(", ")} (${what})`);
  }
}

/** Fails if any expected piece of upstream branding is not where it was. */
export async function brandClient(
  clientDir: string,
  brandDir: string,
  english = ENGLISH,
): Promise<{ readonly texts: number; readonly translations: number }> {
  const marks = markRules(await readGlyph(brandDir));
  const seen = new Set<string>();
  const entries = await NodeFSP.readdir(clientDir, { recursive: true, withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    if (BUNDLED_ICON.test(entry.name)) {
      await NodeFSP.copyFile(NodePath.join(brandDir, "apple-touch-icon.png"), file);
      seen.add("bundled app icon");
    } else if (/^t3-.*\.(?:png|svg|ico)$/.test(entry.name)) {
      throw new Error(`Unbranded upstream artwork in the client: ${entry.name}`);
    }
    if (!entry.name.endsWith(".js")) continue;
    const source = await NodeFSP.readFile(file, "utf8");
    let marked = source;
    for (const mark of marks) {
      const next = marked.replace(mark.pattern, mark.replacement);
      if (next !== marked) seen.add(mark.label);
      marked = next;
    }
    if (marked !== source) await NodeFSP.writeFile(file, marked);
  }

  // Before the text is renamed: the old keys are what the catalog is read by.
  const translations = await addCatalogKeys(clientDir, await renamedKeys(english));
  const renamed = await renameTree(clientDir);
  expect(
    "client",
    [
      "bundled app icon",
      ...marks.map((mark) => mark.label),
      "product name",
      "product name in links",
      "relay name",
      "insight marker",
    ],
    new Set([...seen, ...renamed.seen]),
  );
  if (translations === 0) throw new Error("Branding found no translation catalog to re-key");
  for (const name of ICON_FILES) {
    const target = NodePath.join(clientDir, name);
    // Throws when upstream stops shipping the icon, so a new one cannot slip in unbranded.
    await NodeFSP.access(target);
    await NodeFSP.copyFile(NodePath.join(brandDir, name), target);
  }
  return { texts: renamed.texts.size, translations };
}

/** Renames what the server says: errors, statuses, labels and the pages it serves. */
export async function brandServer(serverDist: string): Promise<{ readonly texts: number }> {
  const renamed = await renameTree(serverDist, "client");
  // Each exception must still be there: one that moved would now be renamed and break a comparison.
  expect(
    "server",
    [
      "product name",
      "sign-in page heading",
      "protocol client name",
      "Codex originator",
      "linked environment label prefix",
      "compaction session title",
      "commit trailer",
      "HTTP header",
    ],
    renamed.seen,
  );
  return { texts: renamed.texts.size };
}
