import { EvalError } from "../expr/value.ts";
import { type Data, type DataMap, isDataMap } from "../evaluate/data.ts";
import { sha256Hex } from "../evaluate/imports.ts";
import { parseSource, type ReadFile, sourceToData } from "../evaluate/load.ts";
import { applyChangeList, type Validate } from "./apply.ts";

// Reads the change document at `changesPath` and the base it names, and applies it (SPEC 7).
export function applyChangesFile(changesPath: string, readFile: ReadFile, validate: Validate): DataMap {
  const raw = readFile(changesPath);
  if (raw === undefined) throw new Error(`cannot read ${changesPath}`);
  const chg = readData(raw, "CHG-01");
  if (!isDataMap(chg) || chg.madori_changes !== "1.0") {
    throw new EvalError("CHG-01", [], 'a change document needs madori_changes: "1.0"');
  }

  const base = chg.base;
  if (!isDataMap(base) || typeof base.path !== "string" || typeof base.sha256 !== "string") {
    throw new EvalError("CHG-02", ["base"], "base needs path and sha256 as strings");
  }
  const baseBytes = readFile(resolvePath(changesPath, base.path));
  if (baseBytes === undefined) throw new EvalError("CHG-02", ["base"], `cannot read the base ${base.path}`);
  const actual = sha256Hex(baseBytes);
  if (actual !== base.sha256) {
    throw new EvalError("CHG-02", ["base"], `the SHA-256 of the base ${base.path} does not match (actual: ${actual})`);
  }
  const doc = readData(baseBytes, "CHG-04");
  if (!isDataMap(doc)) throw new EvalError("CHG-04", ["base"], `the base ${base.path} is not a table`);

  if (!Array.isArray(chg.changes)) throw new EvalError("CHG-01", ["changes"], "changes is not an array");
  return applyChangeList(doc, chg.changes, sha256Hex(raw), validate);
}

// A change document that is not JSON data is malformed (CHG-01); a base that is not cannot become a
// conformant document (CHG-04).
function readData(bytes: Uint8Array, code: "CHG-01" | "CHG-04"): Data {
  try {
    return sourceToData(parseSource(bytes, []), []);
  } catch (err) {
    if (err instanceof EvalError) throw new EvalError(code, code === "CHG-04" ? ["base"] : err.path, err.message);
    throw err;
  }
}

// `rel` is relative to the directory of `fromFile`; both are POSIX paths.
function resolvePath(fromFile: string, rel: string): string {
  const joined = rel.startsWith("/") ? rel : fromFile.slice(0, fromFile.lastIndexOf("/") + 1) + rel;
  const absolute = joined.startsWith("/");
  const out: string[] = [];
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg !== "..") out.push(seg);
    else if (out.length > 0 && out.at(-1) !== "..") out.pop();
    else if (!absolute) out.push(seg);
  }
  return (absolute ? "/" : "") + out.join("/");
}
