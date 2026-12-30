import { describe, it, expect, vi } from 'vitest';

const source = vi.hoisted(() => ({ key: '' }));
vi.mock('./plain-model.js', () => ({ plainModelAttemptKey: () => source.key }));

import { JobAttempts } from './job-attempts.js';

describe('JobAttempts', () => {
  it('counts per thread, and starts again when something else does the job', () => {
    const attempts = new JobAttempts('goals');
    expect(attempts.get('a')).toBe(0);
    attempts.set('a', 2);
    expect([attempts.get('a'), attempts.get('b')]).toEqual([2, 0]);
    source.key = 'ollama small';
    expect(attempts.get('a')).toBe(0);
    attempts.set('a', 1);
    expect(attempts.get('a')).toBe(1);
    attempts.delete('a');
    expect(attempts.get('a')).toBe(0);
  });
});
