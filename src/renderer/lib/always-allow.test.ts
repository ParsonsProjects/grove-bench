import { describe, it, expect } from 'vitest';
import { allowInProjectLabel, alwaysAllowLabel } from './always-allow.js';

describe('alwaysAllowLabel', () => {
  it('says a shell approval covers every command', () => {
    const { label, title } = alwaysAllowLabel('Bash', 'bash');
    expect(label).toBe('Allow all commands');
    expect(title).toContain('every shell command');
  });

  it('goes by category for other agents\' shell tools', () => {
    expect(alwaysAllowLabel('shell_exec', 'bash').label).toBe('Allow all commands');
  });

  it('says a web fetch approval covers any address', () => {
    const { label, title } = alwaysAllowLabel('WebFetch', 'web_fetch');
    expect(label).toBe('Allow all web fetches');
    expect(title).toContain('any web address');
  });

  it('says that allowing edits switches the conversation to Edit mode', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      const { label, title } = alwaysAllowLabel(tool, 'edit');
      expect(label).toBe('Allow all edits (Edit mode)');
      expect(title).toContain('new files included');
      expect(title).not.toContain('restart');
    }
  });

  it('names an MCP tool by its own name', () => {
    expect(alwaysAllowLabel('mcp__grove-preview__preview_click').label).toBe('Always allow preview click');
  });

  it("names Monitor, whose approval doesn't cover other commands", () => {
    expect(alwaysAllowLabel('Monitor', 'bash').label).toBe('Always allow Monitor');
  });

  it('falls back to the raw tool name', () => {
    expect(alwaysAllowLabel('Task').label).toBe('Always allow Task');
    expect(alwaysAllowLabel('mcp__broken').label).toBe('Always allow mcp__broken');
  });

  it('says how long the choice lasts', () => {
    expect(alwaysAllowLabel('Bash', 'bash').title).toContain('until you stop the thread or restart Grove Bench');
  });
});

describe('allowInProjectLabel', () => {
  it('names a short command, and the project in the tooltip', () => {
    const { label, title } = allowInProjectLabel('npm test', 'grove-bench')!;
    expect(label).toBe('Allow "npm test" in this project');
    expect(title).toContain('every thread of grove-bench');
  });

  it("doesn't put a long command on the button, and offers nothing for a script", () => {
    expect(allowInProjectLabel(`npm test -- ${'x'.repeat(40)}`, 'p')!.label).toBe('Allow this command in this project');
    expect(allowInProjectLabel('npm test\nnpm run lint', 'p')).toBeNull();
    expect(allowInProjectLabel(' ', 'p')).toBeNull();
  });
});
