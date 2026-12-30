import { describe, it, expect } from 'vitest';
import { envNameProblem } from './env-name.js';

describe('envNameProblem', () => {
  it('takes the names programs read, and says what is wrong with others', () => {
    for (const name of ['KIRO_API_KEY', '_x', 'path2']) expect(envNameProblem(name), name).toBeNull();
    expect(envNameProblem('')).toMatch(/Type/);
    for (const name of ['2FA', 'A B', 'KEY=1', 'my-key', 'A\nB']) expect(envNameProblem(name), name).toMatch(/only letters/);
  });
});
