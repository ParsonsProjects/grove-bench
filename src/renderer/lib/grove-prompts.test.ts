import { describe, it, expect } from 'vitest';
import { isGrovePrompt } from '../../shared/grove-prompts.js';
import { CONTINUE_PROMPT } from '../../shared/cut-off.js';
import { followUpPrompt } from '../../shared/follow-ups.js';
import { skillRunPrompt } from '../../shared/skill-schedules.js';
import {
  buildAddressReviewsPrompt, buildCatchUpPrompt, buildConflictsPrompt, buildCreatePrPrompt, buildFixCiPrompt, buildReviewPrPrompt, inLinkedProject,
} from './pr-prompt.js';
import { buildReviewPrompt } from './review-prompt.js';
import { buildCreateSkillPrompt } from './skill-prompt.js';
import type { ReviewComment } from './diff-types.js';

const comment = { filePath: 'a.ts', startLine: 1, endLine: 1, side: 'new', snippet: 'x', body: 'Rename this' } as unknown as ReviewComment;

describe('isGrovePrompt', () => {
  it.each([
    ['Create pull request', buildCreatePrPrompt('feat/x', 'main')],
    ['Resolve conflicts', buildConflictsPrompt({ number: 4, baseRefName: 'main' }, 'feat/x')],
    ['one commit behind', buildCatchUpPrompt('feat/x', { ahead: 0, behind: 1 })],
    ['some commits behind', buildCatchUpPrompt('feat/x', { ahead: 0, behind: 0, unfetched: true })],
    ['diverged', buildCatchUpPrompt('feat/x', { ahead: 2, behind: 3 })],
    ['Review a pull request', buildReviewPrPrompt({ number: 7, title: 'Add "x"', author: 'octocat' })],
    ['Fix CI', buildFixCiPrompt({ number: 4, url: 'https://github.com/o/r/pull/4', failingChecks: ['test'], failingRuns: [] }, 'feat/x')],
    ['Address reviews', buildAddressReviewsPrompt(4, 'feat/x', [])],
    ['one review comment', buildReviewPrompt([comment])],
    ['two review comments', buildReviewPrompt([comment, { ...comment, startLine: 2, endLine: 2 }])],
    ['a linked project', inLinkedProject(buildCreatePrPrompt('feat/x', 'main'), 'api', 'C:/dev/api')],
    ['a skill run', skillRunPrompt({ skill: 'triage', note: 'The top issue' })],
    ['Ask agent', buildCreateSkillPrompt({ name: 'x', description: 'd', scope: 'project' })],
    ['a follow-up', followUpPrompt({ id: 'f1', title: 'Tidy the parser', details: 'It has two of them.', fromLabel: 'Parser' })],
    ['Continue', CONTINUE_PROMPT],
  ])('knows Grove wrote it: %s', (_name, prompt) => {
    expect(isGrovePrompt(prompt)).toBe(true);
  });

  it('leaves what the user typed, also when it is about the same things', () => {
    for (const typed of ['Create a pull request for this branch', 'Fix the failing CI on PR #4', 'Review pull request #7', 'Address the review feedback', 'Resolve the conflicts with main']) {
      expect(isGrovePrompt(typed)).toBe(false);
    }
  });
});
