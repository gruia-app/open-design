import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { NEXT_REPO_ROOT_ENV, nextWorkspaceRootEnv } from "../src/next-workspace-root.js";

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

type NextFindRoot = { findRootDirAndLockFiles(cwd: string): { rootDir: string } };
type NextDistDir = { verifyDistDir(distDir: string, appDir: string, workspaceRoot: string): void };

// Next.js is a dependency of apps/web, not of tools-dev; resolve it from there.
function loadNextRootRules(): { findRoot: NextFindRoot; distDir: NextDistDir } | null {
  try {
    const webRequire = createRequire(path.join(WORKSPACE_ROOT, "apps/web/package.json"));
    return {
      findRoot: webRequire("next/dist/lib/find-root.js") as NextFindRoot,
      distDir: webRequire("next/dist/lib/dist-dir.js") as NextDistDir,
    };
  } catch {
    return null;
  }
}

describe("tools-dev web sidecar Next.js workspace root", () => {
  it("pins the Next.js repository root to the absolute workspace root", () => {
    assert.deepEqual(nextWorkspaceRootEnv("/repo"), { [NEXT_REPO_ROOT_ENV]: "/repo" });
    assert.deepEqual(nextWorkspaceRootEnv("/repo/"), { [NEXT_REPO_ROOT_ENV]: "/repo" });
    assert.throws(() => nextWorkspaceRootEnv("repo"), /must be absolute/);
  });

  // Reproduces the e2e AMR failure: HOME inside the workspace makes Next.js
  // fall back to apps/web as root and reject the tools-dev distDir.
  const rules = loadNextRootRules();
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tools-dev-next-root-"));
  after(() => rmSync(tmp, { force: true, recursive: true }));

  it("keeps a tools-dev distDir valid when HOME sits inside the workspace", { skip: rules == null ? "next is not installed for apps/web" : false }, () => {
    const workspace = path.join(tmp, "ws");
    const appDir = path.join(workspace, "apps", "web");
    const home = path.join(workspace, ".tmp", "e2e", "ns", "scratch", "home");
    const distDir = path.join(workspace, ".tmp", "e2e", "ns", "scratch", "tools-dev", "ns", "web", "next");
    mkdirSync(appDir, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(workspace, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
    writeFileSync(path.join(appDir, "package.json"), "{}\n");

    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const searchedRoot = rules!.findRoot.findRootDirAndLockFiles(appDir).rootDir;
      // Without the pin, Next.js refuses the workspace (it contains HOME).
      assert.equal(searchedRoot, appDir);
      assert.throws(() => rules!.distDir.verifyDistDir(distDir, appDir, searchedRoot), /InvalidDistDirError|distDir/);

      const pinnedRoot = nextWorkspaceRootEnv(workspace)[NEXT_REPO_ROOT_ENV];
      assert.doesNotThrow(() => rules!.distDir.verifyDistDir(distDir, appDir, pinnedRoot));
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });
});
