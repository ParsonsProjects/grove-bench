import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import PrButton from './PrButton.svelte';
import CreatePrDialog from './CreatePrDialog.svelte';
import PrPanel from './PrPanel.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { changesFocusStore } from '../stores/changesFocus.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { PR_MADE_UNREAD, PR_REPLY_UNSURE, PUSH_STOPPED, type PrActionOptions, type PrInfo, type PrReviewComment } from '../../shared/types.js';
import { NOT_ON_GITHUB } from '../../shared/github-links.js';

const ACTIVE = 's-active';

beforeEach(() => {
  store.sessions = [{ id: ACTIVE, branch: 'feat-a', repoPath: '/repo', status: 'running', agentType: 'claude-code' }] as typeof store.sessions;
  store.activeSessionId = ACTIVE;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.sessions = [];
  store.activeSessionId = null;
});

/** The header's PR button, which opens the tab or closes it as
 *  WorkspacePane does. */
function renderButton() {
  render(PrButton, { props: { sessionId: ACTIVE, onopen: () => messageStore.setActiveTab(ACTIVE, 'pr') } });
}

describe('The Branch button and tab', () => {
  const PR_URL = 'https://github.com/o/r/pull/42';
  /** What setup.ts's getPrActionOptions answers, to change one field of. */
  const OPTIONS: PrActionOptions = {
    methods: ['squash', 'merge', 'rebase'], deleteBranchOnMerge: false, autoMergeAllowed: true, mergeQueue: false, canMergeAsAdmin: false,
    canEnableAutoMerge: true, canDisableAutoMerge: true, canUpdateBranch: false, canDeleteBranch: true, stackedPrs: 0,
  };

  function pr(over: Partial<PrInfo> = {}): PrInfo {
    return {
      number: 42,
      url: 'https://github.com/o/r/pull/42',
      state: 'OPEN',
      title: 'Fix token refresh',
      reviewDecision: '',
      checks: { total: 2, passed: 2, failed: 0, pending: 0 },
      failingChecks: [],
      headSha: 'sha-1',
      headRefName: 'feat-a',
      baseRefName: 'main',
      ...over,
    };
  }

  // The branch picker flies in and out. jsdom has no Web Animations, so each
  // animation here finishes at once.
  const realAnimate = Element.prototype.animate;

  beforeEach(() => {
    prStore.clear(ACTIVE);
    store.prerequisites = { gh: { available: true } } as any;
    Element.prototype.animate = function () {
      const animation = { onfinish: null as null | (() => void), cancel() {}, currentTime: 0 };
      queueMicrotask(() => animation.onfinish?.());
      return animation as unknown as Animation;
    };
  });

  afterEach(() => {
    // Unmount first: clearing the store closes an open popover, and its
    // outro still needs the animate stub.
    cleanup();
    vi.mocked(window.groveBench.getPrs).mockReset();
    vi.mocked(window.groveBench.getGitSyncStatus).mockReset();
    vi.mocked(window.groveBench.push).mockReset();
    // Back to setup.ts's own answers, so no test sees another's calls.
    vi.mocked(window.groveBench.mergePr).mockReset();
    vi.mocked(window.groveBench.getPrActionOptions).mockReset();
    vi.mocked(window.groveBench.setPrOpen).mockReset();
    vi.mocked(window.groveBench.updatePrBranch).mockReset();
    prStore.clear(ACTIVE);
    // CI runs the tests in any order, so nothing a turn was about stays.
    messageStore.destroyAllSessions();
    store.prerequisites = null;
    Element.prototype.animate = realAnimate;
  });

  const button = () => screen.getByTestId('pr-button');

  /** Render the active conversation with these PRs (primary first) and
   *  wait for the button to know of them. */
  async function renderWithPrs(...prs: PrInfo[]) {
    vi.mocked(window.groveBench.getPrs).mockImplementation(async (id: string) => (id === ACTIVE ? prs : []));
    renderButton();
    await waitFor(() => expect(button().getAttribute('title')).toContain(`PR #${prs[0].number}`));
    return button();
  }

  /** Press the button, and draw the PR tab it opens (WorkspacePane mounts
   *  it only while that tab is open). */
  let mounted: ReturnType<typeof render> | null = null;
  async function openBranch() {
    await fireEvent.click(button());
    expect(messageStore.getActiveTab(ACTIVE)).toBe('pr');
    mounted = render(PrPanel, { props: { sessionId: ACTIVE } });
    return screen.getByRole('region', { name: 'Branch' });
  }
  /** The confirm's button, once what is here has been read. */
  async function confirmed(name: string) {
    const merge = () => within(nextNotice()).getByRole('button', { name });
    await waitFor(() => expect(merge()).toBeEnabled());
    return merge();
  }
  /** Leave the tab, as the panel's ✕ does. */
  async function closeBranch() {
    messageStore.setActiveTab(ACTIVE, 'activity');
    mounted?.unmount();
    await tick();
  }

  it('says where the branch is in words, not just with the icon', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    expect(branch.getAttribute('title')).toContain('repo / feat-a: PR #42 open, checks: 1 of 2 failed');
    expect(branch).toHaveAccessibleName(/, something to do$/);
  });

  it('marks the button green only when there is something to do', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }));
    expect(branch.querySelector('.bg-primary')).toBeNull();
    // Checks running, nothing for you to do: the button's one icon is the
    // PR's, blue and moving.
    const icons = branch.querySelectorAll('svg');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-git-pull-request', 'text-status-working', 'animate-pulse');

    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 0 });
    await prStore.refresh(ACTIVE, true);
    await waitFor(() => expect(button().querySelector('.bg-primary')).not.toBeNull());
  });

  it('dims the icon after a failed fetch and pulses it for unseen activity, and running checks still move when dimmed', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }));
    const icon = () => within(button()).getByTestId('ship-icon');
    expect(within(branch).getByTestId('ship-icon')).not.toHaveClass('opacity-50');
    expect(icon()).not.toHaveClass('animate-pulse');

    prStore.fetchFailedBySession = { ...prStore.fetchFailedBySession, [ACTIVE]: true };
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'new_comments', count: 2, id: 2, prNumber: 42 }] };
    await waitFor(() => expect(icon()).toHaveClass('opacity-50', 'animate-pulse'));
    // The pulse only fades to half, so on the dimmed element itself it would
    // hold still. The checks' pulse is on the icon inside, which isn't dimmed.
    expect(icon().querySelector('svg')).toHaveClass('animate-pulse');
    expect(icon().querySelector('svg')).not.toHaveClass('opacity-50');
  });

  /** Text with its white space folded, as it reads. */
  const words = (el: Element) => el.textContent?.replace(/\s+/g, ' ').trim();
  /** The tab's next step, and a line under it. */
  const nextNotice = () => screen.getByTestId('next');
  const row = (step: 'checks' | 'review' | 'merge') => screen.getByTestId(`step-${step}`);

  it('shows the PR and where it goes, then the next step, then the checks and the comments', async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', requestedReviewers: ['bob'] }));
    const panel = await openBranch();

    expect(within(panel).getByRole('heading', { name: '#42 Fix token refresh' })).toBeInTheDocument();
    expect(within(panel).getByText('feat-a')).toBeInTheDocument();
    expect(within(panel).getByText('Merges into main')).toBeInTheDocument();
    await waitFor(() => expect(words(nextNotice())).toBe('Waiting for a review It needs an approving review to merge into main. Asked of bob. Turn on auto-merge (squash)'));
    expect(words(row('checks'))).toBe('Checks 2 passed Fix automatically when checks fail');
    expect(words(row('review'))).toBe('Review: approval needed');
    // GitHub hasn't said anything about merging, so neither does the tab.
    expect(screen.queryByTestId('step-merge')).toBeNull();
  });

  it('lists every check: failed, running, then passed, with many that passed behind a button', async () => {
    const passedChecks = [{ name: 'lint', seconds: 22 }, { name: 'deploy', skipped: true as const }];
    await renderWithPrs(pr({ checks: { total: 4, passed: 2, failed: 1, pending: 1 }, failingChecks: ['e2e'], runningChecks: ['build'], passedChecks }));
    await openBranch();
    const names = () => within(row('checks')).getAllByRole('listitem').map((li) => words(li));
    expect(names()).toEqual(['e2e', 'build running', 'lint 22s', 'deploy skipped']);

    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ passedChecks: Array.from({ length: 8 }, (_, i) => ({ name: `job ${i}` })) })]);
    await prStore.refresh(ACTIVE, true);
    await waitFor(() => expect(names()).toEqual(['Show the 8 that passed']));
    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'Show the 8 that passed' }));
    expect(names()).toHaveLength(9);

    // Skipped ones among them are said to be.
    const mixed = [...Array.from({ length: 6 }, (_, i) => ({ name: `job ${i}` })), { name: 'deploy', skipped: true as const }];
    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 7, passed: 6, failed: 0, pending: 0, skipped: 1 }, passedChecks: mixed })]);
    await prStore.refresh(ACTIVE, true);
    expect(await within(row('checks')).findByRole('button', { name: 'Hide the 6 that passed and the 1 skipped' })).toBeInTheDocument();
    expect(row('checks')).toHaveTextContent('6 passed, 1 skipped');
  });

  it('says each check and review once, on its step', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED' }));
    const panel = await openBranch();
    expect(within(panel).getAllByText(/passed/)).toHaveLength(1);
    expect(within(panel).getAllByText(/approved/i)).toHaveLength(1);
    expect(within(panel).queryByText('Reviews')).toBeNull();
  });

  it('makes fixing failed checks the next step, with the failures and their "new" chip under Checks', async () => {
    const fix = vi.spyOn(prStore, 'fixCiWithAgent').mockReturnValue('sent');
    await renderWithPrs(pr({ checks: { total: 3, passed: 1, failed: 2, pending: 0 }, failingChecks: ['e2e', 'lint'] }));
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'ci_failed', checks: ['e2e'], id: 1, prNumber: 42 }] };
    await openBranch();

    expect(within(nextNotice()).getByText('2 of 3 checks failed')).toBeInTheDocument();
    expect(within(row('checks')).getByText('lint')).toBeInTheDocument();
    expect(within(row('checks')).getByText('new')).toBeInTheDocument();
    // Offered once: in the Next notice, not again on the row.
    expect(screen.getAllByRole('button', { name: 'Fix with agent' })).toHaveLength(1);
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Fix with agent' }));
    expect(fix).toHaveBeenCalledWith(ACTIVE);
    // Covering the chat here, so it makes way for the turn it sent.
    expect(messageStore.getActiveTab(ACTIVE)).toBe('activity');
  });

  it('stays open beside the chat when it sends the agent a turn', async () => {
    vi.spyOn(prStore, 'fixCiWithAgent').mockReturnValue('sent');
    messageStore.setBeside(ACTIVE, true);
    try {
      await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
      await openBranch();
      await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Fix with agent' }));
      expect(messageStore.getActiveTab(ACTIVE)).toBe('pr');
    } finally {
      messageStore.setBeside(ACTIVE, false);
    }
  });

  it('queues the fix while the agent works, says so, and stays open', async () => {
    vi.mocked(window.groveBench.sendMessage).mockClear();
    messageStore.setIsRunning(ACTIVE, true);
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    const fix = within(nextNotice()).getByRole('button', { name: 'Fix with agent' });
    expect(fix).toHaveAttribute('title', expect.stringContaining('it goes in the queue'));
    await fireEvent.click(fix);

    expect(window.groveBench.sendMessage).not.toHaveBeenCalled();
    expect(messageStore.getQueue(ACTIVE)).toHaveLength(1);
    expect(messageStore.getActiveTab(ACTIVE)).toBe('pr');
    expect(within(nextNotice()).getByRole('button', { name: 'Queued' })).toHaveAttribute('aria-disabled', 'true');

    // Taken out of the queue, it can be asked for again.
    messageStore.removeQueuedMessage(ACTIVE, messageStore.getQueue(ACTIVE)[0].id);
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Fix with agent' })).not.toHaveAttribute('aria-disabled'));

    // Its turn comes: the agent is on it, until that turn ends.
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Fix with agent' }));
    messageStore.setIsRunning(ACTIVE, false);
    messageStore.flushQueue(ACTIVE);
    expect(window.groveBench.sendMessage).toHaveBeenCalledTimes(1);
    messageStore.setIsRunning(ACTIVE, true);
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'The agent is on it' })).toHaveAttribute('aria-disabled', 'true'));
    messageStore.setIsRunning(ACTIVE, false);
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Fix with agent' })).not.toHaveAttribute('aria-disabled'));
  });

  it("can't ask an agent that isn't running, and says why", async () => {
    store.sessions = store.sessions.map((s) => ({ ...s, status: 'stopped' as const }));
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    const fix = within(nextNotice()).getByRole('button', { name: 'Fix with agent' });
    expect(fix).toBeDisabled();
    expect(fix).toHaveAttribute('title', expect.stringContaining("isn't running"));
  });

  it('sends the fix when "Fix automatically" is ticked while checks are already failing', async () => {
    vi.mocked(window.groveBench.sendMessage).mockClear();
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    expect(window.groveBench.sendMessage).not.toHaveBeenCalled();

    await fireEvent.click(within(row('checks')).getByRole('checkbox'));

    expect(window.groveBench.sendMessage).toHaveBeenCalledWith(ACTIVE, expect.stringContaining('CI is failing on PR #42'), undefined, undefined, { uuid: expect.any(String) });
    expect(within(row('checks')).getByRole('checkbox')).toBeChecked();
  });

  it('offers the fix under Checks, in grey, while pushing is next', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 0 });
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Push 1 commit' })).toBeInTheDocument());
    expect(within(nextNotice()).getByText(/ran on the last pushed commit/)).toBeInTheDocument();
    expect(within(row('checks')).getByRole('button', { name: 'Fix with agent' })).toBeInTheDocument();
  });

  const ciRun = { repo: 'o/r', runId: '900', workflow: 'CI', jobs: [{ id: '901', name: 'e2e' }] };

  it('lists the failed Actions jobs with their logs, and other failing checks plainly', async () => {
    vi.mocked(window.groveBench.getPrJobLog).mockResolvedValueOnce({ text: 'build\n##[error]boom\ndone', errorLine: 2 });
    await renderWithPrs(pr({ checks: { total: 3, passed: 1, failed: 2, pending: 0 }, failingChecks: ['e2e', 'codecov'], failingRuns: [ciRun], otherFailingChecks: ['codecov'] }));
    await openBranch();

    const checksRow = row('checks');
    expect(words(within(checksRow).getByTestId('failed-job'))).toBe('CI / e2e Log');
    expect(within(checksRow).getByText('codecov')).toBeInTheDocument();
    expect(within(checksRow).queryByText('e2e, codecov')).toBeNull();

    await fireEvent.click(within(checksRow).getByRole('button', { name: 'Log of e2e' }));
    await waitFor(() => expect(markdownPreviewStore.open).toBe(true));
    expect(window.groveBench.getPrJobLog).toHaveBeenCalledWith(ACTIVE, 'o/r', '901');
    expect(markdownPreviewStore.title).toBe('CI / e2e: end of log');
    expect(markdownPreviewStore.content).toBe('build\n##[error]boom\ndone');
    expect(markdownPreviewStore.code).toEqual({ path: 'CI / e2e: end of log', lines: { start: 2, end: 2 } });
    markdownPreviewStore.close();
  });

  it('shows a job its check names no id for by name, with no log', async () => {
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['build'], failingRuns: [{ ...ciRun, jobs: [{ name: 'build' }] }] }));
    await openBranch();
    const job = within(row('checks')).getByTestId('failed-job');
    expect(words(job)).toBe('CI / build');
    expect(within(job).queryByRole('button')).toBeNull();
  });

  it('says under Checks when a log can\'t be read', async () => {
    vi.mocked(window.groveBench.getPrJobLog).mockRejectedValueOnce(new Error("Error invoking remote method 'pr:jobLog': Error: GitHub has no log for this job any more."));
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] }));
    const panel = await openBranch();
    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'Log of e2e' }));
    await waitFor(() => expect(within(panel).getByText('GitHub has no log for this job any more.')).toBeInTheDocument());
  });

  it('asks GitHub to rerun a run\'s failed jobs, then says so until the run goes again', async () => {
    const failing = pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] });
    await renderWithPrs(failing);
    await openBranch();

    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'Rerun failed jobs' }));
    expect(window.groveBench.rerunPrFailedJobs).toHaveBeenCalledWith(ACTIVE, 'o/r', '900');
    await waitFor(() => expect(within(row('checks')).getByRole('button', { name: 'Rerun requested' })).toHaveAttribute('aria-disabled', 'true'));

    // GitHub has started it: the run is going, so the mark goes.
    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 1, passed: 0, failed: 0, pending: 1 } })]);
    await prStore.refresh(ACTIVE, true);
    expect(prStore.getRerun(ACTIVE, '900')).toBeUndefined();
  });

  it('holds the rerun while other jobs of the run still go, and says why a rerun failed', async () => {
    await renderWithPrs(pr({ checks: { total: 2, passed: 0, failed: 1, pending: 1 }, failingChecks: ['e2e'], failingRuns: [{ ...ciRun, pending: true }] }));
    const panel = await openBranch();
    const button = within(row('checks')).getByRole('button', { name: 'Rerun failed jobs' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', expect.stringContaining('Wait for the run to finish'));

    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] })]);
    await prStore.refresh(ACTIVE, true);
    vi.mocked(window.groveBench.rerunPrFailedJobs).mockRejectedValueOnce(new Error("Error invoking remote method 'pr:rerunFailed': Error: GitHub refused the rerun: HTTP 403: Must have admin rights to Repository."));
    await waitFor(() => expect(within(row('checks')).getByRole('button', { name: 'Rerun failed jobs' })).toBeEnabled());
    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'Rerun failed jobs' }));
    await waitFor(() => expect(within(panel).getByText(/Must have admin rights/)).toBeInTheDocument());
    expect(within(row('checks')).getByRole('button', { name: 'Rerun failed jobs' })).toBeEnabled();
  });

  it('still says a push is under way when you leave the tab and come back', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 0 });
    let done!: () => void;
    vi.mocked(window.groveBench.push).mockImplementation(() => new Promise<void>((resolve) => { done = resolve; }));
    await renderWithPrs(pr());
    await openBranch();
    await fireEvent.click(await screen.findByRole('button', { name: 'Push 1 commit' }));

    await closeBranch();
    await openBranch();
    expect(screen.getByRole('button', { name: 'Pushing…' })).toHaveAttribute('aria-disabled', 'true');
    done();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pushing…' })).toBeNull());
    expect(window.groveBench.push).toHaveBeenCalledOnce();
  });

  it('makes answering requested changes the next step, naming who asked, with the new comments counted over them', async () => {
    vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValueOnce({ list: [{ id: 'comment-1', author: 'alice', authorAssociation: 'MEMBER', body: 'Rename this' }], more: false });
    await renderWithPrs(pr({ reviewDecision: 'CHANGES_REQUESTED', reviewers: [{ login: 'alice', state: 'changes_requested' }, { login: 'bob', state: 'approved' }] }));
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'new_comments', count: 2, id: 2, prNumber: 42 }] };
    await openBranch();

    expect(words(nextNotice())).toBe('Changes requested From alice. Send comments to agent');
    expect(words(row('review'))).toBe('Review: alice requested changes · bob approved');
    expect(within(screen.getByTestId('pr-comments')).getByText('2 new')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Send comments to agent' })).toHaveLength(1);
  });

  describe('comments', () => {
    const comment = (over: Partial<PrReviewComment> = {}): PrReviewComment => ({ id: 'comment-1', author: 'alice', authorAssociation: 'MEMBER', body: 'Rename **this**', path: 'src/a.ts', line: 12, ...over });
    const comments = () => screen.getByTestId('pr-comments');
    const cards = () => within(comments()).getAllByTestId('pr-comment');
    const sentText = () => vi.mocked(window.groveBench.sendMessage).mock.calls.at(-1)?.[1] as string;

    beforeEach(() => {
      vi.mocked(window.groveBench.sendMessage).mockClear();
      vi.mocked(window.groveBench.getPrReviewComments).mockReset().mockResolvedValue({ list: [
        comment({ createdAt: '2026-01-01T10:00:00Z' }),
        comment({ id: 'comment-2', author: 'me', mine: true, replyTo: 'comment-1', body: 'Will do' }),
        comment({ id: 'discussion-3', author: 'stranger', authorAssociation: 'NONE', path: undefined, line: undefined, body: 'Add a changelog entry' }),
        comment({ id: 'comment-4', author: 'bob', path: 'src/b.ts', body: 'Typo', resolved: true }),
      ], more: false });
    });
    afterEach(() => vi.mocked(window.groveBench.getPrReviewComments).mockReset().mockResolvedValue({ list: [], more: false }));

    it('sends them once when you leave the tab and come back while they are being read', async () => {
      await renderWithPrs(pr({ reviewDecision: 'CHANGES_REQUESTED', reviewers: [{ login: 'alice', state: 'changes_requested' }] }));
      await openBranch();
      await waitFor(() => expect(cards()).toHaveLength(2));
      const list = await window.groveBench.getPrReviewComments(ACTIVE, 42);
      let answer!: () => void;
      vi.mocked(window.groveBench.getPrReviewComments).mockImplementation(() => new Promise((resolve) => { answer = () => resolve(list); }));
      await fireEvent.click(screen.getByRole('button', { name: 'Send comments to agent' }));

      await closeBranch();
      await openBranch();
      expect(screen.getByRole('button', { name: 'Reading…' })).toHaveAttribute('aria-disabled', 'true');

      // Sent while you look at your changes, it doesn't take you off them.
      await closeBranch();
      messageStore.setActiveTab(ACTIVE, 'changes');
      answer();
      await waitFor(() => expect(window.groveBench.sendMessage).toHaveBeenCalledOnce());
      await tick();
      expect(messageStore.getActiveTab(ACTIVE)).toBe('changes');
    });

    it('shows open threads with their replies, and resolved ones when asked', async () => {
      await renderWithPrs(pr());
      await openBranch();
      await waitFor(() => expect(cards()).toHaveLength(2));
      expect(within(comments()).getByText('2 unresolved')).toBeInTheDocument();
      expect(words(cards()[0])).toContain('Rename this');
      expect(words(cards()[0])).toContain('You Will do');
      expect(within(cards()[0]).getByText('this').tagName).toBe('STRONG');
      expect(within(cards()[0]).queryByText('external')).toBeNull();
      expect(within(cards()[1]).getByText('external')).toBeInTheDocument();
      expect(within(comments()).queryByText('Typo')).toBeNull();

      await fireEvent.click(within(comments()).getByRole('button', { name: 'Show 1 resolved' }));
      expect(within(cards()[2]).getByText('Typo')).toBeInTheDocument();
      expect(within(cards()[2]).queryByRole('button', { name: /^Send to agent/ })).toBeNull();
    });

    describe('on GitHub', () => {
      const on = { id: 'T1', canReply: true, canResolve: true } as const;
      const button = (name: RegExp) => within(comments()).getByRole('button', { name });
      beforeEach(async () => {
        vi.mocked(window.groveBench.replyToPrComment).mockReset();
        vi.mocked(window.groveBench.setPrThreadResolved).mockReset().mockResolvedValue();
        vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [
          comment({ thread: on }),
          comment({ id: 'comment-4', author: 'bob', path: 'src/b.ts', body: 'Typo', thread: { id: 'T4' } }),
          comment({ id: 'discussion-3', author: 'cy', path: undefined, line: undefined, body: 'Nice' }),
        ], more: false });
        await renderWithPrs(pr());
        await openBranch();
        await waitFor(() => expect(cards()).toHaveLength(3));
      });
      afterEach(() => prStore.clearCheckout(ACTIVE));

      it('posts a reply, and shows it under the comment', async () => {
        // Only where GitHub has a thread that this account may reply to.
        expect(within(comments()).getAllByRole('button', { name: /^(Reply|Resolve):/ })).toHaveLength(2);
        await fireEvent.click(button(/^Reply: alice/));
        const box = within(comments()).getByRole('textbox');
        await waitFor(() => expect(box).toHaveFocus());
        await fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
        expect(window.groveBench.replyToPrComment).not.toHaveBeenCalled();

        await fireEvent.input(box, { target: { value: ' Done ' } });
        vi.mocked(window.groveBench.replyToPrComment).mockResolvedValue(comment({ id: 'comment-9', author: 'me', mine: true, replyTo: 'comment-1', body: 'Done' }));
        await fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
        await waitFor(() => expect(within(cards()[0]).getByText('Done')).toBeInTheDocument());
        expect(vi.mocked(window.groveBench.replyToPrComment).mock.calls).toEqual([[ACTIVE, { number: 42, url: expect.any(String) }, 'comment-1', 'Done']]);
        expect(within(comments()).queryByRole('textbox')).toBeNull();
        await waitFor(() => expect(button(/^Reply: alice/)).toHaveFocus());
      });

      it("keeps a reply GitHub didn't take, and one being written while the tab is closed", async () => {
        await fireEvent.click(button(/^Reply: alice/));
        await fireEvent.input(within(comments()).getByRole('textbox'), { target: { value: 'Done' } });
        vi.mocked(window.groveBench.replyToPrComment).mockRejectedValue(new Error("Error invoking remote method 'pr:reply': Error: Conversation is locked"));
        await fireEvent.click(button(/^Post reply/));
        expect(await within(comments()).findByRole('alert')).toHaveTextContent(/^Conversation is locked$/);
        // Esc leaves what is written, and doesn't close the panel.
        await fireEvent.keyDown(within(comments()).getByRole('textbox'), { key: 'Escape' });
        await closeBranch();
        await openBranch();
        expect(within(comments()).getByRole('textbox')).toHaveValue('Done');
        await fireEvent.click(button(/^Cancel/));
        expect(within(comments()).queryByRole('textbox')).toBeNull();
        expect(within(comments()).queryByRole('alert')).toBeNull();
      });

      it('leaves the box you write in where it is, whatever happens on GitHub', async () => {
        const at = (day: number) => `2026-01-0${day}T00:00:00Z`;
        const alice = comment({ thread: on, createdAt: at(3) });
        const bob = comment({ id: 'comment-4', author: 'bob', path: 'src/b.ts', body: 'Typo', thread: { ...on, id: 'T4' }, createdAt: at(2) });
        const reads = async (...list: PrReviewComment[]) => {
          vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list, more: false });
          await prStore.loadComments(ACTIVE, true);
          await tick();
        };
        await reads(alice, bob);
        await fireEvent.click(button(/^Reply: alice/));
        const box = within(comments()).getByRole('textbox');
        await waitFor(() => expect(box).toHaveFocus());
        await fireEvent.input(box, { target: { value: 'Half a' } });

        await reads(alice, bob, comment({ id: 'comment-5', author: 'cy', replyTo: 'comment-4', body: 'Agreed', createdAt: at(5) }));
        expect(box).toHaveFocus();
        expect(words(cards()[1])).toContain('Agreed');

        // Resolved by someone else: still there to finish, and it says so.
        await reads({ ...alice, resolved: true }, bob);
        expect(box).toHaveFocus();
        expect(within(cards()[0]).getByText('resolved')).toBeInTheDocument();
        expect(within(comments()).getByText('1 unresolved')).toBeInTheDocument();
        await closeBranch();
        await openBranch();
        expect(within(comments()).getByRole('textbox')).toHaveValue('Half a');

        await fireEvent.click(button(/^Cancel/));
        expect(cards()).toHaveLength(1);
        await waitFor(() => expect(button(/^Show 1 resolved/)).toHaveFocus());
      });

      it('looks for a reply that may have been posted before it says so', async () => {
        const mine = (id: string) => comment({ id, author: 'me', mine: true, replyTo: 'comment-1', body: 'Done' });
        const said = [comment({ thread: on }), mine('comment-8')];
        vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: said, more: false });
        await prStore.loadComments(ACTIVE, true);
        await fireEvent.click(button(/^Reply: alice/));
        await fireEvent.input(within(comments()).getByRole('textbox'), { target: { value: 'Done' } });
        vi.mocked(window.groveBench.replyToPrComment).mockRejectedValue(new Error(`unexpected EOF. ${PR_REPLY_UNSURE}`));
        // The one from before says the same, but isn't it.
        await fireEvent.click(button(/^Post reply/));
        expect(await within(comments()).findByRole('alert')).toHaveTextContent('check the PR before you post it again');
        expect(within(comments()).getByRole('textbox')).toHaveValue('Done');

        vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [...said, mine('comment-9')], more: false });
        await fireEvent.click(button(/^Post reply/));
        await waitFor(() => expect(within(comments()).queryByRole('textbox')).toBeNull());
        expect(within(comments()).queryByRole('alert')).toBeNull();
        expect(within(cards()[0]).getAllByText('Done')).toHaveLength(2);
      });

      it('resolves a thread, and opens it again', async () => {
        await fireEvent.click(button(/^Resolve: alice/));
        await waitFor(() => expect(cards()).toHaveLength(2));
        expect(window.groveBench.setPrThreadResolved).toHaveBeenLastCalledWith(ACTIVE, { number: 42, url: expect.any(String) }, 'T1', true);
        await fireEvent.click(button(/^Show 1 resolved/));
        await fireEvent.click(button(/^Unresolve: alice/));
        await waitFor(() => expect(within(comments()).getByText('3 unresolved')).toBeInTheDocument());
        expect(window.groveBench.setPrThreadResolved).toHaveBeenLastCalledWith(ACTIVE, expect.anything(), 'T1', false);

        vi.mocked(window.groveBench.setPrThreadResolved).mockRejectedValue(new Error('GitHub is down'));
        await fireEvent.click(button(/^Resolve: alice/));
        expect(await within(comments()).findByRole('alert')).toHaveTextContent('GitHub is down');
        expect(cards()).toHaveLength(3);
      });

      it('has nothing left to send once the last one is resolved or dismissed', async () => {
        const changes = { reviewDecision: 'CHANGES_REQUESTED' as const, commentSignature: ['1'] };
        const show = (shown: PrInfo) => { prStore.prsBySession = { ...prStore.prsBySession, [ACTIVE]: [shown] }; };
        vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [comment({ thread: on })], more: false });
        show(pr(changes));
        await prStore.loadComments(ACTIVE, true);
        await waitFor(() => expect(nextNotice()).toHaveTextContent('Send comments to agent'));
        await fireEvent.click(button(/^Resolve: alice/));
        await waitFor(() => expect(nextNotice()).toHaveTextContent('Waiting for another review'));
        expect(screen.queryByRole('button', { name: 'Send comments to agent' })).toBeNull();
        // There may be new ones, which aren't read yet.
        vi.mocked(window.groveBench.getPrReviewComments).mockImplementation(() => new Promise(() => {}));
        show(pr({ ...changes, commentSignature: ['1', '2'] }));
        expect(prStore.branchShip(ACTIVE).track.next?.action).toBe('address-reviews');
      });

      it('takes what was queued about a comment out as you resolve it, but not a message about others too', async () => {
        vi.mocked(window.groveBench.sendMessage).mockClear();
        messageStore.setIsRunning(ACTIVE, true);
        try {
          const [alice, bob] = prStore.getComments(ACTIVE)!.list!;
          expect(prStore.sendComments(ACTIVE, [alice])).toBe('queued');
          expect(prStore.sendComments(ACTIVE, [alice, bob])).toBe('queued');
          const [, both] = messageStore.getQueue(ACTIVE);
          await fireEvent.click(button(/^Resolve: alice/));
          await waitFor(() => expect(messageStore.getQueue(ACTIVE)).toEqual([both]));
          messageStore.undoQueueChange(ACTIVE);
          expect(messageStore.getQueue(ACTIVE)).toHaveLength(2);
        } finally {
          messageStore.clearQueue(ACTIVE);
          messageStore.setIsRunning(ACTIVE, false);
        }
      });

      it('asks again whether the PR can merge, which can wait for resolved threads', async () => {
        vi.mocked(window.groveBench.getPrs).mockClear();
        await fireEvent.click(button(/^Resolve: alice/));
        await waitFor(() => expect(window.groveBench.getPrs).toHaveBeenCalledWith(ACTIVE));
      });

      it('keeps the keyboard on a dismissed comment you resolve, not on the button of another', async () => {
        vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: ['a', 'b', 'c'].map((n) =>
          comment({ id: `comment-${n}`, author: n, thread: { ...on, id: `T${n}` } })), more: false });
        await prStore.loadComments(ACTIVE, true);
        await fireEvent.click(button(/^Dismiss: c/));
        await fireEvent.click(button(/^Show 1 dismissed/));
        button(/^Resolve: c/).focus();
        await fireEvent.click(button(/^Resolve: c/));
        await waitFor(() => expect(button(/^Unresolve: c/)).toHaveFocus());
      });

      it('reads the comments again when a read was under way as it changed', async () => {
        const old = await window.groveBench.getPrReviewComments(ACTIVE, 42);
        let answer!: () => void;
        vi.mocked(window.groveBench.getPrReviewComments).mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(old); }))
          .mockResolvedValue({ ...old, list: old.list.map((c) => (c.id === 'comment-1' ? { ...c, resolved: true as const } : c)) });
        void prStore.loadComments(ACTIVE, true);
        await fireEvent.click(button(/^Resolve: alice/));
        await waitFor(() => expect(cards()).toHaveLength(2));
        answer();
        await tick();
        await tick();
        expect(cards()).toHaveLength(2);
      });
    });

    it('opens the file a comment is on in Changes', async () => {
      const show = vi.spyOn(changesFocusStore, 'open').mockImplementation(() => {});
      await renderWithPrs(pr());
      await openBranch();
      await fireEvent.click(await within(comments()).findByRole('button', { name: 'src/a.ts:12' }));
      expect(show).toHaveBeenCalledWith(ACTIVE, { path: 'src/a.ts' });
    });

    it('sends one thread to the agent, then the rest, leaving out resolved ones', async () => {
      messageStore.setBeside(ACTIVE, true);
      try {
        await renderWithPrs(pr());
        await openBranch();
        await waitFor(() => expect(cards()).toHaveLength(2));
        await fireEvent.click(within(cards()[0]).getByRole('button', { name: "Send to agent: alice's comment on src/a.ts" }));
        expect(sentText()).toContain('src/a.ts:12');
        expect(sentText()).toContain('Will do');
        expect(sentText()).not.toContain('changelog');
        expect(within(cards()[0]).getByRole('button', { name: /^The agent is on it/ })).toHaveAttribute('aria-disabled', 'true');

        messageStore.isRunning = {};
        expect(await within(cards()[0]).findByRole('button', { name: /^Send again/ })).not.toHaveAttribute('aria-disabled');
        await fireEvent.click(await within(comments()).findByRole('button', { name: 'Send the other 1' }));
        await waitFor(() => expect(sentText()).toContain('changelog'));
        expect(sentText()).not.toContain('src/a.ts:12');
        expect(sentText()).not.toContain('Typo');
        messageStore.isRunning = {};
        expect(await within(comments()).findByRole('button', { name: 'Send all again' })).toBeInTheDocument();
      } finally {
        messageStore.setBeside(ACTIVE, false);
      }
    });

    it('queues comments while the agent works, and leaves them out of the rest', async () => {
      messageStore.setIsRunning(ACTIVE, true);
      await renderWithPrs(pr());
      await openBranch();
      await waitFor(() => expect(cards()).toHaveLength(2));
      await fireEvent.click(within(cards()[0]).getByRole('button', { name: /^Send to agent/ }));
      expect(within(cards()[0]).getByRole('button', { name: /^Queued/ })).toHaveAttribute('aria-disabled', 'true');
      // Not sent yet, should the app close or the message be taken back.
      expect(prStore.getSentComments(ACTIVE)).toEqual([]);

      await fireEvent.click(within(comments()).getByRole('button', { name: 'Send the other 1' }));
      await waitFor(() => expect(messageStore.getQueue(ACTIVE)).toHaveLength(2));
      expect(messageStore.getQueue(ACTIVE)[1].outgoing).not.toContain('src/a.ts:12');
      expect(await within(comments()).findByRole('button', { name: 'Queued' })).toHaveAttribute('aria-disabled', 'true');

      messageStore.setIsRunning(ACTIVE, false);
      messageStore.mergeQueue(ACTIVE);
      messageStore.flushQueue(ACTIVE);
      expect([...prStore.getSentComments(ACTIVE)].sort()).toEqual(['comment-1', 'comment-2', 'discussion-3']);
    });

    it('puts a dismissed comment away until someone else replies', async () => {
      await renderWithPrs(pr());
      await openBranch();
      await waitFor(() => expect(cards()).toHaveLength(2));
      await fireEvent.click(within(comments()).getByRole('button', { name: "Dismiss: stranger's comment" }));
      expect(cards()).toHaveLength(1);
      expect(within(comments()).getByText('1 unresolved')).toBeInTheDocument();
      await fireEvent.click(within(comments()).getByRole('button', { name: 'Show 1 resolved, 1 dismissed' }));
      await fireEvent.click(within(comments()).getByRole('button', { name: "Bring back: stranger's comment" }));
      expect(within(comments()).getByText('2 unresolved')).toBeInTheDocument();

      // A thread on code: your own reply leaves it away, another's brings it back.
      await fireEvent.click(within(comments()).getByRole('button', { name: /^Dismiss: alice/ }));
      expect(within(comments()).getByText('1 unresolved')).toBeInTheDocument();
      const { list } = await window.groveBench.getPrReviewComments(ACTIVE, 42);
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [...list, comment({ id: 'comment-5', replyTo: 'comment-1', body: 'Still there' })], more: false });
      await prStore.loadComments(ACTIVE, true);
      await waitFor(() => expect(within(comments()).getByText('2 unresolved')).toBeInTheDocument());
    });

    it('says GitHub has more, however few of them there are to show', async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [comment()], more: true });
      await renderWithPrs(pr());
      await openBranch();
      expect(await within(comments()).findByText('There are more than fit here. These are the first and the newest, and the rest are on GitHub.')).toBeInTheDocument();
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [], more: false });
      await prStore.loadComments(ACTIVE, true);
      await waitFor(() => expect(within(comments()).queryByText(/There are more than fit here/)).toBeNull());
    });

    it('counts those hidden on GitHub', async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [comment()], more: false, hidden: 2 });
      await renderWithPrs(pr());
      await openBranch();
      expect(await within(comments()).findByText("2 hidden on GitHub aren't shown.")).toBeInTheDocument();
    });

    it("says when GitHub couldn't say which are hidden, here and to the agent", async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [comment()], more: false, hidden: null });
      await renderWithPrs(pr());
      await openBranch();
      expect(await within(comments()).findByText("Some of these may be hidden on GitHub, which couldn't be checked.")).toBeInTheDocument();
      const ask = vi.spyOn(messageStore, 'submitAbout').mockReturnValue('sent');
      try {
        prStore.sendComments(ACTIVE, [comment()]);
        await prStore.addressReviewsWithAgent(ACTIVE);
        expect(ask).toHaveBeenCalledTimes(2);
        for (const [, prompt] of ask.mock.calls) expect(prompt).toContain('Some of these may be hidden on GitHub');
      } finally {
        ask.mockRestore();
      }
    });

    it('shows the code a comment is on', async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [comment({ hunk: ' const a = 1;\n+const b = 2;' })], more: false });
      await renderWithPrs(pr());
      await openBranch();
      expect((await screen.findByTestId('comment-code')).textContent).toBe(' const a = 1;+const b = 2;');
    });

    it("says when they can't be read, rather than that there are none, and tries again", async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockRejectedValueOnce(new Error('offline'));
      await renderWithPrs(pr());
      await openBranch();
      expect(await within(comments()).findByText(/Couldn't read the comments/)).toBeInTheDocument();
      expect(within(comments()).queryByText('none yet')).toBeNull();
      await fireEvent.click(within(comments()).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(cards()).toHaveLength(2));
      expect(within(comments()).queryByText(/Couldn't read/)).toBeNull();
    });

    it('loads nothing a comment points at', async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: [
        comment({ body: '![shot](https://evil.example/a.png)\n<img src="https://evil.example/b.png">\n<video src="https://evil.example/c.mp4"></video><!-- hidden -->' }),
      ], more: false });
      await renderWithPrs(pr());
      await openBranch();
      await waitFor(() => expect(cards()).toHaveLength(1));
      expect(cards()[0].querySelector('img, video, [src]')).toBeNull();
      expect(within(cards()[0]).getByRole('link', { name: 'shot' })).toHaveAttribute('href', 'https://evil.example/a.png');
      expect(cards()[0].textContent).not.toContain('hidden');
    });
  });

  describe('the keyboard', () => {
    const press = async (el: HTMLElement) => { el.focus(); await fireEvent.click(el); };

    it('goes on to the next comment as you dismiss one, then to those put away', async () => {
      vi.mocked(window.groveBench.getPrReviewComments).mockResolvedValue({ list: ['ann', 'bob', 'cy'].map((author) => (
        { id: `comment-${author}`, author, authorAssociation: 'MEMBER', createdAt: '2026-01-01T00:00:00Z', url: 'u', body: 'Look here' })), more: false });
      try {
        await renderWithPrs(pr());
        await openBranch();
        await press(await screen.findByRole('button', { name: "Dismiss: ann's comment" }));
        await waitFor(() => expect(screen.getByRole('button', { name: "Dismiss: bob's comment" })).toHaveFocus());
        await press(screen.getByRole('button', { name: "Dismiss: cy's comment" }));
        await waitFor(() => expect(screen.getByRole('button', { name: "Dismiss: bob's comment" })).toHaveFocus());
        await press(screen.getByRole('button', { name: "Dismiss: bob's comment" }));
        const putAway = screen.getByRole('button', { name: 'Show 3 dismissed' });
        await waitFor(() => expect(putAway).toHaveFocus());

        await press(putAway);
        await press(screen.getByRole('button', { name: "Bring back: ann's comment" }));
        await waitFor(() => expect(screen.getByRole('button', { name: "Bring back: bob's comment" })).toHaveFocus());
      } finally {
        vi.mocked(window.groveBench.getPrReviewComments).mockReset();
      }
    });

    it('stays on the merge while it runs, then goes to the next step', async () => {
      let done!: (r: { merged: boolean; branchDeleted: boolean }) => void;
      vi.mocked(window.groveBench.mergePr).mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
      await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
      await openBranch();
      await press(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
      await press(await confirmed('Squash and merge'));
      expect(await within(nextNotice()).findByRole('button', { name: 'Merging…' })).toHaveFocus();

      vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ state: 'MERGED', headSha: 'abc1234' })]);
      done({ merged: true, branchDeleted: true });
      await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Done' })).toHaveFocus());
    });

    it('goes back to Merge anyway when that confirm is cancelled', async () => {
      vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValueOnce({ ...OPTIONS, canMergeAsAdmin: true });
      await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', mergeState: 'blocked', headSha: 'abc1234' }));
      await openBranch();
      await press(await within(nextNotice()).findByRole('button', { name: /Merge anyway/ }));
      await press(within(nextNotice()).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: /Merge anyway/ })).toHaveFocus());
    });

    it('stays on the ⋯ menu while its action runs, which greys the others', async () => {
      let done!: () => void;
      vi.mocked(window.groveBench.setPrOpen).mockImplementationOnce(() => new Promise<void>((resolve) => { done = resolve; }));
      await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
      await openBranch();
      const more = screen.getByRole('button', { name: 'More actions' });
      await press(more);
      await press(screen.getByRole('menuitem', { name: /Close PR/ }));
      expect(more).toHaveFocus();
      expect(more).toBeEnabled();
      done();
    });

    it('goes from Create PR to the next step of the PR it made, as the dialog closes', async () => {
      vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
      vi.mocked(window.groveBench.createPr).mockImplementationOnce(async () => {
        vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' })]);
        return pr();
      });
      renderButton();
      await openBranch();
      await press(await screen.findByRole('button', { name: 'Create PR manually…' }));
      const view = render(CreatePrDialog, { props: { id: ACTIVE, onclose: () => { view.unmount(); } } });
      const dialog = await screen.findByRole('dialog', { name: 'Create Pull Request' });
      await fireEvent.input(within(dialog).getByLabelText('Title'), { target: { value: 'My PR' } });
      await press(within(dialog).getByRole('button', { name: 'Create PR' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Pull Request' })).toBeNull());
      await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Squash and merge' })).toHaveFocus());
    });

    it('stays among the other PRs as Follow swaps them', async () => {
      await renderWithPrs(pr(), pr({ number: 70, title: 'Stacked' }));
      await openBranch();
      await press(screen.getByRole('button', { name: 'Follow #70' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Follow #42' })).toHaveFocus());
    });

    it('takes a place in the panel when a new answer from GitHub removes its button, and not from elsewhere', async () => {
      const failing = pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] });
      await renderWithPrs(failing);
      await openBranch();
      within(nextNotice()).getByRole('button', { name: 'Fix with agent' }).focus();
      vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 1, passed: 0, failed: 0, pending: 1 } })]);
      await prStore.refresh(ACTIVE, true);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Fix with agent' })).toBeNull());
      await waitFor(() => expect(screen.getByRole('region', { name: 'Branch' })).toContainElement(document.activeElement as HTMLElement));

      (document.activeElement as HTMLElement).blur();
      vi.mocked(window.groveBench.getPrs).mockResolvedValue([failing]);
      await prStore.refresh(ACTIVE, true);
      await screen.findByRole('button', { name: 'Fix with agent' });
      expect(document.body).toHaveFocus();
    });
  });

  it('says what GitHub says about merging, and merges it here once it is ready, after asking', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await waitFor(() => expect(button().querySelector('.bg-primary')).not.toBeNull());
    await openBranch();
    expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument();
    // Said once: no Merge line beside it.
    expect(screen.queryByTestId('step-merge')).toBeNull();

    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    expect(within(nextNotice()).getByText('Squash and merge #42 into main?')).toBeInTheDocument();
    expect(within(nextNotice()).getByRole('checkbox', { name: 'Delete the branch after merging' })).toBeChecked();
    expect(window.groveBench.mergePr).not.toHaveBeenCalled();
    await fireEvent.click(await confirmed('Squash and merge'));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234', deleteBranch: true }, 'feat-a'));
  });

  it('says what a merge leaves out, offers the push first, and merges all the same when asked', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: null, ahead: 1, behind: 0 });
    const file = (filePath: string) => ({ status: 'modified' as const, staged: false, filePath });
    const getGitStatus = vi.spyOn(window.groveBench, 'getGitStatus').mockResolvedValue({ entries: [file('a.ts'), file('b.ts'), file('c.ts')], baseRef: 'main', uncommitted: 2 });
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    expect(await within(nextNotice()).findByText('1 commit not pushed')).toBeInTheDocument();
    expect(within(nextNotice()).getByRole('button', { name: 'Push 1 commit' })).toBeInTheDocument();

    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Merge as it is…' }));
    expect(nextNotice()).toHaveTextContent('Squash and merge #42 into main?');
    expect(nextNotice()).toHaveTextContent('It merges the branch as it is on GitHub, at abc1234.');
    await confirmed('Squash and merge');
    expect(nextNotice()).toHaveTextContent('Not in it: 2 files not committed and 1 commit not pushed.');
    getGitStatus.mockRestore();
    await fireEvent.click(await confirmed('Squash and merge'));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, expect.objectContaining({ headSha: 'abc1234' }), 'feat-a'));
    gitStatusStore.clear(ACTIVE);
  });

  it('reads again what is here before the merge can be pressed', async () => {
    const sync = vi.mocked(window.groveBench.getGitSyncStatus);
    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await within(nextNotice()).findByText('Ready to merge');
    // Committed in a terminal since.
    let answer!: (ahead: number) => void;
    sync.mockImplementationOnce(() => new Promise((resolve) => { answer = (ahead) => resolve({ upstream: 'origin/feat-a', ahead, behind: 0 }); }));
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    const merge = () => within(nextNotice()).getByRole('button', { name: 'Squash and merge' });
    expect(merge()).toBeDisabled();
    expect(nextNotice()).toHaveTextContent('Reading what is here');
    answer(1);
    await waitFor(() => expect(merge()).toBeEnabled());
    expect(nextNotice()).toHaveTextContent('Not in it: 1 commit not pushed.');
    expect(window.groveBench.mergePr).not.toHaveBeenCalled();
  });

  it("says in the merge that what is here couldn't be read", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sync = vi.mocked(window.groveBench.getGitSyncStatus);
    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await within(nextNotice()).findByText('Ready to merge');
    sync.mockRejectedValueOnce(new Error('git timed out'));
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(nextNotice()).toHaveTextContent("Couldn't read whether commits here are not pushed."));
    expect(within(nextNotice()).getByRole('button', { name: 'Squash and merge' })).toBeEnabled();
  });

  it("doesn't give the files read before as those here now when they couldn't be read", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], uncommitted: 2 } };
    const getGitStatus = vi.spyOn(window.groveBench, 'getGitStatus').mockRejectedValue(new Error('git timed out'));
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await within(nextNotice()).findByText('Ready to merge');
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(nextNotice()).toHaveTextContent("Couldn't read whether files here are not committed."));
    expect(nextNotice()).not.toHaveTextContent('2 files not committed');
    getGitStatus.mockRestore();
    gitStatusStore.clear(ACTIVE);
  });

  it('shows a commit made since the last poll as the tab opens', async () => {
    const sync = vi.mocked(window.groveBench.getGitSyncStatus);
    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await renderWithPrs(pr({ mergeState: 'clean' }));
    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 0 });
    await openBranch();
    expect(await within(nextNotice()).findByText('1 commit not pushed')).toBeInTheDocument();
  });

  it("offers to pull commits GitHub has and this branch doesn't, and names them in the merge", async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0, unfetched: true });
    const getGitStatus = vi.spyOn(window.groveBench, 'getGitStatus').mockResolvedValue({ entries: [], error: 'git timed out' });
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    expect(await within(nextNotice()).findByText("GitHub has commits this branch doesn't")).toBeInTheDocument();
    expect(within(nextNotice()).getByRole('button', { name: 'Pull with agent' })).toBeInTheDocument();
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Merge as it is…' }));
    await confirmed('Squash and merge');
    getGitStatus.mockRestore();
    expect(nextNotice()).toHaveTextContent("It has commits this thread doesn't.");
    expect(nextNotice()).toHaveTextContent("Couldn't read whether files here are not committed.");
    gitStatusStore.clear(ACTIVE);
  });

  it('closes the confirm when new commits arrive while it is open, rather than merge them unseen', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    expect(within(nextNotice()).getByText('Squash and merge #42 into main?')).toBeInTheDocument();

    vi.mocked(window.groveBench.getPrs).mockImplementation(async (id: string) => (id === ACTIVE ? [pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'def5678' })] : []));
    await prStore.refresh(ACTIVE, true);

    await waitFor(() => expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument());
    expect(within(nextNotice()).getByRole('status')).toHaveTextContent('New commits were pushed while this was open');
    expect(window.groveBench.mergePr).not.toHaveBeenCalled();
  });

  it('adds the PR to the merge queue where the base branch has one, and keeps the branch for it', async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, mergeQueue: true });
    vi.mocked(window.groveBench.mergePr).mockResolvedValue({ note: 'In the merge queue: GitHub merges it when its turn comes.' });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Add to merge queue' }));
    expect(within(nextNotice()).queryByRole('button', { name: 'Choose how to merge' })).toBeNull();
    expect(within(nextNotice()).queryByRole('checkbox')).toBeNull();
    expect(within(nextNotice()).getByText("Add #42 to main's merge queue?")).toBeInTheDocument();

    await fireEvent.click(await confirmed('Add to merge queue'));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234' }, 'feat-a'));
    expect(await within(nextNotice()).findByRole('status')).toHaveTextContent('In the merge queue');
  });

  it("shows GitHub's reason when it refuses, without Electron's wrapper", async () => {
    vi.mocked(window.groveBench.mergePr).mockRejectedValue(new Error("Error invoking remote method 'pr:merge': Error: Head branch was modified. Review and try the merge again."));
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    await fireEvent.click(await confirmed('Squash and merge'));
    expect(await within(nextNotice()).findByRole('alert')).toHaveTextContent(/^Head branch was modified/);
  });

  it('says Merging… while it merges, and keeps a failure for a tab closed meanwhile', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.mergePr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    // Enter pressed twice must not merge.
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await fireEvent.click(await confirmed('Squash and merge'));
    expect(await within(nextNotice()).findByRole('button', { name: 'Merging…' })).toHaveAttribute('aria-disabled', 'true');

    await closeBranch();
    expect(screen.queryByTestId('next')).toBeNull();
    await openBranch();
    expect(within(nextNotice()).getByRole('button', { name: 'Merging…' })).toHaveAttribute('aria-disabled', 'true');
    await closeBranch();

    try {
      fail(new Error('Head branch was modified.'));
      await waitFor(() => expect(store.error).toBe('#42: Head branch was modified.'));
      await openBranch();
      expect(within(nextNotice()).getByRole('alert')).toHaveTextContent('Head branch was modified.');
      expect(within(nextNotice()).getByRole('button', { name: 'Squash and merge' })).toBeEnabled();
    } finally {
      store.clearError();
    }
  });

  it('offers no push GitHub would refuse, and says what to do instead', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 1 });
    await renderWithPrs(pr());
    await openBranch();
    await waitFor(() => expect(within(nextNotice()).getByText("GitHub has 1 commit this branch doesn't")).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Push/ })).toBeNull();
    expect(screen.getByText('2 to push · 1 to pull')).toBeInTheDocument();
  });

  it('offers a push once when it is next, with what there is to pull from a branch of another name', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/main', ahead: 2, behind: 1 });
    await renderWithPrs(pr());
    await openBranch();
    expect(await screen.findByText('2 to push · 1 to pull')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Push/ })).toHaveLength(1);
  });

  it('keeps the Create PR dialog open until GitHub answers, so a failure is seen', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.createPr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    renderButton();
    await openBranch();
    await fireEvent.click(await screen.findByRole('button', { name: 'Create PR manually…' }));
    // The thread's pane draws it (WorkspacePane.svelte.test.ts).
    expect(prStore.creatingPrFor).toBe(ACTIVE);
    render(CreatePrDialog, { props: { id: ACTIVE, onclose: () => { cleanup(); } } });
    const dialog = await screen.findByRole('dialog', { name: 'Create Pull Request' });
    await fireEvent.input(within(dialog).getByLabelText('Title'), { target: { value: 'My PR' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Create PR' }));

    await within(dialog).findByRole('button', { name: 'Creating…' });
    fail(new Error('No commits between main and feat-a'));
    expect(await within(dialog).findByText('No commits between main and feat-a')).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Pull Request' })).toBeNull());
  });

  it('closes the Create PR dialog while it runs, goes on in the tab, and keeps what was typed if it fails', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.createPr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    renderButton();
    const panel = await openBranch();
    const onclose = vi.fn();
    const first = render(CreatePrDialog, { props: { id: ACTIVE, onclose } });
    const dialog = await screen.findByRole('dialog', { name: 'Create Pull Request' });
    await waitFor(() => expect(within(dialog).getByLabelText('Title')).toHaveValue('Feat a'));
    await fireEvent.input(within(dialog).getByLabelText('Title'), { target: { value: 'My PR' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Create PR' }));
    expect(await within(dialog).findByText(/You can close this\. It goes on/)).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByText('Close', { selector: '[data-slot="button"]' }));
    expect(onclose).toHaveBeenCalledOnce();
    first.unmount();

    expect(within(panel).getByTestId('push-under-way')).toHaveTextContent('Pushing the branch, then making the pull request.');
    fail(new Error('2 tests failed'));
    await waitFor(() => expect(store.error).toBe("The pull request for feat-a wasn't created: 2 tests failed"));
    expect(within(panel).queryByTestId('push-under-way')).toBeNull();
    expect(onclose).toHaveBeenCalledOnce();
    store.clearError();

    render(CreatePrDialog, { props: { id: ACTIVE, onclose } });
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('My PR'));
    expect(screen.getByText('2 tests failed')).toBeInTheDocument();
  });

  it.each(['open', 'closed'])("doesn't offer to make a PR again that was made but couldn't be read back, with the dialog %s", async (dialogIs) => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.createPr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    renderButton();
    await openBranch();
    const onclose = vi.fn();
    const first = render(CreatePrDialog, { props: { id: ACTIVE, onclose } });
    const dialog = await screen.findByRole('dialog', { name: 'Create Pull Request' });
    await waitFor(() => expect(within(dialog).getByLabelText('Title')).toHaveValue('Feat a'));
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Create PR' }));
    await within(dialog).findByText(/You can close this\. It goes on/);
    if (dialogIs === 'closed') first.unmount();
    vi.mocked(window.groveBench.getPrs).mockClear();

    fail(new Error(`Error invoking remote method 'pr:create': Error: ${PR_MADE_UNREAD} (timed out)`));
    await waitFor(() => expect(store.error).toBe(`${PR_MADE_UNREAD} (timed out)`));
    if (dialogIs === 'open') expect(onclose).toHaveBeenCalledOnce();
    expect(prStore.unmadePrs.has(ACTIVE)).toBe(false);
    await waitFor(() => expect(window.groveBench.getPrs).toHaveBeenCalled());
    store.clearError();
  });

  it('stops the push from the Create PR dialog, and makes no PR', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.createPr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    vi.mocked(window.groveBench.stopPush).mockResolvedValueOnce(true);
    render(CreatePrDialog, { props: { id: ACTIVE, onclose: vi.fn() } });
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'My PR' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create PR' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(window.groveBench.stopPush).toHaveBeenCalledWith(ACTIVE);
    fail(new Error(`Error invoking remote method 'pr:create': Error: ${PUSH_STOPPED}`));
    expect(await screen.findByText('The push was stopped, so no pull request was made.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create PR' })).toBeEnabled();
  });

  it('says what a pull request leaves out', async () => {
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], uncommitted: 2 } };
    vi.spyOn(gitStatusStore, 'reload').mockResolvedValue(null);
    render(CreatePrDialog, { props: { id: ACTIVE, onclose: vi.fn() } });
    expect(await screen.findByTestId('left-out')).toHaveTextContent('Not in it: 2 files not committed.');
    gitStatusStore.clear(ACTIVE);
  });

  it('keeps why a merge was refused when the next step is another by then', async () => {
    await renderWithPrs(pr({ mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    vi.mocked(window.groveBench.mergePr).mockRejectedValueOnce(new Error('A required check failed'));
    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ mergeState: 'blocked', headSha: 'abc1234', checks: { total: 2, passed: 1, failed: 1, pending: 0 } })]);
    await fireEvent.click(await confirmed('Squash and merge'));
    await waitFor(() => expect(within(nextNotice()).getByText('1 of 2 checks failed')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('A required check failed');
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("opens the PR on GitHub when the next step can't be taken here", async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, canUpdateBranch: false });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'behind' }));
    await openBranch();
    expect(await within(nextNotice()).findByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(within(nextNotice()).queryByRole('button', { name: 'Update branch' })).toBeNull();
  });

  it('offers Merge anyway, with a red confirm listing what it skips, to an account that may bypass the rules', async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValueOnce({ ...OPTIONS, methods: ['squash', 'merge'], canMergeAsAdmin: true });
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', mergeState: 'blocked', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: /Merge anyway/ }));
    expect(within(nextNotice()).getByText("Bypass main's rules and merge #42?")).toBeInTheDocument();
    expect(within(nextNotice()).getByText('An approving review (it has none yet)')).toBeInTheDocument();
    await fireEvent.click(await confirmed('Bypass and merge'));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234', admin: true, deleteBranch: true }, 'feat-a'));
  });

  it('has the other PR actions in its ⋯ menu', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const panel = await openBranch();
    await fireEvent.click(within(panel).getByRole('button', { name: 'More actions' }));
    const menu = within(panel).getByRole('menu', { name: 'More actions' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent?.trim().split('  ')[0])).toEqual(
      expect.arrayContaining([expect.stringContaining('Mark as draft'), expect.stringContaining('Close PR')]),
    );
    await fireEvent.click(within(menu).getByRole('menuitem', { name: /Close PR/ }));
    await waitFor(() => expect(window.groveBench.setPrOpen).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL }, false));
    // It says how it went there.
    expect(panel.isConnected).toBe(true);
  });

  it("says what the ⋯ menu's Update branch did to the thread's copy", async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, canUpdateBranch: true });
    vi.mocked(window.groveBench.updatePrBranch).mockResolvedValue({ pulled: false, skipped: 'busy' });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const panel = await openBranch();
    await waitFor(() => expect(prStore.getActionOptions(ACTIVE)).not.toBeNull());
    await fireEvent.click(within(panel).getByRole('button', { name: 'More actions' }));
    await fireEvent.click(within(panel).getByRole('menuitem', { name: /Update branch/ }));
    await waitFor(() => expect(within(panel).getAllByRole('status').some((el) => /An agent is working in the thread/.test(el.textContent ?? ''))).toBe(true));
  });

  it("says when a ⋯ menu action fails after the tab was left, and still when it opens again", async () => {
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.setPrOpen).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    await openBranch();
    await fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: /Close PR/ }));
    await closeBranch();
    await openBranch();
    expect(within(screen.getByTestId('pr-block')).getByRole('status')).toHaveTextContent('Closing…');
    const more = screen.getByRole('button', { name: 'More actions' });
    await fireEvent.click(more);
    expect(screen.getByRole('menuitem', { name: /Close PR/ })).toBeDisabled();
    await fireEvent.click(more);
    // One at a time: no merge while it closes.
    expect(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' })).toHaveAttribute('aria-disabled', 'true');
    await closeBranch();
    try {
      fail(new Error('HTTP 502'));
      await waitFor(() => expect(store.error).toBe('#42: HTTP 502'));
      await openBranch();
      expect(within(screen.getByTestId('pr-block')).getByRole('alert')).toHaveTextContent('HTTP 502');
      expect(within(nextNotice()).queryByRole('alert')).toBeNull();
    } finally {
      store.clearError();
    }
  });

  it('says a merge failed when you went to a linked project meanwhile', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.mergePr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    store.repos = ['/repo', '/api'];
    store.sessions = store.sessions.map((s) => ({ ...s, linkedRepos: ['/api'] }));
    try {
      await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
      await openBranch();
      await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
      await fireEvent.click(await confirmed('Squash and merge'));
      linkedStore.show(ACTIVE, '/api');
      await tick();
      fail(new Error('Head branch was modified.'));
      await waitFor(() => expect(store.error).toBe('#42: Head branch was modified.'));
    } finally {
      store.clearError();
      linkedStore.show(ACTIVE, null);
      store.repos = [];
    }
  });

  it('closes its ⋯ menu on Escape, handing focus back', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const panel = await openBranch();
    const more = within(panel).getByRole('button', { name: 'More actions' });
    await fireEvent.click(more);
    expect(within(panel).getByRole('menu', { name: 'More actions' })).toBeInTheDocument();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(escape);

    // Marked handled, so nothing else takes it too.
    expect(escape.defaultPrevented).toBe(true);
    await waitFor(() => expect(within(panel).queryByRole('menu')).toBeNull());
    expect(panel.isConnected).toBe(true);
    expect(document.activeElement).toBe(more);
  });

  it("doesn't offer Merge anyway to an account that can't bypass the rules", async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', mergeState: 'blocked' }));
    await openBranch();
    await within(nextNotice()).findByRole('button', { name: /Turn on auto-merge/ });
    expect(within(nextNotice()).queryByRole('button', { name: /Merge anyway/ })).toBeNull();
  });

  it('names the PR\'s own head branch, which may not be the thread\'s', async () => {
    await renderWithPrs(pr(), pr({ number: 70, headRefName: 'feat-b', baseRefName: 'release' }));
    const panel = await openBranch();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Follow #70' }));
    expect(within(panel).getByRole('button', { name: 'feat-a: switch branch' })).toBeInTheDocument();
    expect(within(panel).getByText('From feat-b, merges into release')).toBeInTheDocument();
  });

  it("lists another branch's PR without taking it for this one's, which can have its own", async () => {
    vi.mocked(window.groveBench.getPrs).mockImplementation(async (id: string) => (id === ACTIVE ? [pr({ number: 70, headRefName: 'feat-b' })] : []));
    renderButton();
    await waitFor(() => expect(button().getAttribute('title')).toContain('no PR yet, 1 PR from other branches'));
    const panel = await openBranch();
    expect(within(panel).queryByTestId('pr-block')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();

    await fireEvent.click(within(panel).getByRole('button', { name: 'Follow #70' }));
    expect(within(panel).getByText(/^From feat-b/)).toBeInTheDocument();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Back to this branch' }));
    expect(within(panel).queryByTestId('pr-block')).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Follow #70' })).toBeInTheDocument();
  });

  it('keeps the merged PR once the base branch is checked out, with nothing to go back to', async () => {
    store.sessions = store.sessions.map((s) => (s.id === ACTIVE ? { ...s, branch: 'main' } : s));
    await renderWithPrs(pr({ state: 'MERGED' }));
    const panel = await openBranch();
    expect(within(panel).getByText('From feat-a, merged into main')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Back to this branch' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Create PR/ })).toBeNull();
  });

  it('shows conflicts even with auto-merge on', async () => {
    await renderWithPrs(pr({ mergeState: 'dirty', autoMerge: true }));
    await openBranch();
    expect(words(nextNotice())).toMatch(/^Conflicts with main/);
  });

  it('keeps Create PR in reach while something else is next', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    renderButton();
    await prStore.push(ACTIVE).catch(() => {});
    await openBranch();
    expect(within(nextNotice()).getByRole('button', { name: 'Retry push' })).toBeInTheDocument();
    const prRow = screen.getByTestId('step-pr');
    expect(within(prRow).getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    expect(within(prRow).getByRole('button', { name: 'Create PR manually…' })).toBeInTheDocument();
  });

  it('does not mark a ready PR someone else opened: its author merges it', async () => {
    await renderWithPrs(pr({ mergeState: 'clean', reviewDecision: 'APPROVED', viewerIsAuthor: false }));
    await openBranch();
    expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument();
    expect(button().querySelector('.bg-primary')).toBeNull();
  });

  it('waits, without the green mark, while auto-merge will merge it', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', autoMerge: true }));
    await openBranch();
    expect(words(nextNotice())).toBe('Auto-merge is on GitHub merges it as soon as nothing stops it. Turn off');
    expect(button().querySelector('.bg-primary')).toBeNull();
  });

  it('says in the tooltip when auto turns are on, since they are saved', async () => {
    prStore.setAuto(ACTIVE, { fixCi: true });
    const branch = await renderWithPrs(pr());
    expect(branch.getAttribute('title')).toContain('auto: fix CI');
  });

  it('says what is missing without the GitHub CLI', async () => {
    store.prerequisites = { gh: { available: false } } as any;
    renderButton();
    const panel = await openBranch();
    expect(within(panel).getByText(/need the GitHub CLI/)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /Create PR/ })).toBeNull();
  });

  it('looks for the GitHub CLI again on coming back to the window', async () => {
    store.prerequisites = { gh: { available: false } } as any;
    vi.mocked(window.groveBench.checkGhPrerequisite).mockResolvedValueOnce({ available: false });
    renderButton();
    const panel = await openBranch();
    await waitFor(() => expect(window.groveBench.checkGhPrerequisite).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r));
    expect(within(panel).getByText(/need the GitHub CLI/)).toBeInTheDocument();
    vi.mocked(window.groveBench.checkGhPrerequisite).mockResolvedValueOnce({ available: true, authenticated: true });
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(within(panel).queryByText(/need the GitHub CLI/)).toBeNull());
  });

  it('offers to create a PR with the agent, in its turn, or by hand once the turn ends', async () => {
    messageStore.isRunning = { [ACTIVE]: true };
    renderButton();
    await waitFor(() => expect(button()).toBeTruthy());
    await openBranch();

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create PR with agent' }).disabled).toBe(false);
    const manual = screen.getByRole<HTMLButtonElement>('button', { name: 'Create PR manually…' });
    expect(manual.disabled).toBe(true);
    expect(manual.getAttribute('title')).toMatch(/once the agent finishes its turn/);

    // Git can't say what it would go into: no guess is sent.
    const send = vi.spyOn(messageStore, 'submitAbout');
    vi.spyOn(window.groveBench, 'getDefaultBranch').mockRejectedValueOnce(new Error('git was still reading'));
    await fireEvent.click(screen.getByRole('button', { name: 'Create PR with agent' }));
    expect(await screen.findByText('git was still reading')).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('leads with the branch, before there is a PR and over it once there is one', async () => {
    renderButton();
    await openBranch();
    expect(within(screen.getByTestId('branch-block')).getByText('feat-a')).toBeInTheDocument();
    expect(screen.queryByTestId('pr-block')).toBeNull();

    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr()]);
    await prStore.refresh(ACTIVE, true);
    const block = await screen.findByTestId('pr-block');
    expect(screen.getByTestId('branch-block').compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('switches branch from a list under its button', async () => {
    renderButton();
    await openBranch();
    const button = screen.getByRole('button', { name: 'feat-a: switch branch' });
    await fireEvent.click(button);
    expect(screen.getByPlaceholderText('Switch to a branch, or type a new name')).toBeInTheDocument();

    await fireEvent.click(button);
    await waitFor(() => expect(screen.queryByPlaceholderText('Switch to a branch, or type a new name')).toBeNull());
  });

  it('waits for a background agent before switching branch', async () => {
    backgroundTaskStore.start(ACTIVE, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    try {
      renderButton();
      await openBranch();
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'feat-a: switch branch' });
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('feat-a. Switch branches once the agent finishes');
    } finally {
      backgroundTaskStore.destroy(ACTIVE);
    }
  });

  it('clears the "new" chips once the tab is left, but keeps a needs-human note', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, reviewDecision: 'CHANGES_REQUESTED' }));
    prStore.alertsBySession = {
      [ACTIVE]: [
        { kind: 'ci_failed', checks: ['e2e'], id: 1, prNumber: 42 },
        { kind: 'new_comments', count: 2, id: 2, prNumber: 42 },
        { kind: 'needs_human', reason: 'Auto-fix gave up', id: 3, prNumber: 42 },
      ],
    };
    await waitFor(() => expect(within(branch).getByTestId('ship-icon')).toHaveClass('animate-pulse'));
    await openBranch();
    expect(screen.getByText('2 new')).toBeTruthy();

    await closeBranch();

    expect(prStore.getAlerts(ACTIVE)).toMatchObject([{ kind: 'needs_human' }]);
  });

  it('says why "review required" holds the PR up', async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED' }));
    const panel = await openBranch();
    // Once: in the Next notice, not again on the Review line.
    expect(within(panel).getAllByText('It needs an approving review to merge into main.')).toHaveLength(1);
    expect(within(nextNotice()).getByText('It needs an approving review to merge into main.')).toBeInTheDocument();
  });

  it('offers no agent fixes or automation on a closed PR, and a way to start a new one', async () => {
    await renderWithPrs(pr({ state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } }));
    await openBranch();

    expect(screen.queryByRole('button', { name: /fix with agent/ })).toBeNull();
    expect(screen.queryByText('Auto')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create PR manually…' })).toBeInTheDocument();
    expect(button().querySelector('.bg-primary')).toBeNull();
  });

  it("says a project isn't on GitHub, and offers it no PR", async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: null, ahead: 2, behind: 0 });
    vi.mocked(window.groveBench.getPrs).mockRejectedValue(new Error(`Error invoking remote method 'pr:list': Error: ${NOT_ON_GITHUB}`));
    renderButton();
    await openBranch();
    expect(await screen.findByText(/isn't on a GitHub host that gh is signed in to/)).toBeInTheDocument();
    expect(screen.queryByText(/last GitHub fetch failed/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Create PR/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Push 2 commits' })).toBeInTheDocument();
  });

  it('does not offer a new PR while one is open', async () => {
    await renderWithPrs(pr(), pr({ number: 38, state: 'MERGED' }));
    await openBranch();
    expect(screen.queryByRole('button', { name: /^Create PR/ })).toBeNull();
  });

  it('offers a new PR for work pushed since the merge, and when it can\'t tell if there is any', async () => {
    const sync = vi.mocked(window.groveBench.getGitSyncStatus);
    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await renderWithPrs(pr({ state: 'MERGED', baseRefName: 'main' }));
    await openBranch();
    expect(screen.queryByRole('button', { name: /^Create PR/ })).toBeNull();

    sync.mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0, sinceMerge: 1 });
    await prStore.refresh(ACTIVE, true);
    expect(await within(nextNotice()).findByText('More work since #42 merged')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();

    sync.mockResolvedValue({ upstream: null, ahead: 0, behind: 0, uncounted: true });
    await prStore.refresh(ACTIVE, true);
    expect(await within(nextNotice()).findByText(/can't tell if this branch has more work/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
  });

  it("colours other PRs as the button's icon would be", async () => {
    await renderWithPrs(
      pr(),
      pr({ number: 70, title: 'Stacked', reviewDecision: 'CHANGES_REQUESTED', checks: null, baseRefName: 'release' }),
      // Closed is grey, as on the icon (it used to be red here).
      pr({ number: 60, title: 'Replaced', state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } }),
    );
    await openBranch();
    const other = screen.getByText('#70').closest('div')!;
    expect(other.querySelector('span')!.className).toContain('bg-amber-500');
    expect(words(other)).toBe('#70 open: Stacked Follow');
    expect(other.querySelector('[title]')).toHaveAttribute('title', expect.stringContaining('(PR #70 open, changes requested)'));
    const closed = screen.getByText('#60').closest('div')!;
    expect(closed.querySelector('span')!.className).toContain('bg-muted-foreground/50');
  });

  it('pushes from the PR tab, and drops a failed push once nothing is left to push', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 0 });
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    renderButton();
    await waitFor(() => expect(button().querySelector('.bg-primary')).not.toBeNull());
    await openBranch();
    // With no PR yet the agent's PR is next (it pushes too); a push on its
    // own is on the branch row.
    expect(within(nextNotice()).getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    await fireEvent.click(await screen.findByRole('button', { name: 'Push' }));
    expect(await screen.findByTestId('push-error')).toHaveTextContent('rejected: non-fast-forward');
    expect(within(nextNotice()).getByText('Push failed')).toBeInTheDocument();
    expect(nextNotice().className).toContain('border-destructive');

    // The agent (or a terminal) pushed it; the next poll sees nothing to push.
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await prStore.refresh(ACTIVE, true);

    await waitFor(() => expect(screen.queryByTestId('push-error')).toBeNull());
    expect(button().getAttribute('title')).not.toContain('push failed');
  });

  it('shows a push that failed in the Changes tab, with the error in the PR tab', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    renderButton();
    // The Changes tab's "& Push" goes through the same store call.
    await prStore.push(ACTIVE).catch(() => {});

    await waitFor(() => expect(button().getAttribute('title')).toContain('push failed'));
    expect(button().querySelector('svg')).toHaveClass('text-red-500');
    await openBranch();
    expect(screen.getByTestId('push-error').textContent).toContain('rejected: non-fast-forward');

    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByTestId('push-error')).toBeNull();
    expect(button().getAttribute('title')).not.toContain('push failed');
  });

  it('stops a push that goes on and on, reads where the branch is, and calls it no failure', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 0 });
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.push).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    vi.mocked(window.groveBench.stopPush).mockResolvedValueOnce(true);
    renderButton();
    await openBranch();
    await fireEvent.click(await screen.findByRole('button', { name: 'Push' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(window.groveBench.stopPush).toHaveBeenCalledWith(ACTIVE);
    expect(screen.getByTestId('push-under-way')).toHaveTextContent('Stopping the push…');
    // It had got there.
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    fail(new Error(`Error invoking remote method 'git:push': Error: ${PUSH_STOPPED}`));
    await waitFor(() => expect(screen.queryByTestId('push-under-way')).toBeNull());
    expect(screen.queryByTestId('push-error')).toBeNull();
    expect(prStore.getSync(ACTIVE).ahead).toBe(0);
  });

  it('offers to catch up after a push refused for commits never fetched', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 0 });
    renderButton();
    await openBranch();
    vi.mocked(window.groveBench.push).mockRejectedValueOnce(new Error('rejected: fetch first'));
    const push = await screen.findByRole('button', { name: 'Push' });
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 2 });
    await fireEvent.click(push);
    expect(await within(nextNotice()).findByRole('button', { name: 'Sort it out with agent' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry push' })).toBeNull();
  });

  it.each([['with gh', true], ['without', false]])('offers to push a branch never pushed, %s, and does not call for it', async (_what, available) => {
    store.prerequisites = { gh: { available } } as never;
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
    vi.mocked(window.groveBench.push).mockResolvedValue(undefined);
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], committed: 0 } };
    renderButton();
    await openBranch();
    await waitFor(() => expect(prStore.syncBySession[ACTIVE]).toBeDefined());
    expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], committed: 1 } };
    const push = await screen.findByRole('button', { name: 'Push' });
    expect(button().querySelector('.bg-primary')).toBeNull();
    await fireEvent.click(push);
    expect(window.groveBench.push).toHaveBeenCalledWith(ACTIVE);
    gitStatusStore.clear(ACTIVE);
  });

  it('retries a failed push from the PR tab: the new error on failure, gone on success', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValueOnce(new Error('rejected: non-fast-forward'));
    renderButton();
    await prStore.push(ACTIVE).catch(() => {});
    await openBranch();

    vi.mocked(window.groveBench.push).mockRejectedValueOnce(new Error('could not read Username'));
    await fireEvent.click(screen.getByRole('button', { name: 'Retry push' }));
    await waitFor(() => expect(screen.getByTestId('push-error').textContent).toContain('could not read Username'));

    vi.mocked(window.groveBench.push).mockResolvedValueOnce(undefined);
    await fireEvent.click(await screen.findByRole('button', { name: 'Retry push' }));
    await waitFor(() => expect(screen.queryByTestId('push-error')).toBeNull());
    expect(window.groveBench.push).toHaveBeenCalledTimes(3);
  });
});

describe('The PR button: a merge or rebase stopped part way', () => {
  afterEach(() => gitStatusStore.clear(ACTIVE));

  it('shows it on the button, and the PR tab opens Changes to finish it', async () => {
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], operation: { kind: 'rebase', branch: 'feat-a', incoming: 'main', step: 1, total: 2 } } };
    renderButton();

    const button = screen.getByTestId('pr-button');
    expect(button).toHaveTextContent('rebasing 1/2');
    expect(button.title).toContain('Rebasing feat-a onto main, step 1 of 2 stopped part way');
    render(PrPanel, { props: { sessionId: ACTIVE } });
    await fireEvent.click(screen.getByRole('button', { name: /finish or abort it in the Changes tab/ }));
    expect(messageStore.getActiveTab(ACTIVE)).toBe('changes');
  });

  it('shows nothing when none is under way', () => {
    renderButton();
    expect(screen.getByTestId('pr-button')).not.toHaveTextContent(/rebasing|merging/);
  });
});
