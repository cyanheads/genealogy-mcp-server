/** @fileoverview docs/sources.md lists every registered source as the registry describes it. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderSources } from '../../scripts/build-sources.js';

describe('docs/sources.md', () => {
  const page = readFileSync(new URL('../../docs/sources.md', import.meta.url), 'utf8');

  it('matches the source registry (run `bun run sources:build` after changing a source)', () => {
    expect(page).toBe(renderSources());
  });

  it('writes a source that is still growing without an end year', () => {
    expect(page).toContain('| `vic_probate` | probate | 1841 on | Live |');
    expect(page).toContain('| `se_marriages` | marriage | 1636–1926 | Live |');
    expect(page).toContain('| `sd_births` | birth | to 1919 | Mirror |');
  });

  it('renders the same page in a later year', async () => {
    vi.useFakeTimers({ now: new Date('2031-06-01T00:00:00Z') });
    vi.resetModules();
    try {
      const later = await import('../../scripts/build-sources.js');
      expect(later.renderSources()).toBe(page);
    } finally {
      vi.useRealTimers();
      vi.resetModules();
    }
  });
});
