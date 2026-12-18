// TypeScript 7 has no compiler API, so this reads the source as text. It exits 2 on any import or export
// form it does not know, and on an import of a name it did not read as an export, so a form it misses
// cannot hide an export.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const ROOT_FILE = "src/core/index.ts";
const ID = "[A-Za-z_$][\\w$]*";

interface Export {
  name: string;
  value: boolean;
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

const IMPORT = new RegExp(
  `import\\s+(?:type\\s+)?(?:(${ID})\\s*,?\\s*)?(?:\\{([^}]*)\\}|\\*\\s*as\\s+(${ID}))?\\s*(?:from\\s*)?(["'])([^"']+)\\4`,
  "y",
);
const EXPORT_LIST = /export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*(["'])([^"']+)\2)?/y;
const EXPORT_DECL = new RegExp(
  `export\\s+(?:declare\\s+)?(?:(async\\s+function\\*?|function\\*?|const\\s+enum|const|let|var|abstract\\s+class|class|enum)|(type|interface|namespace))\\s+(${ID})`,
  "y",
);
const DESTRUCTURED_IMPORT = /\bconst\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*(["'])([^"']+)\2\s*\)/g;
const LITERAL_IMPORT = /\bimport\(\s*(["'])([^"']+)\1\s*\)/g;

function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(text);
}

function main(): number {
  const listed = new Set(gitFiles());
  const scanned = gitFiles("src", "scripts", "test");
  const files = scanned.filter((f) => /\.(ts|mjs)$/.test(f));
  const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
  const exportsOf = new Map<string, Export[]>();
  const importers = new Map<string, Set<string>>();
  const errors: string[] = [];

  for (const f of scanned) {
    if (f.startsWith("src/") && !/\.(ts|mjs|json|md)$/.test(f)) errors.push(`${f}: not a .ts, .mjs, .json, or .md file`);
  }

  const resolve = (from: string, spec: string): string | undefined => {
    if (!spec.startsWith(".")) return undefined;
    const target = posix.normalize(posix.join(posix.dirname(from), spec));
    if (!listed.has(target)) throw new Unsupported(`cannot resolve: ${spec}`);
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

  for (const [file, text] of sources) {
    const inSrc = file.startsWith("src/");
    const exported: Export[] = [];
    try {
      for (const start of text.matchAll(/^(?:import|export)\b(?![.(])/gm)) {
        const at = start.index;
        let m: RegExpExecArray | null;
        if ((m = matchAt(IMPORT, text, at)) !== null) {
          if (m[3] !== undefined && m[5]!.startsWith(".")) throw new Unsupported(`import * as ${m[3]}`);
          const names = m[2] === undefined ? [] : braceItems(m[2]).map(([name]) => name);
          use(file, m[5]!, m[1] === undefined ? names : ["default", ...names]);
        } else if ((m = matchAt(EXPORT_LIST, text, at)) !== null) {
          const items = braceItems(m[1]!);
          if (m[3] !== undefined) use(file, m[3], items.map(([name]) => name));
          for (const [, name] of items) exported.push({ name, value: false });
        } else if ((m = matchAt(EXPORT_DECL, text, at)) !== null) {
          exported.push({ name: m[3]!, value: m[1] !== undefined });
        } else if (/^export\s+default\b/.test(text.slice(at))) {
          if (inSrc) throw new Unsupported("export default");
        } else {
          throw new Unsupported(`cannot read: ${text.slice(at).split("\n", 1)[0]}`);
        }
      }
      const destructured = new Set<number>();
      for (const m of text.matchAll(DESTRUCTURED_IMPORT)) {
        destructured.add(m.index + m[0].indexOf("import("));
        const names = m[1]!.split(",").map((item) => item.split(":")[0]!.trim()).filter((n) => n !== "");
        use(file, m[3]!, names);
      }
      for (const m of text.matchAll(LITERAL_IMPORT)) {
        if (m[2]!.startsWith(".") && !destructured.has(m.index)) throw new Unsupported(`${m[0]} without destructuring`);
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      errors.push(`${file}: ${err.message}`);
    }
    if (inSrc) exportsOf.set(file, exported);
  }

  for (const key of importers.keys()) {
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

  const findings: string[] = [];
  for (const [file, list] of exportsOf) {
    if (file === ROOT_FILE) continue;
    for (const { name, value } of list) {
      const by = [...(importers.get(`${file}\0${name}`) ?? [])];
      if (by.length === 0) {
        findings.push(`needless ${file} ${name}`);
        continue;
      }
      if (!value || !by.every((f) => f.startsWith("test/"))) continue;
      const mentions = sources.get(file)!.match(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"));
      const declarations = list.filter((e) => e.name === name).length;
      if ((mentions?.length ?? 0) <= declarations) findings.push(`dead ${file} ${name}`);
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
