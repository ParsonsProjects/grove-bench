import { describe, it, expect } from 'vitest';
import { searchSettings, SETTINGS_INDEX, SETTINGS_SECTIONS } from './settings-search.js';

const ALL = SETTINGS_SECTIONS.map((s) => s.id);
const ids = (query: string, sections = ALL) => searchSettings(query, sections).map((e) => e.id);

describe('searchSettings', () => {
  it('finds a setting by its label', () => {
    expect(ids('idle')).toEqual(['idle-sleep']);
    expect(ids('crash')).toEqual(['crash-reports']);
  });

  it('finds the grove map by its name and by what it shows', () => {
    expect(ids('grove map')).toContain('grove-map');
    expect(ids('desks')).toContain('grove-map');
  });

  it('finds a setting by another word for it', () => {
    // The agent's own, ahead of the one for background work.
    expect(ids('api key')[0]).toBe('credentials');
    expect(ids('caveman')).toContain('response-style');
  });

  it('finds a setting by its words in any order, and by words from its label and its section', () => {
    expect(ids('rules allow')).toEqual(['allow-rules']);
    expect(ids('reports crash')).toEqual(['crash-reports']);
    expect(ids('desktop notifications')).toContain('notify-turn-complete');
    expect(ids("today’s spend")).toContain('daily-spend-limit');
  });

  it('finds the setting people mean by the usual words for it', () => {
    expect(ids('dark mode')).toContain('theme');
    expect(ids('default effort')).toContain('default-controls');
    expect(ids('export CSV')).toEqual(['usage-report']);
    expect(ids('add server')).toContain('mcp-add');
  });

  it('finds a setting by a plural, or with letters swapped or missing', () => {
    expect(ids('api keys')).toContain('credentials');
    expect(ids('defualt agent')).toContain('default-agent');
    expect(ids('grove maps')).toContain('grove-map');
    expect(ids('notfication')).toContain('notify-turn-complete');
  });

  it('leaves out a setting that only has some of the words', () => {
    expect(ids('crash branch')).toEqual([]);
    expect(ids('idle threads')).toEqual(['idle-sleep']);
  });

  it('finds every setting in a section by the section name', () => {
    expect(ids('notif').sort()).toEqual(
      SETTINGS_INDEX.filter((e) => e.section === 'notifications').map((e) => e.id).sort(),
    );
  });

  it('finds a section\'s settings by its grove name', () => {
    expect(ids('tool shed').sort()).toEqual(['mcp-add', 'mcp-servers']);
  });

  it('leaves out sections that are not shown', () => {
    expect(ids('mcp', ['general', 'agents'])).toEqual([]);
  });

  it('returns nothing for an empty query', () => {
    expect(ids('   ')).toEqual([]);
    expect(ids('...')).toEqual([]);
  });

  it('has a unique id for every setting', () => {
    expect(new Set(SETTINGS_INDEX.map((e) => e.id)).size).toBe(SETTINGS_INDEX.length);
  });
});
