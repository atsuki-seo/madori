# Implementation plan: one copy of each evaluator rule and list (evaluator-dedupe)

- Created: 2026-12-19
- Target: this repository, branch `evaluator-dedupe` from `main` at `669951a`. `src/core/evaluate/`, `src/core/data/`, `src/core/validate/model.ts`
- Ground rules: the maintainer's working rules and the campaign's U4 (definitions in one place: vocabularies and lists that the spec's definitions hold are generated, never copied by hand). Prerequisite goals: the 17 `G-MD-*` gates (including `G-MD-IMPORT-ORDER` of `plans/layer-order.md`), the commit-time hooks, CI on pull requests. Candidate C12 of the maintainer's structure-review campaign

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 0 decisions came from the campaign's "decide beforehand" (it has none), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: the walk and the rules check used to copy the walk's reading of expressions, and the copies drifted (the wrong EVL-13 fixed in `plans/rules-fixes.md`). `plans/layer-order.md` moved the shared constants into `src/core/evaluate/expressions.ts`; what is left is (a) the decision "is this value an expression, a text, or a template, and is this key a template" is still written twice, once in `walk.ts` as it evaluates and once in `expressions.ts` as it lists, (b) pairs of constants that say the same thing under two names, and (c) the list of a level's element arrays written by hand in three places, which `schemas.json` already holds.

### In scope

- One classifier of values and keys in `expressions.ts`, used by the walk (to evaluate) and by `expressionsIn` (to list)
- One constant per meaning: `KEY_TEMPLATE_FIELDS` (and no `MAP_KEY_FIELDS`), `RESERVED_NAMES` (and no `FACT_SCOPES`), `TOP_LEVEL_ONLY` with `NOT_EXPANDED` derived from it
- The plane element arrays (`edges`, `spaces`, `openings`, `fixtures`, `equipment`) derived from the level schema in `src/core/generated/schemas.json`, in `src/core/data/`, used by `walk.ts`, `components.ts`, and `validate/model.ts`
- No behavior change, no version change

### Out of scope (with reasons)

- **A gate that forbids hand-written lists of generated words** (the campaign item asks this plan to decide): D4
- **The `rules.ts` table of facts and the element kinds each reads** (`rules.ts:14-19`): it is the spec's rule table (SPEC 5.11), not a copy of a generated list

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `evaluator-dedupe` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.6). (2026-12-19, decided on the recommendation: the campaign marks C12 "version: unchanged"; no behavior changes.)

### D3. Where the plane list comes from [Decided]

- **Decision:** from the level object's properties in the generated `schemas.json` whose schema is an array of element objects, read once at module load in `src/core/data/`; a test pins it to the five names in SPEC's level table, so a schema change that adds a list shows up as a failing test with the new name. (2026-12-19, decided on the recommendation: U4; `data` sits above `generated` in the module order, so every user may import it.)

### D4. A gate against hand-written lists [Decided]

- **Decision:** no new gate. After this plan no hand-written copy is left among the ones in scope (the ones kept are listed with reasons at the end of §5.3), and a word-level lint would have to guess which literal arrays are vocabulary. A test pins each derived list instead (S6). (2026-12-19, decided on the recommendation; the campaign item left the choice to this plan.)

---

## 3. Current state (2026-12-19, on `669951a`)

- `walk.ts:41` decides text by `TEXT_FIELDS.has(key)`, `walk.ts:117` decides a template key by `KEY_TEMPLATE_FIELDS.has(key)`, `walk.ts:253` splits ranges with `RANGE`; `expressions.ts:14-26` repeats the same three decisions to list expressions for the rules check and for component defaults.
- `components.ts:27` `MAP_KEY_FIELDS = {nodes, heights}` equals `expressions.ts:5` `KEY_TEMPLATE_FIELDS`.
- `rules.ts:26` `FACT_SCOPES = {unit, building}` equals `params.ts:8` `RESERVED_NAMES`.
- `index.ts:14` `NOT_EXPANDED` is `walk.ts:14` `TOP_LEVEL_ONLY` plus `provenance`.
- `walk.ts:15` and `components.ts:21` write `PLANE_LISTS = [edges, spaces, openings, fixtures, equipment]`; `validate/model.ts:360` writes the same names with their element kinds.
- Behavior is pinned by `test/evaluate*.test.ts`, the conformance fixtures, and the examples.

---

## 4. Behavior specification

- **S1** `expressions.ts` exports one classifier that, given a value and the key it sits under, says whether it is an expression, a template, a table, a list, or a scalar, how the children of a table are read (field table, table of argument names, node-id table), and whether `ext` is skipped (not inside a node-id table); `walk.ts`, `components.ts`, and `expressionsIn` call it, and `walk.ts` and `components.ts` test neither `text_fields`, `TEXT_FIELDS`, `NODE_ID_TABLES`, `RANGE`, nor `startsWith("=")` on their own. How `cases` and `repeat` read their branches and value lists stays in `walk.ts` (`resolve`, `choose`, `rangeValues`) and `expressions.ts` (`casesExpressions`, `rangeExpressions`); the agreement test (S2) keeps the two in step.
- **S8** The classifier never throws, checks no structure, and evaluates nothing, so evaluation stays lazy: `[{when: "=true", then: 1}, {bogus: 1}, {else: 2}]` evaluates, `[{when: "=1/0", …}, {bogus: 1}, {else: …}]` is EVL-03 at `…cases.0.when`, `"{1/0} {"` is EVL-03, and `"x}y"` in the add of a rule that hits no unit is no error.
- **S9** An include argument is read under no field by the walk and by `expressionsIn` alike: `params: {name: "=1/0"}` is evaluated (EVL-03) and listed.
- **S2** The expressions the walk evaluates (recorded at `evalExpr`, the range ends, and each template part, as path and text) are a subset of what `expressionsIn` lists from the same roots (the document body without `NOT_EXPANDED`, each component body including imported libraries, each parameter default, each rule's add), over every fixture and example and a synthetic document with `cases` under a text field and under `nodes`, `ext` inside an id table, list and `a..b` ranges, an empty range, an include argument named like a text field, and a formatted key `{i:02}`; on documents that evaluate, every listed path is evaluated or has a reason (an unchosen branch, a false `when`, an empty range, a rule that hits nothing, an unused component).
- **S3** `MAP_KEY_FIELDS` and `FACT_SCOPES` no longer exist; their users use `NODE_ID_TABLES` (the former `KEY_TEMPLATE_FIELDS`, renamed for what it is, in `src/core/data/lists.ts`) and `RESERVED_NAMES`.
- **S4** `TOP_LEVEL` is built from the top-level properties of `schemas.json` and `TOP_LEVEL_ONLY`, and `NOT_EXPANDED` from `TOP_LEVEL_ONLY` and `provenance`; neither is written out.
- **S11** Only an include entry's `params` is read as a table of argument names; a `params` key anywhere else (an equipment's `params`, `spec: {params: …}`, a default `{params: …}`) is read as the field it is, so the rules check and component defaults report what they reported at the start (EVL-12 at the field when hit, nothing when not).
- **S12** Inside the table of argument names, `repeat` and `when` are argument names like any other: `params: {repeat: "=1/0"}` is evaluated (EVL-03) and listed.
- **S13** Template text is split into literal and `{…}` parts by one reader in `template.ts`, used by `render` and by `expressionsIn`.
- **S14** The body field order `["nodes", ...PLANE_LISTS]` is one constant in `src/core/data/lists.ts`, used by `walk.ts` and `components.ts` (`BODY_FIELDS`, `WALK_ORDER`).
- **S10** `KEY_TEMPLATE_FIELDS` (the tables whose keys are node ids) is derived from `schemas.json` (the properties whose `propertyNames` refer to the id pattern), and the id pattern used by `components.ts` and `rules.ts` comes from `core.schema.json`'s `$defs/id`, in one place.
- **S5** The plane element arrays are derived from `schemas.json` in one module of `src/core/data/` (the level's array properties whose items refer to an element object, resolving the `$ref` into `equipment.schema.json`), and `walk.ts`, `components.ts`, and `validate/model.ts` use it; no file under `src/core` writes the five names as a list.
- **S6** A test pins the derived plane list, in order, to `edges`, `spaces`, `openings`, `fixtures`, `equipment` (SPEC's level table) with the kinds `edge`, `space`, `opening`, `fixture`, `equipment`; the order is behavior (`components.ts`' walk order, `mergeFragment`'s key order, validation's id order): a component body with `spaces: [{v: "=1/0"}]` and `edges: [{v: "=nope"}]` reports EVL-02 at the edges path.
- **S7** No behavior changes: all tests, fixtures, examples, and determinism checks give the same results as at `669951a`.

### 4.1 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/core/evaluate/expressions.ts`, `walk.ts`, `components.ts`, `rules.ts`, `index.ts`, `params.ts`, `src/core/data/` (a lists module), `src/core/validate/model.ts` |
| Tests | `test/evaluate.test.ts` (S2, S6), tests that import a removed name |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `669951a`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-ED-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 17 `PASS G-MD-*` lines; 68 divergences |
| `G-ED-PR` | the pull request's run | both jobs succeed |
| `G-ED-MAIN` | the push run of `main` after the merge | one run, success |
| `G-ED-GONE` | `git grep -nE 'MAP_KEY_FIELDS|FACT_SCOPES' -- src; git grep -nE '"edges", "spaces", "openings", "fixtures", "equipment"|\["edges", "edge"\]' -- src/core ':!src/core/generated'` | both exit 1 (the second skips `rules.ts`' fact table, which is out of scope) |
| `G-ED-SAME` | `git diff --exit-code 669951a -- spec conformance` | no diff |

### 5.2 Tests

| Test | What it checks | Task |
| --- | --- | --- |
| `test/evaluate.test.ts` agreement test | S2: over every example and evaluate fixture, the expressions the walk evaluates (recorded through the classifier) equal those `expressionsIn` lists | P1-1 |
| `test/evaluate.test.ts` list pins | S6 | P1-1 |
| the full suite, `G-MD-CONFORMANCE`, `G-MD-EXAMPLES`, `G-MD-DETERMINISM` | S7 | P1-1 |
| `G-ED-GONE`, `G-MD-TYPES` | S3–S5 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | the agreement test; a grep that `walk.ts` does not test `TEXT_FIELDS.has` | let the walk keep its own text test | P1-1 |
| S2 | data | the agreement test (subset over all, reasons on success) | pass `undefined` for `then`/`else`; skip `ext` inside id tables; stop descending into repeat value lists | P1-1 |
| S3 | normal | `G-ED-GONE` | keep `FACT_SCOPES` | P1-1 |
| S4 | normal | a test of the derived sets; `git grep -n '"imports"' -- src/core/evaluate` shows the name in one list (`TOP_LEVEL_ONLY`); the other hits are error paths and `doc.get` | write `NOT_EXPANDED` out again | P1-1 |
| S5 | normal | `G-ED-GONE`; `G-MD-TYPES` | write the array in `components.ts` again | P1-1 |
| S6 | data | the list pins in order with kinds; the component-body error order for `openings` before `spaces` and `equipment` before `fixtures`; the key order of a level whose include adds spaces and openings; the kind order in an ID-01 message | sort the derived list; sort `WALK_ORDER`; sort `mergeFragment`'s order; reverse `addPlane` | P1-1, P1-4 |
| S8 | effects not wanted | `evaluate.test.ts` the four inputs' codes and paths | check `cases` up front; check braces before rendering | P1-1 |
| S9 | real path | `evaluate.test.ts` `params: {name: "=1/0"}` evaluated and listed | read include arguments under their names | P1-1 |
| S10 | data | `evaluate.test.ts` derived sets; a grep that `src/core/data/lists.ts` holds none of the derived names (`"edges"`, `"heights"`, `"site"`, the id pattern) | write the sets by hand | P1-1, P1-4 |
| S11 | boundary | `evaluate.rules.test.ts`, `evaluate.components.test.ts` the three inputs of the coverage audit, hit and not hit | read every `params` key as argument names | P1-4 |
| S12 | boundary | agreement test with `params: {repeat: "=1/0"}` | route `repeat` to range reading in name tables | P1-4 |
| S13 | normal | `git grep` that `expressions.ts` has no brace splitting of its own; existing template tests | keep `templateParts` | P1-4 |
| S14 | normal | `git grep -nE '"nodes", \.\.\.PLANE_LISTS'` finds one place | write the body order in `components.ts` again | P1-4 |
| S7 | side effects | the suite, conformance, examples, determinism | — (no output is meant to change) | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/evaluator-dedupe.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/evaluator-dedupe.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/evaluator-dedupe.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (14): `params` read as argument names everywhere changed reports (S11), `repeat` in argument names was not listed (S12), the orders S6 pins were not checked where they are used, the derivations were not tested apart from their values (S10), the template reader and the body order were copies (S13, S14), S1's wording overstated what the classifier decides (rewritten), a cast hid kinds outside `ElementKind`, a filter removed nothing, and S9's row named the wrong file. Kept, with reasons: `TOP_LEVEL_ONLY` is the spec's rule of where `params`, `components`, `imports`, `rules` may stand (SPEC 5.1's table), not a schema list; an unknown key in an include entry (`foo: "=1/0"`) is listed but never evaluated, a gap that predates this plan and that candidate C7's findings already send to the next review.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): `G-ED-GONE` matched the out-of-scope fact table and missed `model.ts`' one-pair-per-line copy; the plane order is behavior (S6); laziness the fixtures do not pin (S8); the include-argument mismatch and the child-key part of the classifier (S1, S9); how to measure S2; `TOP_LEVEL`, `KEY_TEMPLATE_FIELDS`, and the id pattern as copies (S4, S10); the cross-file `$ref` (S5) were taken. Copies kept, with reasons:

- `ROTATIONS` (`components.ts:28`) and the `Rotation` type: the schema's `rotation_deg` enum; a typed union cannot be derived at run time, and the four values are the spec's quarter turns.
- `RULE_WRITES` (`rules.ts:27`): SPEC 5.11's list of what a rule may add, a rule of its own, not the plane list.
- `params.ts`' `isExpression` and `rules.ts:123`: top-level parameters have no text field and a rule's `when` must be an expression, so their tests differ in meaning.
- The two `namesIn` (`rules.ts:169`, `params.ts:416`): one collects dotted fact names, the other first names plus `as_of`; merging them is a design change for a later review.
- Vocabulary pieces in validation and build (`plane.ts:134`, `building.ts:45`, `equipment.ts:20-21`, `heights.ts:192`, `features.ts:21`): SPEC's rule tables.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D4 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/evaluator-dedupe.md` is 4 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main evaluator-dedupe` |
| P1-1 | §4 | the tests pass with 0 skipped; `G-ED-ALL`; `G-ED-GONE`; `G-ED-SAME`; the §5.3 breakages fail (noted in the commit message) |
| P1-4 | The coverage audit's findings: S11–S14, the tests for S6's orders and S10's derivation, a check that every derived kind is an `ElementKind`, and the removal of a filter that removes nothing | the tests pass; `G-ED-ALL` |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-ED-PR` |
| P1-3 | Merge into `main`, push | `G-ED-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/evaluator-dedupe.md` |
| P1-4 | P1-2 | as P1-1, and `src/core/evaluate/template.ts`, `test/evaluate.rules.test.ts`, `test/evaluate.components.test.ts` |
| P1-G | P1-4 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `669951a` on `main`; 17 gates pass; 68 divergences; 2,828 tests
- Phase gates:
  - P1-G — pull request #10, run `50454032637` on `a910f98` (success, both jobs)
- End: every goal passes on `main` after the merge: 17 gates, 3,031 tests; 68 divergences; reports for `params` outside include entries are as at the start (S11). `seam.ts`' `Expansion.walk` takes the classifier's key type, so the mark for include arguments crosses the seam
- The first pull-request run of the merged P1-4 (`50457561264`) failed `test/hooks.test.ts`' 2 s commit-hook budget at 2.1 s in CI (the hook gained `G-MD-IMPORT-ORDER` in `plans/layer-order.md`); `G-MD-TYPES` now calls `node_modules/.bin/tsc` directly instead of through `npx` (80 ms instead of 200 ms locally) and fails naming the missing binary without `node_modules`, which `plans/commit-hooks.md`' S24 test now expects instead of npm's `ENOTCACHED`
- Changed outputs (after P1-4): none of the fixtures or examples; the P1-1 change below was undone by S11. Before P1-4: a rule whose add holds an include with `params: {name: "=unit.floor"}` is now EVL-13 when the rules are read (the check now reads include arguments as the walk does), where before it was EVL-12 only when the rule hit a unit; no fixture or test has this form

---

## 10. Risks

- **R1. The classifier changes the walk's order of evaluation**: errors carry the first failing path, so a different order changes which error a broken document reports. The plan audit showed the fixtures do not catch this (checking `cases` up front or template braces first passed them all); S6 and S8 pin the cases it found.
