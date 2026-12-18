// oxlint-disable effecttsgo/node-builtin-import -- plain Node packaging script.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  assertBranded,
  brandClient,
  brandServer,
  renamedKeys,
  renameText,
} from "../../scripts/brand.ts";

const BRAND = NodeURL.fileURLToPath(new URL("../../overlay/brand", import.meta.url));
const WORDMARK = NodeURL.fileURLToPath(
  new URL("../../../web/src/components/T3Wordmark.tsx", import.meta.url),
);

// Shaped like the minified output of the web build.
const bundle = (wordmarkPath: string) =>
  [
    "const title=`T3 Code`,relay=`Sign in to T3 Connect`,chat=`T3-Chat-Konto`;",
    "const link=`https://example.com/new?name=T3%20Code`;",
    "const toast=`Restart the T3 server.\\nT3 threads stay`;",
    "const marker=String.raw`[!T3-INSIGHT-`;",
    "function T3(e){return T3(e-1)}",
    `svg({viewBox:\`15.5309 37 94.3941 56.96\`,children:path({d:\`${wordmarkPath}\`})});`,
    'mark({"aria-label":`T3`});',
    "span({className:`inline-flex min-w-0 items-baseline gap-1 text-sm font-medium tracking-tight`,children:[r,(0,Q.jsx)(`span`,{className:a,children:`Code`})]});",
    "span({className:`text-lg font-medium tracking-tight`,children:`Code`});",
    "tab({children:`Code`});",
  ].join("\n");

// Shaped like the server build: what people read, beside what programs compare.
const SERVER = [
  "const kH=`T3 Code`,env={CODEX_INTERNAL_ORIGINATOR_OVERRIDE:kH};",
  'send({clientInfo:{name:kH,title:"T3 Code"}});',
  "const prefix=`T3 Code \\u00B7 `,title=`T3 Code (background compaction)`;",
  'const trailer="T3-Head-Moved-At",header=`T3-Mode-Limit must be set.`;',
  'const page=`<div class="brand"><strong>T3</strong> Code</div>`;',
  "const failure=`T3 could not start: ${reason}. Restart T3 Code.`;",
].join("\n");

describe("branding", () => {
  let client: string;
  let wordmarkPath: string;
  const write = (file: string, content: string) =>
    NodeFSP.writeFile(NodePath.join(client, file), content);
  const read = (file: string) => NodeFSP.readFile(NodePath.join(client, file), "utf8");

  beforeEach(async () => {
    client = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vscode-brand-"));
    // The real path from the source, so an upstream redraw fails here too.
    wordmarkPath = /d="([^"]+)"/.exec(await NodeFSP.readFile(WORDMARK, "utf8"))![1]!;
    await NodeFSP.mkdir(NodePath.join(client, "assets"));
    for (const icon of [
      "favicon.ico",
      "favicon-16x16.png",
      "favicon-32x32.png",
      "apple-touch-icon.png",
      "icon-192x192.png",
      "icon-512x512.png",
      "assets/t3-black-web-apple-touch-180-abc123.png",
    ]) {
      await write(icon, "upstream");
    }
    await write("manifest.webmanifest", `{"name":"T3 Code","short_name":"T3 Code"}`);
    await write("assets/main.js", bundle(wordmarkPath));
    // A translation under the key of a real English message.
    const [key] = (await renamedKeys()).keys();
    await write("assets/de.js", `const x=\`T3-Code-Server\`;export default {"${key}":x};`);
  });
  afterEach(async () => {
    await NodeFSP.rm(client, { recursive: true, force: true });
  });

  it("renames the names, the wordmark and the icons of the client, and no code", async () => {
    await brandClient(client, BRAND);
    const script = await read("assets/main.js");
    expect(script).not.toMatch(/M33\.4509|15\.5309|T3 |T3%20|`T3`/);
    expect(script).toContain("relay=`Sign in to Connect`,chat=`Chat-Konto`");
    expect(script).toContain("server.\\nfrosty-agy-rtl threads");
    expect(script).toContain("String.raw`[!T3-INSIGHT-`");
    expect(script).toContain("function T3(e){return T3(e-1)}");
    expect(script).toContain("tab({children:`Code`});");
    expect(script.match(/children:`frosty-agy-rtl`/g)).toHaveLength(2);
    expect(JSON.parse(await read("manifest.webmanifest")).name).toBe("frosty-agy-rtl");
    for (const icon of ["favicon.ico", "assets/t3-black-web-apple-touch-180-abc123.png"]) {
      expect(await read(icon)).not.toBe("upstream");
    }
    await assertBranded(client);
  });

  it("files a translation under the renamed English, so it is still found", async () => {
    const keys = await renamedKeys();
    // Empty or nearly so would mean upstream hashes its catalogs differently now.
    expect(keys.size).toBeGreaterThan(200);
    const [[before, after]] = keys as unknown as [[string, string]];
    await brandClient(client, BRAND);
    const catalog = await read("assets/de.js");
    expect(catalog).toContain(`"${after}":x,"${before}":x`);
    expect(catalog).toContain("`frosty-agy-rtl-Server`");
  });

  it("fails when upstream moves something it rewrites", async () => {
    await write("assets/main.js", bundle("M1 1Z"));
    await expect(brandClient(client, BRAND)).rejects.toThrow("wordmark path");
  });

  it("renames what the server says and keeps what programs compare", async () => {
    await write("server.mjs", SERVER);
    await brandServer(client);
    const server = await read("server.mjs");
    expect(server).toContain("const kH=`T3 Code`");
    expect(server).toContain('title:"T3 Code"}');
    expect(server).toContain("`T3 Code \\u00B7 `,title=`T3 Code (background compaction)`");
    expect(server).toContain('"T3-Head-Moved-At",header=`T3-Mode-Limit must be set.`');
    expect(server).toContain('<div class="brand"><strong>frosty-agy-rtl</strong></div>');
    expect(server).toContain(
      "`frosty-agy-rtl could not start: ${reason}. Restart frosty-agy-rtl.`",
    );
  });

  it("fails when a value programs compare has moved, as it would now be renamed", async () => {
    await write("server.mjs", SERVER.replace("T3 Code \\u00B7 ", "T3 Code - "));
    await expect(brandServer(client)).rejects.toThrow("linked environment label prefix");
  });

  it("reports an upstream name that no rule renames", async () => {
    const text = "Open T3Code now";
    expect(renameText(text)).toBe(text);
    await write("later.js", `toast(\`${text}\`);`);
    await expect(assertBranded(client)).rejects.toThrow(`later.js: "${text}"`);
  });
});
