import { describe, expect, it } from 'vitest';
import { mayLead, searchCommands } from './command-search.js';
import type { Command } from './commands.js';

const command = (label: string, more: Partial<Command> = {}): Command => ({ id: label, label, group: 'App', run: () => {}, ...more });

const COMMANDS = [
  command('Rename thread…', { group: 'This thread' }),
  command('Delete thread…', { group: 'This thread', keywords: 'remove', destructive: true }),
  command('Mode: Ask', { group: 'Agent', keywords: 'permission' }),
  command('Mode: Plan', { group: 'Agent', keywords: 'permission' }),
  command('Preview', { group: 'Go to', keywords: 'browser' }),
  command('Improve the prompt', { group: 'Agent' }),
  command('Open branch', { group: 'Go to', keywords: 'pr pull request' }),
  command('Create PR', { group: 'Git' }),
  command('Push', { group: 'Git' }),
  command('Terminal', { group: 'Go to', keywords: 'shell' }),
  command('Settings: Git'),
  command('Settings: Limits'),
  command('Memory', { id: 'memory:api', group: 'Go to', project: 'api' }),
  command('Memory', { id: 'memory:web', group: 'Go to', project: 'web' }),
];
const found = (query: string, recent: string[] = [], commands = COMMANDS) => searchCommands(commands, query, recent).map((c) => c.id);

describe('searchCommands', () => {
  it('finds a command by a few letters', () => {
    expect(found('term')[0]).toBe('Terminal');
    expect(found('set git')[0]).toBe('Settings: Git');
    expect(found('mode pl')).toEqual(['Mode: Plan']);
    expect(found('PLAN mode')).toEqual(['Mode: Plan']);
    expect(found('mem web')).toEqual(['memory:web']);
  });

  it('puts the start of a word first, then the middle, and the label before the keywords', () => {
    // A whole word of the label, its start, a keyword's start, then inside a word.
    expect(found('pr')).toEqual(['Create PR', 'Preview', 'Improve the prompt', 'Open branch']);
    expect(found('pr', [], [command('Improve'), command('Branch', { keywords: 'pr' }), command('Preview')])).toEqual(['Preview', 'Branch', 'Improve']);
  });

  it('forgives a misspelled word, after the ones spelled so', () => {
    expect(found('termnal')).toEqual(['Terminal']);
    expect(found('push', [], [command('Pusj'), command('Unpushed'), command('Push')])).toEqual(['Push', 'Unpushed', 'Pusj']);
    // Not a short one.
    expect(found('trm')).toEqual([]);
  });

  it('needs every word to match', () => {
    expect(found('mode zebra')).toEqual([]);
  });

  it('finds a group by its name', () => {
    expect(found('git')).toEqual(['Settings: Git', 'Create PR', 'Push']);
  });

  it('keeps the order of the list where two match as well, but for a recent one', () => {
    expect(found('settings')).toEqual(['Settings: Git', 'Settings: Limits']);
    expect(found('settings', ['Settings: Limits'])).toEqual(['Settings: Limits', 'Settings: Git']);
    // A better match still wins.
    expect(found('pr', ['Open branch'])[0]).toBe('Create PR');
  });

  it('puts a destructive command first only when its label is typed', () => {
    expect(found('del')).toEqual(['Delete thread…']);
    expect(found('delete thread')[0]).toBe('Delete thread…');
    const both = [command('Delete worktree', { destructive: true, keywords: 'remove' }), command('Unremoved')];
    expect(found('remove', [], both)).toEqual(['Unremoved', 'Delete worktree']);

    const [remove] = both;
    expect(mayLead(remove, 'del work')).toBe(true);
    for (const query of ['', 'remove', 'elete', 'delete remove', 'app']) expect(mayLead(remove, query), query).toBe(false);
    expect(mayLead(COMMANDS[0], '')).toBe(true);

    const done = command('Done', { careful: true });
    expect(mayLead(done, '')).toBe(false);
    expect(mayLead(done, 'do')).toBe(true);
    expect(mayLead(done, 'finish')).toBe(false);
  });

  it('puts a careful command after those that match as well, though it was run lately', () => {
    const risky = [
      command('Mode: Bypass', { careful: true }), command('Mode: Ask', { current: true }),
      command('Stop the agent', { careful: true }), command('Agent monitor'),
      command('Done', { careful: true, keywords: 'next thread' }), command('Rethreaded', { keywords: 'next' }),
    ];
    expect(found('mode', ['Mode: Bypass'], risky)).toEqual(['Mode: Ask', 'Mode: Bypass']);
    expect(found('agent', ['Stop the agent'], risky)).toEqual(['Agent monitor', 'Stop the agent']);
    expect(found('next thread', ['Done'], risky)).toEqual(['Rethreaded', 'Done']);
    // Named better than the others, it is still first.
    expect(found('bypass', [], risky)).toEqual(['Mode: Bypass']);
    expect(found('stop', [], [command('Unstoppable'), ...risky])[0]).toBe('Stop the agent');
  });
});
