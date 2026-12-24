// Phase 4 / spec §23.3.5 — bundled plugin boot walker.
//
// On daemon startup, scan `<repo-root>/plugins/_official/**` for
// folders that look like installable plugin manifests (a SKILL.md
// + open-design.json pair) and register every match into the
// `installed_plugins` table under `source_kind='bundled'` /
// `trust='bundled'`. Bundled plugins are the preinstalled cache of the
// official registry source: they can carry marketplace provenance while
// their bytes stay inside the runtime image for offline first-run use.
// They never enter the user's home install root; their fs_path stays
// inside the repo so a daemon upgrade rotates them in lockstep with the
// daemon code.
//
// `od plugin uninstall` of a bundled plugin is rejected by the
// installer (a future patch); for now, removing the row leaves the
// next boot to re-register, so it's safe.
//
// The walker is idempotent: re-running it updates the manifest_json
// + version column for any folder that changed since last boot,
// matching the spec §23 promise that "bundled plugins replace only on
// daemon upgrade".

import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import type Database from 'better-sqlite3';
import {
  deleteInstalledPlugin,
  getInstalledPlugin,
  resolvePluginFolder,
  upsertInstalledPlugin,
  type RegistryRoots,
} from './registry.js';
import type { InstalledPluginRecord, MarketplaceTrust } from '@open-design/contracts';
import { inspectBundledStrategyProvenanceV2 } from './strategy-provenance.js';

type SqliteDb = Database.Database;

export interface RegisterBundledPluginsInput {
  db: SqliteDb;
  // Absolute path to `<repo-root>/plugins/_official`. The walker
  // recurses one level down (`atoms/<atom>`, `scenarios/<scenario>`,
  // `bundles/<bundle>`) so the layout matches spec §23.3.5.
  bundledRoot: string;
  // Optional registry roots override; bundled plugins do not write to
  // userPluginsRoot but the installer code path expects one anyway.
  roots?: RegistryRoots;
  marketplaceProvenance?: {
    sourceMarketplaceId: string;
    marketplaceTrust: MarketplaceTrust;
    entryNamePrefix: string;
  };
  // Optional per-process memo of the filesystem walk. See
  // `BundledPluginScanCache`. Omit it to re-read the tree on every call.
  scanCache?: BundledPluginScanCache;
}

/**
 * Memo of the bundled-tree walk (manifest parse + content digest), keyed by
 * bundled root.
 *
 * Invariant: the bundled tree is part of the daemon image, so its bytes are
 * fixed for the life of one process. A production daemon boots once per
 * process and gains nothing from this memo. A process that boots the server
 * more than once (the daemon test suite boots it hundreds of times) reads and
 * hashes the whole tree only on the first boot. The SQLite side (upsert,
 * timestamps, digest column, prune) still runs on every call, because the
 * database can change between boots even when the tree cannot.
 *
 * Callers that mutate a bundled root between calls must not pass a cache.
 */
export interface BundledPluginScanCache {
  readonly scans: Map<string, Promise<BundledTreeScan>>;
}

export function createBundledPluginScanCache(): BundledPluginScanCache {
  return { scans: new Map() };
}

export type BundledFolderScan =
  | { kind: 'unsafe-id'; rawFolderId: string }
  | { kind: 'parse-failed'; rawFolderId: string; folderId: string; errors: string[] }
  | { kind: 'strategy'; rawFolderId: string; folderId: string; errors: string[] | null }
  | {
    kind: 'plugin';
    folderId: string;
    record: InstalledPluginRecord;
    contentDigest: string;
  };

// `null` means the bundled root does not exist.
export type BundledTreeScan = BundledFolderScan[] | null;

export interface RegisterBundledPluginsResult {
  registered: InstalledPluginRecord[];
  // Bundled rows deleted because their folder is gone from this image.
  pruned: string[];
  warnings: string[];
}

const SAFE_BASENAME = /^[a-z0-9][a-z0-9._-]*$/;

export async function registerBundledPlugins(
  input: RegisterBundledPluginsInput,
): Promise<RegisterBundledPluginsResult> {
  const scan = await scanBundledTreeCached(input.bundledRoot, input.scanCache);
  if (scan === null) {
    // A missing bundledRoot is a packaging problem, not a removal of
    // every bundled plugin — never prune on this path.
    return { registered: [], pruned: [], warnings: [] };
  }

  const out: InstalledPluginRecord[] = [];
  const warnings: string[] = [];
  // Every bundled folder we attempted this walk — including ones that
  // failed to parse. Pruning keys off this set so a folder that still
  // ships but has a broken manifest is warned about, not deleted.
  const seenFolderIds = new Set<string>();
  for (const folder of scan) {
    applyFolderScan({ folder, out, warnings, seenFolderIds, input });
  }

  const pruned = pruneRemovedBundledPlugins(input.db, seenFolderIds);
  return { registered: out, pruned, warnings };
}

function scanBundledTreeCached(
  bundledRoot: string,
  cache: BundledPluginScanCache | undefined,
): Promise<BundledTreeScan> {
  if (!cache) return scanBundledTree(bundledRoot);
  const key = path.resolve(bundledRoot);
  const cached = cache.scans.get(key);
  if (cached) return cached;
  const pending = scanBundledTree(bundledRoot);
  cache.scans.set(key, pending);
  // A failed walk is not a fact about the image; let the next boot retry.
  pending.catch(() => {
    if (cache.scans.get(key) === pending) cache.scans.delete(key);
  });
  return pending;
}

// Filesystem half of the walker: no database access.
async function scanBundledTree(bundledRoot: string): Promise<BundledTreeScan> {
  let topLevel;
  try {
    topLevel = await fsp.readdir(bundledRoot, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }

  const scans: BundledFolderScan[] = [];
  for (const tier of topLevel) {
    if (!tier.isDirectory()) continue;
    // Two layouts are supported:
    //   - plugins/_official/<plugin-id>/        — direct plugin
    //   - plugins/_official/atoms/<atom>/       — atom subtree
    //   - plugins/_official/scenarios/<id>/     — scenario subtree
    //   - plugins/_official/bundles/<id>/       — bundle subtree
    // We try the direct shape first, then recurse one level if the
    // tier directory itself isn't a manifest folder.
    const tierAbs = path.join(bundledRoot, tier.name);
    const tierManifest = path.join(tierAbs, 'open-design.json');
    if (await pathExists(tierManifest)) {
      // Direct: <bundledRoot>/<plugin-id>/open-design.json
      scans.push(await scanOne(tierAbs, tier.name));
      continue;
    }
    let inner;
    try {
      inner = await fsp.readdir(tierAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of inner) {
      if (!entry.isDirectory()) continue;
      const folder = path.join(tierAbs, entry.name);
      const manifest = path.join(folder, 'open-design.json');
      if (!(await pathExists(manifest))) continue;
      scans.push(await scanOne(folder, entry.name));
    }
  }
  return scans;
}

// Bundled rows mirror the bundled tree: spec §23 promises that bundled
// plugins "replace only on daemon upgrade", and removal is part of that
// rotation. A folder dropped from this image must also leave the
// `installed_plugins` table, otherwise upgraded installs keep serving a
// record whose backing files no longer exist. Scoped to
// source_kind='bundled' so user installs are never touched, and only runs
// after a successful walk (the ENOENT early-return above never prunes).
function pruneRemovedBundledPlugins(
  db: SqliteDb,
  present: ReadonlySet<string>,
): string[] {
  const rows = db
    .prepare(`SELECT id FROM installed_plugins WHERE source_kind = 'bundled'`)
    .all() as Array<{ id: string }>;
  const pruned: string[] = [];
  for (const row of rows) {
    if (present.has(row.id)) continue;
    deleteInstalledPlugin(db, row.id);
    pruned.push(row.id);
  }
  return pruned;
}

// Recursively list every file under `dir`, relative to `root`. Bundled
// plugin folders are curated content directories (no node_modules/.git), so
// a plain recursive walk is cheap — no need to special-case anything.
async function listFilesRecursive(root: string, dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(root, abs)));
    } else if (entry.isFile()) {
      out.push(path.relative(root, abs));
    }
  }
  return out;
}

// Hashes EVERY file under a bundled plugin's folder, not just
// open-design.json/SKILL.md. A bundled plugin's runtime behavior is served
// from far more than its manifest: /api/plugins/:id/preview discovers HTML
// under assets/, public/, dist/, examples/, preview/, templates/ (see
// discoverPluginHtmlAssets in routes/plugins/assets.ts), and Community cards
// render preview media (od.preview.poster/video/gif) from arbitrary
// manifest-referenced paths. Hardcoding "the files we know matter today"
// would just be next month's whack-a-mole as new preview/asset consumers get
// added — hashing the whole tree is the version of this check that doesn't
// need updating every time. Paths are sorted before hashing so the digest is
// independent of readdir's (platform-dependent) enumeration order.
async function computeBundledContentDigest(folder: string): Promise<string> {
  const hash = createHash('sha256');
  const relPaths = (await listFilesRecursive(folder, folder))
    .map((p) => p.split(path.sep).join('/'))
    .sort();
  for (const rel of relPaths) {
    let content: Buffer;
    try {
      content = await fsp.readFile(path.join(folder, ...rel.split('/')));
    } catch {
      content = Buffer.alloc(0);
    }
    // Prefix each file's bytes with its path so "a.txt empty, b.txt has X"
    // can't hash the same as "a.txt has X, b.txt empty".
    hash.update(rel).update('\0').update(content).update('\0');
  }
  return hash.digest('hex');
}

function getBundledContentDigest(db: SqliteDb, id: string): string | null {
  const row = db
    .prepare(`SELECT bundled_content_digest FROM installed_plugins WHERE id = ?`)
    .get(id) as { bundled_content_digest: string | null } | undefined;
  return row?.bundled_content_digest ?? null;
}

function setBundledContentDigest(db: SqliteDb, id: string, digest: string): void {
  db.prepare(`UPDATE installed_plugins SET bundled_content_digest = ? WHERE id = ?`).run(digest, id);
}

async function scanOne(folder: string, rawFolderId: string): Promise<BundledFolderScan> {
  const folderId = rawFolderId.toLowerCase();
  if (!SAFE_BASENAME.test(folderId)) return { kind: 'unsafe-id', rawFolderId };
  const probe = await resolvePluginFolder({
    folder,
    folderId,
    sourceKind: 'bundled',
    source:     folder,
    // Ship the manifest under trust='bundled' per spec §23.3.4.
    // apply.ts coerces this to 'trusted' at apply time so the snapshot
    // contract stays binary; the source-of-truth for "this came from
    // the daemon image" is the source_kind column.
    trust: 'bundled',
  });
  if (!probe.ok) return { kind: 'parse-failed', rawFolderId, folderId, errors: probe.errors };
  const strategy = inspectBundledStrategyProvenanceV2(probe.record);
  if (strategy.kind !== 'none') {
    return {
      kind: 'strategy',
      rawFolderId,
      folderId,
      errors: strategy.kind === 'invalid' ? strategy.errors : null,
    };
  }
  return {
    kind: 'plugin',
    folderId,
    record: probe.record,
    contentDigest: await computeBundledContentDigest(folder),
  };
}

// Database half of the walker: runs on every call, cached scan or not.
function applyFolderScan(args: {
  folder: BundledFolderScan;
  out: InstalledPluginRecord[];
  warnings: string[];
  seenFolderIds: Set<string>;
  input: RegisterBundledPluginsInput;
}): void {
  const { folder } = args;
  if (folder.kind === 'unsafe-id') {
    args.warnings.push(`bundled folder name ${folder.rawFolderId} is not a safe id; skipped`);
    return;
  }
  if (folder.kind === 'parse-failed') {
    args.seenFolderIds.add(folder.folderId);
    args.warnings.push(`bundled plugin ${folder.rawFolderId} failed to parse: ${folder.errors.join('; ')}`);
    return;
  }
  if (folder.kind === 'strategy') {
    // Strategy packages are shipped bytes, not ordinary plugins. Until a
    // hash-gated activation owner exists, keeping the id out of `present`
    // both prevents first-boot registration and prunes a row left by an
    // earlier build that treated the package as a catalog scenario.
    args.seenFolderIds.delete(folder.folderId);
    if (folder.errors) {
      args.warnings.push(
        `bundled strategy ${folder.rawFolderId} failed to parse: ${folder.errors.join('; ')}`,
      );
    }
    return;
  }
  args.seenFolderIds.add(folder.folderId);
  // A cached scan is shared across boots: copy it, and stamp this boot's
  // time as registry.ts does for a freshly resolved record.
  const now = Date.now();
  let record = withMarketplaceProvenance(
    { ...structuredClone(folder.record), installedAt: now, updatedAt: now },
    args.input.marketplaceProvenance,
  );
  // This walker re-runs on every daemon boot (it's how bundled plugins pick up
  // an upgrade without a boot flag), so `record` always carries a fresh
  // `installedAt`/`updatedAt` stamped above. If
  // nothing about this plugin actually changed since last boot, keep the
  // existing timestamps instead of overwriting them with "now" — otherwise
  // every restart resets the ENTIRE bundled catalog's `updatedAt` to the same
  // instant, which collapses the Community gallery's "Newest" sort (it orders
  // by `updatedAt`) into whatever order ties fall back to, instead of real
  // recency.
  //
  // "Changed" is decided by a digest of the plugin's raw on-disk files, not
  // by comparing the parsed manifest/version: SKILL.md's markdown body never
  // makes it into the manifest object (adaptAgentSkill keeps only frontmatter
  // fields), so a prose-only SKILL.md edit would be invisible to a
  // manifest-equality check while still being a real content change.
  const existing = getInstalledPlugin(args.input.db, record.id);
  const contentDigest = folder.contentDigest;
  const existingDigest = existing ? getBundledContentDigest(args.input.db, record.id) : null;
  if (existing && existingDigest === contentDigest) {
    record = { ...record, installedAt: existing.installedAt, updatedAt: existing.updatedAt };
  }
  upsertInstalledPlugin(args.input.db, record);
  setBundledContentDigest(args.input.db, record.id, contentDigest);
  args.seenFolderIds.add(record.id);
  args.out.push(record);
}

function withMarketplaceProvenance(
  record: InstalledPluginRecord,
  provenance: RegisterBundledPluginsInput['marketplaceProvenance'],
): InstalledPluginRecord {
  if (!provenance) return record;
  return {
    ...record,
    sourceMarketplaceId:           provenance.sourceMarketplaceId,
    sourceMarketplaceEntryName:    `${provenance.entryNamePrefix}/${record.id}`,
    sourceMarketplaceEntryVersion: record.version,
    marketplaceTrust:              provenance.marketplaceTrust,
    resolvedSource:                record.source,
  };
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

// Default bundled root resolution. The daemon ships its `dist/` next to
// the repo, but the canonical bundled location is the repo root's
// `plugins/_official/` directory. We resolve that by walking up from
// the daemon binary's location until we find a `package.json` whose
// name matches the workspace root, or fall back to a sensible default.
export function defaultBundledRoot(workspaceRoot: string): string {
  return path.join(workspaceRoot, 'plugins', '_official');
}
