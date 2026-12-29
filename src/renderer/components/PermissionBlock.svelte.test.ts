import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { tick } from 'svelte';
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
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { PROMPT_KEY_GUARD_MS } from '../lib/prompt-keys.js';

/** A number as the notice shows it, spaced as Testing Library reads text. */
const count = (n: number) => n.toLocaleString().replace(/\s/g, ' ');

const props = { sessionId: 's1', requestId: 'r1', toolName: 'Bash', toolInput: { command: 'npm install zod' } };

afterEach(() => {
  cleanup();
  settingsStore.current = { ...settingsStore.current, groveCharacters: true };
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

describe('PermissionBlock keys', () => {
  const pending = (requestId: string, extra: Record<string, unknown> = {}) => ({
    kind: 'permission', id: requestId, requestId, toolName: 'Bash', toolInput: {}, toolUseId: requestId, resolved: false, ...extra,
  });

  /** The clock the keys' guard reads. */
  let now = 0;
  /** The prompt has been on screen long enough to take keys. */
  const settle = () => { now += PROMPT_KEY_GUARD_MS; };
  beforeEach(() => { vi.spyOn(performance, 'now').mockImplementation(() => now); });

  function openThread(...requestIds: string[]) {
    store.activeSessionId = 's1';
    messageStore.messagesBySession = { s1: requestIds.map((id) => pending(id)) as never };
  }

  afterEach(() => {
    store.activeSessionId = null;
    messageStore.messagesBySession = {};
    vi.restoreAllMocks();
  });

  it('answers with A, Shift+A and D on the open thread, and shows the keys', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    openThread('r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    expect(screen.getByRole('button', { name: 'Allow' })).toHaveAttribute('aria-keyshortcuts', 'A');
    expect(screen.getByText('A')).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'allow');

    cleanup();
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 'A', shiftKey: true });
    expect(resolve).toHaveBeenLastCalledWith('s1', 'r1', 'allowAlways');

    cleanup();
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 'D' });
    expect(resolve).toHaveBeenLastCalledWith('s1', 'r1', 'deny', { message: undefined });
  });

  it('take no key while you type, on a thread not open, or for a later prompt', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    openThread('r0', 'r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow' })).not.toHaveAttribute('aria-keyshortcuts');

    cleanup();
    openThread('r1');
    store.activeSessionId = 's2';
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve).not.toHaveBeenCalled();

    cleanup();
    openThread('r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    const box = document.createElement('textarea');
    document.body.append(box);
    await fireEvent.keyDown(box, { key: 'a' });
    await fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    expect(resolve).not.toHaveBeenCalled();
    box.remove();
  });

  it('approve a plan with A and keep planning with D, with no key for always', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    const plan = {
      sessionId: 's1', requestId: 'r1', toolName: 'ExitPlanMode', toolInput: { plan: '1. Do it' },
      isPlanExecution: true, planText: '1. Do it', resolved: false,
    };
    openThread('r1');
    render(PermissionBlock, plan);
    settle();
    await fireEvent.keyDown(window, { key: 'A', shiftKey: true });
    expect(resolve).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: 'd' });
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'deny', { message: undefined });
  });

  it('have no key for always where the button is not offered', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    vi.spyOn(messageStore, 'getMode').mockReturnValue('readSafe');
    openThread('r1');
    render(PermissionBlock, { ...props, toolName: 'Edit', toolCategory: 'edit', resolved: false });
    settle();
    expect(screen.queryByRole('button', { name: /Allow all edits/ })).toBeNull();
    await fireEvent.keyDown(window, { key: 'A', shiftKey: true });
    expect(resolve).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'allow');
  });

  it("take one press each: a second one doesn't answer the next prompt before you can read it", async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    openThread('r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 'a' });
    // The next prompt comes up, here or in the next thread.
    cleanup();
    openThread('r2');
    render(PermissionBlock, { ...props, requestId: 'r2', resolved: false });
    now += 150;
    await fireEvent.keyDown(window, { key: 'a' });
    // Pressing again and again never gets through on time alone.
    now += 400;
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve.mock.calls.map(([, id]) => id)).toEqual(['r1']);
    settle();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve.mock.calls.map(([, id]) => id)).toEqual(['r1', 'r2']);
  });

  it('wait again when the thread is opened again', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    openThread('r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    store.activeSessionId = 's2';
    await tick();
    store.activeSessionId = 's1';
    await tick();
    await fireEvent.keyDown(window, { key: 'a' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('allow, not always allow, with Caps Lock on, and S does nothing', async () => {
    const resolve = vi.spyOn(messageStore, 'resolvePermission').mockResolvedValue(true);
    openThread('r1');
    render(PermissionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: 's' });
    expect(resolve).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: 'A' });
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'allow');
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
