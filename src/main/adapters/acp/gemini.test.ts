import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { geminiPromptFile, geminiTitleShows, readGeminiCall, verifyGeminiKey } from './gemini.js';

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }));
vi.mock('../../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

describe('verifyGeminiKey', () => {
  const answering = (status: number) => vi.fn(async () => ({ ok: status >= 200 && status < 300, status }));

  it('lists models with the key in x-goog-api-key', async () => {
    const fetchFn = answering(200);
    await expect(verifyGeminiKey('AIza-test', { fetchFn })).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models/), expect.objectContaining({
      headers: { 'x-goog-api-key': 'AIza-test' },
    }));
  });

  it('reads 400, 401 and 403 as refused, and anything else as unknown', async () => {
    for (const status of [400, 401, 403]) await expect(verifyGeminiKey('k', { fetchFn: answering(status) })).resolves.toBe(false);
    await expect(verifyGeminiKey('k', { fetchFn: answering(503) })).resolves.toBeNull();
    await expect(verifyGeminiKey('k', { fetchFn: vi.fn(async () => { throw new Error('offline'); }) })).resolves.toBeNull();
  });
});

describe('readGeminiCall', () => {
  const cwd = path.resolve('thread');

  it('names an MCP tool from the request\'s _meta', () => {
    const call = { toolCallId: '1', kind: 'other' as const, title: 'memory_read(path: a.md)' };
    expect(readGeminiCall({ ...call, _meta: { 'gemini-cli': { mcp: { server_name: 'grove-memory', tool_name: 'memory_read' } } } }, '0.74.1', cwd).name)
      .toBe('mcp__grove-memory__memory_read');
    expect(readGeminiCall(call, '0.74.1', cwd)).toBe(call);
  });

  it('takes a title as the command only from versions known to send it whole', () => {
    const call = { toolCallId: '1', kind: 'execute' as const, title: 'git status' };
    for (const version of ['0.40.1', '0.74.1']) expect(readGeminiCall(call, version, cwd).rawInput).toEqual({ command: 'git status' });
    for (const version of ['0.39.0', '0.75.0', '1.0.0', 'x', undefined]) expect(readGeminiCall(call, version, cwd)).toBe(call);
    // An update without the title says nothing new.
    expect(readGeminiCall({ toolCallId: '1', kind: 'execute', status: 'completed' }, '0.74.1', cwd).rawInput).toBeUndefined();
  });

  it('says where a command runs, from how the text with it starts', () => {
    const folder = (text: string | null, status: 'pending' | 'completed' = 'pending') => readGeminiCall({
      toolCallId: '1', kind: 'execute', title: 'git status', status,
      content: text === null ? [] : [{ type: 'content', content: { type: 'text', text } }],
    }, '0.74.1', cwd).otherFolder;
    const own = `[current working directory ${cwd}]`;
    expect(folder(own)).toBe(false);
    expect(folder(`${own} (Look [at] it) [background]`)).toBe(false);
    expect(folder('[in sub]')).toBe('sub');
    expect(folder('[in sub] (See what changed) [background]')).toBe('sub');
    expect(folder(`[current working directory ${path.join(cwd, 'sub')}]`)).toBe(path.join(cwd, 'sub'));
    expect(folder(null)).toBe('');
    // The model's own words come after the folder, and never stand for it.
    expect(folder(`[in sub] (${own})`)).toBe(`[in sub] (${own})`);
    expect(folder(`(${own})`)).toBe(`(${own})`);
    // What a command wrote says nothing about where it ran.
    expect(folder(own, 'completed')).toBeUndefined();
  });
});

describe('geminiPromptFile', () => {
  it("knows Gemini CLI's own request to read a prompt's file, and no other", () => {
    const file = 'C:\\Users\\Zoë\\q3 report.pdf';
    const id = `resolve-prompt-${file}-0b0e3c52-7d1c-4f0e-9a55-1c2d3e4f5a6b`;
    const call = { toolCallId: id, status: 'pending' as const, kind: 'read' as const, title: `Allow access to absolute path: ${file}`, locations: [] };
    expect(geminiPromptFile(call)).toBe(file);
    for (const other of [
      { toolCallId: 'read_file_1' }, { toolCallId: `${id}x` }, { toolCallId: id.replace('q3', 'q4') }, { title: file }, { kind: 'execute' as const },
      { rawInput: { path: file } }, { locations: [{ path: file }] }, { _meta: { 'gemini-cli': {} } },
    ]) expect(geminiPromptFile({ ...call, ...other }), JSON.stringify(other)).toBeNull();
  });
});

describe('geminiTitleShows', () => {
  const fields = ['selector', 'text', 'dialogs'];
  const shows = (title: string, args: Record<string, unknown>) => geminiTitleShows(title, 'preview_click', args, fields);

  it('takes a title that writes out every argument, in any order', () => {
    expect(shows('preview_click(text: Save, dialogs: accept)', { dialogs: 'accept', text: 'Save' })).toBe(true);
    expect(shows('preview_click(text: Save, then close)', { text: 'Save, then close' })).toBe(true);
    expect(shows('preview_click (grove-preview MCP Server)', {})).toBe(true);
  });

  it('takes nothing else: other values, missing or extra arguments, a cut title', () => {
    expect(shows('preview_click(text: Save)', { text: 'Delete' })).toBe(false);
    expect(shows('preview_click(text: Save)', { text: 'Save', dialogs: 'accept' })).toBe(false);
    expect(shows('preview_click(text: Save, dialogs: accept)', { text: 'Save' })).toBe(false);
    expect(shows('preview_click(text: Sav...', { text: 'Save' })).toBe(false);
    expect(shows('Click Save', { text: 'Save' })).toBe(false);
    expect(shows('preview_click(text: Save)', {})).toBe(false);
  });

  it("leaves out the field Gemini CLI adds to every tool, unless it is one of the tool's own", () => {
    expect(shows('preview_click(text: Save, wait_for_previous: true)', { text: 'Save' })).toBe(true);
    expect(shows('preview_click(wait_for_previous: false, text: Save, dialogs: accept)', { text: 'Save', dialogs: 'accept' })).toBe(true);
    expect(shows('preview_click(wait_for_previous: true)', {})).toBe(true);
    expect(shows('preview_click(text: Save, wait_for_previous: true)', { text: 'Delete' })).toBe(false);
    expect(shows('preview_click(text: Save, wait_for_previous: true, dialogs: accept)', { text: 'Save' })).toBe(false);
    expect(shows('preview_click(text: Save, wait_for_previous: soon)', { text: 'Save' })).toBe(false);
    expect(shows('preview_click(text: Save, wait_for_previous: true)', { text: 'Save, wait_for_previous: true' })).toBe(false);
    expect(geminiTitleShows('t(wait_for_previous: true)', 't', {}, ['wait_for_previous'])).toBe(false);
  });

  it('doubts a value that reads like another argument', () => {
    expect(shows('preview_click(text: Save, selector: a)', { text: 'Save, selector: a' })).toBe(false);
    expect(shows('preview_click(text: Save, selector: a)', { text: 'Save', selector: 'a' })).toBe(true);
  });
});
