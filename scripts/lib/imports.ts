// TypeScript 7 has no compiler API, so this reads the source as text. It throws Unsupported on any import or
// export form it does not know, so a form it misses cannot hide an import or an export.
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { posix } from "node:path";

const ID = "[A-Za-z_$][\\w$]*";

export class Unsupported extends Error {}

// "statement" for `import type {…}` and `export type {…} from`; "specifiers" when every name in the braces
// is marked `type` but the statement is not, which verbatimModuleSyntax keeps as an import that loads the
// module.
export type TypeMark = "statement" | "specifiers" | "none";

export type Form =
  | { kind: "import"; spec: string; names: string[]; type: TypeMark }
  | { kind: "reexport"; spec: string; items: [string, string][]; type: TypeMark; span: [number, number] }
  | { kind: "declaration"; name: string; value: boolean; span: [number, number] };

// A symbolic link under src/ loads its target, which the text of the link's own path does not name.
export function gitFiles(...paths: string[]): string[] {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  const links = files.filter((f) => f.startsWith("src/") && lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink());
  if (links.length > 0) throw new Unsupported(links.map((f) => `${f}: a symbolic link`).join("\n"));
  return files;
}

// A specifier that names a file: relative, absolute, or a file: URL. Bare names are packages.
const isPath = (spec: string) => /^(?:\.|\/|file:)/.test(spec);

export function resolveImport(listed: ReadonlySet<string>, from: string, spec: string): string | undefined {
  if (!isPath(spec)) return undefined;
  if (!spec.startsWith(".")) throw new Unsupported(`an absolute specifier: ${spec}`);
  const target = posix.normalize(posix.join(posix.dirname(from), spec));
  if (!listed.has(target)) throw new Unsupported(`cannot resolve: ${spec}`);
  return target;
}

function braceItems(list: string): [string, string][] {
  return list
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
    .map((item) => {
      const m = new RegExp(`^(?:type\\s+)?(${ID})(?:\\s+as\\s+(${ID}))?$`).exec(item);
      if (m === null) throw new Unsupported(`cannot read in braces: ${item}`);
      return [m[1]!, m[2] ?? m[1]!];
    });
}
function typeMark(statement: string | undefined, list: string | undefined): TypeMark {
  if (statement !== undefined) return "statement";
  const items = (list ?? "").split(",").map((item) => item.trim()).filter((item) => item !== "");
  return items.length > 0 && items.every((item) => /^type\s/.test(item)) ? "specifiers" : "none";
}

// `/` after `)` divides, unless the parentheses hold the condition of `if`, `while`, or `for`, after which a
// statement, and so a regular expression, may start. `code` is blanked up to `at`.
function regexMayStart(code: readonly string[], at: number): boolean {
  let k = at - 1;
  while (k >= 0 && /\s/.test(code[k]!)) k--;
  if (k < 0 || "(,=:[!&|?{};+-*%<>~^".includes(code[k]!)) return true;
  if (code[k] === ")") return closesCondition(code, k);
  return /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|yield|await|throw|delete|new)$/.test(
    code.slice(Math.max(0, k - 10), k + 1).join(""),
  );
}

function closesCondition(code: readonly string[], close: number): boolean {
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    if (code[k] === ")") depth++;
    else if (code[k] === "(" && --depth === 0) {
      return /(?<![\w$.])(?:if|while|for(?:\s+await)?)\s*$/.test(code.slice(Math.max(0, k - 16), k).join(""));
    }
  }
  return false;
}

const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;

// Throws Unsupported when a template literal or block comment is still open at the end of the file: the
// rest of the file would be blanked, and the imports in it lost.
export function blankCommentsAndLiterals(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const open = (what: string, at: number) =>
    new Unsupported(`a ${what} opened on line ${lineOf(text, at)} is still open at the end of the file`);
  const substitutions: { depth: number; start: number }[] = [];
  let depth = 0;
  const templateFrom = (from: number, start: number): number => {
    let k = from;
    while (k < text.length && text[k] !== "`" && !text.startsWith("${", k)) k += text[k] === "\\" ? 2 : 1;
    if (k >= text.length) throw open("template literal", start);
    blank(from, k);
    if (!text.startsWith("${", k)) return k + 1;
    substitutions.push({ depth: depth++, start });
    return k + 2;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (text.startsWith("//", i)) {
      const found = text.indexOf("\n", i);
      const end = found < 0 ? text.length : found;
      blank(i, end);
      i = end;
    } else if (text.startsWith("/*", i)) {
      const found = text.indexOf("*/", i + 2);
      if (found < 0) throw open("block comment", i);
      blank(i, found + 2);
      i = found + 2;
    } else if (c === '"' || c === "'" || (c === "/" && regexMayStart(out, i))) {
      let k = i + 1;
      let inClass = false;
      while (k < text.length && text[k] !== "\n" && (text[k] !== c || inClass)) {
        if (text[k] === "\\") k++;
        else if (c === "/" && text[k] === "[") inClass = true;
        else if (c === "/" && text[k] === "]") inClass = false;
        k++;
      }
      blank(i + 1, k);
      i = k + 1;
    } else if (c === "`") {
      i = templateFrom(i + 1, i);
    } else if (c === "}" && substitutions.at(-1)?.depth === depth - 1) {
      depth--;
      i = templateFrom(i + 1, substitutions.pop()!.start);
    } else {
      if (c === "{") depth++;
      else if (c === "}") depth--;
      i++;
    }
  }
  if (substitutions.length > 0) throw open("template literal", substitutions[0]!.start);
  return out.join("");
}

// A comma between generic arguments (`Map<string, number>`) is also outside brackets, so a second
// declarator is a comma followed by a name and then `=`, `:`, `,`, `;`, or the end of the statement.
const SECOND_DECLARATOR = new RegExp(`,\\s*${ID}\\s*(?:[=:;,\\n]|$)`, "y");

function declaresMoreThanOne(code: string, at: number, end: number): boolean {
  let depth = 0;
  for (let i = at; i < end; i++) {
    const c = code[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && c === "," && matchAt(SECOND_DECLARATOR, code, i) !== null) return true;
  }
  return false;
}

// Without a parser, a function or class body is taken to be the first top-level `{` that cannot open a
// type, so a return type such as `f(): { a: 1 } {` does not end the declaration.
function statementEnd(code: string, at: number, limit: number, hasBody: boolean): number {
  let depth = 0;
  let inBody = false;
  for (let i = at; i < limit; i++) {
    const c = code[i]!;
    if ("([{".includes(c)) {
      if (hasBody && depth === 0 && c === "{" && !/(?:[:|&<,=(]|=>|\bextends)\s*$/.test(code.slice(at, i))) inBody = true;
      depth++;
    } else if (")]}".includes(c)) {
      depth--;
      if (depth === 0 && inBody) return i + 1;
    } else if (depth === 0 && c === ";") {
      return i + 1;
    }
  }
  return limit;
}

const KEYWORD = /(?<![\w$.])(?:import|export)(?![\w$])(?!\s*[(.])/g;
const IMPORT = new RegExp(
  `import\\s+(type\\s+)?(?:(${ID})\\s*,?\\s*)?(?:\\{([^}]*)\\}|\\*\\s*as\\s+(${ID}))?\\s*(?:from\\s*)?(["'])([^"']+)\\5`,
  "dy",
);
const EXPORT_LIST = /export\s+(type\s+)?\{([^}]*)\}(?:\s*from\s*(["'])([^"']+)\3)?/dy;
const EXPORT_DECL = new RegExp(
  `export\\s+(?:declare\\s+)?(?:(async\\s+function\\*?|function\\*?|const(?!\\s+enum\\b)|let|var|abstract\\s+class|class)|(type|interface))\\s+(${ID})`,
  "y",
);
const DESTRUCTURED_IMPORT = /\bconst\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*(["'])([^"']+)\2\s*\)/dg;
const LITERAL_IMPORT = /\bimport\(\s*(["'])([^"']+)\1\s*\)/dg;
const DYNAMIC_IMPORT = /(?<![\w$.])import(?:\s+\(|\(\s*(?!["'][^"']*["']\s*\)))/g;

function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(text);
}

export function* forms(text: string, code: string, inSrc: boolean): Generator<Form> {
  const raw = (m: RegExpExecArray, group: number) => text.slice(...m.indices![group]!);
  const heads = [...code.matchAll(KEYWORD)].map((k) => k.index);
  let readTo = 0;
  for (const [k, at] of heads.entries()) {
    if (at < readTo) continue;
    const limit = heads[k + 1] ?? code.length;
    let m: RegExpExecArray | null;
    if ((m = matchAt(IMPORT, code, at)) !== null) {
      if (m[4] !== undefined && isPath(raw(m, 6))) throw new Unsupported(`import * as ${m[4]}`);
      const names = m[3] === undefined ? [] : braceItems(m[3]).map(([name]) => name);
      readTo = at + m[0].length;
      const all = m[2] === undefined ? names : ["default", ...names];
      yield { kind: "import", spec: raw(m, 6), names: all, type: typeMark(m[1], m[3]) };
    } else if ((m = matchAt(EXPORT_LIST, code, at)) !== null) {
      readTo = at + m[0].length;
      if (m[4] === undefined) throw new Unsupported(`export {…} without from: ${text.slice(at, readTo)}`);
      const items = braceItems(m[2]!);
      yield { kind: "reexport", spec: raw(m, 4), items, type: typeMark(m[1], m[2]), span: [at, readTo] };
    } else if ((m = matchAt(EXPORT_DECL, code, at)) !== null) {
      const kind = m[1] ?? m[2]!;
      readTo = statementEnd(code, at, limit, /function|class|interface/.test(kind));
      if (/^(?:const|let|var)$/.test(kind) && declaresMoreThanOne(code, at + m[0].length, readTo)) {
        throw new Unsupported(`export declaration with more than one name: ${m[3]}`);
      }
      yield { kind: "declaration", name: m[3]!, value: m[1] !== undefined, span: [at, readTo] };
    } else if (/^export\s+default\b/.test(code.slice(at))) {
      if (inSrc) throw new Unsupported("export default");
      readTo = statementEnd(code, at, limit, true);
    } else {
      throw new Unsupported(`cannot read: ${text.slice(at).split("\n", 1)[0]}`);
    }
  }
  const destructured = new Set<number>();
  for (const m of code.matchAll(DESTRUCTURED_IMPORT)) {
    destructured.add(m.index + m[0].indexOf("import("));
    const names = m[1]!.split(",").map((item) => item.split(":")[0]!.trim()).filter((n) => n !== "");
    yield { kind: "import", spec: raw(m, 3), names, type: "none" };
  }
  for (const m of code.matchAll(LITERAL_IMPORT)) {
    if (isPath(raw(m, 2)) && !destructured.has(m.index)) {
      throw new Unsupported(`${text.slice(m.index, m.index + m[0].length)} without destructuring`);
    }
  }
  const computed = inSrc ? [...code.matchAll(DYNAMIC_IMPORT)][0] : undefined;
  if (computed !== undefined) {
    throw new Unsupported(`import( of a computed specifier: ${text.slice(computed.index).split("\n", 1)[0]}`);
  }
}
