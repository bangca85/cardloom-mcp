import { intersects as semverIntersects, validRange } from 'semver';

export interface FacetSet {
  scope: 'project' | 'stack' | 'global';
  stack: string[];
  applies_to: string[];
  version_range: string;
}

export type ParsedVersionRange =
  | { kind: 'wildcard' }
  | { kind: 'bare'; range: string }
  | { kind: 'scoped'; ranges: ReadonlyMap<string, string> }
  | { kind: 'invalid'; raw: string };

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, '-');
}

export function stripBalancedQuotes(raw: string): string {
  let out = raw.trim();
  while (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      const inner = out.slice(1, -1);
      if (!inner.includes(first)) {
        out = inner.trim();
        continue;
      }
    }
    break;
  }
  return out;
}

export function hasVersionInStackTag(tag: string): boolean {
  const trimmed = tag.trim();
  if (trimmed.startsWith('@')) {
    const rest = trimmed.slice(1);
    return rest.includes('@') || !rest.includes('/');
  }
  return trimmed.includes('@');
}

const MAX_VERSION_RANGE_LENGTH = 512;

export function parseVersionRangeSpec(raw: string | null | undefined): ParsedVersionRange {
  if (raw === null || raw === undefined || typeof raw !== 'string') {
    return { kind: 'wildcard' };
  }
  if (raw.length > MAX_VERSION_RANGE_LENGTH) {
    return { kind: 'invalid', raw };
  }
  const cleaned = stripBalancedQuotes(raw);
  if (cleaned === '' || cleaned === '*') {
    return { kind: 'wildcard' };
  }
  if (validRange(cleaned) !== null) {
    return { kind: 'bare', range: cleaned };
  }

  const clauses = cleaned.split(/\s*[,;]\s*|\s+(?=@?[a-z0-9_./-]+@)/i).map((c) => c.trim());
  if (clauses.length === 0 || clauses.some((c) => c === '')) {
    return { kind: 'invalid', raw };
  }

  const ranges = new Map<string, string>();
  for (const clause of clauses) {
    let tech: string;
    let range: string;
    const atIdx = clause.lastIndexOf('@');
    if (atIdx > 0) {
      const candidateTech = clause.slice(0, atIdx).trim();
      if (!/^@?[a-z0-9_./-]+$/i.test(candidateTech)) {
        return { kind: 'invalid', raw };
      }
      tech = candidateTech;
      range = clause.slice(atIdx + 1).trim();
    } else {
      const match = /^(@?[a-z0-9_./-]+?)(?:\s*([><=~^]+\s*v?\d.*)|\s+(\d.*))$/i.exec(clause);
      if (!match || !match[1]) {
        return { kind: 'invalid', raw };
      }
      tech = match[1];
      range = (match[2] ?? match[3] ?? '').trim();
    }

    if (range === '' || validRange(range) === null) {
      return { kind: 'invalid', raw };
    }
    ranges.set(normalizeTag(tech), range);
  }

  if (ranges.size === 0) {
    return { kind: 'invalid', raw };
  }
  return { kind: 'scoped', ranges };
}

export function arraysIntersect(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const normalizedA = new Set(a.map(normalizeTag));
  return b.some((tag) => normalizedA.has(normalizeTag(tag)));
}

export function scopesIntersect(a: FacetSet, b: FacetSet): boolean {
  if (a.scope === 'global' || b.scope === 'global') return true;
  if (a.scope !== b.scope) return false;
  if (a.scope === 'stack') return arraysIntersect(a.stack, b.stack);
  return arraysIntersect(a.applies_to, b.applies_to);
}

function parseAndWarn(raw: string | undefined | null): ParsedVersionRange {
  const parsed = parseVersionRangeSpec(raw);
  if (parsed.kind === 'invalid') {
    console.error(`[facets-intersect] invalid version_range "${parsed.raw}" — treating as "*"`);
  }
  return parsed;
}

function scopedIntersectsBare(scoped: ReadonlyMap<string, string>, bareRange: string): boolean {
  const values = [...scoped.values()];
  if (values.length === 0) return true;
  if (values.length === 1) return semverIntersects(values[0]!, bareRange);
  return values.some((r) => semverIntersects(r, bareRange));
}

export function versionRangesIntersect(a: string | undefined | null, b: string | undefined | null): boolean {
  const pa = parseAndWarn(a);
  const pb = parseAndWarn(b);

  if (pa.kind === 'wildcard' || pa.kind === 'invalid' || pb.kind === 'wildcard' || pb.kind === 'invalid') {
    return true;
  }
  if (pa.kind === 'bare' && pb.kind === 'bare') {
    return semverIntersects(pa.range, pb.range);
  }
  if (pa.kind === 'scoped' && pb.kind === 'scoped') {
    for (const [tech, rangeA] of pa.ranges) {
      const rangeB = pb.ranges.get(tech);
      if (rangeB !== undefined && !semverIntersects(rangeA, rangeB)) {
        return false;
      }
    }
    return true;
  }
  if (pa.kind === 'scoped' && pb.kind === 'bare') {
    return scopedIntersectsBare(pa.ranges, pb.range);
  }
  if (pa.kind === 'bare' && pb.kind === 'scoped') {
    return scopedIntersectsBare(pb.ranges, pa.range);
  }
  return true;
}

export function facetsIntersect(a: FacetSet, b: FacetSet): boolean {
  return arraysIntersect(a.stack, b.stack) && scopesIntersect(a, b) && versionRangesIntersect(a.version_range, b.version_range);
}

// --- Project key and scope layers -------------------------------------------

export const PROJECT_KEY_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/;

export function normalizeProjectKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '-');
}

export type ScopeLayer = 'this_project' | 'shared' | 'other_project' | 'unknown';

export interface CallerProject {
  project?: string;
  aliases?: string[];
}

export function classifyScopeLayer(
  card: { scope: FacetSet['scope']; project?: string | null; applies_to: string[] },
  caller: CallerProject,
): ScopeLayer | null {
  const callerProject = typeof caller.project === 'string' ? normalizeProjectKey(caller.project) : '';
  if (callerProject === '') return null;
  if (card.scope !== 'project') return 'shared';

  const callerKeys = new Set<string>([callerProject]);
  for (const alias of caller.aliases ?? []) {
    const key = normalizeProjectKey(alias);
    if (key !== '') callerKeys.add(key);
  }

  if (typeof card.project === 'string' && normalizeProjectKey(card.project) !== '') {
    return callerKeys.has(normalizeProjectKey(card.project)) ? 'this_project' : 'other_project';
  }
  return card.applies_to.some((value) => callerKeys.has(normalizeProjectKey(value))) ? 'this_project' : 'unknown';
}
