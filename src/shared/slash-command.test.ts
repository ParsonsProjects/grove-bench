import { describe, it, expect } from 'vitest';
import { isSlashCommand } from './slash-command.js';

describe('isSlashCommand', () => {
  it("takes only the agent's own commands for one, or what looks like one until it has listed them", () => {
    expect(isSlashCommand('/review the change', ['review'])).toBe(true);
    expect(isSlashCommand('/review the change', ['compact'])).toBe(false);
    expect(isSlashCommand('/clear', ['compact'])).toBe(true);
    expect(isSlashCommand('/review the change')).toBe(true);
    expect(isSlashCommand('/src/app.ts fails')).toBe(false);
  });

  it('has to lead the message', () => {
    expect(isSlashCommand('/clear')).toBe(true);
    expect(isSlashCommand('  /compact now')).toBe(true);
    expect(isSlashCommand('a/b test')).toBe(false);
    expect(isSlashCommand('/ not a command')).toBe(false);
  });
});
