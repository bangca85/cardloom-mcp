import { describe, it, expect, vi } from 'vitest';
import {
  arraysIntersect,
  scopesIntersect,
  versionRangesIntersect,
  facetsIntersect,
  hasVersionInStackTag,
  parseVersionRangeSpec,
  classifyScopeLayer,
  normalizeProjectKey,
  PROJECT_KEY_RE,
  type FacetSet,
} from '../../src/utils/facets-intersect.js';

function facet(overrides: Partial<FacetSet> = {}): FacetSet {
  return {
    scope: 'project',
    stack: ['node'],
    applies_to: ['api'],
    version_range: '>=1.0.0',
    ...overrides,
  };
}

describe('arraysIntersect', () => {
  it('returns true when arrays share a normalized tag', () => {
    expect(arraysIntersect(['react'], ['React', 'vue'])).toBe(true);
  });

  it('normalizes case and whitespace to kebab-case before comparing', () => {
    expect(arraysIntersect(['Node JS'], ['node-js'])).toBe(true);
  });

  it('returns false when neither array is empty but no tags overlap', () => {
    expect(arraysIntersect(['react'], ['vue'])).toBe(false);
  });

  it('returns false when the left array is empty (missing = no match)', () => {
    expect(arraysIntersect([], ['react'])).toBe(false);
  });

  it('returns false when the right array is empty (missing = no match)', () => {
    expect(arraysIntersect(['react'], [])).toBe(false);
  });

  it('returns false when both arrays are empty', () => {
    expect(arraysIntersect([], [])).toBe(false);
  });
});

describe('scopesIntersect', () => {
  it('global scope intersects with any other scope', () => {
    expect(scopesIntersect(facet({ scope: 'global' }), facet({ scope: 'project', applies_to: ['other'] }))).toBe(true);
    expect(scopesIntersect(facet({ scope: 'project' }), facet({ scope: 'global' }))).toBe(true);
  });

  it('two global scopes intersect', () => {
    expect(scopesIntersect(facet({ scope: 'global' }), facet({ scope: 'global' }))).toBe(true);
  });

  it('different non-global scope levels never intersect', () => {
    expect(scopesIntersect(facet({ scope: 'stack' }), facet({ scope: 'project' }))).toBe(false);
  });

  it('same "stack" scope level intersects via the stack field', () => {
    expect(scopesIntersect(facet({ scope: 'stack', stack: ['node'] }), facet({ scope: 'stack', stack: ['node'] }))).toBe(true);
    expect(scopesIntersect(facet({ scope: 'stack', stack: ['node'] }), facet({ scope: 'stack', stack: ['python'] }))).toBe(false);
  });

  it('same "project" scope level intersects via the applies_to field', () => {
    expect(scopesIntersect(facet({ scope: 'project', applies_to: ['app-a'] }), facet({ scope: 'project', applies_to: ['app-a'] }))).toBe(true);
    expect(scopesIntersect(facet({ scope: 'project', applies_to: ['app-a'] }), facet({ scope: 'project', applies_to: ['app-b'] }))).toBe(false);
  });
});

describe('versionRangesIntersect', () => {
  it('intersecting semver ranges return true', () => {
    expect(versionRangesIntersect('>=1.0.0 <3.0.0', '2.x')).toBe(true);
  });

  it('non-intersecting semver ranges return false', () => {
    expect(versionRangesIntersect('^1.0.0', '^2.0.0')).toBe(false);
  });

  it('missing range on either side is treated as "*" (intersects everything)', () => {
    expect(versionRangesIntersect(undefined, '^2.0.0')).toBe(true);
    expect(versionRangesIntersect('^2.0.0', null)).toBe(true);
    expect(versionRangesIntersect(undefined, undefined)).toBe(true);
  });

  it('an unparsable range is treated as "*" and logs a warning to stderr', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(versionRangesIntersect('not-a-range', '^1.0.0')).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[facets-intersect]'));

    errorSpy.mockRestore();
  });

  it('intersects scoped vs scoped and scoped vs bare ranges accurately', () => {
    expect(versionRangesIntersect('pgx@^5.0.0, gorm@^1.25.0', 'pgx@5.5.0')).toBe(true);
    expect(versionRangesIntersect('pgx@^5.0.0, gorm@^1.25.0', 'pgx@^4.0.0')).toBe(false);
    expect(versionRangesIntersect('pgx@^5.0.0', 'gorm@^1.25.0')).toBe(true);
    expect(versionRangesIntersect('pgx@^5.0.0', '5.2.0')).toBe(true);
    expect(versionRangesIntersect('pgx@^5.0.0', '^4.0.0')).toBe(false);
    expect(versionRangesIntersect('pgx@^5.0.0, gorm@^1.25.0', '1.25.4')).toBe(true);
    expect(versionRangesIntersect('pgx@^5.0.0, gorm@^1.25.0', '9.0.0')).toBe(false);
  });
});

describe('parseVersionRangeSpec', () => {
  it('parses wildcard, bare semver, pkg@range, pkg space-range, comma/space lists, and marks junk invalid', () => {
    expect(parseVersionRangeSpec('*')).toEqual({ kind: 'wildcard' });
    expect(parseVersionRangeSpec(null)).toEqual({ kind: 'wildcard' });
    expect(parseVersionRangeSpec(undefined)).toEqual({ kind: 'wildcard' });
    expect(parseVersionRangeSpec('""')).toEqual({ kind: 'wildcard' });
    expect(parseVersionRangeSpec('">=4.0.0 <5.0.0"')).toEqual({ kind: 'bare', range: '>=4.0.0 <5.0.0' });

    const single = parseVersionRangeSpec('golang-jwt@4.5.0');
    expect(single.kind).toBe('scoped');
    if (single.kind === 'scoped') expect(single.ranges.get('golang-jwt')).toBe('4.5.0');

    const multi = parseVersionRangeSpec('flutter_riverpod@3.3.2, drift >=2.34.0 <3.0.0');
    expect(multi.kind).toBe('scoped');
    if (multi.kind === 'scoped') {
      expect(multi.ranges.get('flutter_riverpod')).toBe('3.3.2');
      expect(multi.ranges.get('drift')).toBe('>=2.34.0 <3.0.0');
    }

    const spaceList = parseVersionRangeSpec('flutter_riverpod@3.3.2 drift@2.34.1');
    expect(spaceList.kind).toBe('scoped');
    if (spaceList.kind === 'scoped') {
      expect(spaceList.ranges.get('flutter_riverpod')).toBe('3.3.2');
      expect(spaceList.ranges.get('drift')).toBe('2.34.1');
    }

    const multiSpaceRange = parseVersionRangeSpec('flutter_secure_storage>=10.3.1 <11.0.0');
    expect(multiSpaceRange.kind).toBe('scoped');
    if (multiSpaceRange.kind === 'scoped') {
      expect(multiSpaceRange.ranges.get('flutter_secure_storage')).toBe('>=10.3.1 <11.0.0');
    }

    const spacedTechRange = parseVersionRangeSpec('flutter >=3.44.0 <3.45.0');
    expect(spacedTechRange.kind).toBe('scoped');
    if (spacedTechRange.kind === 'scoped') {
      expect(spacedTechRange.ranges.get('flutter')).toBe('>=3.44.0 <3.45.0');
    }

    const npmScoped = parseVersionRangeSpec('@types/node@^20.0.0 typescript@^5.0.0');
    expect(npmScoped.kind).toBe('scoped');
    if (npmScoped.kind === 'scoped') {
      expect(npmScoped.ranges.get('@types/node')).toBe('^20.0.0');
      expect(npmScoped.ranges.get('typescript')).toBe('^5.0.0');
    }

    expect(parseVersionRangeSpec('n/a').kind).toBe('invalid');
    expect(parseVersionRangeSpec('acme-wire-v1').kind).toBe('invalid');
    expect(parseVersionRangeSpec('project decision 2026-10-08').kind).toBe('invalid');
    expect(parseVersionRangeSpec('pgx@').kind).toBe('invalid');
    expect(parseVersionRangeSpec('pgx@^5.0.0,, gorm@^1.25.0').kind).toBe('invalid');
    expect(parseVersionRangeSpec('a'.repeat(600)).kind).toBe('invalid');
  });
});

describe('hasVersionInStackTag', () => {
  it('allows bare technology names and bare @scope/pkg tags while rejecting @version and non-slash @tags', () => {
    expect(hasVersionInStackTag('go')).toBe(false);
    expect(hasVersionInStackTag('@types/node')).toBe(false);
    expect(hasVersionInStackTag('  @modelcontextprotocol/sdk  ')).toBe(false);
    expect(hasVersionInStackTag('@types/node@22.0.0')).toBe(true);
    expect(hasVersionInStackTag('flutter@3.44.5')).toBe(true);
    expect(hasVersionInStackTag('@flutter')).toBe(true);
  });
});

describe('facetsIntersect', () => {
  it('intersects when stack, scope/applies_to, and version_range all overlap', () => {
    const a = facet({ scope: 'project', stack: ['node'], applies_to: ['app-a'], version_range: '^1.0.0' });
    const b = facet({ scope: 'project', stack: ['node'], applies_to: ['app-a'], version_range: '1.2.0' });
    expect(facetsIntersect(a, b)).toBe(true);
  });

  it('does not intersect when stack tags differ', () => {
    const a = facet({ stack: ['node'] });
    const b = facet({ stack: ['python'] });
    expect(facetsIntersect(a, b)).toBe(false);
  });

  it('does not intersect when applies_to differs under project scope', () => {
    const a = facet({ scope: 'project', applies_to: ['app-a'] });
    const b = facet({ scope: 'project', applies_to: ['app-b'] });
    expect(facetsIntersect(a, b)).toBe(false);
  });

  it('does not intersect when version ranges differ', () => {
    const a = facet({ version_range: '^1.0.0' });
    const b = facet({ version_range: '^2.0.0' });
    expect(facetsIntersect(a, b)).toBe(false);
  });

  it('global scope card intersects any card sharing a stack tag and version range', () => {
    const a = facet({ scope: 'global', applies_to: [] });
    const b = facet({ scope: 'project', applies_to: ['app-a'] });
    expect(facetsIntersect(a, b)).toBe(true);
  });
});

describe('project key and scope layers', () => {
  const caller = { project: 'acme/billing-api', aliases: ['billing-api'] };
  it('legacy card matches through an alias', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['billing-api', 'cmd/api'] }, caller)).toBe('this_project'));
  it('case and spacing are normalised (Review Focus 4)', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['widgetkit'] }, { project: 'WidgetKit' })).toBe('this_project'));
  it('legacy card with only paths is unknown, not other_project', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['lib/core/db', 'test/'] }, caller)).toBe('unknown'));
  it('card with an explicit other project key is other_project', () =>
    expect(classifyScopeLayer({ scope: 'project', project: 'notes-app', applies_to: ['Notes-App'] }, caller)).toBe('other_project'));
  it('explicit project wins over applies_to', () =>
    expect(classifyScopeLayer({ scope: 'project', project: 'notes-app', applies_to: ['billing-api'] }, caller)).toBe('other_project'));
  it('stack and global cards are shared', () => {
    expect(classifyScopeLayer({ scope: 'stack', applies_to: ['Notes-App'] }, caller)).toBe('shared');
    expect(classifyScopeLayer({ scope: 'global', applies_to: [] }, caller)).toBe('shared');
  });
  it('no caller project → null', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['x'] }, {})).toBeNull());
  it('blank caller project → null', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['x'] }, { project: '   ' })).toBeNull());
  it('never prefix-matches sub-paths against a short key', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: ['lib/core/db'] }, { project: 'lib' })).toBe('unknown'));
  it('blank aliases are ignored', () =>
    expect(classifyScopeLayer({ scope: 'project', applies_to: [''] }, { project: 'acme/x', aliases: ['', '  '] })).toBe('unknown'));
  it('explicit card project matches through an alias', () =>
    expect(classifyScopeLayer({ scope: 'project', project: 'Billing-API', applies_to: [] }, caller)).toBe('this_project'));
  it('normalizeProjectKey trims, lowercases and dashes whitespace', () =>
    expect(normalizeProjectKey('  Acme  Billing API ')).toBe('acme-billing-api'));
  it('PROJECT_KEY_RE rejects absolute paths and spaces', () => {
    expect(PROJECT_KEY_RE.test('acme/billing-api')).toBe(true);
    expect(PROJECT_KEY_RE.test('notes-app')).toBe(true);
    expect(PROJECT_KEY_RE.test('/Users/me/app')).toBe(false);
    expect(PROJECT_KEY_RE.test('my app')).toBe(false);
  });
});
