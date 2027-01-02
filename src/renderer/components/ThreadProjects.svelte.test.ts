import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import PrButton from './PrButton.svelte';
import PrPanel from './PrPanel.svelte';
import ProjectSwitch from './ProjectSwitch.svelte';
import ThreadProjects from './ThreadProjects.svelte';
import { store } from '../stores/sessions.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import type { GroveBenchAPI, LinkedProjectStatus, PrInfo } from '../../shared/types.js';

const SID = 'linked-bar-session';
/** The linked project, as the PR store and main name it. */
const LINKED = checkoutId(SID, '/code/billing');
const groveBench = () => (window as any).groveBench as {
  getLinkedStatus: Mock<GroveBenchAPI['getLinkedStatus']>;
  openSessionFolder: Mock<GroveBenchAPI['openSessionFolder']>;
  unlinkProject: Mock<GroveBenchAPI['unlinkProject']>;
};

const status = (extra: Partial<LinkedProjectStatus> = {}): LinkedProjectStatus => ({
  repoPath: '/code/billing',
  path: '/wt/hash/linked-bar-session',
  branch: 'fix-login',
  uncommitted: 3,
  sync: { upstream: 'origin/fix-login', ahead: 2, behind: 0 },
  base: 'main',
  unmerged: 4, loose: 0,
  ...extra,
});

beforeEach(() => {
  store.repos = ['/code/app', '/code/billing'];
  store.sessions = [{ id: SID, branch: 'fix-login', repoPath: '/code/app', status: 'running', linkedRepos: ['/code/billing'] }];
  groveBench().getLinkedStatus.mockReset();
  groveBench().openSessionFolder.mockClear();
});

afterEach(() => {
  cleanup();
  linkedStore.forget(SID);
  prStore.clear(SID);
  messageStore.destroySession(SID);
  vi.mocked(window.groveBench.getPrs).mockReset();
  vi.mocked(window.groveBench.getGitSyncStatus).mockReset();
  store.sessions = [];
  store.repos = [];
});

const PR: PrInfo = {
  number: 42, url: 'https://github.com/o/billing/pull/42', state: 'OPEN', title: 'Fix login', headRefName: 'fix-login', baseRefName: 'main',
  headSha: 'abc1234', reviewDecision: '', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'],
};

/** Billing has PR #42; the thread's own project has none. */
function withLinkedPr(over: Partial<PrInfo> = {}) {
  vi.mocked(window.groveBench.getPrs).mockImplementation(async (id) => (id === LINKED ? [{ ...PR, ...over }] : []));
  vi.mocked(window.groveBench.getGitSyncStatus).mockImplementation(async (id) => ({ upstream: 'origin/fix-login', ahead: id === LINKED ? 0 : 1, behind: 0 }));
}

/** With the header's PR button, which reads their pull requests. */
async function openProjects() {
  render(PrButton, { sessionId: SID, onopen: () => {} });
  render(ThreadProjects, { sessionId: SID });
  await fireEvent.click(screen.getByTestId('thread-project-button'));
}
const row = (name: string) => screen.getAllByTestId('thread-project').find((r) => within(r).queryByText(name))!;

describe('The projects in a thread', () => {
  it('lists its own project and the linked ones, with what is left to do in each', async () => {
    withLinkedPr();
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    await openProjects();

    expect(screen.getByTestId('thread-project-button').textContent).toMatch(/app\s*\+\s*billing/);
    expect(within(row('app')).getByText('started here')).toBeInTheDocument();
    await waitFor(() => expect(row('app').textContent).toContain('1 to push · no PR yet'));
    await waitFor(() => expect(row('billing').textContent).toContain('3 files not committed · 2 to push · PR #42 open'));
    // The thread's own branch name goes without saying.
    expect(screen.queryByTestId('linked-branch')).toBeNull();
    // The header's PR button speaks for all of them.
    expect(screen.getByTestId('pr-button').title).toContain('billing: 1 of 1 check failed');
  });

  it("counts the thread's own files not committed, not all its branch changed, and says when they can't be read", async () => {
    withLinkedPr();
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    const file = (filePath: string) => ({ status: 'modified' as const, staged: false, filePath });
    gitStatusStore.statusBySession = { [SID]: { entries: [file('a.ts'), file('b.ts')], baseRef: 'main', uncommitted: 1 } };
    await openProjects();
    await waitFor(() => expect(row('app').textContent).toContain('1 file not committed · 1 to push'));
    gitStatusStore.statusBySession = { [SID]: { entries: [], error: 'git timed out' } };
    await waitFor(() => expect(row('app').textContent).toContain("couldn't read its changes · 1 to push"));
    gitStatusStore.clear(SID);
  });

  it('names the branch when the linked worktree has another one checked out', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status({ branch: 'hotfix' })]);
    await openProjects();
    expect(await screen.findByTestId('linked-branch')).toHaveTextContent('hotfix');
  });

  it("opens a project's changes and PR, one choice for both tabs", async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    await openProjects();
    await waitFor(() => expect(row('billing').textContent).toContain('to push'));
    await fireEvent.click(screen.getByRole('button', { name: 'billing: Branch' }));
    expect(messageStore.getActiveTab(SID)).toBe('pr');
    expect(linkedStore.shown(SID)).toBe('/code/billing');
    expect(screen.queryByTestId('thread-projects')).toBeNull();

    await fireEvent.click(screen.getByTestId('thread-project-button'));
    await fireEvent.click(screen.getByRole('button', { name: 'app: Changes' }));
    expect(messageStore.getActiveTab(SID)).toBe('changes');
    expect(linkedStore.shown(SID)).toBeNull();
  });

  it('adds a project from the same place, and is only a name when there is none to add', async () => {
    store.sessions = [{ ...store.sessions[0], linkedRepos: undefined }];
    await openProjects();
    await fireEvent.click(screen.getByRole('button', { name: 'Add a project…' }));
    expect(linkedStore.linkDialogFor).toBe(SID);
    // Where the dialog returns the keyboard: the row that opened it is gone.
    linkedStore.linkDialogFor = null;
    await fireEvent.click(screen.getByTestId('thread-project-button'));
    screen.getByRole('button', { name: 'Add a project…' }).focus();
    await fireEvent.click(screen.getByRole('button', { name: 'Add a project…' }));
    expect(screen.getByTestId('thread-project-button')).toHaveFocus();
    expect(groveBench().getLinkedStatus).not.toHaveBeenCalled();

    cleanup();
    store.repos = ['/code/app'];
    render(ThreadProjects, { sessionId: SID });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('app')).toBeInTheDocument();
  });

  it('tells two projects whose folders have the same name apart, in the list and the switch of the other tabs', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status({ repoPath: '/play/app' })]);
    store.sessions = [{ ...store.sessions[0], linkedRepos: ['/play/app'] }];
    await openProjects();
    expect(screen.getByTestId('thread-project-button').textContent).toMatch(/code\/app\s*\+\s*play\/app/);
    expect(row('play/app')).toBeInTheDocument();
    cleanup();
    render(ProjectSwitch, { sessionId: SID, testid: 'switch' });
    expect(screen.getByTestId('switch')).toHaveTextContent(/Project\s*code\/app\s*play\/app/);
  });

  it('counts the projects after the first linked one, and says why none can be added', async () => {
    store.repos = [...store.repos, '/code/docs', '/code/web'];
    store.sessions = [{ ...store.sessions[0], status: 'stopped', linkedRepos: ['/code/billing', '/code/docs'] }];
    groveBench().getLinkedStatus.mockResolvedValue([status(), status({ repoPath: '/code/docs' })]);
    await openProjects();
    expect(screen.getByTestId('thread-project-button').textContent).toMatch(/app\s*\+\s*billing\s*\+1/);
    const add = screen.getByRole('button', { name: 'Add a project…' });
    expect(add).toBeDisabled();
    expect(add.title).toBe('Open the thread first');
  });

  it("shows a project the agent asked for at once", async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    store.sessions = [{ ...store.sessions[0], linkedRepos: undefined }];
    render(ThreadProjects, { sessionId: SID });
    linkedStore.linksChanged(SID, ['/code/billing']);
    await waitFor(() => expect(screen.getByTestId('thread-project-button').textContent).toContain('billing'));
    await waitFor(() => expect(linkedStore.uncommitted(SID)).toBe(3));
  });

  it('reads again after a turn that ends during a read, which may have looked too soon', async () => {
    const reads: ((statuses: LinkedProjectStatus[]) => void)[] = [];
    groveBench().getLinkedStatus.mockImplementation(() => new Promise((resolve) => { reads.push(resolve); }));
    messageStore.setIsRunning(SID, true);
    render(ThreadProjects, { sessionId: SID });
    await waitFor(() => expect(reads).toHaveLength(1), { timeout: 5000 });
    messageStore.setIsRunning(SID, false);
    await tick();
    window.dispatchEvent(new Event('focus'));
    expect(reads).toHaveLength(1);

    reads[0]([status({ uncommitted: 3 })]);
    await waitFor(() => expect(reads).toHaveLength(2), { timeout: 5000 });
    reads[1]([status({ uncommitted: 0 })]);
    await waitFor(() => expect(linkedStore.uncommitted(SID)).toBe(0), { timeout: 5000 });
    expect(reads).toHaveLength(2);
  });

  it("drops a link main doesn't have, once the thread is set up", async () => {
    groveBench().getLinkedStatus.mockResolvedValue([]);
    await openProjects();
    await waitFor(() => expect(store.sessions[0].linkedRepos).toBeUndefined());
  });

  it("keeps the links of a thread still being set up, which main hasn't made yet", async () => {
    store.sessions = [{ ...store.sessions[0], status: 'starting' }];
    groveBench().getLinkedStatus.mockResolvedValue([]);
    await openProjects();
    await waitFor(() => expect(groveBench().getLinkedStatus).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(store.sessions[0].linkedRepos).toEqual(['/code/billing']);
  });

  it('says when a worktree is gone, and offers nothing it can\'t open', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status({ missing: true, branch: null, uncommitted: null, sync: null })]);
    await openProjects();
    await waitFor(() => expect(row('billing').textContent).toContain('gone'));
    expect(screen.queryByRole('button', { name: 'billing: Branch' })).toBeNull();
  });
});

describe('Removing a project from a thread', () => {
  async function askRemove() {
    await waitFor(() => expect(row('billing').textContent).toContain('not committed'));
    await fireEvent.click(screen.getByRole('button', { name: 'More for billing' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: /Remove from this thread/ }));
  }

  it('warns about commits there on no branch, with the branch kept', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status({ loose: 2 })]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-loose')).toHaveTextContent("2 commits there aren't on any branch, so removing the worktree can lose them.");
  });

  it('warns about commits only in its submodules', async () => {
    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => [status(opts?.loose ? { submoduleCommits: 1 } : {})]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-submodule')).toHaveTextContent("1 commit or stash in its submodules, or in other repositories inside it, isn't pushed, so removing the worktree can lose it.");
  });

  it('names the files git ignores there, a copied .env that differs among them', async () => {
    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => [status(opts?.loose ? { ignored: ['.env', 'dist/'], changedCopies: ['.env'] } : {})]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-ignored')).toHaveTextContent('Files git ignores there go too: .env and dist/.');
  });

  it("says so when it can't check again", async () => {
    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => {
      if (opts?.loose) throw new Error('git died');
      return [status()];
    });
    await openProjects();
    await askRemove();
    expect(await screen.findByText(/Couldn't check the worktree for uncommitted changes/)).toBeInTheDocument();
  });

  it("says when the project's own folder is gone, and offers nothing that needs it", async () => {
    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => [
      status(opts?.loose ? { projectMissing: true, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null } : {}),
    ]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-project-missing')).toHaveTextContent(/isn't at \/code\/billing, so the worktree couldn't be checked .* go to the trash/);
    expect(screen.queryByText(/Any it has will be lost/)).toBeNull();
    expect(screen.queryByLabelText(/Also delete the branch/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
  });

  it("waits for the drive of a worktree that is away, and removes one that was deleted", async () => {
    const gone = { missing: true, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null };
    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => [status(opts?.loose ? { ...gone, away: true } : {})]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-away')).toHaveTextContent("on a drive that isn't connected");
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    cleanup();

    groveBench().getLinkedStatus.mockImplementation(async (_id, opts) => [status(opts?.loose ? gone : {})]);
    await openProjects();
    await askRemove();
    expect(await screen.findByTestId('remove-gone')).toHaveTextContent('The worktree was deleted already');
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
  });

  it("says so when it can't check the branch to delete", async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status({ unmerged: null })]);
    await openProjects();
    await askRemove();
    await screen.findByTestId('remove-uncommitted');
    expect(screen.queryByTestId('remove-unmerged-failed')).toBeNull();
    await fireEvent.click(screen.getByLabelText(/Also delete the branch/));
    expect(screen.getByTestId('remove-unmerged-failed')).toHaveTextContent("Couldn't check whether its branch has commits that aren't on the default branch.");
  });

  it("doesn't warn about commits a squash merged PR there has", async () => {
    withLinkedPr({ state: 'MERGED' });
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    const commits = vi.mocked(window.groveBench.getBranchCommits).mockResolvedValue({ commits: [{ subject: 'since', body: '' }] });
    await openProjects();
    await askRemove();
    await screen.findByTestId('remove-uncommitted');
    await fireEvent.click(screen.getByLabelText(/Also delete the branch/));
    expect(screen.getByText(/1 commit on fix-login/)).toBeInTheDocument();
    expect(commits).toHaveBeenCalledWith(LINKED, 'main', expect.objectContaining({ merged: ['abc1234'] }));
    commits.mockReset().mockResolvedValue({ commits: [] });
  });

  it('checks again, warns about uncommitted files and unmerged commits, then removes it', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    groveBench().unlinkProject.mockClear();
    await openProjects();
    await askRemove();

    expect(await screen.findByTestId('remove-uncommitted')).toHaveTextContent('3 files have uncommitted changes there that will be lost.');
    await fireEvent.click(screen.getByLabelText('Also delete the branch in billing, if this thread made it'));
    expect(screen.getByText(/4 commits on fix-login/)).toBeInTheDocument();

    groveBench().getLinkedStatus.mockResolvedValue([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(groveBench().unlinkProject).toHaveBeenCalledWith(SID, '/code/billing', true));
    await waitFor(() => expect(store.sessions[0].linkedRepos).toBeUndefined());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Remove billing/ })).toBeNull());
  });

  it("drops a status read that started before it, so the project doesn't come back", async () => {
    let answerOld!: (v: LinkedProjectStatus[]) => void;
    groveBench().getLinkedStatus.mockResolvedValueOnce([status()]);
    await linkedStore.refresh(SID);
    // A poll that is slow to answer, started before the project went.
    groveBench().getLinkedStatus.mockImplementationOnce(() => new Promise((r) => { answerOld = r; }));
    void linkedStore.refresh(SID);
    groveBench().getLinkedStatus.mockResolvedValue([]);
    await linkedStore.unlink(SID, '/code/billing', false);
    answerOld([status()]);
    await new Promise((r) => setTimeout(r, 20));
    expect(linkedStore.get(SID)).toEqual([]);
  });

  it('keeps it and says why when main refuses', async () => {
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    groveBench().unlinkProject.mockRejectedValueOnce(new Error('Wait for the turn to end.'));
    await openProjects();
    await askRemove();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled());
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Wait for the turn to end.')).toBeInTheDocument();
    expect(store.sessions[0].linkedRepos).toEqual(['/code/billing']);
  });
});

describe("The Branch tab for a linked project", () => {
  async function openLinkedPr(over: Partial<PrInfo> = {}) {
    withLinkedPr(over);
    groveBench().getLinkedStatus.mockResolvedValue([status()]);
    await linkedStore.refresh(SID);
    prStore.refreshThread(SID, true);
    render(PrPanel, { sessionId: SID });
    await fireEvent.click(within(screen.getByTestId('pr-project-switch')).getByRole('radio', { name: 'billing' }));
    return screen.findByRole('heading', { name: '#42 Fix login' });
  }

  it("shows its PR, and asks the thread's agent about it by name and folder", async () => {
    vi.mocked(window.groveBench.sendMessage).mockClear();
    await openLinkedPr();
    // Its worktree stays on its branch.
    expect(screen.queryByRole('button', { name: /switch branch/ })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Fix with agent' }));
    const [to, prompt] = vi.mocked(window.groveBench.sendMessage).mock.calls[0];
    expect(to).toBe(SID);
    expect(prompt).toContain('This is about billing, the other project you work in here, at /wt/hash/linked-bar-session.');
    expect(prompt).toContain('CI is failing on PR #42');
  });

  it('merges it there, and leaves the thread to its own project', async () => {
    vi.mocked(window.groveBench.mergePr).mockClear();
    await openLinkedPr({ checks: { total: 1, passed: 1, failed: 0, pending: 0 }, failingChecks: [], mergeState: 'clean' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Squash and merge' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(LINKED, expect.objectContaining({ number: 42, headSha: 'abc1234' }), 'fix-login'));
    cleanup();
    await openLinkedPr({ state: 'MERGED' });
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete thread…' })).toBeNull();
  });

  it('forgets what it kept for a linked project with the thread', () => {
    prStore.setAuto(LINKED, { fixCi: true });
    prStore.setDismissed(LINKED, ['comment-1'], true);
    prStore.clear(SID);
    expect(prStore.getAuto(LINKED).fixCi).toBe(false);
    expect(prStore.getDismissedComments(LINKED)).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.includes(SID))).toEqual([]);
  });
});
