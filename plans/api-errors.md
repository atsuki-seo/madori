# Implementation plan: no failure without a rule code (api-errors)

- Created: 2026-12-19
- Target: this repository, branch `api-errors` from `main` at `53878a1`. TypeScript core `src/core`, CLI `src/cli`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 16 `G-MD-*` gates in `scripts/gates.sh`, the commit-time hooks, and CI on pull requests (`plans/ci-tidy.md`). Candidate C5 of the maintainer's structure-review campaign, which fixed part of the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D3), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: SPEC 2.2 (`SPEC.md:96`) requires the evaluator to reject an input by naming a rule code. Today some inputs escape as a plain JavaScript error: the CLI exits 1 without a code and the API throws instead of returning `{ ok: false }`. Give every such input a rule code through explicit, documented resource limits, make a missing or unreadable file a coded error, count component inclusion toward the 100,000-element limit, and say in the API what `build` throws.

### In scope

- Limits: expression depth, size of exact numbers, template padding width, include nesting depth (§4.1)
- Inclusion counted toward EVL-06 (§4.2)
- Files that cannot be read: the entry, a library, a change document, its base (§4.3)
- `build` with a malformed ruleset (D5), the API and README (§4.4)
- Version 0.1.1 (D2)

### Out of scope (with reasons)

- **CLI argument errors**: candidate C9
- **Reading numbers from their YAML text**: candidate C10
- **Time and memory limits**: a huge `repeat` range filtered by `when` still runs long (`plans/ts-conformant-impl.md` R6), and inputs below every limit can still exhaust memory; callers set time and memory limits
- **The size of `parseExpr`'s cache** (`src/core/expr/parser.ts:223`), which grows with the distinct expressions a long-lived caller evaluates

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `api-errors` from `main`; the phase gate opens a pull request and reads its run (CI runs only on `main` and pull requests); then merge into `main` with `--no-ff`, push `main` alone (not together with the branch, `plans/ci-tidy.md` §9), and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** 0.1.0 → 0.1.1 in `package.json` and README's "The version is 0.1.1." (2026-12-18, the campaign: "patch +1"; no fixture holds the version.)

### D3. Codes, limits, missing entry, inclusion [Decided]

- **Decision:** each new rejection takes the nearest of the spec's 98 codes: an expression too deep → EVL-01; a number too large → EVL-03; nesting too deep → EVL-12; an import that cannot be read → the import code (EVL-09). The limit values go into README. A missing entry file returns `{ ok: false }` too. Component inclusion counts toward the 100,000 limit (EVL-06). Version patch +1. (2026-12-18, decided by the maintainer in the campaign.)

### D4. The limit values and the remaining codes [Decided]

- **Decision:** (2026-12-19, decided on the recommendation: each limit is far above any floor plan and far below where JavaScript fails; each code is the nearest in `spec/definitions/rules.yaml`.)
  - Expression nesting depth (operators, calls, parentheses, `if`, chains of `+` and `and`/`or`) at most **256**, counted while parsing → EVL-01. (First drafted as 1,000; the plan audit showed 1,000 nested calls already overflow the parser, and 1,000 parentheses overflow inside deep includes.)
  - An exact number's numerator and denominator at most **65,536 bits** each (about 19,700 decimal digits) → EVL-03. `a*a` squared 25 times needs 2^25 times the bits of `a`.
  - Template padding width at most **1,000** → EVL-07 (the template's format). `{1:0999999999}` asks for a billion characters.
  - Include nesting depth at most **64** → EVL-12, per D3's example (the audit suggested EVL-08, "components … not circular"; D3's wording maps nesting to EVL-12, so it stays).
  - The result of one template at most **1,000,000** characters → EVL-07.
  - A change document's `set` path at most **64** segments → CHG-01.
  - YAML nesting at most **256** levels, checked before parsing deeper, → EVL-12 (today the yaml library's stack overflow becomes EVL-12 at a depth that depends on the stack).
  - A number whose absolute value exceeds 2^53 where validation reads it (outside `ext`) is a SCH-01 item (found in P1-1: finite but huge coordinates made `build` produce NaN and `validate` report a wrong FIX-01; beyond 2^53 a double no longer holds every integer). One arc is approximated by at most 1,000 points (a huge radius made the step round to 0 and never end); beyond a radius of about 400 m for a half circle the polyline is coarser than SPEC 8.2's 0.5 mm, a limit of this implementation that README states. Such a number so `validate` returns items and `build` returns `{ ok: false, items }`; through rules it becomes EVL-16 and through a change document CHG-04, as validation failures already do.
  - The size limit on numbers applies to numbers that evaluation computes (results of arithmetic), not to literals, to `ext`, or to the input of `validate` and `build`, which the spec bounds nowhere.
  - Parameter reference chains and the variables of one `repeat` get no limit: the code that walks them stops recursing.
  - The entry file or an import cannot be read (missing, a directory, `readFile` throws) → EVL-09 ("the external library exists"), the nearest code about a file that must exist.
  - A change document that cannot be read → CHG-01 (the change's target exists); its base that cannot be read → CHG-02 (the base's SHA-256 cannot match).
- Alternative: one catch-all that turns any `RangeError` into a code; rejected because the code would not say which limit was hit, and a stack overflow can leave partial state.

### D5. `build` with a malformed ruleset [Decided]

- **Decision:** `build` keeps throwing `RulesetError` for a malformed `ruleset` option; the public API exports `RulesetError`, and README says so. (2026-12-19, decided on the recommendation: the ruleset is the caller's configuration, not the document; no rule code covers it, and the bundled ruleset is valid, so the throw means a programming error the caller can tell apart with `instanceof`.)
- Alternative: return `{ ok: false, items }` with a made-up code; rejected because the 98 codes are the spec's.

---

## 3. Current state (2026-12-19)

- Reproductions (from the campaign's review, re-run then): `a*a` 25 levels deep → `Maximum BigInt size exceeded`; `{1:0999999999}` → `Invalid string length`; a 10,000-term sum → `Maximum call stack size exceeded`; 3,000 nested includes → `Maximum call stack size exceeded`; importing a directory → `EISDIR`. Each exits 1 from the CLI without a code; the API throws.
- `evaluate` and `applyChanges` throw a plain `Error` when the entry is missing (`src/core/evaluate/index.ts:25`, `src/core/changes/index.ts:10`), against README's promise (`README.md:100-101`). The CLI prints `error: cannot read …` without a code (`src/cli/main.ts:50`), against README's "Errors print the rule code".
- `build` throws `RulesetError` for a malformed ruleset (`src/core/build/ruleset.ts:27-63`, reached from `src/core/build/index.ts:32`); `RulesetError` is no longer exported (`plans/remove-dead-code.md`).
- Two includes per level, 19 levels deep, make 524,288 nodes in 34 s and exit 0; 22 levels do not finish in 120 s; `repeat` stops at 100,001 with EVL-06 (SPEC 5.6, `SPEC.md:1096`).
- `readFile` is the caller's: the CLI's throws `EISDIR` for a directory.

---

## 4. Behavior specification

### 4.1 Limits

- **S1** For each nesting form (parentheses, `not`, unary minus, calls, `if`, chains of `+`, chains of `and`/`or`) and each place (a parameter, the body, a rule's `when`, a component parameter, a repeat range), an expression nested 256 deep evaluates, and 257 deep is rejected with EVL-01; a 256-deep expression inside 64 nested includes evaluates.
- **S2** A 10,000-term sum is rejected with EVL-01, not a stack overflow.
- **S3** A number whose numerator or denominator needs more than 65,536 bits is rejected with EVL-03; one of exactly 65,536 bits is kept.
- **S4** A template padding width of 1,000 works and 1,001 is rejected with EVL-07, for space and zero padding, a negative value, and `{1:00000000001001}`.
- **S17** A template whose result exceeds 1,000,000 characters is rejected with EVL-07 (nested component parameters, a large parameter, a repeat, many padded fields).
- **S5** Includes nested 64 deep evaluate; 65 deep is rejected with EVL-12.
- **S18** A chain of 100,000 parameters each referring to the previous one evaluates.
- **S19** A `repeat` with 5,000 variables evaluates or is rejected with a code, without a stack overflow.
- **S20** A change document `set` whose path has 65 segments is rejected with CHG-01; YAML nested 257 levels is rejected with EVL-12 and 256 levels is read.
- **S21** `validate` of a document whose coordinates are 10^400 returns SCH-01 items; `build` returns `{ ok: false, items }`; the same document through rules gives EVL-16, and through a change document CHG-04.
- **S6** README states every limit and its code as an implementation limit outside the spec (separate from `conformance/divergences.yaml`), the values match the constants in the code, and each rejection's message says it hit a limit.

### 4.2 Inclusion and the element limit

- **S7** Elements and node-table entries created by `repeat` and by component inclusion are counted once where they are created (not again when a component body is walked for another inclusion), and count toward the document-wide limit of 100,000 elements; the element that would be the 100,001st is rejected with EVL-06, and evaluation stops there (the 22-level double include ends promptly).
- **S8** A document that includes exactly 100,000 elements in total evaluates.

### 4.3 Files

- **S9** `evaluate` returns `{ ok: false, error }` with EVL-09 when the entry file is missing, when `readFile` returns something other than a `Uint8Array`, or when it throws.
- **S10** An import that is a directory, missing, whose `readFile` throws, or returns something other than a `Uint8Array` is rejected with EVL-09.
- **S11** `applyChanges` returns `{ ok: false }` with CHG-01 when the change document cannot be read, and with CHG-02 when its base cannot be read or is not a `Uint8Array`.
- **S12** The CLI prints the rule code for each of S9–S11, and for `validate` and `build` of a file that cannot be read (EVL-09) or is not a YAML mapping (SCH-01), and exits 1.

### 4.4 API

- **S13** `evaluate` and `applyChanges` never throw for any input document or parameter values (non-strings included); every failure is `{ ok: false, error }` with an `EvalError` whose `code` is one of the spec's codes. `validate` only returns items, and `build` only returns `{ ok, … }` or throws `RulesetError`. Checked on the fixtures' inputs, a table of adversarial inputs (each form of §4.1 and S17–S21), and a seeded structural fuzz (repeat, nest, and lengthen parts of the examples).
- **S14** `build` with a malformed `ruleset` throws `RulesetError`, which `src/core/index.ts` exports; README says so.
- **S15** README's API section lists every value `src/core/index.ts` exports.

### 4.4b Found by the coverage audit

- **S22** A non-integer value in an integer field (`=400.0000000000000001`, which a double rounds to 400) is a SCH-01 item, and a number is converted to a double through its exact decimal, so a rational with more than 1,024 bits converts to its value instead of NaN; the 2^53 bound compares exact values (2^53 + 1 is rejected).
- **S23** When the CLI's output would exceed the JavaScript string limit, it prints a coded error (EVL-06, "the output is larger than this implementation can write") instead of `Invalid string length`.
- **S24** The `include` entries of an included component body count toward the 100,000-element limit, so a doubling of empty components stops with EVL-06.
- **S25** `validate` and `build` check the document they are given without recursion: nesting past the YAML limit, a cycle, or a value that is not a `Data` value (a JavaScript number, a function) is a SCH-01 item, not a throw.
- **S26** The YAML nesting limit also applies to the resolved document: `evaluate` rejects a result deeper than 256 with EVL-12 and `applyChanges` with CHG-04, so every document the implementation writes can be read back by `validate` and `build`.
- **S27** README says that the expression depth counts flat chains (`+`, `and`/`or`) too, and that the magnitude limit shows as EVL-16 through rules and CHG-04 through a change document.

### 4.5 Version

- **S16** `package.json` has version 0.1.1 and README says "The version is 0.1.1.".

### 4.6 What is added or changed

| Kind | ID / path |
| --- | --- |
| Limits | constants for S1, S3, S4, S5 in `src/core` (one place each) |
| Codes | no new code; new uses of EVL-01, EVL-03, EVL-06, EVL-07, EVL-09, EVL-12, CHG-01, CHG-02 |
| API | `RulesetError` exported again |
| Tests | the tests of §5.2 |
| Docs | `README.md` (limits, files, `RulesetError`, version) |
| Version | `package.json` 0.1.1 |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `53878a1`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-AE-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, 16 `PASS G-MD-*` lines; `G-MD-CONFORMANCE` reports the same 25 divergences |
| `G-AE-PR` | the pull request's run (`plans/ci-tidy.md` `G-CI-PR` form) | both jobs succeed |
| `G-AE-MAIN` | the push run of `main` after the merge | one run, success |
| `G-AE-NO-SPEC` | `git diff --exit-code 53878a1 -- spec conformance/fixtures` | no diff |

### 5.2 Tests

Expected codes and paths are written by hand from SPEC and `rules.yaml`, not from the implementation. Inputs are built in the test (repeated text), not read from outside the repository.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/limits.test.ts` (new) | S1–S5, S7, S8 at the limit and one past it, through `evaluate` | P1-1 |
| `test/api.test.ts` (new) | S9–S11, S13 (every fixture input of kind `evaluate` and `changes`, and the §3 reproductions, through the API: no throw, codes from `rules.json`), S14 | P1-1 |
| `test/cli.test.ts` | S12 | P1-1 |
| `test/readme.test.ts` | S6, S14, S15, S16 | P1-1 |

A failing test is not loosened; the cause is investigated.

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | boundary | `limits.test.ts` each form × each place at 256 and 257, and inside 64 includes | measure depth after parsing; leave calls out of the count | P1-1 |
| S2 | real path | `limits.test.ts` 10,000-term sum | drop the depth check | P1-1 |
| S3 | boundary | `limits.test.ts` 65,536 and 65,537 bits | check only the numerator | P1-1 |
| S4 | boundary | `limits.test.ts` width 1,000 and 1,001 | drop the width check | P1-1 |
| S5 | boundary | `limits.test.ts` depth 64 and 65 | set the limit to 65; leave library components out of the count | P1-1 |
| S6 | document | `readme.test.ts` compares README's numbers with the exported constants | change a constant only | P1-1 |
| S7 | boundary | `limits.test.ts` includes that reach 100,001 elements; the 22-level double include within the test timeout | count repeat only | P1-1 |
| S8 | boundary | `limits.test.ts` exactly 100,000 | count off by one | P1-1 |
| S9 | boundary | `api.test.ts` missing, non-bytes, throwing `readFile` | rethrow | P1-1 |
| S10 | real path | `api.test.ts` and `cli.test.ts` import of a directory | let `EISDIR` through | P1-1 |
| S11 | normal | `api.test.ts` missing change document, missing base | throw a plain `Error` | P1-1 |
| S12 | real path | `cli.test.ts` output contains the code | print the message only | P1-1 |
| S13 | data | `api.test.ts` over the fixture inputs, the adversarial table, and the seeded fuzz, through all four functions | throw on one limit | P1-1 |
| S14 | normal | `api.test.ts` malformed ruleset → `RulesetError` via the public import | stop exporting it | P1-1 |
| S15 | document | `readme.test.ts` lists `src/core/index.ts`'s value exports and finds each in README | add an export without README | P1-1 |
| S17 | boundary | `limits.test.ts` the four template blow-ups | check the width only | P1-1 |
| S18 | boundary | `limits.test.ts` 100,000-parameter chain | put back the recursive `visit` | P1-1 |
| S19 | boundary | `limits.test.ts` 5,000 repeat variables | put back the recursive `combinations` | P1-1 |
| S20 | boundary | `limits.test.ts` 65-segment `set` path; YAML 256 and 257 deep | drop the path check; rely on the library's overflow | P1-1 |
| S21 | real path | `api.test.ts` 10^400 coordinates through validate, build, rules, changes | convert without the finiteness check | P1-1 |
| S22 | boundary | `api.test.ts` long decimals in integer fields; 2^53 + 1; a 1,100-bit rational near 400 | convert through `Number(num)/Number(den)` | P1-4 |
| S23 | real path | `cli.test.ts` a 353-byte document whose output passes the string limit | let `RangeError` through | P1-4 |
| S24 | boundary | `limits.test.ts` doubling of empty components | count only nodes and the five lists | P1-4 |
| S25 | boundary | `api.test.ts` a 20,000-deep `ext`, a cycle, a JSON-parsed document | recurse in `jsonValue` | P1-4 |
| S26 | real path | `cli.test.ts` evaluate then validate for a 254-deep parameter list, a 249-deep fixture `ext` in a component, a 252-deep `set` | check depth on input only | P1-4 |
| S27 | document | `readme.test.ts` | drop the sentences | P1-4 |
| S16 | document | `readme.test.ts` (existing version check) | bump only `package.json` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/api-errors.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/api-errors.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/api-errors.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (15): four inputs that still threw without a code and one that never ended became S22–S25; results that the reader rejected became S26; README wording S27; seven tests that did not check their claims were strengthened in P1-4. Not taken: CLI write failures such as an output path that is a directory (candidate C9), and slow but finishing inputs below the limits (out of scope, §1).

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): seven inputs that still threw without a code (template results, parser recursion, parameter chains, repeat variables, deep `set` paths, huge coordinates, non-byte `readFile` results) became D4's limits and S17–S21; the measuring point of the number limit, the counting of S7, validate and build in S13, the fuzz, CLI `validate` and `build`, and the wording of README became parts of S6, S7, S12, S13. Not taken: the `parseExpr` cache and memory exhaustion (out of scope, §1), and EVL-08 for include depth (D4).

---

## 6. Phases and tasks

### Phase 0 — Decisions and preparation

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/api-errors.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main api-errors` |

### Phase 1 — Limits, files, API

| ID | Task | Done condition |
| --- | --- | --- |
| P1-1 | §4 | the tests of §5.2 pass with 0 skipped; `G-AE-ALL`; `G-AE-NO-SPEC`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-4 | The coverage audit's findings: S22–S27, and the tests that did not check their claims (S1 places and calls holding chains, S5 library components, S9 other array views, S13 fuzz through `applyChanges`, S18 a reversed chain, S21 rules, changes, the 2^53 edge, `ext`, rationals) | the tests of §5.2 pass; `G-AE-ALL`; the breakages the audit tried now fail the tests |
| P1-G | Pull request | `G-AE-PR` |
| P1-3 | Merge into `main`, push | `G-AE-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `src/core/expr/*`, `src/core/num/*`, `src/core/evaluate/*`, `src/core/changes/*`, `src/core/index.ts`, `src/cli/main.ts`, `test/limits.test.ts`, `test/api.test.ts`, `test/cli.test.ts`, `test/readme.test.ts`, `README.md`, `package.json` |
| P1-2 | P1-1 | `plans/api-errors.md` |
| P1-4 | P1-2 | as P1-1, and `src/core/validate/schema.ts`, `src/cli/yaml.ts` |
| P1-G | P1-4 | — |
| P1-3 | P1-G | — |

One task: the limits share the evaluator's call paths, and splitting them would make the tasks touch the same files.

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `53878a1` on `main`; 16 gates pass
- Phase gates:
  - P1-G — pull request #3, run `50392802658` on `2d7a03d` (success, both jobs)
- Changed outputs: none of the fixtures or examples; new rejections only for inputs past the limits of D4
- End: every goal passes on `main` after the merge: 16 gates, 2,369 tests; 25 divergences; version 0.1.1. `src/core/build/issues.ts` and `src/core/build/ruleset.ts` still convert rationals with `Number(num)/Number(den)` (candidate C14 unifies the conversion with `nearestDouble` in `src/core/validate/schema.ts`)

---

## 10. Risks

- **R1. A limit check slows evaluation**: the number-size check runs on every arithmetic result. Use the bit length of the BigInt parts (`toString(2).length` is too slow; compare with a precomputed bound), and check that `G-MD-TEST` and `G-MD-CONFORMANCE` take no longer than at the start (±20 %).
- **R2. A fixture hits a limit**: S13 runs every fixture input; a fixture that hits a limit means the limit is too low, not that the fixture is wrong.
