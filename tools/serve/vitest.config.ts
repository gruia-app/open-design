import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Release metadata and bootstrap publisher tests spawn multiple
    // `node --experimental-strip-types` child processes sequentially per test.
    // On shared CI hosts under CPU contention, Vitest's 5s default trips before
    // those child invocations complete. These limits catch hangs; they are not
    // performance budgets.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
