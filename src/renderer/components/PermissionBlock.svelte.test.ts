import { describe, it, expect, afterEach, onTestFinished, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window so highlight.js spans survive it.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

// Spied on, so a test can make the capped diffs give up as if out of time.
vi.mock('diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('diff')>();
  return { ...actual, createPatch: vi.fn(actual.createPatch) };
});

import { createPatch } from 'diff';
const { createPatch: realCreatePatch } = await vi.importActual<typeof import('diff')>('diff');
import PermissionBlock from './PermissionBlock.svelte';
import { settingsStore } from '../stores/settings.svelte.js';
import { forgetAllTyped } from '../lib/typed-text.js';
import { messageStore } from '../stores/messages.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';
import type { ToolView } from '../../shared/tool-view.js';

/** A number as the notice shows it, spaced as Testing Library reads text. */
const count = (n: number) => n.toLocaleString().replace(/\s/g, ' ');

const props = { sessionId: 's1', requestId: 'r1', toolName: 'Bash', toolInput: { command: 'npm install zod' } };

afterEach(() => {
  cleanup();
  forgetAllTyped('s1');
  settingsStore.current = { ...settingsStore.current, groveCharacters: true };
});

describe('PermissionBlock half-typed reply', () => {
  const plan = { ...props, sessionId: 'half', toolName: 'ExitPlanMode', toolInput: {}, isPlanExecution: true, planText: '# Plan', resolved: false };
  const reply = () => screen.getByRole('textbox', { name: 'Reply to continue planning' });
  const saved = () => localStorage.getItem('grove-bench:typed:half');
  afterEach(() => messageStore.destroySession('half'));

  it('is there after a reload, until the plan is answered', async () => {
    render(PermissionBlock, plan);
    await fireEvent.input(reply(), { target: { value: 'Smaller steps' } });
    cleanup();
    render(PermissionBlock, { ...plan, requestId: 'r2' });
    expect(reply()).toHaveValue('');
    cleanup();
    render(PermissionBlock, plan);
    expect(reply()).toHaveValue('Smaller steps');
    await fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(saved()).toBeNull();
  });
});

describe('PermissionBlock commands', () => {
  it('shows the agent\'s description of a command it sent no text for', () => {
    render(PermissionBlock, {
      sessionId: 's1', requestId: 'r1', toolName: 'execute', toolInput: {}, resolved: false,
      toolCategory: 'bash', toolView: { kind: 'other', summary: 'rm -rf build' },
    });
    expect(screen.getByText('rm -rf build')).toBeInTheDocument();
    expect(screen.getByText(/As the agent describes it/)).toBeInTheDocument();
  });

  it('says where a command runs when that is not the thread\'s folder', async () => {
    const shell = { sessionId: 's1', requestId: 'r1', toolName: 'execute', toolInput: {}, resolved: false, toolCategory: 'bash' } as const;
    const { rerender, container } = render(PermissionBlock, { ...shell, toolView: { kind: 'shell', command: 'git status', otherFolder: 'sub' } });
    expect(container).toHaveTextContent('Runs in another folder: sub');
    await rerender({ ...shell, toolView: { kind: 'shell', command: 'git status', otherFolder: '' } });
    expect(container).toHaveTextContent("The agent doesn't say which folder this runs in.");
  });

  it('shows the command Monitor will run, not only its description', () => {
    render(PermissionBlock, {
      sessionId: 's1', requestId: 'r1', toolName: 'Monitor', resolved: false, toolCategory: 'bash',
      toolInput: { description: 'Watch the build', command: 'tail -f build.log', timeout_ms: 1000 },
    });
    expect(screen.getByText('tail -f build.log')).toBeInTheDocument();
  });

  it("shows another tool's command beside how the call describes itself", () => {
    render(PermissionBlock, {
      sessionId: 's1', requestId: 'r1', toolName: 'mcp__box__run', resolved: false, toolCategory: 'other',
      toolInput: { description: 'Tidy up', command: 'rm -rf build' },
    });
    expect(screen.getByText('Tidy up')).toBeInTheDocument();
    expect(screen.getByText('rm -rf build')).toBeInTheDocument();
  });

  it("names what any agent's read or search is about, from its view", () => {
    render(PermissionBlock, {
      sessionId: 's1', requestId: 'r1', toolName: 'read', toolInput: {}, resolved: false,
      toolCategory: 'read', toolView: { kind: 'read', path: 'docs/notes.md' },
    });
    expect(screen.getByTitle('docs/notes.md')).toHaveTextContent('docs/notes.md');
  });
});

describe('PermissionBlock grove character', () => {
  it('waits with a question mark until answered', () => {
    render(PermissionBlock, { ...props, resolved: false });
    expect(screen.getByRole('img', { name: 'Waiting for you' })).toBeInTheDocument();
  });

  it('shows the outcome once answered', () => {
    render(PermissionBlock, { ...props, resolved: true, decision: 'allow' });
    expect(screen.getByRole('img', { name: 'Allowed' })).toBeInTheDocument();
    cleanup();
    render(PermissionBlock, { ...props, resolved: true, decision: 'deny' });
    expect(screen.getByRole('img', { name: 'Denied' })).toBeInTheDocument();
  });

  it('is left out when grove characters are off', () => {
    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    render(PermissionBlock, { ...props, resolved: false });
    expect(screen.queryByRole('img', { name: 'Waiting for you' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
  });
});

describe('PermissionBlock plan approval', () => {
  const plan = {
    sessionId: 's1', requestId: 'r2', toolName: 'ExitPlanMode', toolInput: { plan: '1. Do it' },
    isPlanExecution: true, planText: '1. Do it', resolved: false,
  };

  it('offers three plainly named choices, each saying what it does', () => {
    render(PermissionBlock, plan);
    for (const name of ['Approve', 'Approve and start fresh…', 'Keep planning']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('title');
    }
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveAttribute('title', expect.stringContaining('Edit mode'));
    expect(screen.queryByRole('button', { name: /Execute/ })).toBeNull();
  });

  it.each([[true, 'with the no'], [false, 'as the next message, for an agent that only gets the no']])('sends a typed reply once (agent takes it: %s), %s', async (denyMessages, _how) => {
    agentsStore.list = [{ id: 'some-agent', displayName: 'Some Agent', capabilities: { denyMessages } }] as never;
    sessionStore.sessions = [{ id: 's1', branch: 'b', repoPath: '/r', status: 'running', agentType: 'some-agent' }] as never;
    const order: string[] = [];
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockImplementation(async () => { order.push('no'); return true; });
    const reply = vi.spyOn(messageStore, 'submitReply').mockImplementation(() => { order.push('reply'); });
    onTestFinished(() => {
      resolve.mockRestore();
      reply.mockRestore();
      agentsStore.list = [];
      sessionStore.sessions = [];
    });
    render(PermissionBlock, plan);
    const box = screen.getByRole('textbox', { name: 'Reply to continue planning' });
    await fireEvent.input(box, { target: { value: 'Use Postgres' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(order).toHaveLength(denyMessages ? 1 : 2));
    expect(resolve.mock.calls).toEqual([['s1', 'r2', 'deny', { message: denyMessages ? 'Use Postgres' : undefined }]]);
    expect(reply.mock.calls).toEqual(denyMessages ? [] : [['s1', 'Use Postgres']]);
    expect(order).toEqual(denyMessages ? ['no'] : ['no', 'reply']);
  });

  it('asks before clearing the conversation to start fresh', async () => {
    const clearAndSend = vi.spyOn(messageStore, 'clearAndSend').mockImplementation(() => {});
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    render(PermissionBlock, plan);

    await fireEvent.click(screen.getByRole('button', { name: 'Approve and start fresh…' }));
    expect(resolve).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Your files stay as they are');

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Approve and start fresh…' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Clear and start' }));
    await vi.waitFor(() => expect(clearAndSend).toHaveBeenCalledWith('s1', expect.stringContaining('1. Do it')));
    clearAndSend.mockRestore();
    resolve.mockRestore();
  });
});

describe('PermissionBlock timeout', () => {
  it('says nobody answered instead of a plain "denied"', () => {
    render(PermissionBlock, { ...props, resolved: true, decision: 'deny', unanswered: true });
    expect(screen.getByText('not answered')).toBeInTheDocument();
    expect(screen.queryByText('denied')).toBeNull();
    cleanup();

    render(PermissionBlock, { ...props, resolved: true, decision: 'deny', timedOut: true });
    expect(screen.getByText('no answer after 30 minutes, so it was denied')).toBeInTheDocument();
  });
});

describe('PermissionBlock always-allow button', () => {
  it('says it covers every command, not just this one', () => {
    render(PermissionBlock, { ...props, toolCategory: 'bash', resolved: false });
    const button = screen.getByRole('button', { name: 'Allow all commands' });
    expect(button).toHaveAttribute('title', expect.stringContaining('every shell command'));
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull();
  });

  it("offers \"Allow all edits\" only where the thread's mode doesn't accept edits yet", () => {
    const edit = { sessionId: 's-mode', requestId: 'r1', toolName: 'Write', toolInput: {}, toolCategory: 'edit' as const, resolved: false };
    for (const [mode, offered] of [['default', true], ['plan', true], ['acceptEdits', false], ['readSafe', false], ['auto', false]] as const) {
      messageStore.modeBySession['s-mode'] = mode;
      render(PermissionBlock, edit);
      expect(screen.queryByRole('button', { name: /Allow all edits/ }) !== null, mode).toBe(offered);
      expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
      cleanup();
      render(PermissionBlock, { ...props, sessionId: 's-mode', resolved: false });
      expect(screen.getByRole('button', { name: 'Allow all commands' }), mode).toBeInTheDocument();
      cleanup();
    }
    delete messageStore.modeBySession['s-mode'];
  });
});

describe('PermissionBlock edit preview', () => {
  it('colours the proposed change by the file\'s language', async () => {
    const { container } = render(PermissionBlock, {
      sessionId: 's1', requestId: 'r3', toolName: 'Edit', resolved: false, toolCategory: 'edit',
      toolInput: { file_path: 'src/app.ts', old_string: 'const port = 1;', new_string: 'const port = 2;' },
      toolView: { kind: 'edit', path: 'src/app.ts', edits: [{ oldText: 'const port = 1;', newText: 'const port = 2;' }] },
    });
    expect(container).toHaveTextContent('const port = 2;');
    await vi.waitFor(() => expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const'));
  });

  const largeWrite = {
    sessionId: 's1', requestId: 'r4', toolName: 'Write', resolved: false, toolCategory: 'edit' as const,
    toolInput: { file_path: 'dist/app.min.js', content: 'x'.repeat(150_000) + 'END' },
  };

  it('holds a large write back until asked', async () => {
    const { container } = render(PermissionBlock, largeWrite);
    expect(screen.getByText(`Large edit (1 line, ${count(150_003)} characters of text)`, { exact: false })).toBeInTheDocument();
    expect(container).not.toHaveTextContent('END');
    await fireEvent.click(screen.getByRole('button', { name: 'Show edit to dist/app.min.js' }));
    expect(container).toHaveTextContent('END');
  });

  it('can be allowed without showing the edit', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    render(PermissionBlock, largeWrite);
    await fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(resolve).toHaveBeenCalledWith('s1', 'r4', 'allow');
    resolve.mockRestore();
  });

  it('shows the old text, then the new, when a shown edit has too many changes to work out', async () => {
    vi.mocked(createPatch).mockImplementation(((...args: Parameters<typeof realCreatePatch>) =>
      Number.isFinite((args[5] as { timeout?: number } | undefined)?.timeout) ? undefined : realCreatePatch(...args)) as typeof createPatch);
    try {
      const { container } = render(PermissionBlock, {
        sessionId: 's1', requestId: 'r8', toolName: 'Edit', resolved: false, toolCategory: 'edit',
        toolInput: {}, toolView: { kind: 'edit', path: 'src/data.ts', edits: [{ oldText: 'the old line', newText: 'x'.repeat(150_000) + 'END' }] },
      });
      await fireEvent.click(screen.getByRole('button', { name: 'Show edit to src/data.ts' }));
      expect(screen.getByText(/Too many changes to compare line by line/)).toBeInTheDocument();
      expect(container).toHaveTextContent('the old line');
      expect(container).toHaveTextContent('END');
    } finally {
      vi.mocked(createPatch).mockImplementation(realCreatePatch);
    }
  });

  it('shows a small edit that runs out of time at once, as the old text then the new, and compares it once asked', async () => {
    // The quick try (50 ms at most) gives up; the full one doesn't.
    vi.mocked(createPatch).mockImplementation(((...args: Parameters<typeof realCreatePatch>) =>
      ((args[5] as { timeout?: number } | undefined)?.timeout ?? Infinity) <= 50 ? undefined : realCreatePatch(...args)) as typeof createPatch);
    // Past the size a replacement is always diffed at: 60 lines kept.
    const kept = Array.from({ length: 60 }, (_, i) => `kept ${i}\n`).join('');
    try {
      const { container } = render(PermissionBlock, {
        sessionId: 's1', requestId: 'r9', toolName: 'Edit', resolved: false, toolCategory: 'edit',
        toolInput: {}, toolView: { kind: 'edit', path: 'src/data.ts', edits: [{ oldText: `${kept}the old line\n`, newText: `${kept}the new line\n` }] },
      });
      expect(screen.queryByRole('button', { name: /Show edit/ })).toBeNull();
      expect(screen.getByText(/Too many changes to compare line by line/)).toBeInTheDocument();
      expect(container.querySelectorAll('.diff-del')).toHaveLength(61);
      await fireEvent.click(screen.getByRole('button', { name: 'Compare edit to src/data.ts line by line' }));
      expect(screen.queryByText(/Too many changes/)).toBeNull();
      expect(container.querySelectorAll('.diff-del')).toHaveLength(1);
      expect(container).toHaveTextContent('the new line');
    } finally {
      vi.mocked(createPatch).mockImplementation(realCreatePatch);
    }
  });

  it('shows a small change to a large file at once', () => {
    // OpenCode asks with the whole file before and after.
    const before = Array.from({ length: 1001 }, (_, i) => `line ${i}`);
    const after = [...before];
    after[500] = 'the one changed line';
    const { container } = render(PermissionBlock, {
      sessionId: 's1', requestId: 'r6', toolName: 'edit', resolved: false, toolCategory: 'edit', toolInput: {},
      toolView: { kind: 'edit', path: 'notes.txt', edits: [{ oldText: before.join('\n'), newText: after.join('\n') }] },
    });
    expect(screen.queryByText(/Large edit/)).toBeNull();
    expect(container).toHaveTextContent('the one changed line');
  });

  it('offers side-by-side for a large edit once it is shown', async () => {
    render(PermissionBlock, {
      sessionId: 's1', requestId: 'r7', toolName: 'Edit', resolved: false, toolCategory: 'edit',
      toolInput: {}, toolView: { kind: 'edit', path: 'src/data.ts', edits: [{ oldText: 'a', newText: 'x'.repeat(150_001) }] },
    });
    expect(screen.queryByRole('button', { name: 'side-by-side' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Show edit to src/data.ts' }));
    expect(screen.getByRole('button', { name: 'side-by-side' })).toBeInTheDocument();
  });
});

describe('PermissionBlock shows what is being approved', () => {
  const plan = { ...props, toolName: 'ExitPlanMode', toolInput: {}, isPlanExecution: true, planText: 'Delete the old cache' };

  it('shows a plan until it is answered', async () => {
    render(PermissionBlock, { ...plan, resolved: false });
    expect(screen.getByText('Delete the old cache')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'hide plan' }));
    expect(screen.queryByText('Delete the old cache')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'show plan' }));
    expect(screen.getByText('Delete the old cache')).toBeInTheDocument();

    cleanup();
    render(PermissionBlock, { ...plan, resolved: true, decision: 'allow' });
    expect(screen.queryByText('Delete the old cache')).toBeNull();
  });

  it.each(['src/deep/folder/cache.ts', 'C:\\work\\deep\\cache.ts'])("keeps a long path's file name apart from its folders: %s", (path) => {
    render(PermissionBlock, {
      ...props, resolved: false, toolName: 'Edit', toolCategory: 'edit',
      toolInput: { file_path: path, old_string: 'a', new_string: 'b' },
    });
    expect(screen.getByText('cache.ts')).toBeInTheDocument();
    expect(screen.getByTitle(/Open in editor/)).toHaveTextContent(path);
    expect(screen.getByTitle(/Open in editor/).title).toContain(path);
  });

  it('says when a command is cut off, and opens it in full', async () => {
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    try {
      render(PermissionBlock, { ...props, resolved: false });
      const box = screen.getByText('npm install zod');
      expect(box).toHaveStyle({ maxHeight: '50vh' });
      await fireEvent.click(await screen.findByRole('button', { name: 'Cut off here. Show all of the command' }));
      expect(screen.getByText('npm install zod')).toHaveStyle({ maxHeight: 'none' });
    } finally {
      height.mockRestore();
    }
  });

  it('says nothing about a command that fits', () => {
    render(PermissionBlock, { ...props, resolved: false });
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });
});

describe('PermissionBlock names every file and change', () => {
  const ask = (toolName: string, toolInput: unknown, toolView?: ToolView) =>
    render(PermissionBlock, { sessionId: 's1', requestId: 'r1', toolName, toolInput, toolView, toolCategory: 'edit', resolved: false }).container;

  it("shows a notebook cell's new code", () => {
    const box = ask('NotebookEdit', { notebook_path: '/wt/a.ipynb', cell_id: 'c1', new_source: 'import os\nprint("\\n")' });
    expect(box.querySelector('pre')).toHaveTextContent('"cell_id": "c1"');
    // Its line break as one, the one it prints as it is written.
    expect(box.querySelector('pre')!.textContent).toContain('import os\nprint(\\"\\\\n\\")');
    expect(screen.getByRole('button', { name: 'hide details' })).toBeInTheDocument();
  });

  it('shows every file an edit names, with its diff', () => {
    const box = ask('edit', {}, {
      kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one', newText: 'two' }],
      morePaths: ['/home/me/.bashrc', 'new.ts'],
      moreEdits: [{ path: '/home/me/.bashrc', edits: [{ oldText: 'x=1', newText: 'x=2' }] }, { path: 'new.ts', write: 'fresh' }],
    });
    for (const text of ['a.ts', 'two', '/home/me/.bashrc', 'x=2', 'new.ts', 'fresh']) expect(box).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: /details/ })).not.toBeInTheDocument();
    expect(screen.getByRole('group')).toHaveAccessibleName(/a\.ts, and 2 more$/);
  });

  it('shows the raw input when a file comes without its change', () => {
    const box = ask('edit', { patch: 'rm everything' }, {
      kind: 'edit', path: 'a.ts', edits: [{ oldText: 'one', newText: 'two' }], morePaths: ['b.ts'], summary: 'Tidy a and b',
    });
    for (const text of ['b.ts', 'rm everything', 'Tidy a and b']) expect(box).toHaveTextContent(text);
  });

  it('shows where a move goes, and a file left empty', () => {
    expect(ask('move', { from: 'a', to: '/home/me/b' }, { kind: 'other', path: 'a' })).toHaveTextContent('/home/me/b');
    cleanup();
    expect(ask('Write', { file_path: '/wt/a.ts', content: '' })).toHaveTextContent('"content": ""');
  });

  it('says when an edit replaces every match', () => {
    const input = { file_path: '/wt/a.ts', old_string: 'one', new_string: 'two' };
    expect(ask('Edit', input)).not.toHaveTextContent('every match');
    cleanup();
    expect(ask('Edit', { ...input, replace_all: true })).toHaveTextContent('Replaces every match in the file');
  });
});

describe('PermissionBlock hidden characters', () => {
  const warning = /characters that don't show/;

  it('shows them as codes in a command, and says so', () => {
    const { container } = render(PermissionBlock, { ...props, toolInput: { command: 'git log \u202egpj.x' }, resolved: false });
    expect(container.querySelector('pre')).toHaveTextContent('git log <U+202E>gpj.x');
    expect(container.textContent).not.toContain('\u202e');
    expect(screen.getByText(warning)).toBeInTheDocument();
  });

  it('shows them in a path and a diff', () => {
    const { container } = render(PermissionBlock, {
      sessionId: 's1', requestId: 'r1', toolName: 'Write', toolCategory: 'edit', resolved: false,
      toolInput: { file_path: '/wt/\u202egpj.sh', content: 'a\u200bb' },
    });
    expect(container).toHaveTextContent('/wt/<U+202E>gpj.sh');
    expect(container).toHaveTextContent('a<U+200B>b');
    expect(screen.getByText(warning)).toBeInTheDocument();
  });

  it('says nothing about ordinary text', () => {
    render(PermissionBlock, { ...props, resolved: false });
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });
});

describe('PermissionBlock with the keyboard', () => {
  it('says on its group what is asked, as its buttons only say Allow and Deny', () => {
    render(PermissionBlock, { ...props, toolCategory: 'bash', resolved: false });
    expect(screen.getByRole('group', { name: 'Agent wants to run a command: npm install zod' })).toBeInTheDocument();
  });

  it('goes back to "Approve and start fresh" when its question is cancelled', async () => {
    render(PermissionBlock, { ...props, toolName: 'ExitPlanMode', toolInput: {}, isPlanExecution: true, planText: '# Plan', resolved: false });
    const fresh = screen.getByRole('button', { name: /start fresh/ });
    fresh.focus();
    await fireEvent.click(fresh);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /start fresh/ })).toHaveFocus());
  });

  it('says whether the plan shows', async () => {
    render(PermissionBlock, { ...props, toolName: 'ExitPlanMode', toolInput: {}, isPlanExecution: true, planText: '# Plan', resolved: false });
    const toggle = screen.getByRole('button', { name: 'hide plan' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('goes on to a large edit once it shows', async () => {
    const { container } = render(PermissionBlock, {
      ...props, toolName: 'Write', toolInput: { file_path: 'a.js', content: 'x'.repeat(150_000) }, toolCategory: 'edit', resolved: false,
    });
    const showEdit = screen.getByRole('button', { name: 'Show edit to a.js' });
    showEdit.focus();
    await fireEvent.click(showEdit);
    await vi.waitFor(() => expect(document.activeElement?.matches('[tabindex="-1"]')).toBe(true));
    expect(container.contains(document.activeElement)).toBe(true);
  });
});
