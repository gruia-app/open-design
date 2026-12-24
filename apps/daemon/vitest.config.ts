import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // These suites mutate process-wide env/PATH and bind real local servers.
    // Keep files serial so fake agent binaries stay scoped to their tests.
    fileParallelism: false,
    include: ['tests/**/*.test.{ts,tsx,js,mjs,cjs}'],
    setupFiles: ['tests/setup.ts'],
    // Many suites spawn a real daemon or bind a server in beforeAll. On a
    // shared CI host under CPU contention, startup alone can pass 10-20s.
    // These limits catch hangs; they are not performance budgets.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
