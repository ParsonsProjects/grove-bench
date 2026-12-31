import { describe, it, expect } from 'vitest';
import { isSlashCommand } from './slash-command.js';

describe('isSlashCommand', () => {
  it('takes any command the agent lists, whatever its name', () => {
    for (const name of ['review', '3d-review', 'überprüfen', 'plugin:name', 'mcp__docs__v1.2', 'team/deploy', '404']) {
      expect(isSlashCommand(`/${name} the change`, ['compact', name])).toBe(true);
    }
  });

  it('takes one it hasn\'t listed yet, as a skill added since', () => {
    for (const name of ['new-skill', '3d-review', 'überprüfen', 'समीक्षा', 'plugin:name', 'clear']) {
      expect(isSlashCommand(`/${name} @src/a.ts`, ['compact'])).toBe(true);
      expect(isSlashCommand(`/${name}`)).toBe(true);
    }
  });

  it('leaves a path, a file, a number or a comment as text', () => {
    for (const text of ['/src/app.ts fails', '/api/users returns 500', '/index.html is blank', '/404 is blank', '/* why */', '// why', '/api, /users']) {
      expect(isSlashCommand(text, ['compact'])).toBe(false);
      expect(isSlashCommand(text)).toBe(false);
    }
  });

  it('has to lead the message', () => {
    expect(isSlashCommand('/clear')).toBe(true);
    expect(isSlashCommand('  /compact now')).toBe(true);
    expect(isSlashCommand('a/b test')).toBe(false);
    expect(isSlashCommand('/ not a command')).toBe(false);
  });
});
