import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideToolCall, editsInsideWorktree, filesToEdit, isGitInternal, groveServersOf, readsAttachedFiles, type PolicyCall, type PolicyContext } from './tool-policy.js';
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

  it('asks about a command or fetch the agent doesn\'t name while a deny rule names some', () => {
    const fetch = call('fetch', { kind: 'other' }, { category: 'web_fetch' });
    const command = call('execute', { kind: 'other' }, { category: 'bash' });
    const allowed = { alwaysAllowedTools: new Set(['fetch', 'execute']), toolAllowRules: [{ pattern: 'web' }, { pattern: 'shell' }] };
    const denying = (pattern: string) => ctx({ ...allowed, toolDenyRules: [{ pattern }] });
    expect(decideToolCall(fetch, denying('web(*pastebin*)'))).toEqual({ behavior: 'ask' });
    expect(decideToolCall(command, denying('shell(git push*)'))).toEqual({ behavior: 'ask' });
    // A rule for something else, or none, leaves it as it was.
    expect(decideToolCall(fetch, denying('shell(git push*)'))).toEqual({ behavior: 'allow' });
    expect(decideToolCall(command, ctx(allowed))).toEqual({ behavior: 'allow' });
    // One that says what it is can be checked.
    expect(decideToolCall({ ...fetch, specifier: 'https://example.com' }, denying('web(*pastebin*)'))).toEqual({ behavior: 'allow' });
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

  it("asks each time about a command a deny rule might be hidden in, whatever is always allowed", () => {
    const decide = (command: string, deny: string[]) => decideToolCall(claude('Bash', { command }), ctx({
      toolDenyRules: deny.map((pattern) => ({ pattern })), alwaysAllowedTools: new Set(['Bash']), guard: () => ({ behavior: 'allow' }),
    })).behavior;
    expect(decide('echo "$(git push)"', ['shell(git push*)'])).toBe('ask');
    expect(decide('echo "$(git push)"', ['edit(*.lock)'])).toBe('allow');
    expect(decide('echo hi | cat', ['shell(git push*)'])).toBe('allow');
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

describe('rules that name files', () => {
  const file = (...parts: string[]) => path.join(cwd, ...parts);
  const read = (p: string, extra: Partial<PolicyContext>) => decideToolCall(claude('Read', { file_path: p }), ctx(extra)).behavior;

  it("match a file written in full by its path in the worktree, or in full with '/'", () => {
    expect(read(file('src', 'a.ts'), { toolDenyRules: [{ pattern: 'read(src/**)' }] })).toBe('deny');
    expect(read(file('app', '.env'), { toolDenyRules: [{ pattern: 'read(**/.env*)' }] })).toBe('deny');
    expect(read(file('src', 'a.ts'), { toolAllowRules: [{ pattern: 'read(src/**)' }] })).toBe('allow');
    expect(read(file('docs', 'a.md'), { toolDenyRules: [{ pattern: 'read(src/**)' }], toolAllowRules: [{ pattern: 'read(src/**)' }] })).toBe('ask');
    // Climbing out of the folder the rule names isn't in it.
    expect(read('src/../../other/a.ts', { toolAllowRules: [{ pattern: 'read(src/**)' }] })).toBe('ask');
  });

  it('hold every file of a call that names several', () => {
    const edit = call('edit', { kind: 'edit', path: 'docs/a.md', morePaths: ['src/a.ts'] });
    expect(decideToolCall(edit, ctx({ toolDenyRules: [{ pattern: 'edit(src/**)' }] })).behavior).toBe('deny');
    expect(decideToolCall(edit, ctx({ toolAllowRules: [{ pattern: 'edit(docs/**)' }] })).behavior).toBe('ask');
    expect(decideToolCall(edit, ctx({ toolAllowRules: [{ pattern: 'edit(docs/**)' }, { pattern: 'edit(src/**)' }] })).behavior).toBe('allow');
  });

  it('deny through a link in the worktree, and hold a linked project reached by one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-rules-'));
    try {
      for (const dir of ['wt/secrets', 'proj']) fs.mkdirSync(path.join(root, dir), { recursive: true });
      const wt = path.join(root, 'wt');
      fs.symlinkSync(path.join(wt, 'secrets'), path.join(wt, 'notes'), 'junction');
      fs.symlinkSync(path.join(root, 'proj'), path.join(wt, 'other'), 'junction');
      const inWt = (extra: Partial<PolicyContext>) => ctx({ cwd: wt, ...extra });
      const readNotes = claude('Read', { file_path: path.join(wt, 'notes', 'key.txt') });
      expect(decideToolCall(readNotes, inWt({ toolDenyRules: [{ pattern: 'read(secrets/**)' }] })).behavior).toBe('deny');
      expect(decideToolCall(readNotes, inWt({ toolAllowRules: [{ pattern: 'read(secrets/**)' }] })).behavior).toBe('ask');
      const write = claude('Write', { file_path: path.join(wt, 'other', 'a.ts'), content: '' });
      expect(decideToolCall(write, inWt({ protectedEditRoots: [path.join(root, 'proj')], toolAllowRules: [{ pattern: 'edit' }] })).behavior).toBe('deny');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('allow through a link only when a rule names where it leads too', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-rules-'));
    try {
      for (const dir of ['real/src', 'out', 'store']) fs.mkdirSync(path.join(root, dir), { recursive: true });
      // The worktree, and the user's notes, are themselves reached by a link.
      const [wt, notes] = [path.join(root, 'wt'), path.join(root, 'notes')];
      fs.symlinkSync(path.join(root, 'real'), wt, 'junction');
      fs.symlinkSync(path.join(root, 'store'), notes, 'junction');
      fs.symlinkSync(path.join(root, 'out'), path.join(wt, 'src', 'link'), 'junction');
      fs.symlinkSync(path.join(root, 'out'), path.join(root, 'store', 'link'), 'junction');
      const edit = (file: string, ...rules: string[]) =>
        decideToolCall(claude('Write', { file_path: file, content: '' }), ctx({ cwd: wt, toolAllowRules: rules.map((pattern) => ({ pattern })) })).behavior;
      const slashed = (...parts: string[]) => path.join(root, ...parts).split(path.sep).join('/');
      expect(edit(path.join(wt, 'src', 'new', 'a.ts'), 'edit(src/**)')).toBe('allow');
      expect(edit(path.join(wt, 'src', 'link', 'a.ts'), 'edit(src/**)')).toBe('ask');
      expect(edit(path.join(wt, 'src', 'link', 'a.ts'), 'edit(src/**)', `edit(${slashed('out')}/**)`)).toBe('allow');
      expect(edit(path.join(wt, 'src', 'link', 'a.ts'), 'edit')).toBe('allow');
      const read = claude('Read', { file_path: path.join(wt, 'src', 'link', 'a.ts') });
      expect(decideToolCall(read, ctx({ cwd: wt, toolAllowRules: [{ pattern: 'read(src/**)' }] })).behavior).toBe('allow');
      // A full path outside the worktree, named on purpose.
      expect(edit(path.join(notes, 'a.md'), `edit(${slashed('notes')}/*.md)`)).toBe('allow');
      expect(edit(path.join(notes, 'link', 'a.md'), `edit(${slashed('notes')}/**)`)).toBe('ask');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("deny in a subagent's own worktree as in the thread's", () => {
    const file = path.resolve('/main/.claude/worktrees/agent-1/src/a.ts');
    const rules = [{ pattern: 'edit(src/**)' }];
    const edit = claude('Write', { file_path: file, content: '' });
    expect(decideToolCall(edit, ctx({ toolDenyRules: rules })).behavior).toBe('deny');
    expect(decideToolCall(edit, ctx({ toolAllowRules: rules })).behavior).toBe('ask');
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

describe('edits Edit and Read-safe ask about', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-edits-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  const decide = (file: string, linked: string[] = []) =>
    decideToolCall(call('edit', { kind: 'edit', path: file }), ctx({ cwd: path.join(root, 'wt'), approveEditsInWorktree: true, linkedWorktrees: linked })).behavior;

  it('are ones a link takes out of the worktree, with or without the file there', () => {
    const wt = path.join(root, 'wt');
    for (const dir of ['wt/src', 'elsewhere']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, 'elsewhere', 'a.txt'), '');
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(wt, 'notes'), 'junction');
    fs.symlinkSync(path.join(wt, 'src'), path.join(wt, 'code'), 'junction');
    expect(decide('notes/a.txt')).toBe('ask');
    expect(decide('notes/new/b.txt')).toBe('ask');
    expect(decide('code/a.ts')).toBe('allow');
    // The worktree itself may be reached by one.
    fs.symlinkSync(wt, path.join(root, 'linked'), 'junction');
    expect(decide(path.join(root, 'linked', 'a.ts'), [path.join(root, 'linked')])).toBe('allow');
  });

  it.each([
    '.claude/settings.json', '.mcp.json', '.gemini/settings.json', 'opencode.json', 'packages/a/opencode.jsonc', '.opencode/plugins/a.ts',
    '.github/copilot/settings.json', '.github/hooks/a.json', '.github/mcp.json', '.vscode/mcp.json', '.GEMINI/settings.json', '.mcp.json.',
    '.kiro/hooks/a.json', '.kiro/settings/mcp.json', '.agents/hooks.json', 'packages/a/.agents/mcp_config.json', '.agents/plugins/a/hooks.json', '.agents/skills-x/a', '.agents',
  ])("are the agents' own settings: %s", (file) => {
    expect(decide(file)).toBe('ask');
  });

  it.each(['.github/workflows/ci.yml', '.github/copilot-instructions.md', 'docs/opencode.json.md', 'src/claude/a.ts', 'CLAUDE.md', 'mcp.json', '.agents/skills/a/SKILL.md', 'src/kiro/a.ts', 'src/agents/hooks.json'])('are not %s', (file) => {
    expect(decide(file)).toBe('allow');
  });

  it("are judged from the root of an agent's own worktree, in .claude", () => {
    for (const file of ['.claude/worktrees/a1/src/a.ts', '.claude/worktrees/a1/README.md']) expect(decide(file), file).toBe('allow');
    for (const file of [
      '.claude/worktrees/a1/.claude/settings.json', '.claude/worktrees/a1/opencode.json', '.claude/worktrees/a1/.git', '.claude/worktrees/a1/.git/hooks/x',
      '.claude/worktrees/a1', '.claude/worktrees/../settings.json', '.claude/skills/.claude/worktrees/a1/run.sh',
    ]) expect(decide(file), file).toBe('ask');
  });

  it('are the same in folders only the agent knows of, once it has checked them', () => {
    const inside = (file: string, checked = true) => editsInsideWorktree({ kind: 'edit', path: file }, path.join(root, 'wt'), [], checked);
    expect(inside(path.join(root, 'notes', 'n.txt'))).toBe(true);
    expect(inside(path.join(root, 'notes', 'n.txt'), false)).toBe(false);
    expect(inside(path.join(root, 'main', '.claude', 'worktrees', 'a1', 'a.ts'))).toBe(true);
    for (const file of ['notes/.git/config', 'notes/.gemini/settings.json', 'main/.claude/worktrees/a1/.vscode/tasks.json']) {
      expect(inside(path.join(root, file)), file).toBe(false);
    }
  });

  it('are ones through a link into the settings', () => {
    fs.mkdirSync(path.join(root, 'wt', '.gemini'), { recursive: true });
    fs.symlinkSync(path.join(root, 'wt', '.gemini'), path.join(root, 'wt', 'g'), 'junction');
    expect(decide('g/settings.json')).toBe('ask');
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

describe("the user's rules in a thread's linked projects", () => {
  const linkedWt = path.resolve('/wt/b1');
  const decide = (tool: 'Read' | 'Write', file: string, extra: Partial<PolicyContext>) =>
    decideToolCall(claude(tool, { file_path: file, content: '' }), ctx({ linkedWorktrees: [linkedWt], ...extra })).behavior;

  it("deny in each linked worktree as in the thread's own, its subagents' worktrees too", () => {
    const toolDenyRules = [{ pattern: 'edit(src/**)' }, { pattern: 'read(.env)' }];
    expect(decide('Write', path.join(linkedWt, 'src', 'a.ts'), { toolDenyRules, toolAllowRules: [{ pattern: 'edit' }] })).toBe('deny');
    expect(decide('Write', path.join(linkedWt, '.claude', 'worktrees', 'x', 'src', 'a.ts'), { toolDenyRules })).toBe('deny');
    expect(decide('Read', path.join(linkedWt, '.env'), { toolDenyRules })).toBe('deny');
    expect(decide('Write', path.join(linkedWt, 'docs', 'src', 'a.ts'), { toolDenyRules })).toBe('ask');
    expect(decide('Write', path.resolve('/elsewhere/src/a.ts'), { toolDenyRules })).toBe('ask');
  });

  it('allow nothing more there', () => {
    expect(decide('Write', path.join(linkedWt, 'src', 'a.ts'), { toolAllowRules: [{ pattern: 'edit(src/**)' }] })).toBe('ask');
    expect(decide('Read', path.join(linkedWt, 'src', 'a.ts'), { toolAllowRules: [{ pattern: 'read(src/**)' }], toolDenyRules: [{ pattern: 'read(.env)' }] })).toBe('ask');
  });

  it('deny through a link, from one worktree into the other too', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-rules-'));
    try {
      for (const dir of ['a/secrets', 'b/secrets', 'out']) fs.mkdirSync(path.join(root, dir), { recursive: true });
      const [a, b] = [path.join(root, 'a'), path.join(root, 'b')];
      fs.symlinkSync(path.join(b, 'secrets'), path.join(b, 'notes'), 'junction');
      fs.symlinkSync(path.join(b, 'secrets'), path.join(a, 'theirs'), 'junction');
      fs.symlinkSync(path.join(a, 'secrets'), path.join(b, 'theirs'), 'junction');
      fs.symlinkSync(path.join(root, 'out'), path.join(b, 'out'), 'junction');
      const read = (file: string, pattern: string) => decide('Read', file, { cwd: a, linkedWorktrees: [b], toolDenyRules: [{ pattern }] });
      for (const file of [path.join(b, 'notes', 'k'), path.join(a, 'theirs', 'k'), path.join(b, 'theirs', 'k')]) expect(read(file, 'read(secrets/**)'), file).toBe('deny');
      const out = fs.realpathSync.native(path.join(root, 'out')).split(path.sep).join('/');
      expect(read(path.join(b, 'out', 'k'), `read(${out}/**)`)).toBe('deny');
      expect(read(path.join(b, 'out', 'k'), 'read(secrets/**)')).toBe('ask');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("deny a file named by another path to one of the thread's folders", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-rules-'));
    try {
      for (const dir of ['real/a/src', 'real/b/src', 'elsewhere/src']) fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'wt'), 'junction');
      const write = (file: string) => decide('Write', path.join(root, file), {
        cwd: path.join(root, 'wt', 'a'), linkedWorktrees: [path.join(root, 'wt', 'b')], toolDenyRules: [{ pattern: 'edit(src/**)' }],
      });
      for (const file of ['wt/a/src/new.ts', 'real/a/src/new.ts', 'real/b/src/new.ts']) expect(write(file), file).toBe('deny');
      for (const file of ['real/a/docs/new.ts', 'elsewhere/src/new.ts']) expect(write(file), file).toBe('ask');
      expect(decide('Write', path.join(root, 'real', 'a', 'src', 'new.ts'), {
        cwd: path.join(root, 'wt', 'a'), linkedWorktrees: null, toolDenyRules: [{ pattern: 'edit(src/**)' }],
      })).toBe('deny');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Only Windows has such paths.
  it.runIf(process.platform === 'win32')("don't look for a path on another computer", () => {
    const look = vi.spyOn(fs.realpathSync, 'native');
    try {
      decide('Read', '\\\\server\\share\\src\\a.ts', { toolDenyRules: [{ pattern: 'read(src/**)' }] });
      expect(look.mock.calls.filter(([p]) => String(p).startsWith('\\\\server'))).toEqual([]);
    } finally {
      look.mockRestore();
    }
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

describe('filesToEdit', () => {
  const b = path.resolve('/code/b/a.ts');
  const edit = (file: string) => call('write', { kind: 'edit', path: file });

  it('names the files of an edit outside the thread\'s folders', () => {
    expect(filesToEdit(edit(b), ctx({}))).toEqual([b]);
    expect(filesToEdit(edit('src/a.ts'), ctx({}))).toEqual([]);
    expect(filesToEdit(edit(path.resolve('/wt/b1/a.ts')), ctx({ linkedWorktrees: [path.resolve('/wt/b1')] }))).toEqual([]);
    expect(filesToEdit(call('read_file', { kind: 'read', path: b }), ctx({}))).toEqual([]);
  });

  it('goes by an allow rule only when that names a folder outside', () => {
    const withRule = (pattern: string) => filesToEdit(edit(b), ctx({ toolAllowRules: [{ pattern }] }));
    for (const pattern of ['edit', 'edit(*)', 'edit(**)', 'edit(*.ts)', 'edit(**/*.ts)']) expect(withRule(pattern), pattern).toEqual([b]);
    const folder = path.dirname(b).split(path.sep).join('/');
    expect(withRule(`edit(${folder}/**)`)).toEqual([]);
  });

  it('follows a link in the worktree to where the edit lands', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-links-')));
    try {
      for (const dir of ['wt/vendor', 'wt/src', 'shared']) fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.symlinkSync(path.join(root, 'shared'), path.join(root, 'wt', 'vendor', 'shared'), 'junction');
      fs.symlinkSync(path.join(root, 'wt', 'src'), path.join(root, 'wt', 'own'), 'junction');
      const files = (file: string) => filesToEdit(edit(file), ctx({ cwd: path.join(root, 'wt') }));
      expect(files('vendor/shared/index.ts')).toEqual([path.join(root, 'shared', 'index.ts')]);
      expect(files('own/a.ts')).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
