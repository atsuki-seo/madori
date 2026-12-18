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
- **Commits that git makes without pre-commit or commit-msg**: cherry-pick, rebase, revert, and autosquash run neither hook (measured by the plan audit); a merge runs commit-msg and `pre-merge-commit`, which this plan adds (S15). CI still runs every gate on what is pushed
- **Worktrees on branches without `.githooks`**: `core.hooksPath` is relative, so each worktree uses its own branch's hooks; branches cut before this plan have none until they merge `main`
- **`--cleanup=verbatim` on the command line**: it keeps `#` lines that the check skips; the hooks set `commit.cleanup=strip` as the default (S14), and a command-line override is the committer's choice

---

## 2. Design decisions

### D1. Working branch [Decided]

- **Decision:** branch `commit-hooks` from `main`; merge with `--no-ff` once every goal passes; push `main`. (2026-12-19, decided on the recommendation: the maintainer's rules and the earlier plans' practice.)

### D2. Version number [Decided]

- **Decision:** unchanged (0.1.0). (2026-12-19, decided on the recommendation: the campaign marks C3 "version: unchanged"; no shipped behavior changes.)

### D3. Hooks, gates, budget [Decided]

- **Decision:** the repository holds `.githooks/pre-commit` and `.githooks/commit-msg`, and npm's `prepare` sets `core.hooksPath`. pre-commit runs `G-MD-SPEC-UNCHANGED`, `G-MD-EXACT`, `G-MD-LAYER`, `G-MD-ENGLISH`, `G-MD-MODEL-FRESH`, `G-MD-TYPES`; commit-msg checks that the message is English. The time budget is 2 seconds, and no tool is added. (2026-12-18, decided by the maintainer in the campaign.)

### D4. What pre-commit looks at [Decided]

- **Decision:** the index. The hook builds a throwaway repository in a temporary directory whose objects come from this one through `alternates`, loads the index into it (`git ls-files --stage` into `update-index --index-info`), points its `HEAD` at a commit of that tree (`commit-tree`), checks it out, links `node_modules` and `.venv` into it, and runs that tree's `scripts/gates.sh <IDs>`, so the gates see exactly what the commit holds and `git status` there is clean for staged content. It first unsets git's local environment (`git rev-parse --local-env-vars`) so the caller's index is never written. (The first form, `GIT_WORK_TREE=<tmp>` with this repository's `HEAD`, made `git status` report every staged change and failed S22; found in P1-1.) (2026-12-19, decided on the recommendation, revised after the plan audit.)
- Recommendation: the plan audit showed that checking the working tree lets a staged `Math.` through when the working tree was put back, and refuses a correctly regenerated, staged `src/core/generated` file. Writing the index out takes 32–54 ms (measured by the audit), so the six gates stay near 0.5–0.7 s.
- Alternative (the first draft): the working tree; rejected for the two cases above.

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
- **S17** It changes nothing and exits 0 when the work tree's top level is not the package directory (a package inside another repository), so it never writes another repository's config.
- **S25** It sets `commit.cleanup=strip` in the repository's own config (S14).
- **S3** `.githooks/pre-commit`, `.githooks/pre-merge-commit`, and `.githooks/commit-msg` are tracked with mode `100755` and are executable when checked out.

### 4.2 pre-commit

- **S4** pre-commit runs exactly the six gates of D3, through `scripts/gates.sh` of the index's tree (D4), and fails the commit when any of them fails.
- **S13** A banned token that is staged but removed from the working tree is refused; one that is only in the working tree, unstaged, does not stop the commit.
- **S22** A commit that stages a correctly regenerated `src/core/generated` file passes `G-MD-MODEL-FRESH`.
- **S15** `.githooks/pre-merge-commit` runs the same gates on a merge commit.
- **S28** `git commit -a` and `git commit -- <path>` are checked on the index git hands the hook (`GIT_INDEX_FILE`), so a banned token in such a commit is refused.
- **S29** When the throwaway repository cannot be made (for example `TMPDIR` does not exist), the hook refuses the commit and leaves this repository's `HEAD`, config, `.git/info`, and objects unchanged.
- **S30** The hook never writes the caller's index file.
- **S31** The hook removes its temporary directory, whether the gates pass or fail.
- **S32** `git status --porcelain` in the throwaway repository is empty before the gates run (`node_modules` and `.venv` are excluded there).
- **S33** The throwaway commit needs no identity or signing from the user's config (`commit.gpgsign=true` with a failing `gpg.program` does not stop the hook).
- **S21** The hooks and `scripts/gates.sh` run with `LC_ALL=C.UTF-8`, so `G-MD-ENGLISH` finds Japanese under `LC_ALL=C` too.
- **S24** The hooks run npm offline (`npm_config_offline=true`), so without `node_modules` the commit fails at `G-MD-TYPES` without a download.
- **S5** A commit that adds a banned token (for example `Math.` under `src/core/num`) is refused, and the output names the gate (`FAIL G-MD-EXACT`).
- **S6** A commit of a clean change succeeds.
- **S7** pre-commit takes less than 2 seconds on the clean tree (best of 5 runs).

### 4.3 commit-msg

- **S8** `scripts/check-commit-msg.sh <file>` exits 1 and prints the offending line when a line of the message, other than a `#` comment line, contains Han, Hiragana, or Katakana.
- **S9** It exits 0 on an English message, including one whose comment lines (git's template, which is localized) contain Japanese; comment lines are those `git stripspace --strip-comments` removes, so `core.commentChar` is honored.
- **S23** It ignores everything below git's scissors line (`git commit -v`).
- **S14** `git commit -m` with an English first line and a `#` line in Japanese stores no `#` line (with `commit.cleanup=strip`, S25), so a skipped comment line never reaches the history.
- **S26** The scissors line ends the message only in the form `git commit -v` writes (only comment lines after it, then a `diff --git ` line); a scissors line typed into a `-m` or `-F` message does not hide the lines below it.
- **S27** Before judging, each Japanese search (the commit-msg check and `G-MD-ENGLISH`) proves that its pattern finds a known Han character, and exits 2 when it does not (a missing `C.UTF-8` locale).
- **S20** It exits 2 when its pattern search fails (a `grep` that exits 2), instead of passing.
- **S10** It exits 2 when the file is missing or unreadable.
- **S11** commit-msg runs it on git's message file, so `git commit -m` with a Japanese message is refused, in the main work tree and in a linked worktree.

### 4.4 Docs

- **S12** `README.md` says, in prose (not in an `sh` block, which `test/readme.test.ts` would run), that `npm ci` installs the hooks, which gates pre-commit runs, and that a commit message must contain no Han, Hiragana, or Katakana.

### 4.5 What is added or changed

| Kind | ID / path |
| --- | --- |
| Hooks | `.githooks/pre-commit`, `.githooks/pre-merge-commit`, `.githooks/commit-msg` |
| Scripts | `scripts/install-hooks.sh`, `scripts/check-commit-msg.sh` |
| npm script | `prepare` in `package.json` |
| Tests | `test/hooks.test.ts` (new), `test/readme.test.ts` |
| Gate script | `scripts/gates.sh` (`LC_ALL=C.UTF-8`, S21) |

Test sources and this plan write Japanese only as escapes (`\u65e5`, or `printf` bytes as `scripts/test-gates.sh:31` does), because `G-MD-ENGLISH` checks them.
| Docs | `README.md` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `c732495`.

### 5.1 Structure

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-CH-ALL` | `bash scripts/gates.sh` | exit 0, last line `All gates passed.`, 17 `PASS G-MD-*` lines |
| `G-CH-INSTALLED` | `git config --unset core.hooksPath; npm ci --offline && git config --get core.hooksPath` | prints `.githooks` |
| `G-CH-NO-TOOL` | `git diff --exit-code c732495 -- package-lock.json .github` and a node comparison of `package.json` with `c732495` | no diff; `package.json` differs only in `scripts.prepare`; version 0.1.0 |
| `G-CH-NO-SRC` | `git diff --exit-code c732495 -- src spec conformance scripts/test-gates.sh` | no diff |

### 5.2 Tests

`test/hooks.test.ts` works in a temporary `git clone` with the working tree's files laid over it (as `scripts/test-gates.sh` does, so uncommitted hook changes are what is tested), links `node_modules` and `.venv`, installs the hooks with `npm run prepare` in the clone (offline), and commits with a throwaway identity under an isolated environment (`HOME`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, no inherited `GIT_DIR` or `GIT_INDEX_FILE`). It checks that the main checkout's `git config --local --list` and `git status --porcelain --ignored` are unchanged afterwards. Expected outcomes are written by hand.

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
| S1 | real path | `hooks.test.ts` runs `npm run prepare` in the clone; `G-CH-INSTALLED` unsets first | drop `prepare` | P1-1 |
| S13 | boundary | `hooks.test.ts`: staged `Math.`, working tree restored → refused; unstaged `Math.` only → passes | look at the working tree | P1-1 |
| S14 | real path | `hooks.test.ts`: `git commit -m` with an English line and a Japanese `#` line; the stored message has no `#` line | leave `commit.cleanup` unset | P1-1 |
| S15 | real path | `hooks.test.ts`: a merge that adds `Math.` is refused | delete `pre-merge-commit` | P1-1 |
| S17 | boundary | `hooks.test.ts`: the script copied into a subdirectory of another repository leaves that repository's config unchanged | decide by `--is-inside-work-tree` only | P1-1 |
| S20 | boundary | `hooks.test.ts`: a `grep` on `PATH` that exits 2 → exit 2 | use `if grep -q` | P1-1 |
| S21 | boundary | `hooks.test.ts`: a Japanese line in a staged file under `LC_ALL=C` → `FAIL G-MD-ENGLISH` | drop the locale export | P1-1 |
| S22 | normal | `hooks.test.ts`: stage a regenerated generated file → passes | look at the working tree | P1-1 |
| S23 | boundary | `hooks.test.ts`: Japanese only below the scissors line → exit 0 | check below the scissors | P1-1 |
| S24 | boundary | `hooks.test.ts`: a clone without `node_modules` → `FAIL G-MD-TYPES`, offline | drop `npm_config_offline` | P1-1 |
| S25 | normal | `hooks.test.ts` reads `git config commit.cleanup` after `npm run prepare` | leave it unset | P1-1 |
| S2 | boundary | `hooks.test.ts` copies the script into a plain temporary directory and runs it there | call `git config` unconditionally | P1-1 |
| S3 | data | `hooks.test.ts` reads `git ls-files -s .githooks` and checks `X_OK` in the clone | commit a hook without `+x` | P1-1 |
| S4 | normal | `hooks.test.ts` parses the hook's ID list | drop `G-MD-TYPES` from the hook | P1-1 |
| S5 | real path | `hooks.test.ts` commits `Math.` under `src/core/num` | make the hook exit 0 | P1-1 |
| S6 | normal | `hooks.test.ts` commits a clean change | make the hook exit 1 | P1-1 |
| S7 | cost | `hooks.test.ts` times 5 runs | add `sleep 3` to the hook | P1-1 |
| S8 | normal | `hooks.test.ts` on a message with Japanese | invert the match | P1-1 |
| S9 | boundary | `hooks.test.ts` on a message with Japanese `#` lines, and with `core.commentChar=;` | check comment lines too; strip only `#` | P1-1 |
| S10 | boundary | `hooks.test.ts` on a missing file | treat missing as empty | P1-1 |
| S26 | boundary | `hooks.test.ts`: `git commit -m` with a typed scissors line and Japanese below it → refused | always cut at the scissors | P1-4 |
| S27 | boundary | `hooks.test.ts`: a locale name that does not exist → exit 2, for the commit-msg check and for `G-MD-ENGLISH` | drop the self-check | P1-4 |
| S28 | real path | `hooks.test.ts`: `commit -a` and `commit -- <path>` with `Math.` → refused | unset the git variables before reading the index | P1-4 |
| S29 | boundary | `hooks.test.ts`: `TMPDIR` that does not exist → refused; `HEAD`, config, `.git/info`, alternates unchanged | drop `set -e` and the git-dir check (either alone still refuses) | P1-4 |
| S30 | side effects | `hooks.test.ts` runs the hook with a copy of the index in `GIT_INDEX_FILE` and compares it after | drop the unset | P1-4 |
| S31 | side effects | `hooks.test.ts` with `TMPDIR` under the test's directory: no `tmp.*` left after passing and failing commits | drop the trap | P1-4 |
| S32 | normal | `hooks.test.ts` captures the throwaway repository's status | drop the `info/exclude` lines | P1-4 |
| S33 | boundary | `hooks.test.ts` with a global config of `commit.gpgsign=true`, `gpg.program=false`, no `GIT_AUTHOR_*` | use a plain `commit-tree` | P1-4 |
| S11 | real path | `hooks.test.ts` `git commit -m` with Japanese in the clone and in a linked worktree of it | leave commit-msg out of `.githooks` | P1-1 |
| S12 | document | `test/readme.test.ts` checks the three statements | remove the README lines | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/commit-hooks.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/commit-hooks.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/commit-hooks.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (9): a typed scissors line, a missing `C.UTF-8`, `commit -a` and path commits, a failed set-up, the caller's index, the temporary directory, the throwaway repository's status, signing and identity, and copying `node_modules` links all became S26–S33 or test set-up; none was left out.

Findings of the independent plan audit (24 items): taken into D4 (the index, not the working tree), §1's out-of-scope list (paths without hooks), S13–S25, the test set-up of §5.2, `G-CH-INSTALLED`, `G-CH-NO-TOOL`, and the Japanese in this plan, which `G-MD-ENGLISH` caught. Not taken:

- A `-m` message that types a scissors line, comment lines, and a `diff --git ` line, in that order, hides the lines below it — it reproduces exactly what `git commit -v` writes, which nobody types by accident; and `git commit -v -m` with a typed scissors line is refused although git would cut it (the strict side).
- Shift_JIS messages pass the check — git stores messages as UTF-8 unless `i18n.commitEncoding` says otherwise, which this repository does not set.
- Untracked files outside the commit no longer affect it under D4, so the audit's note that they refuse unrelated commits no longer applies.
- Breakages of the implementation are tried by hand and noted in commit messages — the maintainer's planning rules keep them there.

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
| P1-1 | §4: hooks, scripts, `prepare`, tests, README | `npx vitest run test/hooks.test.ts test/readme.test.ts` passes with 0 skipped; `G-CH-ALL`; `G-CH-INSTALLED`; `G-CH-NO-TOOL`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-4 | The coverage audit's findings: S26–S33, and copying the working tree without `node_modules` and `.venv` links | `npx vitest run test/hooks.test.ts` passes with 0 skipped; `G-CH-ALL`; the §5.3 breakages for S26–S33 fail the tests |
| P1-3 | Merge into `main`, push, read the CI run of the push | `G-CH-ALL` on `main`; the run succeeds |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | `.githooks/*`, `scripts/install-hooks.sh`, `scripts/check-commit-msg.sh`, `scripts/gates.sh`, `package.json`, `test/hooks.test.ts`, `test/readme.test.ts`, `README.md` |
| P1-2 | P1-1 | `plans/commit-hooks.md` |
| P1-4 | P1-2 | `.githooks/*`, `scripts/check-commit-msg.sh`, `scripts/gates.sh`, `test/hooks.test.ts` |
| P1-3 | P1-4 | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `c732495` on `main`; 17 gates pass; the six commit-time gates take 349 ms
- Phase gates:
  - P1-1 — push `522eb1a`, CI run `50363740901` (success)
- Changed outputs: none
- End: every goal passes on `main` after the merge: 17 gates, hooks installed by `npm ci --offline` (`core.hooksPath=.githooks`, `commit.cleanup=strip`), 29 hook tests; the six commit-time gates take about 0.5 s

---

## 10. Risks

- **R1. The hook slows commits past the budget on a slower machine**: S7 measures it on every test run, so growth shows as a failing test with the time.
- **R2. A missing `.venv` blocks every commit** (the existing `.claude/worktrees/*` have none; subagent worktrees here link it): `G-MD-MODEL-FRESH` needs `.venv/bin/python3`. The failure names the gate, and README says how to create the venv; `git commit --no-verify` remains git's own escape and is not wrapped.
