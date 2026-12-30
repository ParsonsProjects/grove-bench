import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { PlainModelServer, PlainModelSettings } from '../shared/plain-model.js';

const h = vi.hoisted(() => ({
  settings: { plainModel: {} },
  keys: new Map<string, string>(),
  fetch: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(),
  info: vi.fn(),
}));
vi.mock('electron', () => ({ net: { fetch: h.fetch } }));
vi.mock('./settings.js', () => ({ getSettings: () => h.settings }));
vi.mock('./logger.js', () => ({ logger: { info: h.info, debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./credentials.js', () => ({
  canStoreApiKey: () => true,
  getApiKey: (id: string) => h.keys.get(id) ?? null,
  parseApiKey: (k: string) => k.trim(),
  saveApiKey: (id: string, k: string) => { h.keys.set(id, k); },
  clearApiKey: (id: string) => { h.keys.delete(id); },
}));

import { clearPlainModelKey, listPlainModels, parsePlainModelServer, plainModelAttemptKey, plainModelFor, plainModelKeyState, savePlainModelKey, testPlainModel } from './plain-model.js';

/** A real server, so what is sent and how a redirect ends are the real thing. */
let answer: { status: number; body: unknown; headers?: Record<string, string> } = { status: 200, body: {} };
const got: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: any }> = [];
let local: PlainModelServer;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    got.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    res.writeHead(answer.status, answer.headers);
    res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  local = { provider: 'custom', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
});
afterAll(() => new Promise((r) => { server.close(r); }));

const chat = (content: string | null, more: object = {}) => ({ choices: [{ message: { content }, finish_reason: 'stop', ...more }], model: 'small-1', usage: { prompt_tokens: 12, completion_tokens: 3 } });
const use = (s: Partial<PlainModelSettings> = {}) => { h.settings.plainModel = { ...local, model: 'small', jobs: ['goals'], ...s }; };
const ask = (signal?: AbortSignal) => plainModelFor('goals')!.generateText!('sys', 'user', { purpose: 'thread goal', ...(signal ? { abortSignal: signal } : {}) });

beforeEach(() => {
  got.length = 0;
  h.keys.clear();
  h.info.mockClear();
  h.fetch.mockReset().mockImplementation((url, init) => fetch(url, init));
  answer = { status: 200, body: chat('Add export') };
  use();
});

describe('plainModelFor', () => {
  it('leaves a job to the agent unless it was ticked', () => {
    expect(plainModelFor('commitMessages')).toBeNull();
    use({ provider: '' });
    expect(plainModelFor('goals')).toBeNull();
  });

  it('fails a ticked job with no model or address, instead of leaving it to the agent', async () => {
    use({ model: '' });
    await expect(ask()).rejects.toThrow(/has no model/);
    use({ baseUrl: '' });
    await expect(ask()).rejects.toThrow(/has no address/);
    expect(got).toEqual([]);
  });

  it('gives a server the user runs longer than a hosted one', () => {
    expect(plainModelFor('goals')!.textTimeoutMs).toBeGreaterThan(60_000);
    use({ provider: 'openai' });
    expect(plainModelFor('goals')!.textTimeoutMs).toBeUndefined();
  });

  it.each([
    ['<think>\nhm\n</think>\n\nAdd export', 'Add export'],
    ['The diff adds an export.\n</think>\n\nAdd export', 'Add export'],
    ['Strip the </think> tag from replies', 'Strip the </think> tag from replies'],
  ])('leaves thinking out of %j', async (content, text) => {
    answer.body = chat(content);
    expect(await ask()).toBe(text);
  });

  it('asks an OpenAI-compatible server, and logs the tokens it used', async () => {
    answer.body = chat('<think>\nhm\n</think>\n\nAdd export\n');
    expect(await ask()).toBe('Add export');
    expect(got).toEqual([expect.objectContaining({ method: 'POST', url: '/v1/chat/completions' })]);
    expect(got[0].body).toEqual({ model: 'small', stream: false, messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'user' }] });
    expect(got[0].headers.authorization).toBeUndefined();
    expect(h.info).toHaveBeenCalledWith(expect.stringMatching(/thread goal on small-1: 12 input tokens, 3 output/));
  });

  it('asks Anthropic in its own form', async () => {
    use({ provider: 'anthropic', model: 'claude-x' });
    h.keys.set('plain-model:https://api.anthropic.com', 'k-1');
    h.fetch.mockResolvedValue(Response.json({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Add export' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } }));
    expect(await ask()).toBe('Add export');
    const [url, init] = h.fetch.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'k-1', 'anthropic-version': expect.any(String) });
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'claude-x', system: 'sys', messages: [{ role: 'user', content: 'user' }], max_tokens: expect.any(Number) });
  });

  it.each([
    ['a reply cut off', { body: chat('Add ex', { finish_reason: 'length' }) }, /cut off/],
    ['a refusal', { body: { choices: [{ message: { content: null, refusal: 'no' } }] } }, /declined/],
    ['a filtered reply', { body: chat('Add ex', { finish_reason: 'content_filter' }) }, /declined/],
    ['a model that failed part way', { body: chat('Add ex', { finish_reason: 'error', error: { code: 502, message: 'upstream dropped' } }) }, /error: upstream dropped/],
    ['an error with a 200', { body: { error: { message: 'model is down', code: 502 } } }, /model is down/],
    ['an unknown model', { status: 404, body: { error: { message: 'model "small" not found' } } }, /\(404\): model "small" not found/],
    ['an error in plain words', { status: 500, body: { error: 'out of memory' } }, /\(500\): out of memory/],
    ['a page that is not JSON', { body: '<html>' }, /ends in \/v1/],
    ['no key where one is needed', { status: 401, body: {} }, /needs an API key/],
  ])('fails on %s', async (_what, reply, said) => {
    answer = { status: 200, ...reply };
    await expect(ask()).rejects.toThrow(said);
    expect(got).toHaveLength(1);
  });

  it('does not follow a redirect, which would take the key and the text with it', async () => {
    answer = { status: 307, body: '', headers: { location: '/v1/elsewhere' } };
    await expect(ask()).rejects.toThrow(/Couldn't reach 127\.0\.0\.1/);
    expect(got).toHaveLength(1);
  });

  it('says when time ran out, and when nothing answers', async () => {
    await expect(ask(AbortSignal.abort())).rejects.toThrow(/didn't answer in time/);
    h.fetch.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));
    await expect(ask()).rejects.toThrow(/Couldn't reach/);
  });
});

describe('the server\'s key', () => {
  it('goes only to the address it was saved for', async () => {
    answer.body = { data: [] };
    expect(await savePlainModelKey(local, ' k-1 ')).toEqual({ saved: true, canStore: true });
    expect(got[0].headers.authorization).toBe('Bearer k-1');
    expect(plainModelKeyState({ provider: 'custom', baseUrl: 'https://other.example/v1' }).saved).toBe(false);
    expect(plainModelKeyState({ provider: 'openai', baseUrl: local.baseUrl }).saved).toBe(false);
    expect(clearPlainModelKey(local).saved).toBe(false);
  });

  it('is not saved when the server refuses it, but is when it cannot say', async () => {
    answer = { status: 401, body: {} };
    await expect(savePlainModelKey(local, 'bad')).rejects.toThrow(/That key was refused/);
    expect(plainModelKeyState(local).saved).toBe(false);
    // An OpenAI key can be kept from listing models.
    answer = { status: 403, body: { error: { message: 'missing scope' } } };
    expect((await savePlainModelKey(local, 'k')).saved).toBe(true);
  });

  it('is checked with OpenRouter\'s own call, as its list needs no key', async () => {
    h.fetch.mockResolvedValue(Response.json({ data: {} }));
    await savePlainModelKey({ provider: 'openrouter', baseUrl: '' }, 'k');
    expect(h.fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/key');
  });
});

describe('setting it up', () => {
  it('lists the models by name, and tries one', async () => {
    answer.body = { data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] };
    expect(await listPlainModels(local)).toEqual(['a', 'b']);
    answer.body = { hello: 1 };
    await expect(listPlainModels(local)).rejects.toThrow(/still type a model's name/);
    answer.body = chat('OK');
    expect(await testPlainModel(local, ' small ')).toBeGreaterThanOrEqual(0);
    expect(got.at(-1)!.body.model).toBe('small');
    answer.body = chat('');
    await expect(testPlainModel(local, 'small')).rejects.toThrow(/no text/);
  });

  it('counts failures afresh for another model, and once this one works', async () => {
    const keys = [plainModelAttemptKey('goals')];
    use({ model: 'other' });
    keys.push(plainModelAttemptKey('goals'));
    await testPlainModel(local, 'other');
    keys.push(plainModelAttemptKey('goals'));
    expect(new Set(keys).size).toBe(3);
    expect(plainModelAttemptKey('goals')).toBe(keys[2]);
    expect(plainModelAttemptKey('commitMessages')).toBe('');
  });

  it('turns down a server the window names wrongly', () => {
    expect(parsePlainModelServer({ provider: 'openai', baseUrl: '' })).toEqual({ provider: 'openai', baseUrl: '' });
    for (const bad of [null, {}, { provider: '' }, { provider: 'evil' }, { provider: 'custom', baseUrl: 'file:///x' }]) {
      expect(() => parsePlainModelServer(bad)).toThrow(/Pick a provider/);
    }
  });
});
