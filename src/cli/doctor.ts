import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type Database from 'better-sqlite3';
import { config } from '../config/env.js';
import { EMPTY_STORE_HINT } from '../config/messages.js';
import { emptyReview } from '../types/review-stats.js';
import type { ReviewStats } from '../types/review-stats.js';
import { computeCardFlags } from '../services/card-service.js';
import { hasVersionInStackTag, normalizeProjectKey, parseVersionRangeSpec } from '../utils/facets-intersect.js';
import { isMergePromotion, isRejectionReason } from '../utils/rejection.js';
import { buildFreshIndex, parseQueriesYaml } from './benchmark.js';
import type { BenchmarkQuery } from './benchmark.js';

export interface DoctorHygiene {
  invalidVersionRanges: number;
  versionInStackTags: number;
  needsReviewVerified: number;
  /** Project keys / targets that have >= 1 draft and 0 verified cards (sorted, capped at 10). */
  draftOnlyProjects: string[];
  /** Expected/forbidden card IDs in benchmark/queries.yaml missing from the store. */
  benchmarkMissingCards: number;
}

export interface DoctorReport {
  storePath: string;
  storeExists: boolean;
  isGitRepo: boolean;
  indexDbPath: string;
  cards: { draft: number; verified: number; deprecated: number };
  /** Number of entries in `benchmark/queries.yaml`; `null` when absent or unparseable. */
  benchmarkQueries: number | null;
  /** True when `benchmark/queries.yaml` exists but could not be parsed. */
  benchmarkQueriesInvalid?: boolean;
  review: ReviewStats;
  hygiene: DoctorHygiene;
}

export function emptyHygiene(): DoctorHygiene {
  return {
    invalidVersionRanges: 0,
    versionInStackTags: 0,
    needsReviewVerified: 0,
    draftOnlyProjects: [],
    benchmarkMissingCards: 0,
  };
}

const DAY_MS = 86_400_000;

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * When each card file was first added to the store's git history (epoch seconds, earliest wins), from ONE
 * `git log` for the whole store. Empty when the store is not a git repo or git fails: callers fall back to mtime.
 */
export function firstAddedByCard(storePath: string): Map<string, number> {
  const added = new Map<string, number>();
  try {
    const out = execFileSync(
      'git',
      ['log', '--no-renames', '--diff-filter=A', '--name-only', '--relative', '--format=%x00%at', '--', 'cards/'],
      { cwd: storePath, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
    );
    for (const block of out.split('\0')) {
      const [first, ...files] = block.split('\n');
      const at = Number(first);
      if (first === undefined || first.trim() === '' || !Number.isFinite(at)) continue;
      for (const file of files) {
        const f = file.trim();
        if (!f.startsWith('cards/') || !f.endsWith('.md')) continue;
        const id = path.basename(f, '.md');
        const prev = added.get(id);
        if (prev === undefined || at < prev) added.set(id, at);
      }
    }
  } catch {
    return new Map();
  }
  return added;
}

export function computeReview(db: Database.Database, now: Date, firstAdded: Map<string, number>): ReviewStats {
  const review = emptyReview();
  const rows = db
    .prepare(
      'SELECT id, status, verified_by, verification_method, deprecation_reason, created_at FROM cards',
    )
    .all() as Array<{
    id: string;
    status: string;
    verified_by: string | null;
    verification_method: string | null;
    deprecation_reason: string | null;
    created_at: string;
  }>;
  let oldestMs: number | null = null;
  for (const row of rows) {
    if (row.status === 'draft') {
      review.pendingDrafts++;
      const committed = firstAdded.get(row.id);
      const created = committed !== undefined ? committed * 1000 : Date.parse(row.created_at);
      if (!Number.isNaN(created) && (oldestMs === null || created < oldestMs)) oldestMs = created;
    }
    if (row.verified_by) {
      if (isMergePromotion(row.verification_method)) review.approvedByMergePromotion++;
      else review.approvedByHuman++;
    } else if (row.status === 'deprecated') {
      if (isRejectionReason(row.deprecation_reason)) review.rejectedByHuman++;
      else review.retiredUnreviewed++;
    }
  }
  if (oldestMs !== null) review.oldestDraftDays = Math.max(0, Math.floor((now.getTime() - oldestMs) / DAY_MS));
  const decided = review.approvedByHuman + review.rejectedByHuman;
  review.humanApprovalRate = decided === 0 ? null : review.approvedByHuman / decided;
  return review;
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function computeHygiene(
  db: Database.Database,
  now: Date,
  benchmarkQueries: readonly BenchmarkQuery[] = [],
): DoctorHygiene {
  const hygiene = emptyHygiene();
  const rows = db
    .prepare(
      `SELECT c.id, c.status, c.scope, c.project, c.applies_to, c.stack, c.version_range,
              COALESCE(k.failure, 0) AS failure
       FROM cards c
       LEFT JOIN counters k ON k.card_id = c.id`,
    )
    .all() as Array<{
    id: string;
    status: string;
    scope: string;
    project: string | null;
    applies_to: string;
    stack: string;
    version_range: string;
    failure: number;
  }>;

  const allCardIds = new Set<string>();
  const projectCounts = new Map<string, { draft: number; verified: number }>();

  for (const row of rows) {
    allCardIds.add(row.id);

    if (row.status !== 'deprecated') {
      if (parseVersionRangeSpec(row.version_range).kind === 'invalid') {
        hygiene.invalidVersionRanges++;
      }
      const stack = parseJsonStringArray(row.stack);
      if (stack.some(hasVersionInStackTag)) {
        hygiene.versionInStackTags++;
      }
    }

    if (
      row.status === 'verified' &&
      computeCardFlags({ last_verified: null, failure: row.failure }, now).needs_review === true
    ) {
      hygiene.needsReviewVerified++;
    }

    let projectLabel = typeof row.project === 'string' ? normalizeProjectKey(row.project) : '';
    if (projectLabel === '' && row.scope === 'project') {
      const firstTarget = parseJsonStringArray(row.applies_to)[0];
      if (firstTarget !== undefined) {
        projectLabel = normalizeProjectKey(firstTarget);
      }
    }
    if (projectLabel !== '' && (row.status === 'draft' || row.status === 'verified')) {
      let counts = projectCounts.get(projectLabel);
      if (!counts) {
        counts = { draft: 0, verified: 0 };
        projectCounts.set(projectLabel, counts);
      }
      if (row.status === 'draft') counts.draft++;
      else counts.verified++;
    }
  }

  hygiene.draftOnlyProjects = [...projectCounts.entries()]
    .filter(([, counts]) => counts.draft > 0 && counts.verified === 0)
    .map(([key]) => key)
    .sort()
    .slice(0, 10);

  if (benchmarkQueries.length > 0) {
    const referencedIds = new Set<string>();
    for (const q of benchmarkQueries) {
      if (q.expected !== undefined) {
        for (const id of Array.isArray(q.expected) ? q.expected : [q.expected]) {
          referencedIds.add(id);
        }
      }
      for (const id of q.forbidden ?? []) {
        referencedIds.add(id);
      }
      if (q.replaced !== undefined && q.replaced !== '') {
        referencedIds.add(q.replaced);
      }
    }
    for (const id of referencedIds) {
      if (!allCardIds.has(id)) {
        hygiene.benchmarkMissingCards++;
      }
    }
  }

  return hygiene;
}

/**
 * Read-only health check: never creates directories or files and never touches the real index.db
 * (counts come from a throwaway in-memory index built from the card files, AD-2).
 */
export async function runDoctor(
  storePath: string,
  indexDbPath: string,
  now: Date = new Date(),
): Promise<DoctorReport> {
  const storeExists = isDirectory(storePath);
  const report: DoctorReport = {
    storePath,
    storeExists,
    isGitRepo: storeExists && fs.existsSync(path.join(storePath, '.git')),
    indexDbPath,
    cards: { draft: 0, verified: 0, deprecated: 0 },
    benchmarkQueries: null,
    review: emptyReview(),
    hygiene: emptyHygiene(),
  };
  if (!storeExists) return report;

  let parsedQueries: BenchmarkQuery[] = [];
  const queriesPath = path.join(storePath, 'benchmark', 'queries.yaml');
  if (fs.existsSync(queriesPath)) {
    try {
      parsedQueries = parseQueriesYaml(fs.readFileSync(queriesPath, 'utf-8'));
      report.benchmarkQueries = parsedQueries.length;
    } catch {
      report.benchmarkQueriesInvalid = true;
    }
  }

  const db = await buildFreshIndex(storePath);
  try {
    const rows = db.prepare('SELECT status, COUNT(*) AS c FROM cards GROUP BY status').all() as Array<{
      status: string;
      c: number;
    }>;
    for (const row of rows) {
      if (row.status === 'draft' || row.status === 'verified' || row.status === 'deprecated') {
        report.cards[row.status] = row.c;
      }
    }
    report.review = computeReview(db, now, report.isGitRepo ? firstAddedByCard(storePath) : new Map());
    report.hygiene = computeHygiene(db, now, parsedQueries);
  } finally {
    db.close();
  }

  return report;
}

export function formatDoctorReport(r: DoctorReport): string {
  const lines = [
    `Knowledge store: ${r.storePath} (${r.storeExists ? 'found' : 'not found — created on first server start'})`,
    `Git repository:  ${r.isGitRepo ? 'yes' : 'no'}`,
    `Index database:  ${r.indexDbPath}`,
    'Cards:',
    `  draft:      ${r.cards.draft}`,
    `  verified:   ${r.cards.verified}`,
    `  deprecated: ${r.cards.deprecated}`,
    `Benchmark queries: ${r.benchmarkQueries === null ? 'none' : r.benchmarkQueries}`,
  ];
  if (r.storeExists) {
    const v = r.review;
    const age =
      v.oldestDraftDays === null ? '' : ` (oldest ${v.oldestDraftDays} ${v.oldestDraftDays === 1 ? 'day' : 'days'})`;
    lines.push(
      `Review: ${v.pendingDrafts} ${v.pendingDrafts === 1 ? 'draft' : 'drafts'} waiting${age}`,
      `Approved by a human: ${v.approvedByHuman} · by merge promotion: ${v.approvedByMergePromotion} · rejected: ${v.rejectedByHuman} · retired before review: ${v.retiredUnreviewed}`,
    );
    if (v.humanApprovalRate !== null) {
      lines.push(
        `Human approval rate: ${Math.round(v.humanApprovalRate * 100)}% of drafts a human approved or rejected (${v.approvedByHuman} of ${v.approvedByHuman + v.rejectedByHuman})`,
      );
    }
  }
  const h = r.hygiene;
  const hygieneLines: string[] = [];
  if (h.invalidVersionRanges > 0) {
    hygieneLines.push(`  - ${h.invalidVersionRanges} card(s) with non-semver version_range`);
  }
  if (h.versionInStackTags > 0) {
    hygieneLines.push(`  - ${h.versionInStackTags} card(s) with "@version" inside stack tags`);
  }
  if (h.needsReviewVerified > 0) {
    hygieneLines.push(`  - ${h.needsReviewVerified} verified card(s) flagged needs_review`);
  }
  if (h.draftOnlyProjects.length > 0) {
    hygieneLines.push(`  - draft-only projects (0 verified): ${h.draftOnlyProjects.join(', ')}`);
  }
  if (h.benchmarkMissingCards > 0) {
    hygieneLines.push(`  - ${h.benchmarkMissingCards} card id(s) in benchmark/queries.yaml missing from store`);
  }
  if (hygieneLines.length > 0) {
    lines.push('Hygiene:', ...hygieneLines);
  }
  if (r.benchmarkQueriesInvalid) {
    lines.push('Warning: benchmark/queries.yaml is invalid (could not be parsed).');
  }
  if (r.cards.verified === 0) lines.push(EMPTY_STORE_HINT);
  return lines.join('\n');
}

export const DOCTOR_USAGE = 'Usage: doctor [--help]';

/** Doctor takes no options: `{ help: true }` for `--help` / `-h`, `{}` for no arguments, `null` for anything else. */
export function parseDoctorArgs(argv: string[]): { help?: true } | null {
  if (argv.length === 0) return {};
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) return { help: true };
  return null;
}

const isMain = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const args = parseDoctorArgs(process.argv.slice(2));
  if (args === null) {
    console.error(DOCTOR_USAGE);
    process.exit(1);
  }
  if (args.help) {
    console.log(DOCTOR_USAGE);
    process.exit(0);
  }
  runDoctor(config.knowledgeStorePath, config.indexDbPath)
    .then((report) => {
      console.log(formatDoctorReport(report));
    })
    .catch((err: unknown) => {
      console.error('[doctor] failed:', err);
      process.exit(1);
    });
}
