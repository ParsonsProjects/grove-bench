import { describe, it, expect, vi } from 'vitest';
import { previewToolHandlers, claudePreviewServer, CLAUDE_PREVIEW_INSTRUCTIONS } from './preview-mcp-server.js';
import { isAutoAllowedGroveTool } from './grove-tools.js';
import { previewServer } from './grove-tools.js';
import type { PreviewOperations } from './types.js';

function fakeOps(overrides: Partial<PreviewOperations> = {}): PreviewOperations {
  return {
    open: vi.fn(async () => 'Opened http://localhost:5173/'),
    screenshot: vi.fn(async () => ({ data: Buffer.from('png-bytes'), mimeType: 'image/png' as const, width: 1280, height: 800, url: 'http://localhost:5173/' })),
    read: vi.fn(async () => 'URL: http://localhost:5173/'),
    logs: vi.fn(async () => 'No console or network messages since the last check.'),
    click: vi.fn(async () => 'Clicked <button> "save".'),
    type: vi.fn(async () => 'Typed "a" into <input>.'),
    evaluate: vi.fn(async () => 'Result: "Home"'),
    network: vi.fn(async () => 'No requests yet.'),
    emulate: vi.fn(async () => 'The page now runs with: ...'),
    hover: vi.fn(async () => 'The mouse is over <button> "Menu".'),
    pressKey: vi.fn(async () => 'Pressed Escape in the page.'),
    ...overrides,
  };
}

describe('previewToolHandlers', () => {
  /** Aborts when the agent stops waiting: every operation gets it. */
  const { signal } = new AbortController();

  it('passes open arguments through and returns the text', async () => {
    const ops = fakeOps();
    const res = await previewToolHandlers(ops).open({ url: 'localhost:5173', width: 390, height: 844 }, signal);
    expect(ops.open).toHaveBeenCalledWith({ url: 'localhost:5173', width: 390, height: 844 }, signal);
    expect(res).toEqual({ content: [{ type: 'text', text: 'Opened http://localhost:5173/' }] });
  });

  it('returns a screenshot as a caption and a base64 image', async () => {
    const ops = fakeOps();
    const res = await previewToolHandlers(ops).screenshot(signal);
    expect(res.content).toEqual([
      { type: 'text', text: 'Screenshot of http://localhost:5173/ (1280×800)' },
      { type: 'image', data: Buffer.from('png-bytes').toString('base64'), mimeType: 'image/png' },
    ]);
    expect(res.isError).toBeUndefined();
    expect(ops.screenshot).toHaveBeenCalledWith(signal);
  });

  it('turns a thrown error into a tool error', async () => {
    const ops = fakeOps({ read: vi.fn(async () => { throw new Error('No page is open.'); }) });
    const res = await previewToolHandlers(ops).read({});
    expect(res).toEqual({ content: [{ type: 'text', text: 'No page is open.' }], isError: true });
  });

  it('needs exactly one click target', async () => {
    const ops = fakeOps();
    const run = previewToolHandlers(ops);
    expect(await run.click({})).toMatchObject({ isError: true, content: [{ text: 'Give one of: selector, text.' }] });
    expect(await run.click({ selector: '#a', text: 'Save' })).toMatchObject({ isError: true, content: [{ text: 'Give only one of: selector, text.' }] });
    expect(await run.click({ selector: '  ', text: 'Save' }, signal)).toMatchObject({ content: [{ text: 'Clicked <button> "save".' }] });
    expect(ops.click).toHaveBeenCalledTimes(1);
    expect(ops.click).toHaveBeenCalledWith({ selector: '  ', text: 'Save' }, { dialogs: undefined }, signal);
    await run.click({ text: 'Delete', dialogs: 'dismiss' }, signal);
    expect(ops.click).toHaveBeenLastCalledWith({ selector: undefined, text: 'Delete' }, { dialogs: 'dismiss' }, signal);
  });

  it('needs exactly one field target for typing and passes options', async () => {
    const ops = fakeOps();
    const run = previewToolHandlers(ops);
    expect(await run.type({ text: 'x' })).toMatchObject({ isError: true });
    await run.type({ label: 'Email', text: 'a@b.c', submit: true }, signal);
    expect(ops.type).toHaveBeenCalledWith({ selector: undefined, label: 'Email' }, 'a@b.c', { clear: undefined, submit: true, dialogs: undefined }, signal);
  });

  it('passes log options through', async () => {
    const ops = fakeOps();
    await previewToolHandlers(ops).logs({ errorsOnly: true }, signal);
    expect(ops.logs).toHaveBeenCalledWith({ errorsOnly: true, all: undefined }, signal);
  });

  it('needs exactly one hover target', async () => {
    const ops = fakeOps();
    const run = previewToolHandlers(ops);
    expect(await run.hover({})).toMatchObject({ isError: true, content: [{ text: 'Give one of: selector, text.' }] });
    expect(await run.hover({ selector: '#m', text: 'Menu' })).toMatchObject({ isError: true });
    expect(ops.hover).not.toHaveBeenCalled();
    expect(await run.hover({ text: 'Menu' }, signal)).toEqual({ content: [{ type: 'text', text: 'The mouse is over <button> "Menu".' }] });
    expect(ops.hover).toHaveBeenCalledWith({ selector: undefined, text: 'Menu' }, signal);
  });

  it('passes key presses, scripts, network and device settings through', async () => {
    const ops = fakeOps();
    const run = previewToolHandlers(ops);
    await run.pressKey({ key: 'Escape', dialogs: 'dismiss' }, signal);
    expect(ops.pressKey).toHaveBeenCalledWith('Escape', { dialogs: 'dismiss' }, signal);
    expect(await run.evaluate({ script: 'document.title' }, signal)).toEqual({ content: [{ type: 'text', text: 'Result: "Home"' }] });
    expect(ops.evaluate).toHaveBeenCalledWith('document.title', signal);
    await run.network({ id: '12' }, signal);
    expect(ops.network).toHaveBeenCalledWith({ id: '12', filter: undefined, include: undefined, limit: undefined }, signal);
    await run.emulate({ colorScheme: 'dark', network: 'slow-4g' }, signal);
    expect(ops.emulate).toHaveBeenCalledWith({ colorScheme: 'dark', reducedMotion: undefined, network: 'slow-4g', cpuSlowdown: undefined }, signal);
  });

  it('reports a script error as a tool error', async () => {
    const ops = fakeOps({ evaluate: vi.fn(async () => { throw new Error('The script threw: ReferenceError: x is not defined'); }) });
    expect(await previewToolHandlers(ops).evaluate({ script: 'x' })).toEqual({
      content: [{ type: 'text', text: 'The script threw: ReferenceError: x is not defined' }],
      isError: true,
    });
  });
});

describe('tool names', () => {
  it('auto-allows looking but not acting', () => {
    for (const tool of ['preview_open', 'preview_screenshot', 'preview_read', 'preview_logs', 'preview_network', 'preview_hover', 'preview_emulate']) {
      expect(isAutoAllowedGroveTool(`mcp__grove-preview__${tool}`, new Set(['grove-preview'])), tool).toBe(true);
    }
    // These can change the app's data: a click, a key, a script that calls its API.
    for (const tool of ['preview_click', 'preview_type', 'preview_press_key', 'preview_eval']) {
      expect(isAutoAllowedGroveTool(`mcp__grove-preview__${tool}`, new Set(['grove-preview'])), tool).toBe(false);
    }
  });
});

describe('claudePreviewServer', () => {
  it('adds the Claude Code-only advice to the shared instructions', () => {
    const shared = previewServer(fakeOps());
    const claude = claudePreviewServer(fakeOps());
    expect(claude.instructions).toBe(`${shared.instructions} ${CLAUDE_PREVIEW_INSTRUCTIONS}`);
    expect(claude.tools.map((t) => t.name)).toEqual(shared.tools.map((t) => t.name));
    expect(claude.alwaysLoad).toBe(true);
  });

  it('keeps Claude Code tool names out of what other agents are told', () => {
    // previewServer is also served to ACP agents, which have no run skill or Artifact tool.
    expect(previewServer(fakeOps()).instructions).not.toMatch(/run skill|Artifact/);
  });
});
