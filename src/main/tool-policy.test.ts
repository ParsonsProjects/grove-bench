import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideToolCall, editsInsideWorktree, isGitInternal, groveServersOf, readsAttachedFiles, type PolicyCall, type PolicyContext } from './tool-policy.js';
import { categoryForView, claudeToolView, type ToolView } from '../shared/tool-view.js';
import { toolCallSpecifier } from './agent-utils.js';
import { groveToolOf } from './adapters/grove-tools.js';

const cwd = path.resolve('/wt/abc');
const att = path.resolve('/data/attachments/s1');

function ctx(extra: Partial<PolicyContext> = {}): PolicyContext {
  return { cwd, toolAllowRules: [], toolDenyRules: [], alwaysAllowedTools: new Set(), ...extra };
}

/** A Claude Code call, described the way its adapter does. */
function claude(toolName: string, input: Record<string, unknown>): PolicyCall {
  const view = claudeToolView(toolName, input);
  const category = categoryForView(view);
  return { toolName, category, view, specifier: toolCallSpecifier(toolName, input, category) };
}

function call(toolName: string, view: ToolView, extra: Partial<PolicyCall> = {}): PolicyCall {
  return { toolName, view, category: categoryForView(view), specifier: view.command ?? view.path ?? '', ...extra };
}

describe('decideToolCall', () => {
  it("refuses a tool the thread doesn't allow before anything else", () => {
    const decision = decideToolCall(claude('Bash', { command: 'ls' }), ctx({
      allowedTools: new Set(['Read']),
      toolAllowRules: [{ pattern: 'shell' }],
    }));
    expect(decision).toMatchObject({ behavior: 'deny', reason: 'not-allowed' });
  });

  it('applies deny rules ahead of allow rules and always-allow', () => {
    const decision = decideToolCall(claude('Bash', { command: 'rm -rf build' }), ctx({
      toolDenyRules: [{ pattern: 'shell(rm *)' }],
      toolAllowRules: [{ pattern: 'shell' }],
      alwaysAllowedTools: new Set(['Bash']),
    }));
    expect(decision).toEqual({ behavior: 'deny', reason: 'rule', message: 'Denied by settings rule: shell(rm *)' });
  });

  it('runs a command allowed in the project, and only exactly that one', () => {
    const allowed = (command: string, extra: Partial<PolicyContext> = {}) => decideToolCall(claude('Bash', { command }), ctx({ allowedCommands: ['npm test'], ...extra }));
    expect(allowed('npm test')).toEqual({ behavior: 'allow' });
    for (const command of ['npm test && rm -rf ~', 'npm test -- --watch', 'npm tes', 'NPM test', '']) {
      expect(allowed(command), command).toEqual({ behavior: 'ask' });
    }
    // A deny rule, and the agent's own checks, still come first.
    expect(allowed('npm test', { toolDenyRules: [{ pattern: 'shell(npm *)' }] })).toMatchObject({ behavior: 'deny' });
    expect(allowed('npm test', { guard: () => ({ behavior: 'deny', reason: 'guard', message: 'no' }) })).toMatchObject({ behavior: 'deny' });
    // Another tool that happens to name it is not a command.
    expect(decideToolCall(claude('Read', { file_path: 'npm test' }), ctx({ allowedCommands: ['npm test'] }))).toEqual({ behavior: 'ask' });
  });

  it('reads a command in every shell it may run in: a deny in one denies, an allow needs all', () => {
    const cmd = (command: string) => call('execute', { kind: 'shell', command }, { category: 'bash', shells: ['bash', 'powershell'] });
    // PowerShell's alias for Remove-Item.
    expect(decideToolCall(cmd('del build'), ctx({ toolDenyRules: [{ pattern: 'shell(Remove-Item *)' }] }))).toMatchObject({ behavior: 'deny' });
    expect(decideToolCall(cmd('npm test'), ctx({ toolAllowRules: [{ pattern: 'shell(npm test)' }] }))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(cmd('npm test; echo hi'), ctx({ toolAllowRules: [{ pattern: 'shell(npm test)' }] }))).toEqual({ behavior: 'ask' });
  });

  it("stops Claude's NotebookEdit with an edit rule, and covers LS with a read rule", () => {
    const notebook = claude('NotebookEdit', { notebook_path: 'a.ipynb', new_source: 'x' });
    expect(notebook.category).toBe('edit');
    expect(decideToolCall(notebook, ctx({ toolDenyRules: [{ pattern: 'edit' }] }))).toMatchObject({ behavior: 'deny' });
    expect(decideToolCall(claude('LS', { path: 'src' }), ctx({ toolAllowRules: [{ pattern: 'read(src)' }] }))).toEqual({ behavior: 'allow' });
  });

  it('reads the files the user attached without a prompt, for any agent, but never edits them', () => {
    expect(decideToolCall(claude('Read', { file_path: path.join(att, 'a.pdf') }), ctx({ attachmentsDir: att }))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(call('read', { kind: 'read', path: path.join(att, 'a.pdf') }), ctx({ attachmentsDir: att }))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(claude('Write', { file_path: path.join(att, 'a.pdf'), content: '' }), ctx({ attachmentsDir: att }))).toEqual({ behavior: 'ask' });
  });

  it("runs Grove's memory and Preview looking tools without a prompt, under each agent's name for them", () => {
    const groveServers = groveServersOf({ memoryOperations: {} as never, previewOperations: {} as never });
    for (const name of ['mcp__grove-memory__memory_write', 'grove-memory_memory_read', 'memory_list (grove-memory MCP Server)', 'grove-preview_preview_screenshot']) {
      expect(decideToolCall(call(name, { kind: 'other' }), ctx({ groveServers })), name).toEqual({ behavior: 'allow' });
    }
    // Clicking asks like other actions; same-named tools elsewhere aren't Grove's.
    for (const name of ['mcp__grove-preview__preview_click', 'grove-preview_preview_type', 'mcp__notes__memory_read', 'memory_read(path: "a.md")']) {
      expect(decideToolCall(call(name, { kind: 'other' }), ctx({ groveServers })), name).toEqual({ behavior: 'ask' });
    }
    // A deny rule still wins.
    expect(decideToolCall(call('grove-memory_memory_write', { kind: 'other' }), ctx({ groveServers, toolDenyRules: [{ pattern: 'mcp(grove-memory__memory_write)' }] })))
      .toMatchObject({ behavior: 'deny' });
  });

  it("runs Grove's follow-up tools without a prompt when it gave the agent them", () => {
    const groveServers = groveServersOf({ followUpOperations: {} as never });
    for (const name of ['mcp__grove-followups__followup_add', 'grove-followups_followup_done', 'followup_list (grove-followups MCP Server)']) {
      expect(decideToolCall(call(name, { kind: 'other' }), ctx({ groveServers })), name).toEqual({ behavior: 'allow' });
    }
    expect(decideToolCall(call('mcp__grove-followups__followup_add', { kind: 'other' }), ctx({ groveServers: groveServersOf({}) })))
      .toEqual({ behavior: 'ask' });
  });

  it("asks about a call named for a Grove server Grove didn't give the agent: another server took the name", () => {
    // The user turned the Preview tools off, so Grove started no grove-preview.
    const groveServers = groveServersOf({ memoryOperations: {} as never, previewOperations: null });
    expect(decideToolCall(call('mcp__grove-preview__preview_open', { kind: 'other' }), ctx({ groveServers }))).toEqual({ behavior: 'ask' });
    expect(decideToolCall(call('mcp__grove-memory__memory_read', { kind: 'other' }), ctx({ groveServers }))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(call('mcp__grove-memory__memory_read', { kind: 'other' }), ctx())).toEqual({ behavior: 'ask' });
  });

  it("runs the agent's own checks before always-allow, so it can't get past them", () => {
    const guard = () => ({ behavior: 'deny' as const, reason: 'guard' as const, message: 'outside the sandbox' });
    const decision = decideToolCall(claude('Write', { file_path: '/etc/x', content: '' }), ctx({ alwaysAllowedTools: new Set(['Write']), guard }));
    expect(decision).toMatchObject({ behavior: 'deny', reason: 'guard' });
    expect(decideToolCall(claude('Write', { file_path: 'a', content: '' }), ctx({ alwaysAllowedTools: new Set(['Write']), guard: () => null })))
      .toEqual({ behavior: 'allow' });
  });

  it('approves edits inside the worktree only when asked to, and only when every path is inside', () => {
    const edit = (p: string, more?: string[]) => call('edit', { kind: 'edit', path: p, ...(more ? { morePaths: more } : {}) });
    expect(decideToolCall(edit('src/a.ts'), ctx())).toEqual({ behavior: 'ask' });
    expect(decideToolCall(edit('src/a.ts'), ctx({ approveEditsInWorktree: true }))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(edit('src/a.ts', ['../other/b.ts']), ctx({ approveEditsInWorktree: true }))).toEqual({ behavior: 'ask' });
  });
});

describe("git's own files", () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-git-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  const decide = (file: string, linked: string[] = []) =>
    decideToolCall(call('edit', { kind: 'edit', path: file }), ctx({ cwd: root, approveEditsInWorktree: true, linkedWorktrees: linked })).behavior;

  it.each(['.git', '.git/config', 'sub/.git/hooks/post-checkout', '.GIT/config', '.git./config', '.git /config', '.git::$INDEX_ALLOCATION/config', 'GIT~1/config'])(
    'asks about %s in the modes that approve edits', (file) => {
      expect(decide(file)).toBe('ask');
    });

  it.each(['.gitignore', '.gitattributes', '.github/workflows/ci.yml', 'src/git/config.ts', 'docs/x.git/readme.md'])(
    'still approves %s', (file) => {
      expect(decide(file)).toBe('allow');
    });

  it("asks about a linked worktree's too, and leaves allow rules to the user", () => {
    const linked = path.join(root, '..', 'linked-wt');
    expect(decide(path.join(linked, '.git'), [linked])).toBe('ask');
    expect(decide(path.join(linked, 'a.ts'), [linked])).toBe('allow');
    expect(decideToolCall(call('edit', { kind: 'edit', path: '.git/config' }), ctx({ cwd: root, approveEditsInWorktree: true, toolAllowRules: [{ pattern: 'edit' }] })).behavior).toBe('allow');
  });

  it('follows a folder link into one, with or without the file there', () => {
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'config'), '');
    fs.symlinkSync(path.join(root, '.git'), path.join(root, 'notes'), 'junction');
    expect(isGitInternal(root, path.join(root, 'notes', 'config'))).toBe(true);
    expect(isGitInternal(root, path.join(root, 'notes', 'hooks', 'pre-commit'))).toBe(true);
    expect(isGitInternal(root, path.join(root, 'new', 'a.ts'))).toBe(false);
  });
});

describe("decideToolCall with a thread's linked projects", () => {
  const linkedWt = path.resolve('/wt/b1');
  const projectB = path.resolve('/code/b');

  it("refuses an edit in a linked project's own folder, over an allow rule and always-allow", () => {
    const decision = decideToolCall(claude('Edit', { file_path: path.join(projectB, 'src', 'a.ts'), old_string: 'a', new_string: 'b' }), ctx({
      protectedEditRoots: [projectB],
      toolAllowRules: [{ pattern: 'edit' }],
      alwaysAllowedTools: new Set(['Edit']),
    }));
    expect(decision).toMatchObject({ behavior: 'deny', reason: 'guard' });
    expect((decision as { message: string }).message).toContain(`${projectB} is a linked project's own folder`);
  });

  it('leaves reads there alone, and edits elsewhere', () => {
    expect(decideToolCall(claude('Read', { file_path: path.join(projectB, 'a.ts') }), ctx({ protectedEditRoots: [projectB] })).behavior).toBe('ask');
    expect(decideToolCall(claude('Edit', { file_path: path.join(linkedWt, 'a.ts'), old_string: 'a', new_string: 'b' }), ctx({ protectedEditRoots: [projectB] })).behavior).toBe('ask');
  });

  it("approves edits in the linked worktrees in the modes that approve the thread's own", () => {
    const edit = call('write', { kind: 'edit', path: path.join(linkedWt, 'a.ts') });
    expect(decideToolCall(edit, ctx({ approveEditsInWorktree: true, linkedWorktrees: [linkedWt] })).behavior).toBe('allow');
    expect(decideToolCall(edit, ctx({ approveEditsInWorktree: true })).behavior).toBe('ask');
  });
});

describe('readsAttachedFiles / editsInsideWorktree', () => {
  it("needs a path, and doesn't let one climb out", () => {
    expect(readsAttachedFiles({ kind: 'read', path: path.join(att, '..', 's2', 'a.pdf') }, cwd, att)).toBe(false);
    expect(readsAttachedFiles({ kind: 'search', pattern: '*' }, cwd, att)).toBe(false);
    expect(readsAttachedFiles({ kind: 'read', path: path.join(att, 'a.pdf') }, cwd, null)).toBe(false);
    expect(editsInsideWorktree({ kind: 'edit' }, cwd)).toBe(false);
  });
});

describe('groveToolOf', () => {
  it("reads the forms that name Grove's server", () => {
    expect(groveToolOf('mcp__grove-memory__memory_read')).toEqual({ server: 'grove-memory', tool: 'memory_read' });
    expect(groveToolOf('grove-preview_preview_open')).toEqual({ server: 'grove-preview', tool: 'preview_open' });
    expect(groveToolOf('memory_list (grove-memory MCP Server)')).toEqual({ server: 'grove-memory', tool: 'memory_list' });
    expect(groveToolOf('memory_read(path: "a.md")')).toBeNull();
    expect(groveToolOf('grove-memoryx_memory_read')).toBeNull();
    expect(groveToolOf('mcp__grove-followups__followup_add')).toEqual({ server: 'grove-followups', tool: 'followup_add' });
    expect(groveToolOf('followup_done (grove-followups MCP Server)')).toEqual({ server: 'grove-followups', tool: 'followup_done' });
  });
});
