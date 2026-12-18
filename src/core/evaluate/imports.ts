// Contract for P3-2 (SPEC 5.10, 6.2 step 3). Evaluation calls `loadImports` once, after the parameters
// and before anything else, with the top-level `imports` value as read (undefined when absent).
// It must:
// - resolve each `path` against the directory of `entryPath` (POSIX), read it with `readFile`
//   (undefined means missing: EVL-09 at ["imports", alias]), compare `sha256Hex` of the bytes with
//   `sha256` (EVL-09), parse it with `parseSource`, and check that `madori_library` is "1.0" (EVL-09);
// - return the libraries in written order. `components` holds the library's `components` table as read.
// Evaluation writes `{alias: sha256}` of the result into `provenance.imports` when it is not empty, and
// passes the result to `buildComponentTable` (components.ts).
// Until P3-2, any non-empty `imports` throws NotImplementedError.

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { ReadFile, Source, SourceMap } from "./load.ts";
import { NotImplementedError } from "./seam.ts";

export interface Library {
  readonly alias: string;
  readonly sha256: string;
  readonly components: SourceMap;
}

export function sha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function loadImports(imports: Source | undefined, _entryPath: string, _readFile: ReadFile): Library[] {
  if (imports === undefined || imports === null || (imports instanceof Map && imports.size === 0)) return [];
  throw new NotImplementedError("imports");
}
