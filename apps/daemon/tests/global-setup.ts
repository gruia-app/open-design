import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Vitest stops its workers without running their `process.on('exit')`
// handlers, so per-worker data dirs created in tests/setup.ts used to stay in
// /tmp after every run (thousands of them on long-lived CI agents). Create one
// root per vitest run here, in the main process, and remove it on teardown.
// Workers inherit the env var and create their data dirs below this root.
const VITEST_TMP_ROOT_ENV = 'OD_DAEMON_VITEST_TMP_ROOT';

export default function setup(): () => void {
  const root = mkdtempSync(path.join(tmpdir(), 'od-daemon-vitest-run-'));
  process.env[VITEST_TMP_ROOT_ENV] = root;
  return () => {
    rmSync(root, { force: true, recursive: true });
  };
}
