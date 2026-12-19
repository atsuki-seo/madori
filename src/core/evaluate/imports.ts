import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { resolvePath } from "../data/paths.ts";
import { EvalError } from "../expr/value.ts";
import { parseSource, type ReadFile, readSource, type Source, type SourceMap, sourceKey } from "./load.ts";

export interface Library {
  readonly alias: string;
  readonly sha256: string;
  readonly components: SourceMap;
}

export function sha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function loadImports(imports: Source | undefined, entryPath: string, readFile: ReadFile): Library[] {
  if (imports === undefined || imports === null) return [];
  if (!(imports instanceof Map)) throw new EvalError("EVL-12", ["imports"], "imports is a table of aliases to {path, sha256}");
  const out: Library[] = [];
  for (const [key, imp] of imports) {
    const alias = sourceKey(key, ["imports"]);
    const at = ["imports", alias];
    const path = imp instanceof Map ? imp.get("path") : undefined;
    if (typeof path !== "string") throw new EvalError("EVL-09", at, "an import is {path, sha256}");
    const bytes = readSource(readFile, resolvePath(entryPath, path), "EVL-09", at, "library");
    const hash = sha256Hex(bytes);
    if (hash !== (imp as SourceMap).get("sha256")) {
      throw new EvalError("EVL-09", at, `the SHA-256 of library ${path} does not match (actual: ${hash})`);
    }
    const lib = parseSource(bytes, at);
    if (!(lib instanceof Map) || lib.get("madori_library") !== "1.0") {
      throw new EvalError("EVL-09", at, `library ${path} needs madori_library: "1.0"`);
    }
    const components = lib.get("components") ?? new Map();
    if (!(components instanceof Map)) throw new EvalError("EVL-09", at, `components of library ${path} is not a table`);
    out.push({ alias, sha256: hash, components });
  }
  return out;
}
