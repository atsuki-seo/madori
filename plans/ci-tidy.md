# Implementation plan: tidy CI and remove duplicate gate runs (ci-tidy)

- Created: 2026-12-19
- Target: this repository, branch `ci-tidy` from `main` at `058322a`. GitHub Actions (`.github/workflows/ci.yml`), `scripts/gates.sh`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 17 `G-MD-*` gates in `scripts/gates.sh` and the commit-time hooks of `plans/commit-hooks.md`. Candidate C4 of the maintainer's structure-review campaign, which fixed part of the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D3), and 5 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: CI runs once per change (not twice for the same commit), only for `main` and pull requests, with pinned tool versions, read-only permissions, a time limit, and no silent skip of the Python install. The gates stop running the same expensive check twice in one run, and the slowest gate runs in parallel with the rest in CI.

### In scope

- `.github/workflows/ci.yml`: triggers, `concurrency`, `timeout-minutes`, `permissions`, pinned Node and Python, pinned runner image, unconditional Python install with a pip cache, two jobs (D5)
- `scripts/gates.sh`: `--except <ID>`, and removal of `G-MD-README` (D4)
- `scripts/test-gates.sh`: follows the gate list
- `test/readme.test.ts`: does not run the conformance command a second time (D4)
- `test/ci.test.ts` (new): checks the workflow file
- `README.md` where it names `G-MD-README` or the CI

### Out of scope (with reasons)

- **Pinning Actions by SHA**: the campaign kept tags (D3)
- **Sharing the example runs between `G-MD-EXAMPLES`, `G-MD-DETERMINISM`, and `G-MD-PYYAML`**: they run `scripts/run-examples.ts` four times (about 18 s in CI together); sharing outputs couples three gates that each run alone today (single-gate runs, the commit hook), and the saving is under 15 % of the job. Left as is
- **The `spec/` status check in `scripts/compare-examples.ts:278`, which repeats `G-MD-SPEC-UNCHANGED`**: it costs milliseconds and keeps `G-MD-EXAMPLES` from passing on its own when the examples run writes into `spec/` (found by the C1 audit)

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `ci-tidy` from `main`. Because the new triggers stop CI on branch pushes, the phase gate opens a pull request from `ci-tidy` to `main` and reads that pull request's run; then `ci-tidy` merges into `main` with `--no-ff` and `main` is pushed, which closes the pull request as merged. (2026-12-19, decided on the recommendation: it exercises the `pull_request` trigger the plan adds, and the repository is the maintainer's own.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.0). (2026-12-19, decided on the recommendation: the campaign marks C4 "version: unchanged".)

### D3. Pins and triggers [Decided]

- **Decision:** Python and Node are pinned to the patch version; Actions stay on tags. CI runs only on pushes to `main` and on pull requests. (2026-12-18, decided by the maintainer in the campaign.)
- The pinned versions are the ones the committed fixtures were generated and tested with: Node `24.22.3` and Python `3.14.10` (the local `.venv`). CI drifted: run `50369298097` used Node 24.24.0 and Python 3.14.11.
- The runner image is pinned too (`ubuntu-24.04`), because `ubuntu-latest` moves the same way (decided on the recommendation).

### D4. Duplicate runs inside one gate run [Decided]

- **Decision:** remove the gate `G-MD-README`, because `G-MD-TEST` runs `test/readme.test.ts` already (both about 7–13 s); and add the README's conformance command to the `NOT_RUN` list of `test/readme.test.ts` with the reason "`G-MD-CONFORMANCE` runs it", so one gate run compares the fixtures once instead of three times. The README test still requires that the line exists. (2026-12-19, decided on the recommendation.)
- Recommendation: removing a duplicate keeps one owner per check; the README line is the same command `G-MD-CONFORMANCE` runs (`npm run conformance` is `tsx scripts/conformance.ts`, `package.json`).
- Alternative: keep `G-MD-README` and drop `test/readme.test.ts` from `G-MD-TEST`; rejected because then `npx vitest run` alone would skip a test file.

### D5. Parallel CI jobs [Decided]

- **Decision:** two jobs: `fixtures` runs `bash scripts/gates.sh G-MD-FIXTURES-FRESH` (about 42 s), and `gates` runs `bash scripts/gates.sh --except G-MD-FIXTURES-FRESH`. `--except` is part of `gates.sh`, so a gate added later runs in `gates` without touching the workflow. (2026-12-19, decided on the recommendation: the job's wall time drops by the slowest gate, and no list in the workflow can miss a gate.)

### D6. `concurrency` and `timeout-minutes` [Decided]

- **Decision:** `concurrency: { group: ci-${{ github.event_name }}-${{ github.ref }}, cancel-in-progress: ${{ github.event_name == 'pull_request' }} }` (a newer push to a pull request cancels the older run; on `main` a running run finishes, though a run still waiting in the group is replaced by a newer one, as GitHub's concurrency does); `timeout-minutes: 20` per job (about eight times today's 2.5 min); `permissions: { contents: read }`. (2026-12-19, decided on the recommendation.)

---

## 3. Current state (2026-12-19)

- `ci.yml` runs on every `push` and every `pull_request` (`ci.yml:3-5`); the same SHA ran twice in 6 of 23 runs when a branch had a pull request. No `concurrency`, `timeout-minutes`, or `permissions`. The repository's default workflow permission is already `read` (`gh api …/actions/permissions/workflow`).
- `ci.yml` uses `node-version: 24`, `python-version: "3.14"`, `runs-on: ubuntu-latest`, and installs Python packages only `if [ -f conformance/requirements.txt ]`.
- Run `50369298097` (on `058322a`): job 2 min 29 s; `npm ci` 2 s; Python install 7 s; gates 2 min 12 s, of which `G-MD-FIXTURES-FRESH` 42 s, `G-MD-TEST` 31 s, `G-MD-GATES-SELFTEST` 20 s, `G-MD-README` 7 s, the three example gates 18 s.
- `G-MD-README` runs `npx vitest run test/readme.test.ts`; `G-MD-TEST` runs every test file including it. `test/readme.test.ts:76-91` runs README's `sh` blocks, one of which is `npm run conformance -- --json --require`.
- `scripts/test-gates.sh` has a case for `G-MD-README` with `describe.skip` (S9 of `plans/gate-hardening.md`) and a fixed list of the gate IDs (its S20).
- `npm ci` runs `prepare`, which sets `core.hooksPath` in CI's checkout; harmless there.

---

## 4. Behavior specification

### 4.1 Workflow

- **S1** The workflow runs on `push` only for the branch `main`, and on `pull_request`.
- **S2** Every job has `timeout-minutes: 20`.
- **S3** The workflow sets `permissions: { contents: read }`.
- **S4** `concurrency` groups by event and ref and cancels in progress only for pull requests, so a pull request's run never cancels a push run (run `50377397444` on `main` was cancelled when the branch and `main` were pushed together while the pull request was open).
- **S5** `node-version` is `24.22.3` and `python-version` is `3.14.10` in every job that sets them, and `runs-on` is `ubuntu-24.04`.
- **S6** Actions are referenced by tag (`@v<major>`), not by branch.
- **S7** The Python install runs `pip install -r conformance/requirements.txt` without a condition, so a missing file fails the job; pip's cache is keyed on that file.
- **S15** The workflow has exactly the jobs `fixtures` and `gates`; each sets up Python, and each that runs `scripts/gates.sh` sets up Node.
- **S16** Every job's steps match exactly (actions, their `with`, `run` strings), the workflow has no top-level `env` or `defaults`, and no job or step has `if`, `continue-on-error`, `needs`, or its own `permissions`; `on` matches exactly (no `paths`, `paths-ignore`, `branches-ignore`, or `types`).
- **S19** `process.version` and `.venv/bin/python3 --version` equal the pins of S5 (checked by `test/ci.test.ts`, so CI checks the real versions and a local upgrade is noticed); the `fixtures` job fails unless both match.
- **S8** Job `fixtures` runs `bash scripts/gates.sh G-MD-FIXTURES-FRESH`, and job `gates` runs `bash scripts/gates.sh --except G-MD-FIXTURES-FRESH`.

### 4.2 Gates

- **S9** `bash scripts/gates.sh --except <ID>...` runs every gate except the named ones, in the usual order; an unknown or repeated ID exits 2 before running anything, and `--except` combined with gate IDs is a usage error (exit 2).
- **S10** `G-MD-README` no longer exists; `bash scripts/gates.sh` runs 16 gates.
- **S18** `--except` with no ID, or one that leaves no gate, exits 2 without running anything; `--except` may only come first.
- **S11** One `bash scripts/gates.sh` run compares the repository's fixtures once (`G-MD-CONFORMANCE`; the self-tests run the runner on their own small sets), and runs `test/readme.test.ts` once (from `G-MD-TEST`); no other test calls `scripts/conformance.ts`.
- **S17** `package.json`'s `scripts.conformance` is `tsx scripts/conformance.ts`, so the README line that is no longer run stays the command `G-MD-CONFORMANCE` runs.
- **S12** `test/readme.test.ts` still fails when README lacks the conformance line (`npm run conformance -- --json --require`).
- **S13** `scripts/test-gates.sh` passes with the new gate list, and a `describe.skip` in `test/readme.test.ts` still makes `G-MD-TEST` fail.

### 4.3 Docs

- **S14** No tracked file outside `plans/` names `G-MD-README` (`git grep -n G-MD-README -- ':!plans'` exits 1); README describes `--except`, says that CI runs on `main` and pull requests in two jobs, and states the pinned versions that `ci.yml` holds.

### 4.4 What is added or changed

| Kind | ID / path |
| --- | --- |
| Workflow | `.github/workflows/ci.yml` |
| Gate | `G-MD-README` (removed); `--except` (new flag) |
| Scripts | `scripts/gates.sh`, `scripts/test-gates.sh` |
| Tests | `test/ci.test.ts` (new), `test/readme.test.ts` |
| Docs | `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `058322a`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-CI-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, 16 `PASS G-MD-*` lines, no `G-MD-README` |
| `G-CI-PR` | the pull request's run: `gh run list --branch ci-tidy --event pull_request --json databaseId,conclusion,headSha` for the head SHA, `gh run watch <id> --exit-status`, `gh run view <id> --json jobs`, `gh run view <id> --log` | jobs are exactly `fixtures` and `gates`, both `success`; the `gates` log has 15 `PASS G-MD-` lines without `G-MD-FIXTURES-FRESH`; the `fixtures` log has `PASS G-MD-FIXTURES-FRESH`, `All gates passed.`, `v24.22.3`, and `Python 3.14.10`; no `push` run exists for that SHA |
| `G-CI-MAIN` | after the merge, wait until `gh run list --commit "$(git rev-parse main)" --workflow ci.yml` lists a run, then `gh run watch <id> --exit-status` | exactly one run, event `push`, success |
| `G-CI-NO-SRC` | `git diff --exit-code 058322a -- src spec conformance` | no diff |

### 5.2 Tests

`test/ci.test.ts` parses `.github/workflows/ci.yml` with the `yaml` package (a dependency already) and checks S1–S8 against values written in the test. S9 is checked in `scripts/test-gates.sh`.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/ci.test.ts` | S1–S8 | P1-1 |
| `scripts/test-gates.sh` | S9, S10, S13 | P1-1 |
| `test/readme.test.ts` | S11 (the conformance line is in `NOT_RUN` with its reason), S12, S14 | P1-1 |

A failing test is not loosened; the cause is investigated.

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | normal | `ci.test.ts`; `G-CI-PR` (no push run for the branch) | trigger on every push | P1-1 |
| S2 | normal | `ci.test.ts` per job | drop the limit from one job | P1-1 |
| S3 | normal | `ci.test.ts` | drop `permissions` | P1-1 |
| S4 | normal | `ci.test.ts` | cancel on `main` too | P1-1 |
| S5 | normal | `ci.test.ts` per job | `node-version: 24` | P1-1 |
| S6 | normal | `ci.test.ts` | `@main` | P1-1 |
| S7 | boundary | `ci.test.ts` (no `if [ -f`; `cache-dependency-path`) | put the condition back | P1-1 |
| S8 | normal | `ci.test.ts` | omit `--except` | P1-1 |
| S9 | boundary | `test-gates.sh`: `--except` of one gate, of an unknown ID, of a repeated ID, mixed with IDs | ignore `--except` | P1-1 |
| S10 | normal | `G-CI-ALL`; `test-gates.sh` gate list | keep `G-MD-README` | P1-1 |
| S11 | cost | `test/readme.test.ts` checks the `NOT_RUN` entry and its reason | run the line | P1-1 |
| S12 | document | `test/readme.test.ts` (every `NOT_RUN` pattern must match a README line) | remove the README line | P1-1 |
| S13 | real path | `test-gates.sh` case with `describe.skip` in `test/readme.test.ts` against `G-MD-TEST` | drop the case | P1-1 |
| S14 | document | `test/readme.test.ts` (README text and the `git grep`) | put `(G-MD-README)` back into a describe name | P1-1 |
| S15 | boundary | `ci.test.ts` | rename `fixtures` to `fixture`; drop a setup-python step | P1-1 |
| S16 | real path | `ci.test.ts` | add `if: github.event_name == 'push'`; add `\|\| true`; add `paths-ignore` | P1-1 |
| S17 | document | `test/readme.test.ts` | change `scripts.conformance` | P1-1 |
| S18 | boundary | `test-gates.sh` (`CT-` labels) | print `All gates passed.` for an empty selection | P1-1 |
| S19 | real path | `ci.test.ts` in the `gates` job; the `fixtures` job's printed versions, read in `G-CI-PR` | create the venv with `/usr/bin/python3` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/ci-tidy.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/ci-tidy.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/ci-tidy.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (7): the top-level `env` and `defaults`, the `with` of every action (a checkout of `ref: main` passed), the `fixtures` job that only printed versions, a second caller of `scripts/conformance.ts`, and the two README sentences became tests (S14, S16, S19, S11); the stderr of `--except` errors and the shallow `fixtures` checkout are fixed by the exact steps and need nothing more. While reading the first pull-request run, `G-MD-TEST` printed only the failing test's name, so the report check now prints the first lines of each failure message.

Findings of the independent plan audit (21; it ran alongside P1-1, whose agent got them mid-task): taken as S15–S19, the wider S11 and S14, the `CT-` labels in `scripts/test-gates.sh` (so this plan's items do not mix with `plans/gate-hardening.md`'s S numbers that its S35 list checks), the cheaper self-test cases, `G-CI-PR`'s job and log checks, the wait in `G-CI-MAIN`, and the wording of D6. Facts recorded instead of tested:

- `main` has no branch protection and no rulesets (`gh api …/branches/main/protection` is 404), so no required check depends on the job names; a pull request merged on GitHub is not stopped by CI either. D1 merges locally.
- A pull request with conflicts gets no `pull_request` run, and branch pushes get none after this plan (R2).
- In CI, `G-MD-FIXTURES-FRESH` now runs in a clean checkout instead of after the other gates in the same tree.
- The local Node and Python are system packages (`/usr/bin/python3`, nodejs 24.22.3) that a system upgrade moves; S19 makes that a failing test instead of a silent drift.

---

## 6. Phases and tasks

### Phase 0 — Decisions and preparation

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D6 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/ci-tidy.md` is 6 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main ci-tidy` |

### Phase 1 — Workflow and gates

| ID | Task | Done condition |
| --- | --- | --- |
| P1-1 | §4: `ci.yml`, `gates.sh`, `test-gates.sh`, `test/ci.test.ts`, `test/readme.test.ts`, README | `npx vitest run test/ci.test.ts test/readme.test.ts` passes with 0 skipped; `bash scripts/test-gates.sh` passes; `G-CI-ALL`; `G-CI-NO-SRC`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Open the pull request, read its run | `G-CI-PR` |
| P1-3 | Merge into `main`, push | `G-CI-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `.github/workflows/ci.yml`, `scripts/gates.sh`, `scripts/test-gates.sh`, `test/ci.test.ts`, `test/readme.test.ts`, `README.md` |
| P1-2 | P1-1 | `plans/ci-tidy.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `058322a` on `main`; 17 gates pass; CI run `50369298097` took 2 min 29 s
- Phase gates:
  - P1-G — pull request #2; runs `50374834440` and `50375849043` failed in `G-MD-TEST` (`test/hooks.test.ts` assumed a branch is checked out; a pull request's checkout is a detached merge commit), run `50376932855` on `0be4db9` succeeded (jobs `fixtures` and `gates`)
- Changed outputs: none
- Push run `50377397444` on `main` was cancelled by the pull request's run when both were pushed together; the concurrency group now includes the event
- End: every goal passes on `main` after the merge: 16 gates, CI in two pinned jobs

---

## 10. Risks

- **R1. A pinned version disappears from the tool cache**: setup-node and setup-python download a version that is not cached, so a pin costs seconds, not a failure, as long as the version stays published. If one is withdrawn, the job fails at set-up with the version in the message.
- **R2. Branch pushes no longer get CI**: later plans read CI from a pull request or from the push to `main` (D1). The commit-time hooks still run the fast gates on every commit.
