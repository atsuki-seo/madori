---
root: true
targets: ["*"]
description: "madori TypeScript implementation overview"
globs: ["**/*"]
---

# madori

TypeScript implementation of the madori 1.0 floor-plan standard. `spec/` is the imported spec bundle and must stay unchanged.

`CLAUDE.md`, `AGENTS.md`, and the tool-specific rules are generated from `.rulesync/` by `npx --yes rulesync@55.0.0 generate`. Edit `.rulesync/` and regenerate; do not edit the generated files.

See [README.md](README.md) for the CLI, tests, and gates. Where the spec document and this implementation disagree, `spec/SPEC.md` wins.
