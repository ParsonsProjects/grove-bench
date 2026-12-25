import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import StatusBarStartedBy from './StatusBarStartedBy.svelte';
import { schedulesStore } from '../stores/schedules.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import type { SkillSchedule, SkillScheduleInput } from '../../shared/skill-schedules.js';

const automation: SkillSchedule = {
  id: 'gh', repoPath: '/repo', agentId: 'claude-code', skill: 'work-issue', note: '', start: 'new', permissionMode: '',
  trigger: { kind: 'githubLabel', label: 'agent-ready' }, timing: { kind: 'every', hours: 4 }, maxOpen: 2, paused: false,
  scheduledFrom: 0, checkedThrough: 0, sessionIds: ['t1'], importedIssues: ['acme/app#12'], lastOutcome: { at: 1, sessionId: 't1' },
};

afterEach(() => {
  cleanup();
  schedulesStore.list = [];
  followUpsStore.list = [];
  skillsPanelStore.close();
});

describe('StatusBarStartedBy', () => {
  it("is left out on a thread no automation started", () => {
    schedulesStore.list = [automation];
    render(StatusBarStartedBy, { sessionId: 'mine' });
    expect(screen.queryByTestId('started-by')).toBeNull();
  });

  it('names the automation and the issue the thread is for', async () => {
    schedulesStore.list = [automation];
    followUpsStore.list = [{
      id: 'f1', repoPath: '/repo', title: 'Crash on save', details: '', createdAt: 1, startedSessionIds: ['t1'],
      source: { kind: 'github', key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12', number: 12, author: 'outsider', labelledBy: 'maintainer', automationId: 'gh' },
    }];
    render(StatusBarStartedBy, { sessionId: 't1' });
    await fireEvent.click(screen.getByRole('button', { name: 'Started by the automation work-issue' }));
    expect(screen.getByText('When an issue gets the label "agent-ready"')).toBeInTheDocument();
    expect(screen.getByText(/by @outsider, labelled by @maintainer/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Issue #12' }));
    expect(mockGroveBench.openExternal).toHaveBeenCalledWith('https://github.com/acme/app/issues/12');
    await fireEvent.click(screen.getByRole('button', { name: 'Open in Scheduled' }));
    expect(skillsPanelStore).toMatchObject({ open: true, tab: 'scheduled', focusRepo: '/repo' });
  });

  it('pauses the automation, sending only what the form edits', async () => {
    schedulesStore.list = [automation];
    mockGroveBench.saveSkillSchedule.mockImplementation(async (input: SkillScheduleInput) => ({ ...automation, ...input, id: 'gh' }));
    render(StatusBarStartedBy, { sessionId: 't1' });
    await fireEvent.click(screen.getByTestId('started-by'));
    await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(mockGroveBench.saveSkillSchedule).toHaveBeenCalled());
    const { scheduledFrom: _f, checkedThrough: _c, sessionIds: _s, importedIssues: _i, lastOutcome: _o, ...fields } = automation;
    expect(mockGroveBench.saveSkillSchedule.mock.calls[0][0]).toEqual({ ...fields, paused: true });
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByTestId('started-by')).toHaveAccessibleName('Started by the automation work-issue (paused)');
  });
});
