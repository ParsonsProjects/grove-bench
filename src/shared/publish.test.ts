import { describe, expect, it } from 'vitest';
import { repoNameFor, repoNameProblem } from './publish.js';

describe('a repository name', () => {
  it("comes from the folder's, with what GitHub doesn't take as a dash", () => {
    expect(repoNameFor('grove-bench')).toBe('grove-bench');
    expect(repoNameFor('My app (new)')).toBe('My-app-new');
    expect(repoNameFor('site.git')).toBe('site');
    expect(repoNameFor('日本')).toBe('');
  });

  it('is refused when GitHub would change or refuse it', () => {
    for (const fine of ['app', '.github', 'a_b-c.d', 'x'.repeat(100)]) expect(repoNameProblem(fine), fine).toBeNull();
    for (const bad of ['', 'my app', 'owner/app', '..', 'app.git', '-é', 'x'.repeat(101)]) expect(repoNameProblem(bad), bad).toBeTruthy();
  });
});
