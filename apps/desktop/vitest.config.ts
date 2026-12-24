import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx,js,mjs,cjs}'],
    // Several suites start real Electron under xvfb-run. On a shared CI host
    // under CPU contention, plain fs work in other workers (mkdtemp, rm) has
    // stalled past 10s while those probes run. These limits catch hangs;
    // they are not performance budgets.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
