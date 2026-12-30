import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geminiSignInMethod, verifyGeminiKey } from './gemini.js';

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

describe('geminiSignInMethod', () => {
  it('reads the sign-in Gemini CLI is set to from its own settings', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-home-'));
    const env = { GEMINI_CLI_HOME: home };
    try {
      expect(geminiSignInMethod(env)).toBeNull();
      const file = path.join(home, '.gemini', 'settings.json');
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, '{\n  // was "gemini-api-key"\n  "docs": "https://example.com", /* old */\n  "security": { "auth": { "selectedType": "oauth-personal" } }\n}');
      expect(geminiSignInMethod(env)).toBe('oauth-personal');
      fs.writeFileSync(file, '{ "security": {} }');
      expect(geminiSignInMethod(env)).toBeNull();
      fs.writeFileSync(file, '{ broken');
      expect(geminiSignInMethod(env)).toBeNull();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
