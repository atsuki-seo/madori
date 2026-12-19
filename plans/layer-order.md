# Implementation plan: one direction between the core's modules (layer-order)

- Created: 2026-12-19
- Target: this repository, branch `layer-order` from `main` at `a772e65`. `src/core/*`, a new check script
- Ground rules: the maintainer's working rules and the campaign's U3 (dependencies run one way: num → expr, geom → the document's data types → validate → build → evaluate/rules, changes; shared types sit in the lower layer; no cycle between the top modules, the directories directly under `src/core`). Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests. Candidate C11 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 0 decisions came from the campaign's "decide beforehand" (it has none), and 6 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: the core's top modules form a cycle: evaluate → build (rules build the document), build → validate, and validate → evaluate (the document's data types and `put` live in `evaluate/data.ts`); build also imports evaluate's types. One runtime file cycle exists inside evaluate (components → rules → walk → components). Move the shared pieces down, give each top module a rank, add a check that keeps the order, and remove the work done twice that the layering exposes.

### In scope

- `src/core/evaluate/data.ts` moves to a new top module `src/core/data/` (the document's data types and their helpers)
- The evaluator's identity constant (`EVALUATOR`) moves out of `evaluate/index.ts` so `changes` does not load the whole evaluator for it
- `expressionsIn` (shared by `rules.ts` and `components.ts`) moves, with the constants and helpers it uses (`KEY_TEMPLATE_FIELDS`, `RANGE`, `TEXT_FIELDS`, `templateParts`), to a file that imports none of `walk.ts`, `components.ts`, `rules.ts`, removing the runtime file cycle
- `build` computes the building model once (today `validate/index.ts:29` and `build/index.ts:38` both compute it)
- `scripts/check-layers.ts` and the gate `G-MD-IMPORT-ORDER`, run in CI and at commit time
- No behavior change, no version change

### Out of scope (with reasons)

- **Merging the walk's and the rules check's expression extraction**: candidate C12 (this plan only moves `expressionsIn`)
- **`src/core/evaluate/seam.ts`**: it keeps a type-only boundary between `walk.ts` and `components.ts`/`rules.ts`; with value imports one-way after this plan, removing it would create a type-only cycle inside evaluate, which U3 does not forbid but which brings no simplification. Kept (D5)

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `layer-order` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.6). (2026-12-19, decided on the recommendation: the campaign marks C11 "version: unchanged"; no behavior changes.)

### D3. Ranks of the top modules [Decided]

- **Decision:** `generated` 0, `num` 0, `expr` 1, `geom` 2, `data` 3, `validate` 4, `build` 5, `evaluate` 6, `changes` 7, `src/core/index.ts` 8, and `src/cli` 9. A file may import a file of the same top module or of a lower rank (two modules of the same rank may not import each other); `import type` follows the same rule (U3 says shared types sit lower). Only `package.json` and npm packages are outside the order: an import from `src/core` into `src/cli`, `scripts`, or `test` is against it. (2026-12-19, decided on the recommendation: it is U3's order with today's edges `geom → expr` and `changes → evaluate` placed one way.)

### D4. Runtime file cycles [Decided]

- **Decision:** besides the module order, the check rejects any cycle of value imports between files, anywhere under `src/`. Only a statement-level `import type {…}` or `export type {…} from` is type-only: with `verbatimModuleSyntax`, `import { type T } from` still loads the file at run time (found by the plan audit). Re-exports, side-effect imports, and destructured `await import("…")` are edges; an `import(…)` whose argument is not a quoted string is exit 2. (2026-12-19, decided on the recommendation: today there is one, components → rules → walk → components, safe only because no module uses another's value at load time; the check keeps that from becoming a load-order bug.)

### D5. `seam.ts` [Decided]

- **Decision:** kept (see §1). (2026-12-19, decided on the recommendation, closing the question `plans/remove-dead-code.md` D3 left to this candidate.)

### D6. Commit time [Decided]

- **Decision:** `G-MD-IMPORT-ORDER` runs in the pre-commit hook too, next to the six gates of `plans/commit-hooks.md`; the hook test's gate list follows. (2026-12-19, decided on the recommendation: the campaign item names commit time as the gate that should have caught the cycle, and the check reads files only, in about the time of `G-MD-EXPORTS`, 0.3 s.)

---

## 3. Current state (2026-12-19, measured on `a772e65` with a scan of the import statements)

- Cross-module edges (value / type-only): validate → evaluate 1 / 10 (`put` and the data types of `evaluate/data.ts`); build → evaluate 0 / 5; evaluate → build 1 / 1 (`rules.ts` builds the document); evaluate → validate 1 / 0 (`rules.ts` uses `buildModel`, since `plans/rules-fixes.md`); changes → evaluate 5 / 0; geom → expr 1 / 0; build → validate 8 / 5.
- So evaluate → build → validate → evaluate is a cycle of top modules; build → evaluate (types) is a second edge against the order.
- One runtime file cycle: `components.ts` imports `expressionsIn` from `rules.ts` (since `plans/evaluate-fixes.md`), `rules.ts` imports `walk.ts`, `walk.ts` imports `components.ts`.
- `changes/index.ts:13` imports `EVALUATOR` from `evaluate/index.ts`.
- The building model is computed in `validate/index.ts:29` and again in `build/index.ts:38` for one `build` call. `test/build.test.ts` and the conformance build fixtures pin the output.

---

## 4. Behavior specification

### 4.1 The order

- **S1** No file under `src/core` imports (value or type) a file of a higher-ranked top module than its own, per D3.
- **S2** No cycle of value imports exists between files under `src/`.
- **S3** The document's data types and `put` live in `src/core/data/`; nothing imports `src/core/evaluate/data.ts`.
- **S4** No file reached from `src/core/changes/` through value imports, directly or through other files, is `evaluate/index.ts`, `walk.ts`, `rules.ts`, or `components.ts`.

### 4.2 The check

- **S10** The check exits 2 when it reads no `.ts` file or finds no edge between modules, and on an `import(…)` without a quoted string.
- **S11** A specifier-level `import { type T }` cycle fails; a statement-level `import type` cycle passes; re-exports, side-effect imports, and `await import` count as edges.
- **S12** Every file under `src/` gets a place, whatever its extension, and every readable extension (`.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs`, `.cjs`) is read; an import of a file under `src/` that has no place is exit 2.
- **S13** A template literal or block comment that is still open at the end of a file is exit 2 (a regular expression read as a division no longer hides the imports after it), and `/` after the `)` of `if`, `while`, or `for` starts a regular expression.
- **S14** A specifier that starts with `/` or `file:`, and a symbolic link under `src/` (mode 120000), are exit 2.
- **S15** The public `build` returns `{ ok, result }` or `{ ok, items }` only, without the model that `buildDocument` returns inside the core; `validateDocument` returns the model it validated.
- **S5** `scripts/check-layers.ts` exits 1 and names `<file> -> <target>` for each import against the order, and each cycle as `cycle: a -> b -> … -> a`; it exits 0 with a count of the files and imports it checked when there is none.
- **S6** It reads import statements with the same reader as `scripts/check-exports.ts` (one shared reader in `scripts/lib/`), so the forms that reader accepts or rejects are the same; a top module that has no rank, or a file outside the known modules, is exit 2.
- **S7** `G-MD-IMPORT-ORDER` runs the check in `bash scripts/gates.sh`, in CI, and in the pre-commit hook; `scripts/test-gates.sh`'s gate list and `test/hooks.test.ts`'s commit-time list name it.

### 4.3 The work done twice

- **S8** One `build` call computes the building model once, and one `evaluate` with rules computes it once too (`rules.ts:53` builds and `:63` built the model again); a document that fails the schema computes none.

### 4.4 No behavior change

- **S9** All tests, fixtures, examples, and determinism checks give the same results as at `a772e65`.

### 4.5 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/data/` (new), `src/core/evaluate/*`, `src/core/validate/*`, `src/core/build/*`, `src/core/changes/*`, `src/core/index.ts` (imports), `src/cli/main.ts`, `scripts/adapters/validate.ts` (imports) |
| Scripts | `scripts/check-layers.ts` (new), `scripts/lib/imports.ts` (new, the shared reader), `scripts/check-exports.ts`, `scripts/gates.sh`, `scripts/test-gates.sh`, `.githooks/pre-commit` (and `pre-merge-commit` if it lists gates) |
| Tests | `test/check-layers.test.ts` (new), `test/check-exports.test.ts` (unchanged behavior), `test/hooks.test.ts`, `test/readme.test.ts`, tests whose imports name `evaluate/data.ts` |
| Docs | `README.md` (the gate and the commit-time list) |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `a772e65`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-LO-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 17 `PASS G-MD-*` lines (with `G-MD-IMPORT-ORDER`); 68 divergences |
| `G-LO-PR` | the pull request's run | both jobs succeed |
| `G-LO-MAIN` | the push run of `main` after the merge | one run, success |
| `G-LO-SAME` | `git diff --exit-code a772e65 -- spec conformance` and the test count equals the start's minus 0 plus the new tests | no diff; no test removed |
| `G-LO-OLD-PATH` | `git grep -n --untracked 'evaluate/\(\./\)*data' -- src test scripts; git ls-files src/core/evaluate/data.ts` | grep exits 1; ls-files prints nothing |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/check-layers.test.ts` | S5, S6 on small trees in a temporary git repository, as `test/check-exports.test.ts` does | P1-1 |
| `G-MD-IMPORT-ORDER` on the repository | S1–S4 | P1-1 |
| `test/build.test.ts` (a counting probe) | S8: one `build` call calls the model builder once | P1-1 |
| every existing test, `G-MD-CONFORMANCE`, `G-MD-EXAMPLES`, `G-MD-DETERMINISM` | S9 | P1-1 |
| `scripts/test-gates.sh`, `test/hooks.test.ts` | S7 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `G-MD-IMPORT-ORDER`; `check-layers.test.ts` an upward import | add `import type { Data } from "../evaluate/…"` to a validate file | P1-1 |
| S1 | boundary | `check-layers.test.ts` a type-only upward import | exempt `import type` | P1-1 |
| S2 | normal | `G-MD-IMPORT-ORDER`; `check-layers.test.ts` a three-file cycle; two separate cycles are both named | make `rules.ts` import `walk.ts` again; report the first cycle only | P1-1 |
| S2 | boundary | `check-layers.test.ts` a type-only cycle passes | count type imports in cycles | P1-1 |
| S3 | normal | `G-LO-OLD-PATH` | keep a re-export at the old path | P1-1 |
| S4 | normal | `G-MD-IMPORT-ORDER`'s reachability rule; `check-layers.test.ts` a relay file and `../evaluate/./index.ts` | import `EVALUATOR` through a relay | P1-1 |
| S5 | normal | `check-layers.test.ts` output lines and count | exit 0 always | P1-1 |
| S6 | data | `check-layers.test.ts` an unranked module, a core file importing `src/cli`, `scripts`, `test`; `src/cli` importing core internals passes; a `.mjs` is read; `num` and `generated` may not import each other; `check-exports.test.ts` still passes on the shared reader | default an unknown module to rank 0 | P1-1 |
| S7 | real path | `test-gates.sh` list and gate cases (an upward import, an unreadable form, in the copy), `hooks.test.ts` list, `readme.test.ts` commit-time list, `G-LO-ALL` | leave the gate out of the hook; make the gate ignore the check's status | P1-1 |
| S8 | cost | `build.test.ts` counting probe for `build`, `evaluate` with rules, and a schema failure | compute the model in both places again | P1-1 |
| S10 | boundary | `check-layers.test.ts` an empty tree, a tree with no cross-module edge, a template-literal `import()` | list `src/core/*.ts` only; ignore the dynamic form | P1-1 |
| S11 | boundary | `check-layers.test.ts` the four import forms in cycles and edges | treat all-`type` specifiers as type-only; build edges from used names only | P1-1 |
| S12 | boundary | `check-layers.test.ts` a `.mts` and a `.js` relay from `changes` to `walk.ts` | read `.ts` and `.mjs` only | P1-4 |
| S13 | boundary | `check-layers.test.ts` `if (s) /\`/.test(s);` before an upward import; an unclosed template | treat `)` then `/` as division; accept an open template at the end | P1-4 |
| S14 | boundary | `check-layers.test.ts` an absolute specifier, a `file:` one, a symbolic link | skip non-relative specifiers | P1-4 |
| S15 | normal | `api.test.ts` `Object.keys(build(doc))` | return `buildDocument`'s result directly | P1-4 |
| S9 | side effects | the full suite, conformance, examples, determinism | — (no output is meant to change) | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/layer-order.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/layer-order.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/layer-order.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (13): three silent passes (extensions other than `.ts`/`.mjs`, a regular expression read as a division, absolute specifiers and symbolic links) became S12–S14; the public `build` without the model became S15; tests for S4's file list, S10's same-module-only tree, S5's every cycle, and S11's two re-export forms were added in P1-4; S2's breakage was restated (`rules.ts` no longer imports `walk.ts`, so re-importing `expressionsIn` alone makes no cycle). Recorded, not changed: the gate runs with node's type stripping, which `hooks.test.ts`'s temporary-directory test pins; a future warning from the structure check would make `build` return `{ok:false, items: []}`.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): specifier-level `type` imports load at run time (D4, S11), re-exports, side-effect and dynamic imports as edges (S11), non-literal `import()` (S10), only `package.json` outside the order and `src/cli` ranked 9 (D3, S6), an empty read (S10), reachability for S4, gate cases and lists (S7), the constants that move with `expressionsIn`, the gate's name (`G-MD-IMPORT-ORDER`, not one letter from `G-MD-LAYER`), the model built twice in rules (S8), same-rank modules, and the file list were taken. None was left out.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D6 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/layer-order.md` is 6 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main layer-order` |
| P1-1 | §4: the moves, the check, the gate, the single model | the tests pass with 0 skipped; `G-LO-ALL`; `G-LO-SAME`; `G-LO-OLD-PATH`; the §5.3 breakages fail (noted in the commit message) |
| P1-4 | The coverage audit's findings: S12–S15, and tests for S4's four files, a tree with only same-module imports (S10), every cycle and every reach named (S5), `export { type X } from` in a cycle and `export type {…} from` out of one (S11) | the tests pass; `G-LO-ALL` |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-LO-PR` |
| P1-3 | Merge into `main`, push | `G-LO-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.5 |
| P1-2 | P1-1 | `plans/layer-order.md` |
| P1-4 | P1-2 | `scripts/check-layers.ts`, `scripts/lib/imports.ts`, `test/check-layers.test.ts`, `test/check-exports.test.ts`, `test/api.test.ts` |
| P1-G | P1-4 | — |
| P1-3 | P1-G | — |

One task: the moves touch the imports of most core files, which every other piece would conflict with.

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `a772e65` on `main`; 16 gates pass; 68 divergences; 2,774 tests
- Phase gates:
  - P1-G — pull request #9, run `50447109210` on `b08619f` (success, both jobs)
- End: every goal passes on `main` after the merge: 17 gates (with `G-MD-IMPORT-ORDER`), 2,828 tests; 68 divergences; module edges all downward, no runtime file cycle
- Changed outputs: none. `scripts/check-exports.ts` now shares the reader, so a non-literal `import(` under `src/` is exit 2 for it too; the gate runs with node's type stripping instead of `tsx`, which leaves `tsx-*` directories in `TMPDIR`

---

## 10. Risks

- **R1. Moving `data.ts` breaks the browser bundle test**: `test/layer.test.ts` bundles the core with esbuild; it runs in the suite, so a missing import fails it.
- **R2. Candidates C12–C14 conflict with the moves**: they come after this plan and start from its result.
