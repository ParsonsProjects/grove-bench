import { describe, it, expect } from 'vitest';
import { baseUrlProblem, isUnencrypted, plainModelBaseUrl, plainModelName, plainModelRuns, type PlainModelSettings } from './plain-model.js';

const custom = (baseUrl: string) => ({ provider: 'custom' as const, baseUrl });

describe('the model API address', () => {
  it('is the provider\'s own, or the one typed with no slash at its end', () => {
    expect(plainModelBaseUrl({ provider: 'ollama', baseUrl: 'http://elsewhere/v1' })).toBe('http://localhost:11434/v1');
    expect(plainModelBaseUrl(custom(' http://nas:8080/v1/ '))).toBe('http://nas:8080/v1');
    expect(plainModelBaseUrl(custom(''))).toBeNull();
    expect(plainModelBaseUrl({ provider: '', baseUrl: 'http://nas/v1' })).toBeNull();
  });

  it('is refused when it is not one, or holds a password or a query', () => {
    expect(baseUrlProblem('https://example.com/v1')).toBeNull();
    for (const bad of ['', 'localhost', 'localhost:8080/v1', 'file:///c:/x', 'https://me:pw@example.com/v1', 'https://example.com/v1?key=x']) {
      expect(baseUrlProblem(bad), bad).not.toBeNull();
    }
  });

  it('names a server by its host, and says when others could read what is sent', () => {
    expect(plainModelName({ provider: 'openai', baseUrl: '' })).toBe('OpenAI');
    expect(plainModelName(custom('http://nas:8080/v1'))).toBe('nas:8080');
    expect(isUnencrypted(custom('http://nas:8080/v1'))).toBe(true);
    for (const fine of ['https://nas/v1', 'http://localhost:1/v1', 'http://127.0.0.1:1/v1', 'http://[::1]:1/v1']) {
      expect(isUnencrypted(custom(fine)), fine).toBe(false);
    }
  });
});

describe('plainModelRuns', () => {
  const on: PlainModelSettings = { provider: 'ollama', baseUrl: '', model: 'small', jobs: ['goals'] };

  it('needs a provider and the job ticked', () => {
    expect(plainModelRuns(on, 'goals')).toBe(true);
    expect(plainModelRuns(on, 'commitMessages')).toBe(false);
    expect(plainModelRuns({ ...on, provider: '' }, 'goals')).toBe(false);
  });

  it("doesn't hand a ticked job back to the agent while the model or address is missing", () => {
    expect(plainModelRuns({ ...on, model: ' ' }, 'goals')).toBe(true);
    expect(plainModelRuns({ ...on, provider: 'custom' }, 'goals')).toBe(true);
  });
});
