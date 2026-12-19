# Implementation plan: fix the CLI's argument errors (cli-args)

- Created: 2026-12-19
- Target: this repository, branch `cli-args` from `main` at `60e238e`. `src/cli/main.ts`, `test/cli.test.ts`
- Ground rules: the maintainer's working rules. Prerequisite goals: the 16 `G-MD-*` gates, the commit-time hooks, CI on pull requests, and `plans/api-errors.md` (every document error prints its rule code). Candidate C9 of the maintainer's structure-review campaign, which fixed part of the design beforehand (D3)

## 0. How to read this plan

- Every done condition is a command. Human checks go to §8.
- Routine run, no individual confirmation: 2 decisions came from the campaign's "decide beforehand" (D2, D3), and 3 were decided on the recommendation.
- Each verifiable claim in §4 has an ID `S1`…; §5.3 maps every S item to a test or a goal.

---

## 1. Goal and scope

**Goal**: the CLI reads its arguments by position and by the first character only in part, so some wrong command lines do something silently: `--param __proto__=7` is dropped and the run succeeds, a trailing `--changes` or `--help` becomes the output path, and a repeated `--param` lets the later value win. Make every wrong command line a usage error (exit 1, the usage printed), and test the paths the tests miss today.

### In scope

- `--param` names are kept in a map without a prototype (`__proto__`, `constructor` reach the evaluator like any name)
- A repeated `--param` name is a usage error (D3)
- An argument that starts with `-` and is not a known option is a usage error, wherever it stands (D4)
- `--help` or `-h` anywhere prints the usage and exits 0 without running anything (D5)
- An output path the CLI cannot write prints `error: cannot write <path>: <reason>` and exits 1 (found by the C5 audit)
- Tests for `--help`, `-h`, an empty input file, `build` with `--param`, `validate` with options
- Version 0.1.5

### Out of scope (with reasons)

- **New options**: none are requested

---

## 2. Design decisions

### D1. Working branch and phase gate [Decided]

- **Decision:** branch `cli-args` from `main`; the phase gate opens a pull request and reads its run; then merge into `main` with `--no-ff`, push `main` alone, and read that run. (2026-12-19, decided on the recommendation.)

### D2. Version number [Decided]

- **Decision:** 0.1.4 → 0.1.5 in `package.json`, `package-lock.json`, and README. (2026-12-18, the campaign: "patch +1".)

### D3. A repeated `--param` [Decided]

- **Decision:** the same `--param` name given twice is a usage error. (2026-12-18, decided by the maintainer in the campaign; the spec is silent.)

### D4. Arguments that look like options [Decided]

- **Decision:** after the command, an argument that starts with `-` is an option; an unknown option, or a known one in a place it does not apply (`--changes` not right after `evaluate`, `--param` with `build` or `validate` or `--changes`), is a usage error. A path that starts with `-` is written `./-name`. (2026-12-19, decided on the recommendation: no command takes a path that starts with `-` today, and treating an option-like word as a path is what wrote a file named `--changes`.)

### D5. `--help` anywhere [Decided]

- **Decision:** `--help` or `-h` in any position prints the usage to stdout and exits 0, and nothing else runs. (2026-12-19, decided on the recommendation: the usual CLI convention; today `build x --help` writes a file named `--help`.)

---

## 3. Current state (2026-12-19)

- `src/cli/main.ts:72-82` stores `--param` values in a plain object: `params["__proto__"] = "7"` sets the prototype, the parameter disappears, and `madori evaluate x.yaml --param __proto__=7` exits 0 (campaign reproduction `cli/proto.yaml`). An unknown name such as `nosuchname` is EVL-02 (SPEC 5.5, `SPEC.md:1078`).
- `madori evaluate minimal_1k.yaml --changes` writes a file named `--changes` and exits 0; `madori build x --help` does the same with `--help`. `--help`/`-h` are recognized only as the command (`main.ts:157`).
- A repeated `--param` keeps the later value.
- `test/cli.test.ts` has no test for `--help`, `-h`, an empty input file, or `build` with `--param`.
- An output path that is a directory fails with a Node error and no message of the CLI's own.

---

## 4. Behavior specification

- **S1** `madori evaluate <src> --param __proto__=7` (and `constructor=7`) is EVL-02, like any name the document lacks; a document that declares a parameter named `__proto__` (or `constructor`) receives the value.
- **S13** An output path that is the same file as an input (for `--changes`, the change document or its base), compared by device and inode so a symbolic link or a hard link counts, exits 1 and writes nothing.
- **S14** A `--param` name ends at the first `=`; the rest is the value (`a=b=c` gives `b=c`, `a==1+1` the expression 2), and `a=` gives null.
- **S2** The same `--param` name twice is a usage error naming the parameter.
- **S3** An unknown option (`--paramm`, `-x`, `--param=top=5`, a lone `-`, `--`) anywhere after the command is a usage error and writes no file; `--` is not an end-of-options mark and `-` is not standard input or output.
- **S4** `--changes` anywhere but right after `evaluate` is a usage error; `madori evaluate minimal_1k.yaml --changes` writes no file.
- **S5** `--param` with `build`, with `validate`, or with `--changes` is a usage error.
- **S6** `--help` or `-h` as the command or in any later position prints the usage to stdout, exits 0, and writes no file, before any other check (also right after `--param` or `--changes`, and with an unknown command or option).
- **S7** A usage error prints the message and the usage to stderr and exits 1, and writes no file.
- **S8** An empty input file is rejected with a rule code (EVL-12 for `evaluate`, SCH-01 for `validate` and `build`, CHG-01 for a change document, as today), and exits 1.
- **S9** A missing output directory is still created (README, the existing tests). An output path that cannot be written (a directory, a path through a file, a directory that cannot be created or written, a default `build` that is a file) prints `error: cannot write <path>: …`, exits 1, and leaves no new directory behind.
- **S10** A path that starts with `-`, written `./-name`, is read as a path.
- **S11** README's CLI section says, in prose, that `--help` works anywhere, that options come after the command, that a path starting with `-` is written `./-name` and `-` is not standard input, that a repeated `--param` is an error, that the output cannot be an input, and that document errors print their rule code while usage and write errors do not.
- **S12** `package.json`, `package-lock.json`, and README say 0.1.5.

### 4.1 What is added or changed

| Kind | ID / path |
| --- | --- |
| Source | `src/cli/main.ts` |
| Tests | `test/cli.test.ts`, `test/readme.test.ts` |
| Docs and version | `README.md`, `package.json`, `package-lock.json` |

---

## 5. Machine-checkable goals

Prerequisite goals: every gate in `bash scripts/gates.sh`. `BASE` is `60e238e`.

| ID | Command | Pass condition |
| --- | --- | --- |
| `G-CA-ALL` | `bash scripts/gates.sh` | exit 0, `All gates passed.`, 16 `PASS G-MD-*` lines |
| `G-CA-PR` | the pull request's run | both jobs succeed |
| `G-CA-MAIN` | the push run of `main` after the merge | one run, success |
| `G-CA-CORE` | `git diff --exit-code 60e238e -- src/core spec conformance` | no diff |
| `G-CA-VERSION` | `grep -c '"version": "0.1.5"' package.json` | 1 |

### 5.2 Tests

`test/cli.test.ts` runs the real CLI (`src/cli/madori.mjs`) in a temporary directory and checks exit status, stdout, stderr, and the files left there.

| Test | What it checks | Task |
| --- | --- | --- |
| `test/cli.test.ts` | S1–S10 | P1-1 |
| `test/readme.test.ts` | S11, S12 | P1-1 |

### 5.3 Coverage table

| S item | Aspect | Test or goal | Breakage that must make it fail | Task |
| --- | --- | --- | --- | --- |
| S1 | boundary | `cli.test.ts` `__proto__`, `constructor`, a declared `constructor` | store params in a plain object | P1-1 |
| S2 | normal | `cli.test.ts` two `--param w=` | let the later win | P1-1 |
| S3 | normal | `cli.test.ts` `--paramm`, `-x`, `--param=top=5`, `-`, `--`, before and after paths | treat only `-[a-z]…` as options | P1-1 |
| S4 | real path | `cli.test.ts` trailing `--changes`; the directory has no new file | read it as the output path | P1-1 |
| S5 | normal | `cli.test.ts` `build`, `validate`, `--changes` with `--param` | accept and ignore | P1-1 |
| S6 | normal | `cli.test.ts` `--help`, `-h` as command, after each command, after `--param`, with an unknown command | handle `--help` while reading the arguments | P1-1 |
| S7 | real path | `cli.test.ts` every usage error (with `--param =5`, a trailing `--param`, `--changes` twice): exit 1, stderr has the usage, no file | exit 0 | P1-1 |
| S8 | boundary | `cli.test.ts` empty file for `evaluate`, `validate`, `build` | throw on empty input | P1-1 |
| S9 | real path | `cli.test.ts` a directory, a path through a file, a default `build` that is a file; no new directory left (the listing includes directories) | let the Node error through; keep the made directory | P1-1 |
| S10 | effects not wanted | `cli.test.ts` `./-name.yaml` | reject every `-` in a path | P1-1 |
| S13 | boundary | `cli.test.ts` `evaluate s.yaml s.yaml`, `--changes c.yaml <base>`, an output linked to the input | compare path strings only | P1-1 |
| S14 | boundary | `cli.test.ts` `a=b=c`, `a==1+1`, `a=` | split at the last `=` | P1-1 |
| S11 | document | `readme.test.ts` | drop the README lines | P1-1 |
| S12 | document | `readme.test.ts`, `G-CA-VERSION` | bump only `package.json` | P1-1 |

Coverage check (empty output and 0):

```bash
diff <(sed -n '/^## 4\./,/^## 5\./p' plans/cli-args.md | grep -oE '\*\*S[0-9]+\*\*' | tr -d '*' | sort -u) \
     <(sed -n '/^### 5\.3/,/^## 6\./p' plans/cli-args.md | grep -oE '^\| S[0-9]+' | tr -d '| ' | sort -u)
sed -n '/^## 8\./,/^## 9\./p' plans/cli-args.md | grep '^- ' | grep -vc 'Reason a command cannot decide:'
```

Findings of the coverage audit in P1-2 (5): a hard link to the input was overwritten (S13 now compares device and inode), a write that fails midway left a partial file and could hide its own error (the CLI writes a temporary file and renames it onto the output, onto a symbolic link's target, and cleans up without throwing), the input side of S13 was untested (a linked input now is), and the hints for `--param=…`, `-`, and `--` were wrong; all taken with tests, each broken once and failing.

Findings of the independent plan audit (ran alongside P1-1; its agent got them mid-task): `__proto__` declared (S1), an output that overwrites an input (S13), `--param=`, `-`, `--` (S3), the missing-directory case that README promises (S9), `--help` first (S6), the leftover directory, the default `build` as a file, `=` in values (S14), more usage errors, empty change documents, and README's rule-code sentence were taken. Not taken: typing mistakes such as `build a b` where `b` is a wanted file — no command can tell them from intent.

---

## 6. Phases and tasks

| ID | Task | Done condition |
| --- | --- | --- |
| P0-1 | Settle D1–D5 | `grep -c '^### D[0-9]*\. .*\[Decided\]' plans/cli-args.md` is 5 |
| P0-2 | Branch from `main`; record the baseline in §9 | `git merge-base --is-ancestor main cli-args` |
| P1-1 | §4 | the tests pass with 0 skipped; `G-CA-ALL`; `G-CA-CORE`; `G-CA-VERSION`; the §5.3 breakages fail the tests (noted in the commit message) |
| P1-2 | Coverage audit by an independent subagent | the coverage check prints nothing and 0; findings handled at the end of §5.3 |
| P1-G | Pull request | `G-CA-PR` |
| P1-3 | Merge into `main`, push | `G-CA-MAIN` |

---

## 7. Task dependencies and parallelism

| ID | Depends on | Files |
| --- | --- | --- |
| P1-1 | P0-2 | the files of §4.1 |
| P1-2 | P1-1 | `plans/cli-args.md` |
| P1-G | P1-2 | — |
| P1-3 | P1-G | — |

---

## 8. Checks handed off to the user

None. Every claim is decided by a command.

---

## 9. Log

- Start of scope: `60e238e` on `main`; 16 gates pass
- Phase gates:
  - P1-G — pull request #7, run `50435768381` on `4c1cd6e` (success, both jobs)
- End: every goal passes on `main` after the merge: 16 gates; version 0.1.5
- Changed outputs: none of the core's; the CLI's messages for wrong command lines and unwritable outputs

---

## 10. Risks

- **R1. A script passes a path that starts with `-`**: it now gets a usage error that says to write `./-name`.
