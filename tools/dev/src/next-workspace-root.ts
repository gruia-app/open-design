import path from "node:path";

/**
 * Next.js reads this variable as its repository root instead of searching
 * upward from `apps/web` for a workspace marker.
 */
export const NEXT_REPO_ROOT_ENV = "NEXT_PRIVATE_OUTPUT_TRACE_ROOT";

/**
 * Invariant: the web sidecar's Next.js repository root is the pnpm workspace
 * root, independent of the HOME the caller runs with.
 *
 * Next.js 16.4 never accepts a directory that contains the user's home as the
 * repository root. When HOME sits inside the workspace (the e2e suites put it
 * under `<workspace>/.tmp/e2e/<ns>/scratch/...`), Next.js falls back to
 * `apps/web` and then rejects the tools-dev `distDir`
 * (`<workspace>/.tmp/.../web/next`) with `InvalidDistDirError`.
 * `apps/web/next.config.ts` already pins `outputFileTracingRoot` and
 * `turbopack.root` to the same workspace root; this keeps the dist-dir check
 * on that root as well.
 */
export function nextWorkspaceRootEnv(workspaceRoot: string): Record<string, string> {
  if (!path.isAbsolute(workspaceRoot)) {
    throw new Error(`workspaceRoot must be absolute, got "${workspaceRoot}"`);
  }
  return { [NEXT_REPO_ROOT_ENV]: path.resolve(workspaceRoot) };
}
