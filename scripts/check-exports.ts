// TypeScript 7 has no compiler API, so this reads the source as text. It exits 2 on any import or export
// form it does not know, and on an import of a name it did not read as an export, so a form it misses
// cannot hide an export.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const ROOT_FILE = "src/core/index.ts";
const ENTRIES = new Set([ROOT_FILE, "src/cli/madori.mjs"]);
const ID = "[A-Za-z_$][\\w$]*";

interface Export {
  name: string;
  value: boolean;
  span: [number, number];
}

class Unsupported extends Error {}

function gitFiles(...paths: string[]): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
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

function regexMayStart(text: string, at: number): boolean {
  let k = at - 1;
  while (k >= 0 && /\s/.test(text[k]!)) k--;
  if (k < 0 || "(,=:[!&|?{};+-*%<>~^".includes(text[k]!)) return true;
  return /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|yield|await|throw|delete|new)$/.test(
    text.slice(Math.max(0, k - 10), k + 1),
  );
}

function blankCommentsAndLiterals(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const substitutions: number[] = [];
  let depth = 0;
  const templateFrom = (from: number): number => {
    let k = from;
    while (k < text.length && text[k] !== "`" && !text.startsWith("${", k)) k += text[k] === "\\" ? 2 : 1;
    blank(from, k);
    if (!text.startsWith("${", k)) return k + 1;
    substitutions.push(depth++);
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
      const end = found < 0 ? text.length : found + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'" || (c === "/" && regexMayStart(text, i))) {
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
      i = templateFrom(i + 1);
    } else if (c === "}" && substitutions.at(-1) === depth - 1) {
      substitutions.pop();
      depth--;
      i = templateFrom(i + 1);
    } else {
      if (c === "{") depth++;
      else if (c === "}") depth--;
      i++;
    }
  }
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
  `import\\s+(?:type\\s+)?(?:(${ID})\\s*,?\\s*)?(?:\\{([^}]*)\\}|\\*\\s*as\\s+(${ID}))?\\s*(?:from\\s*)?(["'])([^"']+)\\4`,
  "dy",
);
const EXPORT_LIST = /export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*(["'])([^"']+)\2)?/dy;
const EXPORT_DECL = new RegExp(
  `export\\s+(?:declare\\s+)?(?:(async\\s+function\\*?|function\\*?|const(?!\\s+enum\\b)|let|var|abstract\\s+class|class)|(type|interface))\\s+(${ID})`,
  "y",
);
const DESTRUCTURED_IMPORT = /\bconst\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*(["'])([^"']+)\2\s*\)/dg;
const LITERAL_IMPORT = /\bimport\(\s*(["'])([^"']+)\1\s*\)/dg;

// A mention inside the declaration itself (a recursive call) or as a property key or type member
// (`{ name: …`, `, name?: …`) does not use the value; a same-named parameter that shadows it still counts.
function usedInOwnFile(code: string, name: string, own: [number, number][]): boolean {
  const mention = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
  return [...code.matchAll(mention)].some(({ index }) => {
    if (own.some(([from, to]) => from <= index && index < to)) return false;
    const key = /[{,;]\s*$/.test(code.slice(0, index)) && /^\s*\??\s*:/.test(code.slice(index + name.length));
    return !key;
  });
}

function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(text);
}

function main(): number {
  const listed = new Set(gitFiles());
  const scanned = gitFiles("src", "scripts", "test");
  const files = scanned.filter((f) => /\.(ts|mjs)$/.test(f));
  const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
  const codes = new Map([...sources].map(([f, text]) => [f, blankCommentsAndLiterals(text)]));
  const exportsOf = new Map<string, Export[]>();
  const importers = new Map<string, Set<string>>();
  const forwarders = new Map<string, string[]>();
  const importedBySrc = new Set<string>();
  const errors: string[] = [];

  for (const f of scanned) {
    if (f.startsWith("src/") && !/\.(ts|mjs|json|md)$/.test(f)) errors.push(`${f}: not a .ts, .mjs, .json, or .md file`);
  }

  const resolve = (from: string, spec: string): string | undefined => {
    if (!spec.startsWith(".")) return undefined;
    const target = posix.normalize(posix.join(posix.dirname(from), spec));
    if (!listed.has(target)) throw new Unsupported(`cannot resolve: ${spec}`);
    if (from.startsWith("src/") && target !== from) importedBySrc.add(target);
    return target;
  };
  const use = (from: string, spec: string, names: string[]) => {
    const target = resolve(from, spec);
    if (target === undefined) return;
    for (const name of names) {
      const key = `${target}\0${name}`;
      importers.set(key, (importers.get(key) ?? new Set()).add(from));
    }
  };
  const forward = (from: string, spec: string, items: [string, string][]) => {
    const target = resolve(from, spec);
    if (target === undefined) return;
    for (const [name, alias] of items) {
      const key = `${target}\0${name}`;
      forwarders.set(key, [...(forwarders.get(key) ?? []), `${from}\0${alias}`]);
    }
  };

  for (const [file, text] of sources) {
    const code = codes.get(file)!;
    const inSrc = file.startsWith("src/");
    const exported: Export[] = [];
    const raw = (m: RegExpExecArray, group: number) => text.slice(...m.indices![group]!);
    try {
      const heads = [...code.matchAll(KEYWORD)].map((k) => k.index);
      let readTo = 0;
      for (const [k, at] of heads.entries()) {
        if (at < readTo) continue;
        const limit = heads[k + 1] ?? code.length;
        let m: RegExpExecArray | null;
        if ((m = matchAt(IMPORT, code, at)) !== null) {
          if (m[3] !== undefined && raw(m, 5).startsWith(".")) throw new Unsupported(`import * as ${m[3]}`);
          const names = m[2] === undefined ? [] : braceItems(m[2]).map(([name]) => name);
          use(file, raw(m, 5), m[1] === undefined ? names : ["default", ...names]);
          readTo = at + m[0].length;
        } else if ((m = matchAt(EXPORT_LIST, code, at)) !== null) {
          readTo = at + m[0].length;
          if (m[3] === undefined) throw new Unsupported(`export {…} without from: ${text.slice(at, readTo)}`);
          const items = braceItems(m[1]!);
          if (inSrc && file !== ROOT_FILE) forward(file, raw(m, 3), items);
          else use(file, raw(m, 3), items.map(([name]) => name));
          for (const [, name] of items) exported.push({ name, value: false, span: [at, readTo] });
        } else if ((m = matchAt(EXPORT_DECL, code, at)) !== null) {
          const kind = m[1] ?? m[2]!;
          readTo = statementEnd(code, at, limit, /function|class|interface/.test(kind));
          if (/^(?:const|let|var)$/.test(kind) && declaresMoreThanOne(code, at + m[0].length, readTo)) {
            throw new Unsupported(`export declaration with more than one name: ${m[3]}`);
          }
          exported.push({ name: m[3]!, value: m[1] !== undefined, span: [at, readTo] });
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
        use(file, raw(m, 3), names);
      }
      for (const m of code.matchAll(LITERAL_IMPORT)) {
        if (raw(m, 2).startsWith(".") && !destructured.has(m.index)) {
          throw new Unsupported(`${text.slice(m.index, m.index + m[0].length)} without destructuring`);
        }
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      errors.push(`${file}: ${err.message}`);
    }
    if (inSrc) exportsOf.set(file, exported);
  }

  for (const key of new Set([...importers.keys(), ...forwarders.keys()])) {
    const [target, name] = key.split("\0") as [string, string];
    const declared = exportsOf.get(target);
    if (declared !== undefined && !declared.some((e) => e.name === name)) {
      errors.push(`${target}: imported name ${name} is not among the exports read from it`);
    }
  }

  const total = [...exportsOf.values()].reduce((n, list) => n + list.length, 0);
  if (exportsOf.size === 0) errors.push("no tracked .ts or .mjs file under src/");
  else if (total === 0) errors.push("no export under src/");
  if (errors.length > 0) {
    for (const e of errors) console.error(e);
    return 2;
  }

  const usersOf = (key: string): string[] => [
    ...(importers.get(key) ?? []),
    ...(forwarders.get(key) ?? []).flatMap(usersOf),
  ];
  const findings: string[] = [];
  for (const [file, list] of exportsOf) {
    if (!ENTRIES.has(file) && !importedBySrc.has(file)) findings.push(`orphan ${file}`);
    if (file === ROOT_FILE) continue;
    for (const { name, value } of list) {
      const key = `${file}\0${name}`;
      if (!importers.has(key) && !forwarders.has(key)) {
        findings.push(`needless ${file} ${name}`);
        continue;
      }
      const users = usersOf(key);
      if (!value || users.length === 0 || !users.every((f) => f.startsWith("test/"))) continue;
      if (!usedInOwnFile(codes.get(file)!, name, list.filter((e) => e.name === name).map((e) => e.span))) {
        findings.push(`dead ${file} ${name}`);
      }
    }
  }
  const unique = [...new Set(findings)].sort();
  if (unique.length > 0) {
    for (const f of unique) console.log(f);
    return 1;
  }
  console.log(`${total} exports checked, none needless or dead`);
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 2;
}
