// oxlint-disable effecttsgo/node-builtin-import -- plain Node packaging script.
// Renames the upstream name in built output: only in human-readable text, never in code.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { parseSync } from "vite-plus";

export const PRODUCT_NAME = "frosty-agy-rtl";

interface Rule {
  readonly label: string;
  /** No capturing groups: the rules are joined into one alternation. */
  readonly source: string;
  /** Absent for text that stays: code, a value a program compares, or a factual reference. */
  readonly replacement?: string;
}

// "\n", "\t" and "\r" as written in a literal end in a letter but still start a word.
const WORD_START = String.raw`(?:(?<![A-Za-z0-9_$+/])|(?<=\\[nrt]))`;
const WORD_END = String.raw`(?![A-Za-z0-9_$+/=])`;

const RULES: ReadonlyArray<Rule> = [
  { label: "insight marker", source: "T3-INSIGHT-" },
  { label: "commit trailer", source: "T3-Head-Moved-At" },
  { label: "HTTP header", source: "T3-Mode-Limit" },
  { label: "workflow global", source: String.raw`T3\.(?=[a-z])` },
  { label: "workflow example", source: String.raw`(?<== )T3(?=;)` },
  // The text that tells the user which label to revoke has to match the label kept below.
  { label: "quoted environment label", source: "T3 Code · …" },
  { label: "PowerShell namespace", source: String.raw`-Namespace T3\b` },
  { label: "company name", source: "T3 Tools" },
  // TRADEMARK.md allows, and requires, saying plainly what this is a fork of.
  { label: "attribution", source: "T3 Code source code|unofficial fork of T3 Code" },
  {
    label: "sign-in page heading",
    source: "<strong>T3</strong> Code",
    replacement: `<strong>${PRODUCT_NAME}</strong>`,
  },
  {
    // Our name must not link to their site.
    label: "home page link",
    source: String.raw`\[T3 Code\]\(https://t3\.codes\)`,
    replacement: PRODUCT_NAME,
  },
  { label: "product name", source: "T3[ -]Code(?![a-z])", replacement: PRODUCT_NAME },
  { label: "product name in links", source: "T3%20Code", replacement: PRODUCT_NAME },
  { label: "relay name", source: "T3[ -]Connect(?![a-z])", replacement: "Connect" },
  { label: "chat service name", source: "T3[ -]Chat(?![a-z])", replacement: "Chat" },
  { label: "bare name", source: `${WORD_START}T3${WORD_END}`, replacement: PRODUCT_NAME },
];
const COMBINED = new RegExp(RULES.map((rule) => `(${rule.source})`).join("|"), "g");
const KEPT = new RegExp(
  RULES.flatMap((rule) => (rule.replacement === undefined ? [rule.source] : [])).join("|"),
  "g",
);

/** Whole literals a program compares. */
const KEPT_LITERALS: ReadonlyMap<string, string> = new Map([
  ["T3 Code \u00b7 ", "linked environment label prefix"],
  ["T3 Code (background compaction)", "compaction session title"],
]);

export function renameText(text: string, seen?: Set<string>): string {
  return text.replace(COMBINED, (match: string, ...groups: unknown[]) => {
    const rule = RULES[groups.findIndex((group) => group === match)]!;
    seen?.add(rule.label);
    return rule.replacement ?? match;
  });
}

// What a reader would still recognise: the bare word, or a product name written as one word
// in a sentence. Paths, XML ids and symbols such as "\T3Code\" or "T3Code.Policy" are not that.
const SURVIVOR = new RegExp(`${WORD_START}T3${WORD_END}`);
const GLUED = /(?<![A-Za-z0-9_$+./\\"'-])T3(?:Code|Connect|Chat)(?=$|[\s!?,;:]|\.(?:\s|$))/;

function survivor(text: string): boolean {
  const rest = text.replace(KEPT, "");
  return SURVIVOR.test(rest) || (/\s/.test(rest) && GLUED.test(rest));
}

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: any;
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (node && typeof node === "object" && typeof (node as Node).type === "string") {
    visit(node as Node);
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") walk(child, visit);
    }
  }
}

function parse(file: string, source: string): unknown {
  const { program, errors } = parseSync(NodePath.basename(file), source);
  if (errors.length > 0) throw new Error(`Cannot parse ${file}: ${errors[0]!.message}`);
  return program;
}

const keyName = (property: Node): unknown =>
  property.computed ? undefined : (property.key.name ?? property.key.value);

interface Literal {
  /** The text between the quotes or around the placeholders, as written. */
  readonly start: number;
  readonly end: number;
  readonly value: string;
  /** Why it stays as it is. */
  readonly kept?: string | undefined;
}

// A literal this long is a program packed into a string, with names of its own.
const EMBEDDED_PROGRAM = 100_000;

/** Every string a script holds, apart from property keys, module paths and embedded programs. */
function literals(file: string, source: string): Literal[] {
  const program = parse(file, source);
  const skipped = new Set<Node>();
  const wire = new Map<Node, string>();
  const wireNames = new Map<string, string>();
  const markWire = (value: Node, label: string) => {
    if (value.type !== "Identifier") wire.set(value, label);
    // The first reason wins: the same constant names the client in both places.
    else if (!wireNames.has(value.name)) wireNames.set(value.name, label);
  };
  walk(program, (node) => {
    if (node.type === "Property") {
      if (!node.computed) skipped.add(node.key);
      // Names these programs identify their client by.
      if (keyName(node) === "clientInfo" && node.value.type === "ObjectExpression") {
        for (const property of node.value.properties) {
          if (property.type !== "Property") continue;
          if (["name", "title"].includes(String(keyName(property)))) {
            markWire(property.value, "protocol client name");
          }
        }
      }
      if (keyName(node) === "CODEX_INTERNAL_ORIGINATOR_OVERRIDE") {
        markWire(node.value, "Codex originator");
      }
    }
    if (node["source"] && typeof node["source"] === "object") skipped.add(node["source"]);
  });
  walk(program, (node) => {
    if (node.type === "VariableDeclarator" && node.init && wireNames.has(node.id.name)) {
      wire.set(node.init, wireNames.get(node.id.name)!);
    }
  });

  const found: Literal[] = [];
  walk(program, (node) => {
    if (skipped.has(node)) return;
    if (node.type === "Literal" && typeof node.value === "string") {
      const kept = wire.get(node) ?? KEPT_LITERALS.get(node.value);
      found.push({ start: node.start + 1, end: node.end - 1, value: node.value, kept });
    }
    if (node.type === "TemplateLiteral") {
      for (const quasi of node.quasis) {
        const value: string = quasi.value.cooked ?? quasi.value.raw;
        const kept =
          wire.get(node) ?? (node.quasis.length === 1 ? KEPT_LITERALS.get(value) : undefined);
        found.push({ start: quasi.start, end: quasi.end, value, kept });
      }
    }
  });
  return found.filter((literal) => literal.end - literal.start < EMBEDDED_PROGRAM);
}

const SCRIPT = /\.(?:js|mjs|cjs)$/;
const TEXT_FILE = /\.(?:js|mjs|cjs|html|css|json|webmanifest)$/;
// Licence texts of other projects are reproduced as they are.
const UNTOUCHED = new Set(["third-party-licenses.json"]);

/** Text files under `dir` that mention T3 at all. `skip` names a top-level folder. */
export async function* mentioning(dir: string, skip?: string) {
  const entries = await NodeFSP.readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !TEXT_FILE.test(entry.name) || UNTOUCHED.has(entry.name)) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    if (skip && NodePath.relative(dir, file).startsWith(`${skip}${NodePath.sep}`)) continue;
    const source = await NodeFSP.readFile(file, "utf8");
    if (source.includes("T3")) yield { file, source };
  }
}

export function splice(
  source: string,
  edits: ReadonlyArray<{ start: number; end: number; text: string }>,
): string {
  let result = "";
  let at = 0;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    result += source.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + source.slice(at);
}

export interface Renamed {
  /** Rule and literal labels that matched. */
  readonly seen: Set<string>;
  /** The distinct texts that were changed. */
  readonly texts: Set<string>;
}

export async function renameTree(dir: string, skip?: string): Promise<Renamed> {
  const seen = new Set<string>();
  const texts = new Set<string>();
  for await (const { file, source } of mentioning(dir, skip)) {
    let next = source;
    if (SCRIPT.test(file)) {
      const edits = [];
      for (const literal of literals(file, source)) {
        if (literal.kept !== undefined) {
          if (literal.value.includes("T3")) seen.add(literal.kept);
          continue;
        }
        const written = source.slice(literal.start, literal.end);
        const text = renameText(written, seen);
        if (text === written) continue;
        texts.add(literal.value);
        edits.push({ start: literal.start, end: literal.end, text });
      }
      next = splice(source, edits);
    } else {
      next = renameText(source, seen);
      if (next !== source) texts.add(NodePath.basename(file));
    }
    if (next !== source) await NodeFSP.writeFile(file, next);
  }
  return { seen, texts };
}

/** Fails, naming each place, when the upstream name is still readable anywhere under `dir`. */
export async function assertBranded(dir: string): Promise<void> {
  const left: string[] = [];
  for await (const { file, source } of mentioning(dir)) {
    const values = SCRIPT.test(file)
      ? literals(file, source).flatMap((literal) =>
          literal.kept === undefined ? [literal.value] : [],
        )
      : [source];
    for (const value of values) {
      if (!survivor(value)) continue;
      const rest = value.replace(KEPT, "");
      const at = Math.max(0, rest.search(SURVIVOR.test(rest) ? SURVIVOR : GLUED) - 60);
      left.push(`${NodePath.relative(dir, file)}: ${JSON.stringify(rest.slice(at, at + 120))}`);
    }
  }
  if (left.length > 0) {
    throw new Error(
      `${left.length} unbranded "T3" texts in ${dir} (add a rule or an exception in brand-text.ts):\n${left.slice(0, 30).join("\n")}`,
    );
  }
}
