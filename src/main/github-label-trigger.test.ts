import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./gh.js', () => ({
  labelledIssues: vi.fn(),
  issueLabelledEvent: vi.fn(),
  canTriage: vi.fn(),
  ghOffline: vi.fn(() => false),
  ghRateLimited: vi.fn(() => false),
  ghReason: vi.fn((e: unknown) => (e instanceof Error ? e.message : String(e))),
}));
vi.mock('./follow-ups.js', () => ({ addFollowUp: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import { canTriage, ghOffline, issueLabelledEvent, labelledIssues, type LabelledIssue } from './gh.js';
import { addFollowUp } from './follow-ups.js';
import { GITHUB_READ_ERROR, pollGithubLabels, resetGithubLabelTriggerForTests } from './github-label-trigger.js';
import { GITHUB_POLL_MS, type SkillSchedule } from '../shared/skill-schedules.js';

const SET_AT = Date.parse('2026-12-10T00:00:00Z');
const NOW = Date.parse('2026-12-20T12:00:00Z');

const automation = (over: Partial<SkillSchedule> = {}): SkillSchedule => ({
  id: 'a1', repoPath: '/repo', agentId: 'claude-code', skill: 'work-issue', note: '', start: 'new', permissionMode: '',
  trigger: { kind: 'githubLabel', label: 'agent-ready' }, timing: { kind: 'every', hours: 4 }, maxOpen: 2, paused: false,
  scheduledFrom: SET_AT, checkedThrough: SET_AT, sessionIds: [], ...over,
});

const issue = (n: number, over: Partial<LabelledIssue> = {}): LabelledIssue => ({
  repo: 'acme/app', number: n, title: `Issue ${n}`, body: `Body ${n}`, url: `https://github.com/acme/app/issues/${n}`,
  author: 'outsider', updatedAt: '2026-12-20T10:00:00Z', ...over,
});

const labelled = (actor: string, at: number) => ({ actor, at });

beforeEach(() => {
  vi.clearAllMocks();
  resetGithubLabelTriggerForTests();
  vi.mocked(ghOffline).mockReturnValue(false);
  vi.mocked(canTriage).mockImplementation(async (_repo, login) => login === 'maintainer');
});

describe('pollGithubLabels', () => {
  it('adds an issue labelled after the trigger was set, by someone who can triage, whoever wrote it', async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(12)]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('maintainer', SET_AT + 1000));
    const updates = await pollGithubLabels([automation()], NOW);
    expect(labelledIssues).toHaveBeenCalledWith('/repo', 'agent-ready', SET_AT);
    expect(addFollowUp).toHaveBeenCalledWith({
      repoPath: '/repo', title: 'Issue 12', details: 'Body 12', priority: 'normal',
      source: { kind: 'github', key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12', number: 12, author: 'outsider', labelledBy: 'maintainer', automationId: 'a1' },
    });
    expect(updates).toEqual([{ id: 'a1', imported: ['acme/app#12'] }]);
  });

  it('leaves alone an issue that got the label before the trigger was set', async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(3)]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('maintainer', SET_AT - 1000));
    expect(await pollGithubLabels([automation()], NOW)).toEqual([]);
    expect(addFollowUp).not.toHaveBeenCalled();
    // Looked at once: not again until the issue changes.
    await pollGithubLabels([automation()], NOW + GITHUB_POLL_MS);
    expect(issueLabelledEvent).toHaveBeenCalledTimes(1);
    vi.mocked(labelledIssues).mockResolvedValue([issue(3, { updatedAt: '2026-12-21T09:00:00Z' })]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('maintainer', NOW + GITHUB_POLL_MS));
    await pollGithubLabels([automation()], NOW + 2 * GITHUB_POLL_MS);
    expect(addFollowUp).toHaveBeenCalledTimes(1);
  });

  it("notes and skips an issue labelled by someone who can't triage, asking about each person once", async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(4), issue(5)]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('bot[bot]', SET_AT + 1));
    const updates = await pollGithubLabels([automation()], NOW);
    expect(addFollowUp).not.toHaveBeenCalled();
    expect(canTriage).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([{
      id: 'a1', imported: [],
      outcome: { skipped: "issue #4 (labelled by @bot[bot]), #5 (labelled by @bot[bot]) got the label from someone who can't triage the repository, so it wasn't added" },
    }]);
  });

  it('never adds an issue it added before', async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(12)]);
    expect(await pollGithubLabels([automation({ importedIssues: ['acme/app#12'] })], NOW)).toEqual([]);
    expect(issueLabelledEvent).not.toHaveBeenCalled();
  });

  it('asks each automation every GITHUB_POLL_MS, and not a paused one or one on another trigger', async () => {
    vi.mocked(labelledIssues).mockResolvedValue([]);
    const timed = automation({ id: 't', trigger: { kind: 'timing' } });
    const paused = automation({ id: 'p', paused: true });
    await pollGithubLabels([automation(), timed, paused], NOW);
    expect(labelledIssues).toHaveBeenCalledTimes(1);
    await pollGithubLabels([automation()], NOW + GITHUB_POLL_MS - 1);
    expect(labelledIssues).toHaveBeenCalledTimes(1);
    await pollGithubLabels([automation()], NOW + GITHUB_POLL_MS);
    expect(labelledIssues).toHaveBeenCalledTimes(2);
  });

  it('waits while GitHub is known to be down, and asks next time', async () => {
    vi.mocked(ghOffline).mockReturnValue(true);
    await pollGithubLabels([automation()], NOW);
    expect(labelledIssues).not.toHaveBeenCalled();
    vi.mocked(ghOffline).mockReturnValue(false);
    vi.mocked(labelledIssues).mockResolvedValue([]);
    await pollGithubLabels([automation()], NOW + 60_000);
    expect(labelledIssues).toHaveBeenCalledTimes(1);
  });

  it('notes why it couldn\'t read GitHub once, and takes it away once it can', async () => {
    vi.mocked(labelledIssues).mockRejectedValue(new Error('not a git repository'));
    const failed = await pollGithubLabels([automation()], NOW);
    const error = `${GITHUB_READ_ERROR}: not a git repository`;
    expect(failed).toEqual([{ id: 'a1', imported: [], outcome: { error } }]);
    // The same error isn't noted again.
    expect(await pollGithubLabels([automation({ lastOutcome: { at: NOW, error } })], NOW + GITHUB_POLL_MS)).toEqual([]);
    vi.mocked(labelledIssues).mockResolvedValue([]);
    expect(await pollGithubLabels([automation({ lastOutcome: { at: NOW, error } })], NOW + 2 * GITHUB_POLL_MS))
      .toEqual([{ id: 'a1', imported: [], outcome: null }]);
  });

  it("stops at a follow-up it can't add, keeping the ones added before", async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(1), issue(2)]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('maintainer', SET_AT + 1));
    vi.mocked(addFollowUp).mockReturnValueOnce({ followUp: {} as never, existing: false }).mockImplementationOnce(() => {
      throw new Error('This project already has 100 open follow-ups.');
    });
    expect(await pollGithubLabels([automation()], NOW)).toEqual([{
      id: 'a1', imported: ['acme/app#1'],
      outcome: { error: "Issue #2 wasn't added as a follow-up: This project already has 100 open follow-ups." },
    }]);
  });

  it('gives an empty issue a line saying so', async () => {
    vi.mocked(labelledIssues).mockResolvedValue([issue(9, { body: '  ' })]);
    vi.mocked(issueLabelledEvent).mockResolvedValue(labelled('maintainer', SET_AT + 1));
    await pollGithubLabels([automation()], NOW);
    expect(vi.mocked(addFollowUp).mock.calls[0][0].details).toBe('(The issue has no description.)');
  });
});
