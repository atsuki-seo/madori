import { readFileSync } from "node:fs";
import { blankCommentsAndLiterals, forms, gitFiles, resolveImport, Unsupported } from "./lib/imports.ts";

const ROOT_FILE = "src/core/index.ts";
const ENTRIES = new Set([ROOT_FILE, "src/cli/madori.mjs"]);

interface Export {
  name: string;
  value: boolean;
  span: [number, number];
}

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

function main(): number {
  const listed = new Set(gitFiles());
  const scanned = gitFiles("src", "scripts", "test");
  const files = scanned.filter((f) => /\.(ts|mjs)$/.test(f));
  const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
  const codes = new Map<string, string>();
  for (const [f, text] of sources) {
    try {
      codes.set(f, blankCommentsAndLiterals(text));
    } catch (err) {
      if (err instanceof Unsupported) throw new Unsupported(`${f}: ${err.message}`);
      throw err;
    }
  }
  const exportsOf = new Map<string, Export[]>();
  const importers = new Map<string, Set<string>>();
  const forwarders = new Map<string, string[]>();
  const importedBySrc = new Set<string>();
  const errors: string[] = [];

  for (const f of scanned) {
    if (f.startsWith("src/") && !/\.(ts|mjs|json|md)$/.test(f)) errors.push(`${f}: not a .ts, .mjs, .json, or .md file`);
  }

  const resolve = (from: string, spec: string): string | undefined => {
    const target = resolveImport(listed, from, spec);
    if (target !== undefined && from.startsWith("src/") && target !== from) importedBySrc.add(target);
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
    try {
      for (const form of forms(text, code, inSrc)) {
        if (form.kind === "import") {
          use(file, form.spec, form.names);
        } else if (form.kind === "reexport") {
          if (inSrc && file !== ROOT_FILE) forward(file, form.spec, form.items);
          else use(file, form.spec, form.items.map(([name]) => name));
          for (const [, name] of form.items) exported.push({ name, value: false, span: form.span });
        } else if (form.kind === "declaration") {
          exported.push({ name: form.name, value: form.value, span: form.span });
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
