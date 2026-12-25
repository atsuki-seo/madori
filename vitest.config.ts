import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "bench/**/*.test.ts"],
    // Many tests start the CLI, git, or tsx as child processes, which take seconds when the machine is busy.
    testTimeout: 30_000,
  },
});
