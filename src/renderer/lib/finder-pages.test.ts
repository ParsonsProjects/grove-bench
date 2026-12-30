import { describe, it, expect } from 'vitest';
import { matchPages, type FinderPage } from './finder-pages.js';

const page = (label: string, project?: string): FinderPage => ({ id: `${label}:${project}`, label, project, open: () => {} });
const pages = [
  page('Follow-ups', 'api-service'), page('Memory', 'api-service'), page('Memory', 'web'),
  page('Board'), page('Settings: Git'), page('Settings: General'),
];
const found = (query: string) => matchPages(pages, query).map((p) => [p.label, p.project].filter(Boolean).join(' '));

describe('matchPages', () => {
  it('finds a page by its name, and by its project too', () => {
    expect(found('memory')).toEqual(['Memory api-service', 'Memory web']);
    expect(found('mem api')).toEqual(['Memory api-service']);
    expect(found('api memory')).toEqual(['Memory api-service']);
    expect(found('settings git')).toEqual(['Settings: Git']);
    expect(found('Follow-ups')).toEqual(['Follow-ups api-service']);
  });

  it('stays out of the way of a query about a thread', () => {
    for (const query of ['', '  ', 'api', 'memory leak', 'me', 'dashboard', 'se gi']) expect(found(query)).toEqual([]);
  });
});
