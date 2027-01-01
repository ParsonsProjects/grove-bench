import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// gh runs in the agent host (runInAgentHost), never in the git host or this
// process: execa is mocked only to see that nothing reaches it.
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('./process-host-run.js', () => ({ runInAgentHost: vi.fn() }));
// The project's remote, which git reads: pr-heads.test.ts has the real one.
const remoteHost = vi.hoisted(() => vi.fn<(repoPath: string) => Promise<string | null>>());
vi.mock('./pr-heads.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./pr-heads.js')>()), remoteHost }));

import { execa } from 'execa';
import { runInAgentHost } from './process-host-run.js';
import { PR_MADE_UNREAD } from '../shared/types.js';
import type { ProcessResult } from './process-host-protocol.js';
import { gh, ghVersion, ghAuthenticated, ghLogin, recheckGhLogin, resetGhLoginCacheForTests, resetGhOfflineCooldownForTests, ghOffline, ghRateLimited, isNetworkError, isRateLimitError, summarizeChecks, failingCheckNames, failingActionsRuns, latestChecks, resetPrFieldsForTests, commentSignature, prStatus, prList, prsForBranches, sortPrs, prCreate, ghCreateRepo, ghEmptyRepo, ghGitProtocol, ghRepoOwners, prReviewComments, prDetails, parseOpenPrs, openPrs, reviewRequestedPrs, prJobLog, prRerunFailed, prFilePatches, prSubmitReview, GH_LOGIN_FRESH_MS, GH_LOG_TIMEOUT_MS, GH_RERUN_TIMEOUT_MS, GH_TIMEOUT_MS, GH_OFFLINE_MESSAGE, GH_OFFLINE_COOLDOWN_MS, GH_RATE_LIMITED_MESSAGE, GH_RATE_LIMIT_COOLDOWN_MS, GH_RATE_LIMIT_MAX_COOLDOWN_MS } from './gh.js';

const mockRun = vi.mocked(runInAgentHost);
/** What runInAgentHost resolves with when gh prints `stdout` and exits 0. */
const printed = (stdout: string): ProcessResult => ({ stdout, stderr: '', exitCode: 0, failed: false, timedOut: false });

/** How a gh call that only reads runs: found on PATH as execa found it, and
 *  run once more if the agent host dies under it. */
const READS = { timeout: GH_TIMEOUT_MS, findCommand: true, idempotent: true };
/** How one that changes something runs: never twice. */
const WRITES = { timeout: GH_TIMEOUT_MS, findCommand: true };

/** An error shaped as runInAgentHost rejects with when gh exits non-zero. */
function exited(code: number, stderr: string, stdout = '') {
  return Object.assign(new Error(`Command failed with exit code ${code}: gh ...\n\n${stderr}`), {
    shortMessage: `Command failed with exit code ${code}: gh ...`, exitCode: code, stderr, stdout, failed: true, timedOut: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRun.mockReset();
  remoteHost.mockReset().mockResolvedValue(null);
  resetGhLoginCacheForTests();
  resetGhOfflineCooldownForTests();
  resetPrFieldsForTests();
});

afterEach(() => {
  expect(execa).not.toHaveBeenCalled();
});

describe('gh()', () => {
  it('runs gh in the agent host with its args, cwd and time limit, and returns its output', async () => {
    mockRun.mockResolvedValue({ stdout: '[]', stderr: '', exitCode: 0, failed: false, timedOut: false });
    expect(await gh(['pr', 'list', '--head', 'b'], '/repo')).toBe('[]');
    expect(mockRun).toHaveBeenCalledWith('gh', ['pr', 'list', '--head', 'b'], { cwd: '/repo', ...READS });
  });

  it('marks only the calls that read idempotent', async () => {
    mockRun.mockResolvedValue({ stdout: '', stderr: '', failed: false, timedOut: false });
    await gh(['api', 'user']);
    await gh(['pr', 'view', '7', '--json', 'headRefOid'], '/repo');
    await gh(['pr', 'create', '--head', 'b', '--title', 'T', '--body', ''], '/repo');
    await gh(['api', '-X', 'POST', 'repos/{owner}/{repo}/pulls/7/reviews', '--input', '-'], '/repo', '{}');
    expect(mockRun.mock.calls.map(([, args, options]) => [args[0], args[1], options?.idempotent === true])).toEqual([
      ['api', 'user', true],
      ['pr', 'view', true],
      ['pr', 'create', false],
      ['api', '-X', false],
    ]);
  });

  it("hands `input` to gh's stdin", async () => {
    mockRun.mockResolvedValue({ stdout: '{}', stderr: '', failed: false, timedOut: false });
    await gh(['api', '-X', 'POST', 'repos/{owner}/{repo}/pulls/7/reviews', '--input', '-'], '/repo', '{"event":"APPROVE"}');
    expect(mockRun).toHaveBeenCalledWith(
      'gh',
      ['api', '-X', 'POST', 'repos/{owner}/{repo}/pulls/7/reviews', '--input', '-'],
      { cwd: '/repo', ...WRITES, input: '{"event":"APPROVE"}' },
    );
  });

  it('rejects with the error runInAgentHost gives, fields and all', async () => {
    const error = exited(1, 'gh: Not Found (HTTP 404)', '{"message":"Not Found"}');
    mockRun.mockRejectedValue(error);
    await expect(gh(['api', 'repos/o/r'])).rejects.toBe(error);
  });
});

describe('what callers make of gh failing, as runInAgentHost reports it', () => {
  it('gh not installed: no version', async () => {
    // The agent host reports a command it can't find as Node does, on
    // Windows too (createSpawnRunner).
    mockRun.mockRejectedValue(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT', syscall: 'spawn gh', path: 'gh' }));
    expect(await ghVersion()).toBeNull();
  });

  it('not signed in: not authenticated, and no login', async () => {
    mockRun.mockRejectedValue(exited(1, 'You are not logged into any GitHub hosts. To log in, run: gh auth login'));
    expect(await ghAuthenticated()).toBe(false);
    expect(await ghLogin()).toBeNull();
    // Not a network failure: nothing backs off.
    expect(ghOffline()).toBe(false);
  });

  it('no PR for the branch: null, not an error', async () => {
    mockRun.mockRejectedValue(exited(1, 'no pull requests found for branch "feat/x"'));
    expect(await prStatus('/repo', 'feat/x')).toBeNull();
    expect(ghOffline()).toBe(false);
  });

  it('timed out (its tree killed): a network failure, so the sweep backs off', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error(`Command timed out after ${GH_TIMEOUT_MS} milliseconds: gh pr view feat/x`), {
      shortMessage: `Command timed out after ${GH_TIMEOUT_MS} milliseconds: gh pr view feat/x`, stdout: '', stderr: '', failed: true, timedOut: true,
    }));
    await expect(prStatus('/repo', 'feat/x')).rejects.toThrow(/^gh pr view failed: Command timed out after 30000 milliseconds/);
    expect(ghOffline()).toBe(true);
  });
});

describe('ghVersion()', () => {
  it('parses the version from gh --version output', async () => {
    mockRun.mockResolvedValue(printed('gh version 2.40.1 (2023-12-13)\nhttps://github.com/cli/cli/releases/tag/v2.40.1'));
    expect(await ghVersion()).toBe('2.40.1');
    expect(mockRun).toHaveBeenCalledWith('gh', ['--version'], READS);
  });

  it('returns null when gh is not installed', async () => {
    mockRun.mockRejectedValue(new Error('not found'));
    expect(await ghVersion()).toBeNull();
  });
});

describe('ghAuthenticated()', () => {
  it('returns true when gh auth status exits cleanly', async () => {
    mockRun.mockResolvedValue(printed(''));
    expect(await ghAuthenticated()).toBe(true);
    expect(mockRun).toHaveBeenCalledWith('gh', ['auth', 'status'], READS);
  });

  it('returns false when gh auth status fails', async () => {
    mockRun.mockRejectedValue(new Error('not logged in'));
    expect(await ghAuthenticated()).toBe(false);
  });
});

describe('ghLogin()', () => {
  it('returns and caches the authenticated login', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({ login: 'alan' })));
    expect(await ghLogin()).toBe('alan');
    expect(await ghLogin()).toBe('alan');
    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  it('returns null without caching when gh fails, then succeeds later', async () => {
    mockRun.mockRejectedValueOnce(new Error('not logged in'));
    expect(await ghLogin()).toBeNull();
    mockRun.mockResolvedValueOnce(printed(JSON.stringify({ login: 'alan' })));
    expect(await ghLogin()).toBe('alan');
  });

  it('notices another account after a while, or once the window is back, and keeps the last one while it can\'t ask', async () => {
    vi.useFakeTimers();
    try {
      const account = (login: string) => mockRun.mockResolvedValue(printed(JSON.stringify({ login })));
      account('personal');
      expect(await ghLogin()).toBe('personal');
      account('work');
      expect(await ghLogin()).toBe('personal');
      vi.advanceTimersByTime(GH_LOGIN_FRESH_MS);
      expect(await ghLogin()).toBe('work');
      account('personal');
      recheckGhLogin();
      expect(await ghLogin()).toBe('personal');
      recheckGhLogin();
      mockRun.mockRejectedValue(new Error('not logged in'));
      expect(await ghLogin()).toBe('personal');
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks each host for its own account', async () => {
    mockRun.mockImplementation(async (_cmd, args) => printed(JSON.stringify({ login: args[args.indexOf('--hostname') + 1] === 'ghe.corp.io' ? 'alan_corp' : 'alan' })));
    expect(await ghLogin()).toBe('alan');
    expect(await ghLogin('ghe.corp.io')).toBe('alan_corp');
    expect(mockRun.mock.calls.map(([, args]) => args)).toEqual([['api', 'user'], ['api', '--hostname', 'ghe.corp.io', 'user']]);
  });

  it('takes what an account wrote before the switch as its own still', async () => {
    for (const login of ['personal', 'work']) {
      mockRun.mockResolvedValue(printed(JSON.stringify({ login })));
      recheckGhLogin();
      await ghLogin();
    }
    const by = (login: string) => ({ id: login, author: { login } });
    expect(commentSignature([by('personal'), by('work'), by('alice')], [], 'work')).toEqual(['c:alice']);
    // On another host it's somebody else's name.
    expect(commentSignature([by('personal'), by('work'), by('alan_corp')], [], 'alan_corp', 'ghe.corp.io')).toEqual(['c:personal', 'c:work']);
  });
});

describe('summarizeChecks()', () => {
  it('returns null for a missing or empty rollup', () => {
    expect(summarizeChecks(undefined)).toBeNull();
    expect(summarizeChecks(null)).toBeNull();
    expect(summarizeChecks([])).toBeNull();
  });

  it('counts CheckRun conclusions, and a skipped check as skipped', () => {
    const rollup = [
      { conclusion: 'SUCCESS', status: 'COMPLETED' },
      { conclusion: 'FAILURE', status: 'COMPLETED' },
      { conclusion: 'SKIPPED', status: 'COMPLETED' },
      { conclusion: '', status: 'IN_PROGRESS' },
    ];
    expect(summarizeChecks(rollup)).toEqual({ total: 4, passed: 1, failed: 1, pending: 1, skipped: 1 });
  });

  it('counts StatusContext states', () => {
    const rollup = [
      { state: 'SUCCESS' },
      { state: 'ERROR' },
      { state: 'PENDING' },
    ];
    expect(summarizeChecks(rollup)).toEqual({ total: 3, passed: 1, failed: 1, pending: 1 });
  });
});

describe('prStatus()', () => {
  it('returns the parsed PR view', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({
        number: 42,
        url: 'https://github.com/o/r/pull/42',
        state: 'OPEN',
        isDraft: false,
        title: 'Add feature',
        reviewDecision: 'APPROVED',
        statusCheckRollup: [{ conclusion: 'SUCCESS' }],
      })));

    const result = await prStatus('/repo', 'feat/x');
    expect(mockRun).toHaveBeenCalledWith(
      'gh',
      ['pr', 'view', 'feat/x', '--json', 'number,url,state,isDraft,title,reviewDecision,statusCheckRollup,headRefOid,comments,reviews,headRefName,baseRefName,author,closedAt,mergeStateStatus,autoMergeRequest,reviewRequests,isCrossRepository,headRepository,headRepositoryOwner'],
      { cwd: '/repo', ...READS },
    );
    expect(result).toEqual({
      number: 42,
      url: 'https://github.com/o/r/pull/42',
      state: 'OPEN',
      isDraft: false,
      title: 'Add feature',
      reviewDecision: 'APPROVED',
      checks: { total: 1, passed: 1, failed: 0, pending: 0 },
      failingChecks: [],
      passedChecks: [{ name: 'check' }],
      commentSignature: [],
    });
  });

  it('names the checks that passed, with how long they ran, and those skipped', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({ number: 1, url: 'u', state: 'OPEN', statusCheckRollup: [
      { name: 'lint', conclusion: 'SUCCESS', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:00:22Z' },
      { name: 'deploy', conclusion: 'SKIPPED', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:00:00Z' },
      { name: 'e2e', conclusion: 'FAILURE' },
    ] })));
    expect((await prStatus('/repo', 'b'))?.passedChecks).toEqual([{ name: 'lint', seconds: 22 }, { name: 'deploy', skipped: true }]);
  });

  it('carries head SHA, failing check names, and the comment signature', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({
        number: 43,
        url: 'u',
        state: 'OPEN',
        headRefOid: 'abc123',
        statusCheckRollup: [
          { name: 'test', conclusion: 'FAILURE' },
          { name: 'lint', conclusion: 'SUCCESS' },
        ],
        comments: [{ id: 'C1', author: { login: 'alice' } }],
        reviews: [
          { id: 'R1', state: 'CHANGES_REQUESTED' },
          { id: 'R2', state: 'PENDING' },
        ],
      })));

    const result = await prStatus('/repo', 'feat/x');
    expect(result?.headSha).toBe('abc123');
    expect(result?.failingChecks).toEqual(['test']);
    expect(result?.commentSignature).toEqual(['c:C1', 'r:R1']);
    expect(result).not.toHaveProperty('failingRuns');
  });

  it('carries the Actions runs behind failing checks', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({
        number: 44,
        url: 'https://github.com/o/r/pull/44',
        statusCheckRollup: [
          { name: 'test', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/123/job/456' },
          { context: 'codecov/patch', state: 'FAILURE', targetUrl: 'https://codecov.io/x' },
        ],
      })));

    const result = await prStatus('/repo', 'feat/x');
    expect(result?.failingRuns).toEqual([{ repo: 'o/r', runId: '123', jobs: [{ id: '456', name: 'test' }] }]);
    expect(result?.otherFailingChecks).toEqual(['codecov/patch']);
  });

  it("takes a reviewer's standing request for changes, whatever GitHub decides by the branch's rules", async () => {
    const decision = async (reviewDecision: string | null, ...reviews: [string, string][]) => {
      mockRun.mockResolvedValue(printed(JSON.stringify({
        number: 7, url: 'https://github.com/o/r/pull/7', author: { login: 'me' }, reviewDecision,
        reviews: reviews.map(([login, state], i) => ({ id: `R${i}`, author: { login }, state })),
      })));
      return (await prStatus('/repo', 'feat'))?.reviewDecision;
    };
    // No review is required: GitHub decides nothing.
    expect(await decision('', ['alice', 'CHANGES_REQUESTED'])).toBe('CHANGES_REQUESTED');
    expect(await decision(null, ['alice', 'CHANGES_REQUESTED'], ['alice', 'COMMENTED'], ['bob', 'APPROVED'])).toBe('CHANGES_REQUESTED');
    // Approved by one who may, and not by another.
    expect(await decision('APPROVED', ['alice', 'CHANGES_REQUESTED'], ['bob', 'APPROVED'])).toBe('CHANGES_REQUESTED');
    // Taken back, by an approval or a dismissal.
    expect(await decision('', ['alice', 'CHANGES_REQUESTED'], ['alice', 'APPROVED'])).toBe('');
    expect(await decision('', ['alice', 'DISMISSED'])).toBe('');
  });

  it('carries GitHub\'s merge verdict, auto-merge, reviewers, requested reviewers and running checks', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({
        number: 45,
        url: 'https://github.com/o/r/pull/45',
        mergeStateStatus: 'BLOCKED',
        autoMergeRequest: { mergeMethod: 'SQUASH', enabledAt: '2026-11-01T10:00:00Z' },
        author: { login: 'me' },
        reviews: [
          { author: { login: 'alice' }, state: 'CHANGES_REQUESTED' },
          { author: { login: 'bob' }, state: 'APPROVED' },
          // A comment after a request for changes doesn't take it back.
          { author: { login: 'alice' }, state: 'COMMENTED' },
          // A dismissed approval no longer counts; the comment does.
          { author: { login: 'carol' }, state: 'APPROVED' },
          { author: { login: 'carol' }, state: 'DISMISSED' },
          { author: { login: 'carol' }, state: 'COMMENTED' },
          { author: { login: 'dave' }, state: 'PENDING' },
          { author: {}, state: 'APPROVED' },
          // The PR's author and the gh account: the agent answering reviews.
          { author: { login: 'me' }, state: 'COMMENTED' },
          { author: { login: 'gh-user' }, state: 'COMMENTED' },
        ],
        reviewRequests: [{ __typename: 'User', login: 'erin' }, { __typename: 'Team', name: 'api-team', slug: 'org/api-team' }],
        statusCheckRollup: [
          { name: 'e2e', status: 'IN_PROGRESS', conclusion: '', workflowName: 'CI' },
          { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', workflowName: 'CI' },
        ],
      })));

    const result = await prStatus('/repo', 'feat/x', 'gh-user');
    expect(result).toMatchObject({
      mergeState: 'blocked',
      autoMerge: true,
      reviewers: [{ login: 'alice', state: 'changes_requested' }, { login: 'bob', state: 'approved' }, { login: 'carol', state: 'commented' }],
      requestedReviewers: ['erin', 'api-team'],
      runningChecks: ['e2e'],
    });
  });

  it('leaves the new fields out when GitHub gives none, or a merge state it doesn\'t know', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify({ number: 46, url: 'u', mergeStateStatus: 'SOMETHING_NEW', autoMergeRequest: null, reviews: [], reviewRequests: [] })));
    const result = await prStatus('/repo', 'feat/x');
    for (const key of ['mergeState', 'autoMerge', 'reviewers', 'requestedReviewers', 'runningChecks']) expect(result).not.toHaveProperty(key);
  });

  it('asks again without the merge fields when this gh doesn\'t know them, and from then on', async () => {
    mockRun
      .mockRejectedValueOnce(exited(1, 'Unknown JSON field: "autoMergeRequest"\nAvailable fields:\n  additions'))
      .mockResolvedValueOnce(printed(JSON.stringify({ number: 47, url: 'u' })))
      .mockResolvedValueOnce(printed(JSON.stringify([])));

    await expect(prStatus('/repo', 'feat/x')).resolves.toMatchObject({ number: 47 });
    await prList('/repo', 'feat/x');

    const fields = mockRun.mock.calls.map(([, args]) => args.at(-1));
    expect(fields[0]).toContain('mergeStateStatus');
    expect(fields[1]).toBe('number,url,state,isDraft,title,reviewDecision,statusCheckRollup,headRefOid,comments,reviews,headRefName,baseRefName,author,closedAt');
    expect(fields[2]).toBe(fields[1]);
  });

  it('does not drop the merge fields for other failures', async () => {
    mockRun.mockRejectedValueOnce(exited(1, 'HTTP 502: Bad Gateway'));
    await expect(prStatus('/repo', 'feat/x')).rejects.toThrow(/Bad Gateway/);
    mockRun.mockResolvedValueOnce(printed(JSON.stringify({ number: 48, url: 'u' })));
    await prStatus('/repo', 'feat/x');
    expect(mockRun.mock.calls[1][1].at(-1)).toContain('mergeStateStatus');
  });

  it('returns null when no PR exists for the branch', async () => {
    mockRun.mockRejectedValue(new Error('no pull requests found'));
    expect(await prStatus('/repo', 'feat/x')).toBeNull();
  });

  it('recognises the no-PR message on stderr as well as the error message', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error('Command failed'), { stderr: 'no pull requests found for branch "feat/x"' }));
    expect(await prStatus('/repo', 'feat/x')).toBeNull();
  });

  it('throws on any other gh failure so the caller keeps its last snapshot', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error('Command timed out'), { stderr: 'error connecting to api.github.com' }));
    await expect(prStatus('/repo', 'feat/x')).rejects.toThrow(/gh pr view failed: error connecting/);
  });

  it('returns null on malformed output', async () => {
    mockRun.mockResolvedValue(printed('not json'));
    expect(await prStatus('/repo', 'feat/x')).toBeNull();
  });
});

describe('prList()', () => {
  const FIELDS = 'number,url,state,isDraft,title,reviewDecision,statusCheckRollup,headRefOid,comments,reviews,headRefName,baseRefName,author,closedAt,mergeStateStatus,autoMergeRequest,reviewRequests,isCrossRepository,headRepository,headRepositoryOwner';

  it('lists every PR for the head branch, in any state, with head and base names', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify([
        { number: 50, url: 'u50', state: 'OPEN', headRefName: 'feat/x', baseRefName: 'main', statusCheckRollup: [] },
        { number: 41, url: 'u41', state: 'MERGED', headRefName: 'feat/x', baseRefName: 'release' },
      ])));

    const result = await prList('/repo', 'feat/x');
    expect(mockRun).toHaveBeenCalledWith(
      'gh',
      ['pr', 'list', '--head', 'feat/x', '--state', 'all', '--limit', '20', '--json', FIELDS],
      { cwd: '/repo', ...READS },
    );
    expect(result.map((pr) => [pr.number, pr.state, pr.headRefName, pr.baseRefName])).toEqual([
      [50, 'OPEN', 'feat/x', 'main'],
      [41, 'MERGED', 'feat/x', 'release'],
    ]);
  });

  it('returns an empty list when the branch has no PRs', async () => {
    mockRun.mockResolvedValue(printed('[]'));
    expect(await prList('/repo', 'feat/x')).toEqual([]);
  });

  it('says whether the gh account opened each PR, only when its login is known', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify([
        { number: 2, url: 'u2', author: { login: 'alan' } },
        { number: 3, url: 'u3', author: { login: 'grace' } },
      ])));
    expect((await prList('/repo', 'feat/x', 'alan')).map((pr) => pr.viewerIsAuthor)).toEqual([true, false]);
    expect((await prList('/repo', 'feat/x', null)).map((pr) => pr.viewerIsAuthor)).toEqual([undefined, undefined]);
  });

  it('reads an open PR by itself when the list may have left some of it out', async () => {
    const passed = Array.from({ length: 100 }, (_, i) => ({ name: `c${i}`, conclusion: 'SUCCESS' }));
    const long = { number: 50, url: 'u50', state: 'OPEN', statusCheckRollup: passed };
    mockRun.mockImplementation(async (_cmd, args) => printed(JSON.stringify(args[1] === 'view'
      ? { ...long, statusCheckRollup: [...passed, { name: 'e2e', conclusion: 'FAILURE' }] }
      : [long, { ...long, number: 41, state: 'MERGED' }, { ...long, number: 40, statusCheckRollup: passed.slice(1) }])));
    expect((await prList('/repo', 'feat/x')).map((pr) => pr.checks?.failed)).toEqual([1, 0, 0]);
    expect(mockRun.mock.calls.slice(1).map(([, args]) => args.slice(0, 3))).toEqual([['pr', 'view', '50']]);
  });

  it('drops entries that are not PRs and tolerates malformed output', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify([{ number: 1, url: 'u' }, { title: 'no number' }, null])));
    expect((await prList('/repo', 'feat/x')).map((pr) => pr.number)).toEqual([1]);
    mockRun.mockResolvedValue(printed('not json'));
    expect(await prList('/repo', 'feat/x')).toEqual([]);
  });

  it('throws on a gh failure so the caller keeps its last snapshot', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error('Command failed'), { stderr: 'error connecting to api.github.com' }));
    await expect(prList('/repo', 'feat/x')).rejects.toThrow(/gh pr list failed: error connecting/);
  });
});

describe('offline cooldown', () => {
  const netFail = () => Object.assign(new Error('Command failed'), { stderr: 'error connecting to api.github.com' });

  it('classifies connection, DNS, and timeout failures as network failures', () => {
    expect(isNetworkError(netFail())).toBe(true);
    expect(isNetworkError(Object.assign(new Error('Command timed out after 30000 milliseconds'), { timedOut: true }))).toBe(true);
    expect(isNetworkError(Object.assign(new Error('boom'), { code: 'ENOTFOUND' }))).toBe(true);
    expect(isNetworkError(new Error(`gh pr list failed: ${GH_OFFLINE_MESSAGE}`))).toBe(true);
    expect(isNetworkError(new Error('no pull requests found'))).toBe(false);
    expect(isNetworkError(Object.assign(new Error('Command failed'), { stderr: 'gh auth login required' }))).toBe(false);
  });

  it('skips gh entirely for the next calls after a network failure', async () => {
    mockRun.mockRejectedValue(netFail());
    await expect(prList('/repo', 'feat/x')).rejects.toThrow(/error connecting/);
    expect(ghOffline()).toBe(true);

    mockRun.mockClear();
    await expect(prList('/repo', 'feat/y')).rejects.toThrow(GH_OFFLINE_MESSAGE);
    await expect(prStatus('/repo', 'feat/z')).rejects.toThrow(GH_OFFLINE_MESSAGE);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('stops a whole sweep at the first branch instead of timing out on each', async () => {
    mockRun.mockRejectedValue(netFail());
    await expect(prsForBranches('/repo', ['a', 'b', 'c'])).rejects.toThrow();
    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  it('leaves the projects on another host alone', async () => {
    remoteHost.mockImplementation(async (repoPath) => (repoPath === '/ghe' ? 'ghe.corp.io' : 'github.com'));
    mockRun.mockImplementation(async (_cmd, _args, options) => {
      if (options?.cwd === '/ghe') throw netFail();
      return printed('[]');
    });
    await expect(prList('/ghe', 'feat/x')).rejects.toThrow(/error connecting/);
    expect(await prList('/repo', 'feat/x')).toEqual([]);
    // Nor does one that answers say the other is back.
    await expect(prList('/ghe', 'feat/x')).rejects.toThrow(GH_OFFLINE_MESSAGE);
    expect([ghOffline(), ghOffline('ghe.corp.io')]).toEqual([false, true]);
  });

  it('does not back off for a failure that is not the network', async () => {
    mockRun.mockRejectedValue(new Error('no pull requests found'));
    expect(await prStatus('/repo', 'feat/x')).toBeNull();
    expect(ghOffline()).toBe(false);
  });

  it('tries again once the cooldown expires, and a success reopens it', async () => {
    vi.useFakeTimers();
    try {
      mockRun.mockRejectedValue(netFail());
      await expect(prList('/repo', 'feat/x')).rejects.toThrow();
      expect(ghOffline()).toBe(true);

      vi.advanceTimersByTime(GH_OFFLINE_COOLDOWN_MS + 1);
      mockRun.mockReset();
      mockRun.mockResolvedValue(printed('[]'));
      expect(await prList('/repo', 'feat/x')).toEqual([]);
      expect(mockRun).toHaveBeenCalledTimes(1);
      expect(ghOffline()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still attempts a user-initiated PR create while the cooldown holds', async () => {
    mockRun.mockRejectedValue(netFail());
    await expect(prList('/repo', 'feat/x')).rejects.toThrow();
    expect(ghOffline()).toBe(true);

    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce(printed('https://github.com/o/r/pull/9'))
      .mockResolvedValueOnce(printed(JSON.stringify({ number: 9, url: 'u' })));
    expect((await prCreate('/repo', 'feat/x', { title: 'T', body: 'B', base: '' })).number).toBe(9);
  });
});

describe('rate-limit back-off', () => {
  const rateLimited = () => Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit exceeded for user ID 1.' });

  it('classifies primary, secondary and HTTP 429 limits, but not other failures', () => {
    expect(isRateLimitError(rateLimited())).toBe(true);
    expect(isRateLimitError(Object.assign(new Error('x'), { stderr: 'You have exceeded a secondary rate limit.' }))).toBe(true);
    expect(isRateLimitError(Object.assign(new Error('x'), { stderr: 'HTTP 429: Too Many Requests' }))).toBe(true);
    expect(isRateLimitError(new Error(`gh pr list failed: ${GH_RATE_LIMITED_MESSAGE}`))).toBe(true);
    expect(isRateLimitError(Object.assign(new Error('x'), { stderr: 'error connecting to api.github.com' }))).toBe(false);
    expect(isRateLimitError(new Error('no pull requests found'))).toBe(false);
  });

  it('ignores the command line, which can hold a PR title', () => {
    const err = Object.assign(new Error('Command failed: gh pr create --title Handle rate limit errors'), { stderr: 'pull request create failed: GraphQL: Head sha can\'t be blank' });
    expect(isRateLimitError(err)).toBe(false);
  });

  it('skips gh for the next calls after a rate-limit hit, without marking GitHub offline', async () => {
    mockRun.mockRejectedValue(rateLimited());
    await expect(prList('/repo', 'feat/x')).rejects.toThrow(/rate limit exceeded/);
    expect(ghRateLimited()).toBe(true);
    expect(ghOffline()).toBe(false);

    mockRun.mockClear();
    await expect(prList('/repo', 'feat/y')).rejects.toThrow(GH_RATE_LIMITED_MESSAGE);
    await expect(prsForBranches('/repo', ['a', 'b'])).rejects.toThrow(GH_RATE_LIMITED_MESSAGE);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('doubles the wait on each further hit, up to the max, and a success resets it', async () => {
    vi.useFakeTimers();
    try {
      mockRun.mockRejectedValue(rateLimited());
      await expect(prList('/repo', 'feat/x')).rejects.toThrow();

      // First wait: the base cooldown.
      vi.advanceTimersByTime(GH_RATE_LIMIT_COOLDOWN_MS - 1);
      expect(ghRateLimited()).toBe(true);
      vi.advanceTimersByTime(2);
      expect(ghRateLimited()).toBe(false);

      // Second hit: twice as long.
      await expect(prList('/repo', 'feat/x')).rejects.toThrow(/rate limit exceeded/);
      vi.advanceTimersByTime(GH_RATE_LIMIT_COOLDOWN_MS * 2 - 1);
      expect(ghRateLimited()).toBe(true);
      vi.advanceTimersByTime(2);
      expect(ghRateLimited()).toBe(false);

      // Many more hits: capped.
      for (let i = 0; i < 10; i++) {
        await expect(prList('/repo', 'feat/x')).rejects.toThrow(/rate limit exceeded/);
        vi.advanceTimersByTime(GH_RATE_LIMIT_MAX_COOLDOWN_MS + 1);
      }
      await expect(prList('/repo', 'feat/x')).rejects.toThrow(/rate limit exceeded/);
      vi.advanceTimersByTime(GH_RATE_LIMIT_MAX_COOLDOWN_MS - 1);
      expect(ghRateLimited()).toBe(true);
      vi.advanceTimersByTime(2);
      expect(ghRateLimited()).toBe(false);

      // A success resets the doubling: the next hit waits the base cooldown again.
      mockRun.mockResolvedValueOnce(printed('[]'));
      expect(await prList('/repo', 'feat/x')).toEqual([]);
      await expect(prList('/repo', 'feat/x')).rejects.toThrow(/rate limit exceeded/);
      vi.advanceTimersByTime(GH_RATE_LIMIT_COOLDOWN_MS + 1);
      expect(ghRateLimited()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still attempts a user-initiated PR create while the back-off holds', async () => {
    mockRun.mockRejectedValue(rateLimited());
    await expect(prList('/repo', 'feat/x')).rejects.toThrow();
    expect(ghRateLimited()).toBe(true);

    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce(printed('https://github.com/o/r/pull/9'))
      .mockResolvedValueOnce(printed(JSON.stringify({ number: 9, url: 'u' })));
    expect((await prCreate('/repo', 'feat/x', { title: 'T', body: 'B', base: '' })).number).toBe(9);
  });
});

describe('sortPrs()', () => {
  it('puts open PRs first, newest first within each group', () => {
    const sorted = sortPrs([
      { number: 40, url: 'u', state: 'MERGED' },
      { number: 44, url: 'u', state: 'OPEN' },
      { number: 47, url: 'u', state: 'CLOSED' },
      { number: 45, url: 'u', state: 'OPEN' },
    ]);
    expect(sorted.map((pr) => pr.number)).toEqual([45, 44, 47, 40]);
  });
});

describe('prsForBranches()', () => {
  it('queries each distinct branch once and merges the results, deduplicated and sorted', async () => {
    mockRun.mockImplementation((_cmd, args) => {
      const head = args[args.indexOf('--head') + 1];
      const rows = head === 'feat/x'
        ? [{ number: 40, url: 'u', state: 'MERGED', headRefName: 'feat/x' }, { number: 45, url: 'u', state: 'OPEN', headRefName: 'feat/x' }]
        : [{ number: 48, url: 'u', state: 'OPEN', headRefName: 'feat/x-part-2' }];
      return Promise.resolve(printed(JSON.stringify(rows)));
    });

    const result = await prsForBranches('/repo', ['feat/x', 'feat/x-part-2', 'feat/x', '']);
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(result.map((pr) => pr.number)).toEqual([48, 45, 40]);
  });

  it('returns an empty list when no branch has a PR', async () => {
    mockRun.mockResolvedValue(printed('[]'));
    expect(await prsForBranches('/repo', ['feat/x'])).toEqual([]);
  });
});

describe('commentSignature()', () => {
  it('changes for an edit by someone in the repository, not for a bot rewriting its comment', () => {
    const sig = (body: string, authorAssociation: string) => commentSignature([{ id: 'C1', author: { login: 'a' }, authorAssociation, body }], [{ id: 'R1', author: { login: 'a' }, authorAssociation, state: 'COMMENTED', body }]);
    expect(sig('Fix this', 'MEMBER')).toEqual(sig('Fix this', 'MEMBER'));
    const [comment, review] = sig('Fix that', 'MEMBER');
    expect(sig('Fix this', 'MEMBER')).not.toContain(comment);
    expect(sig('Fix this', 'MEMBER')).not.toContain(review);
    expect(sig('Coverage 80%', 'NONE')).toEqual(['c:C1', 'r:R1']);
    // What it is of comes first, so an edit can be told from a new one (pr-watch.ts).
    expect([comment, review].map((entry) => entry.split('#')[0])).toEqual(['c:C1', 'r:R1']);
  });

  it('marks a comment hidden on GitHub, whatever it says', () => {
    const comments = [{ id: 'C1', isMinimized: true, authorAssociation: 'MEMBER', body: 'a' }, { id: 'C2', isMinimized: false }];
    expect(commentSignature(comments, [])).toEqual(['c:C1#hidden', 'c:C2']);
  });

  it('excludes the ignored user\'s own comments and reviews', () => {
    const comments = [
      { id: 'C1', author: { login: 'alan' } },
      { id: 'C2', author: { login: 'alice' } },
    ];
    const reviews = [
      { id: 'R1', state: 'COMMENTED', author: { login: 'alan' } },
      { id: 'R2', state: 'APPROVED', author: { login: 'bob' } },
    ];
    expect(commentSignature(comments, reviews, 'alan')).toEqual(['c:C2', 'r:R2']);
    expect(commentSignature(comments, reviews)).toEqual(['c:C1', 'c:C2', 'r:R1', 'r:R2']);
  });
});

describe('failingCheckNames()', () => {
  it('extracts names of failed checks only', () => {
    expect(failingCheckNames([
      { name: 'build', conclusion: 'SUCCESS' },
      { name: 'test', conclusion: 'FAILURE' },
      { context: 'ci/legacy', state: 'ERROR' },
      { conclusion: 'TIMED_OUT' },
    ])).toEqual(['test', 'ci/legacy', 'check']);
  });

  it('returns empty for non-arrays', () => {
    expect(failingCheckNames(undefined)).toEqual([]);
  });
});

describe('failingActionsRuns()', () => {
  const PR = 'https://github.com/Owner/Repo/pull/7';
  const run = (id: string, conclusion = 'FAILURE', repo = 'Owner/Repo', job = `9${id}`) =>
    ({ name: `job-${job}`, conclusion, detailsUrl: `https://github.com/${repo}/actions/runs/${id}/job/${job}` });

  it('lists each failing Actions run once, with its failed jobs', () => {
    expect(failingActionsRuns([
      run('101'), run('101', 'FAILURE', 'Owner/Repo', '8101'), run('101'),
      run('102', 'TIMED_OUT'), run('103', 'SUCCESS'),
    ], PR)).toEqual([
      { repo: 'Owner/Repo', runId: '101', jobs: [{ id: '9101', name: 'job-9101' }, { id: '8101', name: 'job-8101' }] },
      { repo: 'Owner/Repo', runId: '102', jobs: [{ id: '9102', name: 'job-9102' }] },
    ]);
  });

  it('names the workflow, and marks a run with jobs still going', () => {
    const going = { name: 'e2e', conclusion: '', status: 'IN_PROGRESS', detailsUrl: 'https://github.com/Owner/Repo/actions/runs/201/job/3' };
    expect(failingActionsRuns([
      { ...run('201'), workflowName: 'CI' },
      going,
      { ...run('202'), workflowName: '' },
      { ...run('203', 'SUCCESS'), status: 'COMPLETED' },
      { ...going, detailsUrl: 'https://github.com/someone/else/actions/runs/202/job/4' },
    ], PR)).toEqual([
      { repo: 'Owner/Repo', runId: '201', workflow: 'CI', jobs: [{ id: '9201', name: 'job-9201' }], pending: true },
      { repo: 'Owner/Repo', runId: '202', jobs: [{ id: '9202', name: 'job-9202' }] },
    ]);
  });

  it('gives a failed job how long it ran, when GitHub says', () => {
    const timed = { ...run('501'), startedAt: '2026-11-01T10:00:00Z', completedAt: '2026-11-01T10:04:12Z' };
    const queued = { ...run('502'), startedAt: '0001-01-01T00:00:00Z', completedAt: '0001-01-01T00:00:00Z' };
    const [first, second] = failingActionsRuns([timed, queued], PR);
    expect(first.jobs).toEqual([{ id: '9501', name: 'job-9501', seconds: 252 }]);
    expect(second.jobs).toEqual([{ id: '9502', name: 'job-9502' }]);
  });

  it('keeps a check whose link names only the run, as a job with no log', () => {
    expect(failingActionsRuns([{ name: 'build', conclusion: 'FAILURE', detailsUrl: 'https://github.com/Owner/Repo/actions/runs/301' }], PR))
      .toEqual([{ repo: 'Owner/Repo', runId: '301', jobs: [{ name: 'build' }] }]);
  });

  it('marks a run going only for checks not completed, not a stale one', () => {
    expect(failingActionsRuns([
      run('401'),
      { name: 'old', conclusion: 'STALE', status: 'COMPLETED', detailsUrl: 'https://github.com/Owner/Repo/actions/runs/401/job/7' },
    ], PR)[0]).not.toHaveProperty('pending');
  });

  it('matches the PR repository whatever the letter case', () => {
    expect(failingActionsRuns([run('104', 'FAILURE', 'owner/repo')], PR)).toEqual([{ repo: 'owner/repo', runId: '104', jobs: [{ id: '9104', name: 'job-9104' }] }]);
  });

  it('reads repositories whose name starts with a dot', () => {
    expect(failingActionsRuns([run('107', 'FAILURE', 'acme/.github')], 'https://github.com/acme/.github/pull/12'))
      .toEqual([{ repo: 'acme/.github', runId: '107', jobs: [{ id: '9107', name: 'job-9107' }] }]);
  });

  it('leaves out checks whose logs are not in an Actions run of the PR repository', () => {
    expect(failingActionsRuns([
      { context: 'ci/legacy', state: 'ERROR', targetUrl: 'https://ci.example.com/build/1' },
      { name: 'external', conclusion: 'FAILURE', detailsUrl: 'https://ci.example.com/o/r/actions/runs/1' },
      run('105', 'FAILURE', 'someone/else'),
      { name: 'odd', conclusion: 'FAILURE', detailsUrl: 'https://github.com/Owner/Repo/actions/runs/12x' },
      { name: 'no link', conclusion: 'FAILURE' },
    ], PR)).toEqual([]);
  });

  it('keeps the host for GitHub Enterprise', () => {
    const rollup = [{ name: 't', conclusion: 'FAILURE', detailsUrl: 'https://ghe.corp.io/team/app/actions/runs/55' }];
    expect(failingActionsRuns(rollup, 'https://ghe.corp.io/team/app/pull/3')).toEqual([{ repo: 'ghe.corp.io/team/app', runId: '55', jobs: [{ name: 't' }] }]);
  });

  it('returns none without a PR URL it can read', () => {
    expect(failingActionsRuns([run('106')], 'u')).toEqual([]);
    expect(failingActionsRuns(undefined, PR)).toEqual([]);
  });
});

describe('prReviewComments()', () => {
  it('merges review bodies, inline comments, and conversation comments', async () => {
    mockRun
      .mockResolvedValueOnce(printed(JSON.stringify([
          { id: 9, body: 'Rename this variable', path: 'src/a.ts', line: 12, user: { login: 'bob' }, author_association: 'COLLABORATOR' },
          { id: 10, body: '', path: 'src/b.ts' },
        ]))) // pulls/N/comments
      .mockResolvedValueOnce(printed(JSON.stringify([
          { id: 5, body: 'Looks mostly good, two nits', state: 'CHANGES_REQUESTED', user: { login: 'alice' }, author_association: 'MEMBER' },
          { id: 6, body: 'wip', state: 'PENDING', user: { login: 'carol' } },
        ]))) // pulls/N/reviews
      .mockResolvedValueOnce(printed(JSON.stringify([
          { id: 21, body: 'Please also update the changelog', user: { login: 'dave' }, author_association: 'OWNER' },
          { id: 22, body: '  ' },
        ]))); // issues/N/comments

    const { list: result, more } = await prReviewComments('/repo', 42);
    expect(more).toBe(false);
    expect(mockRun).toHaveBeenCalledWith('gh', ['api', 'repos/{owner}/{repo}/pulls/42/comments?per_page=100'], { cwd: '/repo', ...READS });
    expect(mockRun).toHaveBeenCalledWith('gh', ['api', 'repos/{owner}/{repo}/issues/42/comments?per_page=100'], { cwd: '/repo', ...READS });
    expect(result).toEqual([
      { id: 'review-5', author: 'alice', authorAssociation: 'MEMBER', body: 'Looks mostly good, two nits' },
      { id: 'comment-9', author: 'bob', authorAssociation: 'COLLABORATOR', path: 'src/a.ts', line: 12, body: 'Rename this variable' },
      { id: 'discussion-21', author: 'dave', authorAssociation: 'OWNER', body: 'Please also update the changelog' },
    ]);
  });

  it("says there are more by GitHub's page, not by what is left of it", async () => {
    // A review with no words of its own isn't in the list, but took a place.
    const reviews = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i, body: i === 0 ? 'Nit' : '', state: 'COMMENTED' })));
    let n = 100;
    mockRun.mockImplementation(async (_cmd, args) => printed(args[1]?.includes('/reviews') ? reviews(n) : '[]'));
    expect(await prReviewComments('/repo', 42)).toMatchObject({ list: [{ id: 'review-0' }], more: true });
    n = 99;
    expect((await prReviewComments('/repo', 42)).more).toBe(false);
  });

  it('reads the newest of a kind with more than a page, and says when some between are left out', async () => {
    let total = 0;
    mockRun.mockImplementation(async (_cmd, args) => {
      if (args.includes('graphql')) return printed(JSON.stringify({ data: { repository: { pullRequest: { reviews: { totalCount: total }, comments: { totalCount: total } } } } }));
      const page = Number(/&page=(\d+)/.exec(args[1])?.[1] ?? 1);
      const ids = Array.from({ length: total }, (_, i) => i + 1);
      if (args[1].includes('direction=desc')) ids.reverse();
      return printed(JSON.stringify(ids.slice((page - 1) * 100, page * 100).map((id) => ({ id, body: `c${id}`, state: 'COMMENTED', path: 'a.ts' }))));
    });
    const idsOf = (list: { id: string }[], kind: string) => list.filter((c) => c.id.startsWith(kind)).map((c) => Number(c.id.split('-')[1]));
    for (const [n, more] of [[100, false], [250, false], [730, true]] as const) {
      total = n;
      mockRun.mockClear();
      const read = await prReviewComments('/repo', 42);
      expect(read.more, String(n)).toBe(more);
      for (const kind of ['review', 'comment', 'discussion']) {
        const ids = idsOf(read.list, kind);
        expect([ids[0], ids.at(-1)], `${kind} of ${n}`).toEqual([1, n]);
        expect(ids, `${kind} of ${n}`).toEqual([...new Set(ids)].sort((a, b) => a - b));
        if (!more) expect(ids).toHaveLength(n);
      }
      // A poll of the first page of each, and only what is newest besides.
      expect(mockRun.mock.calls.length).toBeLessThanOrEqual(13);
    }
  });

  it('reads every page when all are asked for', async () => {
    const total = 230;
    mockRun.mockImplementation(async (_cmd, args) => {
      if (!args[1]?.includes('issues/42')) return printed('[]');
      const page = Number(/&page=(\d+)/.exec(args[1])?.[1] ?? 1);
      const ids = Array.from({ length: total }, (_, i) => i + 1).slice((page - 1) * 100, page * 100);
      return printed(JSON.stringify(ids.map((id) => ({ id, body: `c${id}` }))));
    });
    const all = await prReviewComments('/repo', 42, null, { all: true });
    expect(all.list).toHaveLength(total);
    expect(all.list.at(-1)!.body).toBe('c230');
    expect(all.more).toBe(false);
  });

  it('returns conversation comments even when a review never happened', async () => {
    mockRun
      .mockResolvedValueOnce(printed('[]')) // pulls/N/comments
      .mockResolvedValueOnce(printed('[]')) // pulls/N/reviews
      .mockResolvedValueOnce(printed(JSON.stringify([
          { id: 30, body: 'Can you split this PR?', user: { login: 'erin' }, author_association: 'MEMBER' },
        ]))); // issues/N/comments

    expect((await prReviewComments('/repo', 42)).list).toEqual([
      { id: 'discussion-30', author: 'erin', authorAssociation: 'MEMBER', body: 'Can you split this PR?' },
    ]);
  });

  it('gives a comment the end of the code it is on, and a reply none', async () => {
    const hunk = ['@@ -1,20 +1,20 @@ function a()', ...Array.from({ length: 20 }, (_, i) => ` line ${i}`), '+changed'].join('\n');
    mockRun.mockImplementation(async (_cmd, args) => printed(args[1]?.includes('pulls/42/comments')
      ? JSON.stringify([{ id: 1, body: 'a', path: 'a.ts', diff_hunk: hunk }, { id: 2, body: 'b', path: 'a.ts', diff_hunk: hunk, in_reply_to_id: 1 }]) : '[]'));
    const { list: [first, reply] } = await prReviewComments('/repo', 42);
    const lines = first.hunk!.split('\n');
    expect(lines.at(-1)).toBe('+changed');
    expect(lines.length).toBeLessThanOrEqual(12);
    expect(first.hunk).not.toContain('@@');
    expect(reply.hunk).toBeUndefined();
  });

  it("throws when a list can't be read, rather than pass off the rest as all of it", async () => {
    mockRun.mockResolvedValueOnce(printed('[]')).mockRejectedValue(new Error('gh api failed'));
    await expect(prReviewComments('/repo', 42)).rejects.toThrow('gh api failed');
  });

  it('says which threads are resolved, which comments are replies, outdated or your own', async () => {
    const c = (id: number, over = {}) => ({ id, body: `c${id}`, path: 'a.ts', line: 3, user: { login: 'bob' }, author_association: 'MEMBER', created_at: '2026-01-01T00:00:00Z', html_url: `https://github.com/o/r/pull/42#r${id}`, ...over });
    mockRun.mockImplementation(async (_cmd, args) => printed(
      args.includes('graphql') ? JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [
        { isResolved: true, comments: { nodes: [{ fullDatabaseId: '1' }] } },
        { isResolved: false, comments: { nodes: [{ fullDatabaseId: '3' }] } },
      ] } } } } })
        : args[1].includes('pulls/42/comments') ? JSON.stringify([c(1), c(2, { in_reply_to_id: 1, user: { login: 'me' } }), c(3, { line: null, original_line: 9 })])
        : '[]',
    ));
    const base = { authorAssociation: 'MEMBER', path: 'a.ts', createdAt: '2026-01-01T00:00:00Z' };
    expect((await prReviewComments('/repo', 42, 'me')).list).toEqual([
      { ...base, id: 'comment-1', author: 'bob', line: 3, body: 'c1', url: 'https://github.com/o/r/pull/42#r1', resolved: true },
      { ...base, id: 'comment-2', author: 'me', mine: true, line: 3, body: 'c2', url: 'https://github.com/o/r/pull/42#r2', replyTo: 'comment-1', resolved: true },
      { ...base, id: 'comment-3', author: 'bob', line: 9, body: 'c3', url: 'https://github.com/o/r/pull/42#r3', outdated: true },
    ]);
    // The repository is gh's to fill in, as for the lists.
    const query = mockRun.mock.calls.find(([, args]) => args.includes('graphql'))!;
    expect(query[1]).toEqual(expect.arrayContaining(['owner={owner}', 'repo={repo}', 'number=42']));
  });

  it("gives each thread's id with what this account may do to it, also once the comment that started it was deleted", async () => {
    const may = { viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false };
    mockRun.mockImplementation(async (_cmd, args) => printed(
      args.includes('graphql') ? JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [
        { id: 'T1', isResolved: false, ...may, comments: { nodes: [{ fullDatabaseId: '1' }, { fullDatabaseId: '2' }] } },
        { id: 'T3', isResolved: true, ...may, comments: { nodes: [{ fullDatabaseId: '3' }] } },
        { id: 'T4', isResolved: true, ...may, viewerCanUnresolve: true, comments: { nodes: [{ fullDatabaseId: '5' }] } },
      ] } } } } })
        : args[1].includes('pulls/42/comments') ? JSON.stringify([{ id: 1, body: 'a' }, { id: 2, body: 'b', in_reply_to_id: 1 }, { id: 3, body: 'c' }, { id: 5, body: 'e', in_reply_to_id: 4 }])
        : '[]',
    ));
    const { list } = await prReviewComments('/repo', 42);
    const first = { id: 'T1', canReply: true, canResolve: true };
    // GitHub has no way to reply to the last one, whose first comment is gone.
    expect(list.map((c) => c.thread)).toEqual([first, first, { id: 'T3', canReply: true }, { id: 'T4', canResolve: true }]);
    expect(list.map((c) => !!c.resolved)).toEqual([false, false, true, true]);
  });

  it('dates a comment on a line by when its review was sent, and a reply by itself', async () => {
    const c = (id: number, review: number | null, created_at: string) => ({ id, body: `c${id}`, path: 'a.ts', created_at, pull_request_review_id: review });
    mockRun.mockImplementation(async (_cmd, args) => printed(
      args[1].includes('pulls/42/comments') ? JSON.stringify([c(1, 7, '2026-01-01T09:00:00Z'), c(2, null, '2026-01-01T11:00:00Z'), c(3, 8, '2026-01-01T12:00:00Z')])
        : args[1].includes('/reviews') ? JSON.stringify([{ id: 7, body: '', state: 'COMMENTED', submitted_at: '2026-01-01T10:00:00Z' }]) : '[]',
    ));
    expect((await prReviewComments('/repo', 42)).list.map((r) => r.createdAt)).toEqual(['2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T12:00:00Z']);
  });

  it('reads past the first 100 threads for the resolved ones, and keeps those it has if a page fails', async () => {
    const page = (id: number, endCursor: string | null) => JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
      pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes: [{ isResolved: true, comments: { nodes: [{ fullDatabaseId: String(id) }] } }],
    } } } } });
    mockRun.mockImplementation(async (_cmd, args) => {
      if (args.includes('graphql')) {
        if (args.includes('threads=two')) throw new Error('timed out');
        return printed(args.includes('threads=one') ? page(2, 'two') : page(1, 'one'));
      }
      return printed(args[1].includes('pulls/42/comments') ? JSON.stringify([1, 2, 3].map((id) => ({ id, body: `c${id}`, path: 'a.ts', line: 3 }))) : '[]');
    });
    expect((await prReviewComments('/repo', 42)).list.map((c) => !!c.resolved)).toEqual([true, true, false]);
  });
});

describe('a PR on another host than github.com', () => {
  it('is asked for there by every gh api call about it', async () => {
    mockRun.mockImplementation(async (_cmd, args) => printed(
      args[0] === 'pr' ? JSON.stringify([{ number: 42, url: 'https://ghe.corp.io/team/app/pull/42', state: 'OPEN', headRefOid: 'abc' }])
        : args.includes('user') ? JSON.stringify({ login: 'alan_corp' })
        : args.includes('POST') || args.includes('graphql') ? '{}' : '[]',
    ));
    await prList('/repo', 'feat/x', ghLogin);
    await prReviewComments('/repo', 42, ghLogin);
    await prFilePatches('/repo', 42);
    await prSubmitReview('/repo', 42, { event: 'APPROVE', body: '', comments: [] });
    const api = mockRun.mock.calls.map(([, args]) => args).filter(([sub]) => sub === 'api');
    expect(api).toHaveLength(7);
    for (const args of api) expect(args[args.indexOf('--hostname') + 1], args.join(' ')).toBe('ghe.corp.io');
  });
});

describe('prReviewComments() and what is hidden on GitHub', () => {
  /** One of each kind, by the id it has there. */
  const lists = (args: string[]) => printed(
    args[1].includes('/pulls/42/comments') ? JSON.stringify([{ id: 1, body: 'spam', path: 'a.ts' }, { id: 2, body: 'a reply', path: 'a.ts', in_reply_to_id: 1 }])
      : args[1].includes('/reviews') ? JSON.stringify([{ id: 1, body: 'off topic', state: 'COMMENTED' }, { id: 2, body: 'a review', state: 'COMMENTED' }])
      : JSON.stringify([{ id: 1, body: 'open' }, { id: 2, body: 'abuse' }]),
  );
  const nodes = (...hidden: boolean[]) => hidden.map((isMinimized, i) => ({ fullDatabaseId: String(i + 1), isMinimized }));
  const answer = (pr: object) => printed(JSON.stringify({ data: { repository: { pullRequest: pr } } }));

  it('leaves them out, of each kind, and counts them', async () => {
    mockRun.mockImplementation(async (_cmd, args) => (args.includes('graphql') ? answer({
      reviewThreads: { nodes: [{ isResolved: false, comments: { nodes: nodes(true, false) } }] },
      reviews: { nodes: nodes(true, false) },
      comments: { nodes: nodes(false, true) },
    }) : lists(args)));
    const { list, hidden } = await prReviewComments('/repo', 42);
    expect(list.map((c) => c.body)).toEqual(['a review', 'a reply', 'open']);
    expect(hidden).toBe(3);
  });

  it('reads on in each list, from where it got to', async () => {
    const asked: string[][] = [];
    mockRun.mockImplementation(async (_cmd, args) => {
      if (!args.includes('graphql')) return lists(args);
      asked.push(args.filter((a) => /^(threads|reviews|comments)=/.test(a)));
      const last = asked.length > 1;
      return answer({
        reviews: { pageInfo: { hasNextPage: false, endCursor: last ? null : 'r1' }, nodes: [] },
        comments: { pageInfo: { hasNextPage: !last, endCursor: last ? 'c2' : 'c1' }, nodes: last ? nodes(false, true) : [] },
      });
    });
    expect((await prReviewComments('/repo', 42)).list.map((c) => c.body)).not.toContain('abuse');
    expect(asked).toEqual([[], ['reviews=r1', 'comments=c1']]);
  });

  it("keeps every comment when GitHub doesn't say, and says so", async () => {
    mockRun.mockImplementation(async (_cmd, args) => {
      if (args.includes('graphql')) throw new Error('timed out');
      return lists(args);
    });
    const { list, hidden } = await prReviewComments('/repo', 42);
    expect(list).toHaveLength(6);
    expect(hidden).toBeNull();
  });
});

describe('making a repository', () => {
  const owners = (nodes: object[]) => JSON.stringify({ data: { viewer: { login: 'me', organizations: { nodes } } } });

  it('can belong to the account, or an organization that lets it make one', async () => {
    mockRun.mockResolvedValue(printed(owners([
      { login: 'zeta', viewerCanCreateRepositories: true }, { login: 'closed', viewerCanCreateRepositories: false }, { login: 'acme', viewerCanCreateRepositories: true },
    ])));
    expect(await ghRepoOwners()).toEqual(['me', 'acme', 'zeta']);
  });

  it('keeps what gh could read when an organization is behind single sign-on', async () => {
    mockRun.mockRejectedValue(exited(1, 'gh: Resource protected by organization SAML enforcement', owners([null as never, { login: 'acme', viewerCanCreateRepositories: true }])));
    expect(await ghRepoOwners()).toEqual(['me', 'acme']);
  });

  it("says gh's own words when it isn't signed in", async () => {
    mockRun.mockRejectedValue(exited(4, 'To get started with GitHub CLI, please run:  gh auth login'));
    await expect(ghRepoOwners()).rejects.toThrow(/^To get started with GitHub CLI/);
  });

  it('is private unless asked, never run twice, and answers with its address', async () => {
    mockRun.mockResolvedValue(printed('https://github.com/acme/app\n'));
    expect(await ghCreateRepo({ owner: 'acme', name: 'app', private: true, description: '--public' })).toBe('https://github.com/acme/app');
    expect(mockRun).toHaveBeenCalledWith('gh', ['repo', 'create', 'acme/app', '--private', '--description=--public'], WRITES);
    await ghCreateRepo({ owner: 'acme', name: 'app', private: false });
    expect(mockRun).toHaveBeenLastCalledWith('gh', ['repo', 'create', 'acme/app', '--public'], WRITES);
  });

  it('says when the name is taken, and when it may have been made', async () => {
    mockRun.mockRejectedValueOnce(exited(1, 'GraphQL: Name already exists on this account (createRepository)'));
    await expect(ghCreateRepo({ owner: 'me', name: 'app', private: true })).rejects.toThrow('There is already a repository called me/app. Pick another name.');
    mockRun.mockRejectedValueOnce(Object.assign(new Error('timed out'), { timedOut: true }));
    await expect(ghCreateRepo({ owner: 'me', name: 'app', private: true })).rejects.toThrow('may have been made or not');
  });

  it("gives GitHub's reason when the description is about the network", async () => {
    const description = 'Retries requests that timed out';
    const stderr = 'GraphQL: acme does not let you create repositories (createRepository)';
    mockRun.mockRejectedValueOnce(Object.assign(exited(1, stderr), { message: `Command failed with exit code 1: gh repo create acme/app --private '--description=${description}'\n\n${stderr}` }));
    await expect(ghCreateRepo({ owner: 'acme', name: 'app', private: true, description })).rejects.toThrow(/^GraphQL: acme does not let you/);
    expect(ghOffline()).toBe(false);
  });

  it('is found again only while it is empty and as private as asked', async () => {
    const view = (over = {}) => mockRun.mockResolvedValueOnce(printed(JSON.stringify({ url: 'https://github.com/me/app', isEmpty: true, visibility: 'PRIVATE', ...over })));
    view();
    expect(await ghEmptyRepo('me/app', true)).toBe('https://github.com/me/app');
    expect(mockRun).toHaveBeenLastCalledWith('gh', ['repo', 'view', 'me/app', '--json', 'url,isEmpty,visibility'], WRITES);
    for (const [over, hidden] of [[{ isEmpty: false }, true], [{ visibility: 'PUBLIC' }, true], [{}, false], [{ visibility: 'INTERNAL' }, false]] as const) {
      view(over);
      expect(await ghEmptyRepo('me/app', hidden), JSON.stringify(over)).toBeNull();
    }
  });

  it('uses ssh only when gh is set up for it', async () => {
    mockRun.mockResolvedValueOnce(printed('ssh\n'));
    expect(await ghGitProtocol('github.com')).toBe('ssh');
    mockRun.mockRejectedValueOnce(exited(1, 'could not find key'));
    expect(await ghGitProtocol('github.com')).toBe('https');
  });
});

describe('prCreate()', () => {
  it('creates the PR then returns its status', async () => {
    mockRun
      .mockResolvedValueOnce(printed('https://github.com/o/r/pull/7')) // pr create
      .mockResolvedValueOnce(printed(JSON.stringify({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN', isDraft: true }))); // pr view

    const result = await prCreate('/repo', 'feat/x', { title: 'T', body: 'B', base: 'main', draft: true });
    expect(mockRun).toHaveBeenNthCalledWith(
      1,
      'gh',
      ['pr', 'create', '--head', 'feat/x', '--title', 'T', '--body', 'B', '--base', 'main', '--draft'],
      { cwd: '/repo', ...WRITES },
    );
    expect(result.number).toBe(7);
    expect(result.isDraft).toBe(true);
    // Opened with the gh account, so its own: no approving it.
    expect(result.viewerIsAuthor).toBe(true);
  });

  it('omits --base and --draft when not requested', async () => {
    mockRun
      .mockResolvedValueOnce(printed(''))
      .mockResolvedValueOnce(printed(JSON.stringify({ number: 8, url: 'u' })));

    await prCreate('/repo', 'feat/x', { title: 'T', body: '', base: '' });
    expect(mockRun).toHaveBeenNthCalledWith(
      1,
      'gh',
      ['pr', 'create', '--head', 'feat/x', '--title', 'T', '--body', ''],
      { cwd: '/repo', ...WRITES },
    );
  });

  it('surfaces gh stderr on failure', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error('Command failed: gh pr create ...'), {
      stderr: 'a pull request for branch "feat/x" already exists',
    }));
    await expect(prCreate('/repo', 'feat/x', { title: 'T', body: '', base: 'main' }))
      .rejects.toThrow('a pull request for branch "feat/x" already exists');
  });

  it('throws when the created PR cannot be read back', async () => {
    mockRun
      .mockResolvedValueOnce(printed(''))
      .mockRejectedValueOnce(new Error('boom'));
    await expect(prCreate('/repo', 'feat/x', { title: 'T', body: '', base: 'main' }))
      .rejects.toThrow(`${PR_MADE_UNREAD} (gh pr view failed: boom)`);
  });
});

describe('parseOpenPrs()', () => {
  it('maps gh fields and skips malformed entries', () => {
    const stdout = JSON.stringify([
      { number: 7, title: 'Add login', headRefName: 'feat/API-7-login', author: { login: 'sam' }, isDraft: true, isCrossRepository: false, url: 'https://x/7' },
      { number: 8, title: 'From a fork', headRefName: 'patch-1', author: null, isCrossRepository: true },
      { number: 'nine', headRefName: 'bad' },
      { number: 10, headRefName: '' },
    ]);
    expect(parseOpenPrs(stdout)).toEqual([
      { number: 7, title: 'Add login', headRefName: 'feat/API-7-login', author: 'sam', isDraft: true, isCrossRepository: false, url: 'https://x/7' },
      { number: 8, title: 'From a fork', headRefName: 'patch-1', author: '', isDraft: false, isCrossRepository: true, url: '' },
    ]);
  });

  it('returns [] for output that is not a JSON array', () => {
    expect(parseOpenPrs('not json')).toEqual([]);
    expect(parseOpenPrs('{}')).toEqual([]);
  });
});

describe('prDetails()', () => {
  const json = { number: 7, title: 'Fix login', body: 'Why', author: { login: 'sam' }, state: 'OPEN', isDraft: false, url: 'u', baseRefName: 'main', headRefName: 'fix', additions: 2, deletions: 1, changedFiles: 1, files: [{ path: 'a.ts', additions: 2, deletions: 1 }] };

  it('reads one PR by its number', async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify(json)));
    expect(await prDetails('/repo', 7)).toEqual({ ...json, author: 'sam' });
    expect(mockRun.mock.calls[0][1].slice(0, 3)).toEqual(['pr', 'view', '7']);
  });

  it('is null for a number that is no PR, and throws for anything else', async () => {
    mockRun.mockRejectedValueOnce(exited(1, 'GraphQL: Could not resolve to a PullRequest with the number of 7. (repository.pullRequest)'));
    expect(await prDetails('/repo', 7)).toBeNull();
    mockRun.mockRejectedValueOnce(exited(4, 'To get started with GitHub CLI, please run: gh auth login'));
    await expect(prDetails('/repo', 7)).rejects.toThrow('gh auth login');
  });
});

describe('openPrs()', () => {
  it('lists open PRs with the fields the picker needs', async () => {
    mockRun.mockResolvedValue(printed('[]'));
    expect(await openPrs('/repo')).toEqual([]);
    const [cmd, args, opts] = mockRun.mock.calls[0] as unknown as [string, string[], any];
    expect(cmd).toBe('gh');
    expect(args.slice(0, 4)).toEqual(['pr', 'list', '--state', 'open']);
    expect(args[args.indexOf('--json') + 1]).toBe('number,title,headRefName,author,isDraft,isCrossRepository,url');
    expect(opts).toMatchObject({ cwd: '/repo' });
  });

  it('still tries while the offline cooldown holds (user-initiated)', async () => {
    mockRun.mockRejectedValueOnce(Object.assign(new Error('x'), { stderr: 'error connecting to api.github.com' }));
    await expect(prStatus('/repo', 'b')).rejects.toThrow();
    expect(ghOffline()).toBe(true);
    mockRun.mockResolvedValue(printed('[]'));
    expect(await openPrs('/repo')).toEqual([]);
  });

  it('throws when gh fails', async () => {
    mockRun.mockRejectedValue(Object.assign(new Error('gh failed'), { stderr: 'not logged in' }));
    await expect(openPrs('/repo')).rejects.toThrow();
  });
});

describe('reviewRequestedPrs()', () => {
  it("searches open PRs that ask the gh user for a review, with the picker's fields", async () => {
    mockRun.mockResolvedValue(printed(JSON.stringify([
      { number: 7, title: 'Fix login', headRefName: 'fix/login', author: { login: 'sam' }, isDraft: false, isCrossRepository: false, url: 'https://github.com/o/r/pull/7' },
    ])));
    expect(await reviewRequestedPrs('/repo')).toEqual([
      { number: 7, title: 'Fix login', headRefName: 'fix/login', author: 'sam', isDraft: false, isCrossRepository: false, url: 'https://github.com/o/r/pull/7' },
    ]);
    const [cmd, args, opts] = mockRun.mock.calls[0] as unknown as [string, string[], any];
    expect(cmd).toBe('gh');
    expect(args.slice(0, 4)).toEqual(['pr', 'list', '--state', 'open']);
    expect(args[args.indexOf('--search') + 1]).toBe('review-requested:@me');
    expect(args[args.indexOf('--json') + 1]).toBe('number,title,headRefName,author,isDraft,isCrossRepository,url');
    expect(opts).toMatchObject({ cwd: '/repo' });
  });

  it("doesn't call gh while the offline cooldown holds (it is polled)", async () => {
    mockRun.mockRejectedValueOnce(Object.assign(new Error('x'), { stderr: 'error connecting to api.github.com' }));
    await expect(prStatus('/repo', 'b')).rejects.toThrow();
    mockRun.mockClear();
    await expect(reviewRequestedPrs('/repo')).rejects.toThrow(GH_OFFLINE_MESSAGE);
    expect(mockRun).not.toHaveBeenCalled();
  });
});

describe('prJobLog()', () => {
  it("reads the job's log through the API, keeping only its end, and gives the readable tail", async () => {
    mockRun.mockResolvedValueOnce(printed('2026-11-01T12:00:00.0000000Z build\n2026-11-01T12:00:01.0000000Z ##[error]boom\n'));

    await expect(prJobLog('/repo', 'o/r', '456')).resolves.toEqual({ text: 'build\n##[error]boom', errorLine: 2 });
    // The host always, so GH_HOST can't send it elsewhere.
    expect(mockRun).toHaveBeenCalledWith('gh', ['api', '--hostname', 'github.com', 'repos/o/r/actions/jobs/456/logs'], {
      cwd: '/repo', timeout: GH_LOG_TIMEOUT_MS, findCommand: true, idempotent: true, keepLastChars: 2 * 1024 * 1024,
    });
  });

  it('names the host off github.com', async () => {
    mockRun.mockResolvedValueOnce(printed('ok'));
    await prJobLog('/repo', 'ghe.corp.io/t/a', '7');
    expect(mockRun.mock.calls[0][1]).toEqual(['api', '--hostname', 'ghe.corp.io', 'repos/t/a/actions/jobs/7/logs']);
  });

  it('refuses ids and repositories that are not plain', async () => {
    await expect(prJobLog('/repo', 'o/r', '45x')).rejects.toThrow('Not a GitHub Actions job');
    await expect(prJobLog('/repo', 'o/r;x', '45')).rejects.toThrow('Not a GitHub Actions job');
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('says plainly when the log is gone, refused, rate-limited or slow, and a slow one does not mark GitHub offline', async () => {
    mockRun.mockRejectedValueOnce(exited(1, 'gh: Not Found (HTTP 404)', '{"message":"Not Found"}'));
    await expect(prJobLog('/repo', 'o/r', '1')).rejects.toThrow("GitHub has no log for this job. It may have expired (logs are kept for 90 days unless the repository says otherwise), or this gh account can't see the repository.");
    mockRun.mockRejectedValueOnce(exited(1, 'gh: Resource protected by organization SAML enforcement. (HTTP 403)'));
    await expect(prJobLog('/repo', 'o/r', '1')).rejects.toThrow(/^GitHub refused to send the log: Resource protected by organization SAML enforcement\. \(HTTP 403\)$/);
    mockRun.mockRejectedValueOnce(exited(1, 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'));
    await expect(prJobLog('/repo', 'o/r', '1')).rejects.toThrow("GitHub's API rate limit is reached");
    mockRun.mockRejectedValueOnce(Object.assign(new Error('Command timed out after 60000 milliseconds: gh api'), { stdout: '', stderr: '', timedOut: true }));
    await expect(prJobLog('/repo', 'o/r', '1')).rejects.toThrow('GitHub took too long to send the log');
    expect(ghOffline()).toBe(false);
  });
});

describe('prRerunFailed()', () => {
  it("asks GitHub to rerun the run's failed jobs, once (never retried)", async () => {
    mockRun.mockResolvedValueOnce(printed(''));
    await prRerunFailed('/repo', 'o/r', '123');
    // HOST/OWNER/REPO always, so GH_HOST can't send it elsewhere.
    expect(mockRun).toHaveBeenCalledWith('gh', ['run', 'rerun', '123', '--failed', '--repo', 'github.com/o/r'], { cwd: '/repo', timeout: GH_RERUN_TIMEOUT_MS, findCommand: true });
  });

  it('refuses ids and repositories that are not plain', async () => {
    await expect(prRerunFailed('/repo', 'o/r', '1 --debug')).rejects.toThrow('Not a GitHub Actions run');
    await expect(prRerunFailed('/repo', '../r', '1')).rejects.toThrow('Not a GitHub Actions run');
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('says what went wrong: no write access, no answer, or GitHub refusing', async () => {
    mockRun.mockRejectedValueOnce(exited(1, 'failed to rerun: HTTP 403: Must have admin rights to Repository. (https://api.github.com/repos/o/r/actions/runs/1/rerun-failed-jobs)'));
    await expect(prRerunFailed('/repo', 'o/r', '1')).rejects.toThrow(/^GitHub refused the rerun: HTTP 403: Must have admin rights to Repository\.$/);
    mockRun.mockRejectedValueOnce(Object.assign(new Error('Command timed out'), { stdout: '', stderr: '', timedOut: true }));
    await expect(prRerunFailed('/repo', 'o/r', '1')).rejects.toThrow('The rerun may still have started');
    mockRun.mockRejectedValueOnce(exited(1, 'run 1 cannot be rerun; This workflow is already running'));
    await expect(prRerunFailed('/repo', 'o/r', '1')).rejects.toThrow('run 1 cannot be rerun; This workflow is already running');
  });
});

describe('latestChecks()', () => {
  const job = (name: string, run: string, job: string, conclusion: string, startedAt: string, status = 'COMPLETED') =>
    ({ __typename: 'CheckRun', name, workflowName: 'CI', status, conclusion, startedAt, detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/${job}` });

  it('keeps only the newest attempt of a rerun job, so a passing rerun turns the PR green', () => {
    const rollup = [
      job('test', '1', '10', 'FAILURE', '2026-11-01T10:00:00Z'),
      job('test', '1', '11', 'SUCCESS', '2026-11-01T10:30:00Z'),
    ];
    expect(latestChecks(rollup)).toEqual([rollup[1]]);
    expect(summarizeChecks(rollup)).toEqual({ total: 1, passed: 1, failed: 0, pending: 0 });
    expect(failingCheckNames(rollup)).toEqual([]);
    expect(failingActionsRuns(rollup, 'https://github.com/o/r/pull/1')).toEqual([]);
  });

  it('counts a queued rerun as the newest, though gh gives it no start time', () => {
    const rollup = [
      job('test', '1', '10', 'FAILURE', '2026-11-01T10:00:00Z'),
      job('test', '1', '11', '', '0001-01-01T00:00:00Z', 'QUEUED'),
    ];
    expect(summarizeChecks(rollup)).toEqual({ total: 1, passed: 0, failed: 0, pending: 1 });
  });

  it('keeps the newest run of a workflow started again on the same commit, so a cancelled one goes', () => {
    // Run 1 cancelled when the PR left draft; run 2, on the same commit, passed.
    const rollup = [
      job('test', '1', '10', 'CANCELLED', '2026-11-01T10:00:00Z'),
      job('test', '2', '20', 'SUCCESS', '2026-11-01T10:05:00Z'),
      { ...job('test', '3', '30', 'SUCCESS', '2026-11-01T09:00:00Z'), workflowName: 'Nightly' },
    ];
    expect(summarizeChecks(rollup)).toEqual({ total: 2, passed: 2, failed: 0, pending: 0 });
    expect(failingCheckNames(rollup)).toEqual([]);
  });

  /** A job of a run, from its start to its end. */
  const ran = (run: string, conclusion: string, startedAt: string, completedAt: string) =>
    ({ ...job('test', run, `${run}0`, conclusion, startedAt), completedAt });

  it('keeps a failed check that another run of the same workflow passed beside', () => {
    // On push and on pull_request, for one commit.
    const failed = ran('1', 'FAILURE', '2026-11-01T10:00:00Z', '2026-11-01T10:05:00Z');
    const passed = ran('2', 'SUCCESS', '2026-11-01T10:00:20Z', '2026-11-01T10:04:00Z');
    for (const rollup of [[failed, passed], [passed, failed]]) {
      expect(latestChecks(rollup)).toEqual(rollup);
      expect(failingCheckNames(rollup)).toEqual(['test']);
    }
    // Still queued, or skipped, in the other run: it says nothing of the failure.
    const queued = job('test', '2', '20', '', '0001-01-01T00:00:00Z', 'QUEUED');
    expect(failingCheckNames([failed, queued])).toEqual(['test']);
    expect(failingCheckNames([failed, ran('2', 'SKIPPED', '2026-11-01T10:06:00Z', '2026-11-01T10:06:00Z')])).toEqual(['test']);
    // Two that passed beside each other are one check.
    expect(latestChecks([{ ...failed, conclusion: 'SUCCESS' }, passed])).toEqual([passed]);
  });

  it('drops a cancelled check for any later run, even one that skipped it or that GitHub calls unstable', () => {
    // Opened with a label: the first run is cancelled for the second, whose job has nothing to do.
    const cancelled = ran('1', 'CANCELLED', '2026-11-01T10:00:15Z', '2026-11-01T10:00:20Z');
    for (const conclusion of ['SKIPPED', 'SUCCESS']) {
      for (const start of ['2026-11-01T10:00:15Z', '2026-11-01T10:00:18Z']) {
        const later = ran('2', conclusion, start, '2026-11-01T10:01:00Z');
        for (const rollup of [[cancelled, later], [later, cancelled]]) {
          expect(latestChecks(rollup)).toEqual([later]);
          expect(latestChecks(rollup, true)).toEqual([later]);
          expect(summarizeChecks(rollup)?.failed).toBe(0);
          expect(failingCheckNames(rollup)).toEqual([]);
          expect(failingActionsRuns(rollup, 'https://github.com/o/r/pull/1')).toEqual([]);
        }
      }
    }
    // One that ran before both still says more than the skipped one.
    const passed = ran('0', 'SUCCESS', '2026-11-01T09:00:00Z', '2026-11-01T09:01:00Z');
    expect(latestChecks([passed, cancelled, ran('2', 'SKIPPED', '2026-11-01T10:00:15Z', '2026-11-01T10:00:15Z')])).toEqual([passed]);
    // Nothing came after it: it stands.
    expect(failingCheckNames([passed, cancelled])).toEqual(['test']);
  });

  it('drops a failed check for a run started once it was over, unless GitHub still counts it', () => {
    const failed = ran('1', 'FAILURE', '2026-11-01T10:00:00Z', '2026-11-01T10:01:00Z');
    const passed = ran('2', 'SUCCESS', '2026-11-01T10:03:00Z', '2026-11-01T10:04:00Z');
    expect(latestChecks([failed, passed])).toEqual([passed]);
    expect(latestChecks([failed, passed], true)).toEqual([failed, passed]);
    // Something else says why.
    const lint = { ...ran('2', 'FAILURE', '2026-11-01T10:03:00Z', '2026-11-01T10:04:00Z'), name: 'lint' };
    expect(latestChecks([failed, passed, lint], true)).toEqual([passed, lint]);
    // An attempt of the same run is never the reason.
    expect(latestChecks([failed, { ...passed, detailsUrl: failed.detailsUrl }], true)).toHaveLength(1);
  });

  it('keeps other apps\' checks by name, and a newer completed attempt over a stale one', () => {
    const rollup = [
      { name: 'codecov', conclusion: 'FAILURE', startedAt: '2026-11-01T09:00:00Z', detailsUrl: 'https://codecov.io/x' },
      { name: 'codecov', conclusion: 'SUCCESS', startedAt: '2026-11-01T09:30:00Z', detailsUrl: 'https://codecov.io/y' },
      { name: 'lint', status: 'COMPLETED', conclusion: 'STALE', startedAt: '2026-10-01T09:00:00Z' },
      { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-11-01T09:00:00Z' },
    ];
    expect(summarizeChecks(rollup)).toEqual({ total: 2, passed: 1, failed: 1, pending: 0 });
    expect(failingCheckNames(rollup)).toEqual(['lint']);
  });

  it('keeps the newest of a status context, in its first place, and rows with nothing to match by', () => {
    const rollup = [
      { context: 'ci/legacy', state: 'ERROR', startedAt: '2026-11-01T08:00:00Z' },
      { conclusion: 'TIMED_OUT' },
      { context: 'ci/legacy', state: 'SUCCESS', startedAt: '2026-11-01T08:10:00Z' },
      { conclusion: 'TIMED_OUT' },
    ];
    expect(latestChecks(rollup)).toEqual([rollup[2], rollup[1], rollup[3]]);
  });
});
