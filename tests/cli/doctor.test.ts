import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { runDoctor, formatDoctorReport, parseDoctorArgs } from '../../src/cli/doctor.js';
import { EMPTY_STORE_HINT } from '../../src/config/messages.js';

const DRAFT_CARD = `---
type: pattern
scope: project
applies_to: [api]
stack: [node]
version_range: ">=1.0.0"
sensitivity: normal
source_commit: abc123
provenance: agent-observation
title: Doctor draft card
status: draft
---
Body of the doctor draft card.
`;

const VERIFIED_CARD = `---
type: pattern
scope: project
applies_to: [api]
stack: [node]
version_range: ">=1.0.0"
status: verified
sensitivity: normal
source_commit: abc123
provenance: agent-observation
title: Doctor verified card
verified_by: reviewer
verification_method: manual-review
last_verified: "2026-01-01T00:00:00Z"
---
Body of the doctor verified card.
`;

const DRAFT_WITH_NA_VERSION_RANGE = `---
type: pattern
scope: project
applies_to: [api]
stack: [node]
version_range: "n/a"
sensitivity: normal
source_commit: abc123
provenance: agent-observation
title: Bad draft card
status: draft
---
Body of the bad draft card.
`;

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cardloom-mcp-doctor-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeCard(store: string, name: string, content: string): void {
  fs.mkdirSync(path.join(store, 'cards'), { recursive: true });
  fs.writeFileSync(path.join(store, 'cards', name), content);
}

describe('runDoctor', () => {
  it('reports a missing store with zero counts and creates nothing', async () => {
    const store = path.join(tmp, 'missing-store');
    const report = await runDoctor(store, path.join(tmp, 'index.db'));
    expect(report.storeExists).toBe(false);
    expect(report.isGitRepo).toBe(false);
    expect(report.cards).toEqual({ draft: 0, verified: 0, deprecated: 0 });
    expect(report.benchmarkQueries).toBeNull();
    expect(fs.existsSync(store)).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'index.db'))).toBe(false);
  });

  it('reports an empty existing directory as existing with zero counts', async () => {
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    expect(report.storeExists).toBe(true);
    expect(report.isGitRepo).toBe(false);
    expect(report.cards).toEqual({ draft: 0, verified: 0, deprecated: 0 });
  });

  it('counts a draft card and detects a git repo', async () => {
    writeCard(tmp, 'pattern-doctor-draft.md', DRAFT_CARD);
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    expect(report.storeExists).toBe(true);
    expect(report.isGitRepo).toBe(true);
    expect(report.cards).toEqual({ draft: 1, verified: 0, deprecated: 0 });
    expect(fs.existsSync(path.join(tmp, 'index.db'))).toBe(false);
  });

  it('counts benchmark queries when queries.yaml is valid', async () => {
    fs.mkdirSync(path.join(tmp, 'benchmark'));
    fs.writeFileSync(
      path.join(tmp, 'benchmark', 'queries.yaml'),
      '- query: first\n  expected: a\n- query: second\n  expected: b\n',
    );
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    expect(report.benchmarkQueries).toBe(2);
  });

  it('reports null and flags an invalid queries.yaml without crashing', async () => {
    fs.mkdirSync(path.join(tmp, 'benchmark'));
    fs.writeFileSync(path.join(tmp, 'benchmark', 'queries.yaml'), 'not: a list\n');
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    expect(report.benchmarkQueries).toBeNull();
    expect(formatDoctorReport(report)).toContain('benchmark/queries.yaml is invalid');
  });
});

function cardFile(opts: {
  title: string;
  status: 'draft' | 'verified' | 'deprecated';
  scope?: 'project' | 'stack' | 'global';
  applies_to?: string[];
  project?: string;
  stack?: string[];
  version_range?: string;
  verifiedBy?: string;
  method?: string;
  deprecationReason?: string;
}): string {
  const scope = opts.scope ?? 'project';
  const appliesTo = (opts.applies_to ?? ['api']).map((v) => JSON.stringify(v)).join(', ');
  const stack = (opts.stack ?? ['node']).map((v) => JSON.stringify(v)).join(', ');
  const versionRange = JSON.stringify(opts.version_range ?? '>=1.0.0');
  const lines = [
    '---',
    'type: pattern',
    `scope: ${scope}`,
    `applies_to: [${appliesTo}]`,
    `stack: [${stack}]`,
    `version_range: ${versionRange}`,
    'sensitivity: normal',
    'source_commit: abc123',
    'provenance: agent-observation',
    `title: ${opts.title}`,
    `status: ${opts.status}`,
  ];
  if (opts.project !== undefined) {
    lines.push(`project: ${JSON.stringify(opts.project)}`);
  }
  if (opts.verifiedBy || opts.status === 'verified') {
    lines.push(
      `verified_by: ${opts.verifiedBy ?? 'reviewer'}`,
      `verification_method: ${JSON.stringify(opts.method ?? 'manual-review')}`,
      'last_verified: "2026-01-01T00:00:00Z"',
    );
  }
  if (opts.status === 'deprecated') {
    lines.push(
      `deprecation_reason: ${JSON.stringify(opts.deprecationReason ?? 'outdated')}`,
      'deprecated_at: "2026-02-01T00:00:00Z"',
      'deprecated_by: reviewer',
    );
  }
  lines.push('---', `Body of ${opts.title}.`, '');
  return lines.join('\n');
}

const NOW = new Date('2026-11-25T00:00:00Z');
const DAY_MS = 86_400_000;

function writeAged(store: string, name: string, content: string, ageDays: number): void {
  writeCard(store, name, content);
  const when = new Date(NOW.getTime() - ageDays * DAY_MS);
  fs.utimesSync(path.join(store, 'cards', name), when, when);
}

describe('runDoctor review stats', () => {
  it('splits drafts, approvals, rejections and retired drafts', async () => {
    writeAged(tmp, 'pattern-draft-new.md', cardFile({ title: 'Draft new', status: 'draft' }), 10);
    writeAged(tmp, 'pattern-draft-old.md', cardFile({ title: 'Draft old', status: 'draft' }), 40);
    writeAged(
      tmp,
      'pattern-a.md',
      cardFile({ title: 'A', status: 'verified', verifiedBy: 'alice', method: 'chat-approval' }),
      5,
    );
    writeAged(
      tmp,
      'pattern-b.md',
      cardFile({
        title: 'B',
        status: 'verified',
        verifiedBy: 'release-bot',
        method: 'merged:acme/app@abc1234 (pr #1 merged)',
      }),
      5,
    );
    writeAged(
      tmp,
      'pattern-c.md',
      cardFile({
        title: 'C',
        status: 'deprecated',
        verifiedBy: 'alice',
        method: 'chat-approval',
        deprecationReason: 'outdated',
      }),
      5,
    );
    writeAged(
      tmp,
      'pattern-d.md',
      cardFile({ title: 'D', status: 'deprecated', deprecationReason: 'rejected: duplicate of A' }),
      5,
    );
    writeAged(
      tmp,
      'pattern-e.md',
      cardFile({ title: 'E', status: 'deprecated', deprecationReason: 'superseded by A' }),
      5,
    );

    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review).toEqual({
      pendingDrafts: 2,
      oldestDraftDays: 40,
      approvedByHuman: 2,
      approvedByMergePromotion: 1,
      rejectedByHuman: 1,
      retiredUnreviewed: 1,
      humanApprovalRate: 2 / 3,
    });

    const text = formatDoctorReport(report);
    expect(text).toContain('Review: 2 drafts waiting (oldest 40 days)');
    expect(text).toContain(
      'Approved by a human: 2 · by merge promotion: 1 · rejected: 1 · retired before review: 1',
    );
    expect(text).toContain('Human approval rate: 67% of drafts a human approved or rejected (2 of 3)');
  });

  it('counts a human approval in review mode (merged evidence plus +chat-approval) as approved by a human', async () => {
    writeAged(
      tmp,
      'pattern-f.md',
      cardFile({
        title: 'F',
        status: 'verified',
        verifiedBy: 'alice',
        method: 'merged:acme/app@abc1234 (pr #1 merged)+chat-approval',
      }),
      5,
    );
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review.approvedByHuman).toBe(1);
    expect(report.review.approvedByMergePromotion).toBe(0);
    expect(report.review.humanApprovalRate).toBe(1);
  });

  it('keeps a re-confirmed auto-promoted card in merge promotion and a re-confirmed human approval with humans', async () => {
    writeAged(
      tmp,
      'pattern-g.md',
      cardFile({
        title: 'G',
        status: 'verified',
        verifiedBy: 'release-bot',
        method: 'reconfirmed:merged:acme/app@abc1234 (pr #1 2026-11-01)',
      }),
      5,
    );
    writeAged(
      tmp,
      'pattern-h.md',
      cardFile({ title: 'H', status: 'verified', verifiedBy: 'alice', method: 'reconfirmed:chat-approval' }),
      5,
    );
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review.approvedByMergePromotion).toBe(1);
    expect(report.review.approvedByHuman).toBe(1);
  });

  it('reports no drafts and a null approval rate for an empty store', async () => {
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review).toEqual({
      pendingDrafts: 0,
      oldestDraftDays: null,
      approvedByHuman: 0,
      approvedByMergePromotion: 0,
      rejectedByHuman: 0,
      retiredUnreviewed: 0,
      humanApprovalRate: null,
    });
    const text = formatDoctorReport(report);
    expect(text).toContain('Review: 0 drafts waiting');
    expect(text).not.toContain('Human approval rate');
  });

  it('uses the singular for one draft', async () => {
    writeAged(tmp, 'pattern-draft-one.md', cardFile({ title: 'One', status: 'draft' }), 1);
    const text = formatDoctorReport(await runDoctor(tmp, path.join(tmp, 'index.db'), NOW));
    expect(text).toContain('Review: 1 draft waiting (oldest 1 day)');
  });
});

function gitCommitAll(store: string, message: string, daysAgo: number): void {
  const date = new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString();
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execFileSync('git', ['add', '-A'], { cwd: store, env });
  execFileSync(
    'git',
    [
      '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
      // Hermetic: a user's global hooks or signing must not affect the test.
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
      'commit', '-q', '-m', message,
    ],
    { cwd: store, env },
  );
}

describe('runDoctor draft age source', () => {
  it('counts age from the commit that added the card, not the file mtime', async () => {
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    writeAged(tmp, 'pattern-draft-old.md', cardFile({ title: 'Draft old', status: 'draft' }), 0);
    gitCommitAll(tmp, 'add old', 40);
    writeAged(tmp, 'pattern-draft-new.md', cardFile({ title: 'Draft new', status: 'draft' }), 0);
    gitCommitAll(tmp, 'add new', 10);
    // A later edit must not reset the age.
    writeAged(tmp, 'pattern-draft-old.md', cardFile({ title: 'Draft old edited', status: 'draft' }), 0);
    gitCommitAll(tmp, 'edit old', 1);

    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review.pendingDrafts).toBe(2);
    expect(report.review.oldestDraftDays).toBe(40);
  });

  it('falls back to the file mtime when the store is not a git repo', async () => {
    writeAged(tmp, 'pattern-draft-old.md', cardFile({ title: 'Draft old', status: 'draft' }), 25);
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.isGitRepo).toBe(false);
    expect(report.review.oldestDraftDays).toBe(25);
  });

  it('falls back to the mtime for a draft with no commit yet', async () => {
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    writeAged(tmp, 'pattern-committed.md', cardFile({ title: 'Committed', status: 'draft' }), 0);
    gitCommitAll(tmp, 'add committed', 10);
    writeAged(tmp, 'pattern-untracked.md', cardFile({ title: 'Untracked', status: 'draft' }), 30);
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.review.oldestDraftDays).toBe(30);
  });
});

describe('formatDoctorReport', () => {
  it('omits the review block when the store does not exist', async () => {
    const text = formatDoctorReport(await runDoctor(path.join(tmp, 'missing-store'), path.join(tmp, 'index.db')));
    expect(text).not.toContain('Review:');
    expect(text).not.toContain('Approved by a human');
  });

  it('says a missing store is created on first server start', async () => {
    const text = formatDoctorReport(await runDoctor(path.join(tmp, 'missing-store'), path.join(tmp, 'index.db')));
    expect(text.split('\n')[0]).toContain('(not found — created on first server start)');
  });

  it('ends with the empty-store hint when there are no verified cards', async () => {
    writeCard(tmp, 'pattern-doctor-draft.md', DRAFT_CARD);
    const text = formatDoctorReport(await runDoctor(tmp, path.join(tmp, 'index.db')));
    expect(text.trimEnd().split('\n').at(-1)).toBe(EMPTY_STORE_HINT);
  });

  it('omits the hint when a verified card exists', async () => {
    writeCard(tmp, 'pattern-doctor-verified.md', VERIFIED_CARD);
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    expect(report.cards.verified).toBe(1);
    expect(formatDoctorReport(report)).not.toContain(EMPTY_STORE_HINT);
  });

  it('prints the paths and counts', async () => {
    const report = await runDoctor(tmp, path.join(tmp, 'index.db'));
    const text = formatDoctorReport(report);
    expect(text).toContain(tmp);
    expect(text).toContain(path.join(tmp, 'index.db'));
    expect(text).toMatch(/draft:\s+0/);
  });
});

describe('runDoctor hygiene diagnostics', () => {
  it('computes hygiene counts for invalid version_range, @ in stack, needs_review, draft-only projects, and missing benchmark IDs', async () => {
    writeCard(tmp, 'decision-core.md', cardFile({ title: 'Core rule', status: 'verified', project: 'acme/core' }));
    fs.mkdirSync(path.join(tmp, 'events'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'events', 'local.jsonl'),
      [
        JSON.stringify({ v: 1, card: 'decision-core', outcome: 'refuted', at: '2026-11-01T00:00:00.000Z' }),
        JSON.stringify({ v: 1, card: 'decision-core', outcome: 'refuted', at: '2026-11-02T00:00:00.000Z' }),
      ].join('\n') + '\n',
    );
    writeCard(
      tmp,
      'pattern-new-svc.md',
      cardFile({ title: 'New svc rule', status: 'draft', project: 'acme/new-svc', stack: ['go@1.23'], version_range: 'n/a' }),
    );
    fs.mkdirSync(path.join(tmp, 'benchmark'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'benchmark', 'queries.yaml'),
      '- id: q1\n  query: deleted\n  expected:\n    - gotcha-deleted-card\n',
    );

    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.hygiene).toEqual({
      invalidVersionRanges: 1,
      versionInStackTags: 1,
      needsReviewVerified: 1,
      draftOnlyProjects: ['acme/new-svc'],
      benchmarkMissingCards: 1,
    });
    const text = formatDoctorReport(report);
    expect(text).toContain('Hygiene:');
    expect(text).toContain('1 card(s) with non-semver version_range');
    expect(text).toContain('1 card(s) with "@version" inside stack tags');
    expect(text).toContain('1 verified card(s) flagged needs_review');
    expect(text).toContain('draft-only projects (0 verified): acme/new-svc');
    expect(text).toContain('1 card id(s) in benchmark/queries.yaml missing from store');
  });

  it('keeps EMPTY_STORE_HINT as the final line even when draft hygiene warnings are printed', async () => {
    writeCard(tmp, 'pattern-bad-draft.md', DRAFT_WITH_NA_VERSION_RANGE);
    const text = formatDoctorReport(await runDoctor(tmp, path.join(tmp, 'index.db'), NOW));
    expect(text).toContain('Hygiene:');
    expect(text.trimEnd().split('\n').at(-1)).toBe(EMPTY_STORE_HINT);
  });

  it('returns zeroed hygiene and prints no Hygiene section for missing or spotless stores', async () => {
    const missingReport = await runDoctor(path.join(tmp, 'missing-store'), path.join(tmp, 'index.db'), NOW);
    expect(missingReport.hygiene).toEqual({
      invalidVersionRanges: 0,
      versionInStackTags: 0,
      needsReviewVerified: 0,
      draftOnlyProjects: [],
      benchmarkMissingCards: 0,
    });
    expect(formatDoctorReport(missingReport)).not.toContain('Hygiene:');

    writeCard(tmp, 'pattern-clean.md', cardFile({ title: 'Clean rule', status: 'verified', project: 'acme/core' }));
    fs.mkdirSync(path.join(tmp, 'benchmark'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'benchmark', 'queries.yaml'), '- query: clean\n  expected: pattern-clean\n');

    const cleanReport = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(cleanReport.hygiene).toEqual({
      invalidVersionRanges: 0,
      versionInStackTags: 0,
      needsReviewVerified: 0,
      draftOnlyProjects: [],
      benchmarkMissingCards: 0,
    });
    expect(formatDoctorReport(cleanReport)).not.toContain('Hygiene:');
  });

  it('allows bare @scope/pkg stack tags while counting @scope/pkg@version and @non-scoped tags in hygiene', async () => {
    writeCard(
      tmp,
      'pattern-npm-scoped-clean.md',
      cardFile({ title: 'Clean scoped pkg', status: 'verified', stack: ['@types/node', '@modelcontextprotocol/sdk'] }),
    );
    const clean = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(clean.hygiene.versionInStackTags).toBe(0);

    writeCard(
      tmp,
      'pattern-npm-scoped-versioned.md',
      cardFile({ title: 'Versioned scoped pkg', status: 'draft', stack: ['@types/node@22.0.0'] }),
    );
    writeCard(
      tmp,
      'pattern-non-slash-at.md',
      cardFile({ title: 'Leading at without slash', status: 'draft', stack: ['@flutter'] }),
    );
    const dirty = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(dirty.hygiene.versionInStackTags).toBe(2);
  });

  it('excludes deprecated cards from schema hygiene, caps sorted draft-only projects at 10, and deduplicates missing expected/forbidden benchmark IDs', async () => {
    writeCard(
      tmp,
      'pattern-old-bad.md',
      cardFile({
        title: 'Retired legacy card',
        status: 'deprecated',
        deprecationReason: 'outdated',
        stack: ['node@18', 'pg@8'],
        version_range: 'n/a',
      }),
    );
    writeCard(tmp, 'pattern-shared-draft.md', cardFile({ title: 'Stack draft', status: 'draft', scope: 'stack', applies_to: [] }));
    for (let i = 12; i >= 1; i--) {
      const num = String(i).padStart(2, '0');
      const useProjectField = i % 2 === 0;
      writeCard(
        tmp,
        `pattern-proj-${num}.md`,
        cardFile({
          title: `Draft ${num}`,
          status: 'draft',
          ...(useProjectField ? { project: `acme/svc-${num}` } : { applies_to: [`acme/svc-${num}`] }),
        }),
      );
    }
    fs.mkdirSync(path.join(tmp, 'events'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'events', 'local.jsonl'),
      [
        JSON.stringify({ v: 1, card: 'pattern-proj-01', outcome: 'refuted', at: '2026-11-01T00:00:00.000Z' }),
        JSON.stringify({ v: 1, card: 'pattern-proj-01', outcome: 'refuted', at: '2026-11-02T00:00:00.000Z' }),
      ].join('\n') + '\n',
    );
    fs.mkdirSync(path.join(tmp, 'benchmark'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'benchmark', 'queries.yaml'),
      [
        '- query: q1',
        '  kind: project_decision',
        '  expected: missing-a',
        '  forbidden:',
        '    - missing-b',
        '    - pattern-proj-01',
        '- query: q2',
        '  expected:',
        '    - missing-a',
        '    - missing-b',
      ].join('\n') + '\n',
    );

    const report = await runDoctor(tmp, path.join(tmp, 'index.db'), NOW);
    expect(report.hygiene).toEqual({
      invalidVersionRanges: 0,
      versionInStackTags: 0,
      needsReviewVerified: 0,
      draftOnlyProjects: [
        'acme/svc-01',
        'acme/svc-02',
        'acme/svc-03',
        'acme/svc-04',
        'acme/svc-05',
        'acme/svc-06',
        'acme/svc-07',
        'acme/svc-08',
        'acme/svc-09',
        'acme/svc-10',
      ],
      benchmarkMissingCards: 2,
    });
  });
});

describe('parseDoctorArgs', () => {
  it('no arguments run doctor, --help and -h ask for the usage', () => {
    expect(parseDoctorArgs([])).toEqual({});
    expect(parseDoctorArgs(['--help'])).toEqual({ help: true });
    expect(parseDoctorArgs(['-h'])).toEqual({ help: true });
  });
  it.each([[['--bogus']], [['--help', 'x']], [['x']]])('%j is rejected', (argv) => {
    expect(parseDoctorArgs(argv as string[])).toBeNull();
  });
});
