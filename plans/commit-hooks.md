# Implementation plan: run the fast gates at commit time (commit-hooks)

- Created: 2026-12-19
- Target: this repository, branch `commit-hooks` from `main` at `c732495`. git, bash, Node 24, the Python venv `.venv`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 17 `G-MD-*` gates in `scripts/gates.sh`. Candidate C3 of the maintainer's structure-review campaign, which fixed the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 1 decision came from the campaign's "decide beforehand" (D3), and 4 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: today every check runs only by hand (`npm run gates`) and in CI; git has no hooks (`.git/hooks` holds samples, `core.hooksPath` is unset). Add a versioned pre-commit hook that runs the gates that need no build and no network, and a commit-msg hook that rejects a message that is not in English, both installed by `npm ci` / `npm install`.

### In scope

- `.githooks/pre-commit`, `.githooks/commit-msg` (new)
- `scripts/install-hooks.sh` (new) and the `prepare` script in `package.json`
- `scripts/check-commit-msg.sh` (new): the message check, callable on its own
- Tests for the hooks and a line in `README.md`

### Out of scope (with reasons)

- **`G-MD-EXPORTS` and other fast gates at commit time**: the campaign fixed the pre-commit list (D3); adding gates is for the next review
- **Push-time hooks and CI changes**: candidate C4
- **Checking only the staged content**: D4

---

## 2. Design decisions

### D1. Working branch [Decided]

- **Decision:** branch `commit-hooks` from `main`; merge with `--no-ff` once every goal passes; push `main`. (2026-12-19, decided on the recommendation: the maintainer's rules and the earlier plans' practice.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.0). (2026-12-19, decided on the recommendation: the campaign marks C3 "version: unchanged"; no shipped behavior changes.)

### D3. Hooks, gates, budget [Decided]

- **Decision:** the repository holds `.githooks/pre-commit` and `.githooks/commit-msg`, and npm's `prepare` sets `core.hooksPath`. pre-commit runs `G-MD-SPEC-UNCHANGED`, `G-MD-EXACT`, `G-MD-LAYER`, `G-MD-ENGLISH`, `G-MD-MODEL-FRESH`, `G-MD-TYPES`; commit-msg checks that the message is English. The time budget is 2 seconds, and no tool is added. (2026-12-18, decided by the maintainer in the campaign.)

### D4. What pre-commit looks at [Decided]

- **Decision:** the working tree, through `bash scripts/gates.sh <IDs>`, the same code CI runs. (2026-12-19, decided on the recommendation.)
- Recommendation: one definition of each gate; the gates already read the working tree with untracked files, so a commit of part of the changes is checked against more than it commits, which can only fail more, never pass less.
- Alternative: check out the index into a temporary tree; rejected because it duplicates the tree (MODEL-FRESH writes generated files) and costs more than the budget.

### D5. Installing outside a git work tree [Decided]

- **Decision:** `scripts/install-hooks.sh` sets `core.hooksPath` to `.githooks` when the directory is a git work tree and does nothing (exit 0) otherwise, so `npm ci` works from a tarball. (2026-12-19, decided on the recommendation: `prepare` runs on every `npm ci`, including CI's checkout, where setting the path is harmless.)

---

## 3. Current state (2026-12-19)

- No hooks: `.git/hooks` has only `*.sample`; `git config --get core.hooksPath` prints nothing.
- `bash scripts/gates.sh <ID>...` runs the named gates only (since `plans/gate-hardening.md`); an unknown or repeated ID exits 2.
- Timing on this machine, best of 3: the six gates of D3 together 349 ms; `G-MD-TYPES` alone 248 ms.
- The commit-message check the first plan used once (`plans/ts-conformant-impl.md` P0-3) is `grep -cP '[\p{Han}\p{Hiragana}\p{Katakana}]'` on the message.
- `scripts/test-gates.sh` makes its copy with `git clone` and commits in it with `-c core.hooksPath=/dev/null`; a clone does not inherit `core.hooksPath`, so the hooks do not run there.
- `test/readme.test.ts` runs README's `sh` blocks except those in its `NOT_RUN` list (`npm ci` is in it).

---

## 4. Behavior specification

### 4.1 Installing

- **S1** After `npm ci` in a git work tree, `git config --get core.hooksPath` prints `.githooks`.
- **S2** `bash scripts/install-hooks.sh` in a directory that is not a git work tree exits 0 and writes nothing.
- **S3** `.githooks/pre-commit` and `.githooks/commit-msg` are tracked with the executable bit (`git ls-files -s` mode `100755`).

### 4.2 pre-commit

- **S4** pre-commit runs exactly the six gates of D3, through `bash scripts/gates.sh`, and fails the commit when any of them fails.
- **S5** A commit that adds a banned token (for example `Math.` under `src/core/num`) is refused, and the output names the gate (`FAIL G-MD-EXACT`).
- **S6** A commit of a clean change succeeds.
- **S7** pre-commit takes less than 2 seconds on the clean tree (best of 5 runs).

### 4.3 commit-msg

- **S8** `scripts/check-commit-msg.sh <file>` exits 1 and prints the offending line when a line of the message, other than a `#` comment line, contains Han, Hiragana, or Katakana.
- **S9** It exits 0 on an English message, including one whose `#` comment lines (git's template) contain Japanese.
- **S10** It exits 2 when the file is missing or unreadable.
- **S11** commit-msg runs it on git's message file, so `git commit -m '日本語'` is refused.

### 4.4 Docs

- **S12** `README.md` says that `npm ci` installs the hooks, which gates pre-commit runs, and that the message must be English.

### 4.5 What is added or changed

| Kind | ID / path |
| --- | --- |
| Hooks | `.githooks/pre-commit`, `.githooks/commit-msg` |
| Scripts | `scripts/install-hooks.sh`, `scripts/check-commit-msg.sh` |
| npm script | `prepare` in `package.json` |
| Tests | `test/hooks.test.ts` (new) |
| Docs | `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `c732495`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-CH-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, 17 `PASS G-MD-*` lines |
| `G-CH-INSTALLED` | `npm ci && git config --get core.hooksPath` | prints `.githooks` |
| `G-CH-NO-SRC` | `git diff --exit-code c732495 -- src spec conformance` | no diff |

### 5.2 Tests

`test/hooks.test.ts` works in a temporary `git clone` of the working tree with its own `core.hooksPath=.githooks` and a throwaway identity (`-c user.name=… -c user.email=…`), and links `node_modules` and `.venv`. Expected outcomes are written by hand.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/hooks.test.ts` install | S1 (runs `scripts/install-hooks.sh` in the clone), S2 (in a plain temporary directory), S3 | P1-1 |
| `test/hooks.test.ts` pre-commit | S4 (the hook's gate list against D3), S5, S6, S7 | P1-1 |
| `test/hooks.test.ts` commit-msg | S8–S11 | P1-1 |
| `test/readme.test.ts` | S12 | P1-1 |

A failing test is not loosened; the cause is investigated.

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | real path | `hooks.test.ts`, `G-CH-INSTALLED` | drop `prepare` | P1-1 |
| S2 | boundary | `hooks.test.ts` outside a work tree | call `git config` unconditionally | P1-1 |
| S3 | data | `hooks.test.ts` reads `git ls-files -s .githooks` | commit the hook without `+x` | P1-1 |
| S4 | normal | `hooks.test.ts` parses the hook's ID list | drop `G-MD-TYPES` from the hook | P1-1 |
| S5 | real path | `hooks.test.ts` commits `Math.` under `src/core/num` | make the hook exit 0 | P1-1 |
| S6 | normal | `hooks.test.ts` commits a clean change | make the hook exit 1 | P1-1 |
| S7 | cost | `hooks.test.ts` times 5 runs | add `G-MD-TEST` to the hook | P1-1 |
| S8 | normal | `hooks.test.ts` on a message with Japanese | invert the match | P1-1 |
| S9 | boundary | `hooks.test.ts` on a message with a Japanese `#` line | check comment lines too | P1-1 |
| S10 | boundary | `hooks.test.ts` on a missing file | treat missing as empty | P1-1 |
| S11 | real path | `hooks.test.ts` `git commit -m` with Japanese in the clone | leave commit-msg out of `.githooks` | P1-1 |
| S12 | document | `test/readme.test.ts` checks the three statements | remove the README lines | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/commit-hooks.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/commit-hooks.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/commit-hooks.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the independent audit that were not taken, and why: none yet.

---

## 6. Phases and tasks

### Phase 0 — Decisions and preparation

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/commit-hooks.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main commit-hooks` |

### Phase 1 — Hooks

| ID | Task | Done condition |
| --- | --- | --- |
| P1-1 | §4: hooks, scripts, `prepare`, tests, README | `npx vitest run test/hooks.test.ts test/readme.test.ts` passes with 0 skipped; `G-CH-ALL`; `G-CH-INSTALLED`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-3 | Merge into `main`, push, read the CI run of the push | `G-CH-ALL` on `main`; the run succeeds |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `.githooks/*`, `scripts/install-hooks.sh`, `scripts/check-commit-msg.sh`, `package.json`, `package-lock.json` (if `prepare` changes it), `test/hooks.test.ts`, `test/readme.test.ts`, `README.md` |
| P1-2 | P1-1 | `plans/commit-hooks.md` |
| P1-3 | P1-2 | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `c732495` on `main`; 17 gates pass; the six commit-time gates take 349 ms

---

## 10. Risks

- **R1. The hook slows commits past the budget on a slower machine**: S7 measures it on every test run, so growth shows as a failing test with the time.
- **R2. A missing `.venv` blocks every commit**: `G-MD-MODEL-FRESH` needs `.venv/bin/python3`. The failure names the gate, and README says how to create the venv; `git commit --no-verify` remains git's own escape and is not wrapped.
