import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import ThreadStartedBy from './ThreadStartedBy.svelte';
import { schedulesStore } from '../stores/schedules.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import type { SkillSchedule, SkillScheduleInput } from '../../shared/skill-schedules.js';

const automation: SkillSchedule = {
  id: 'auto', repoPath: '/repo', agentId: 'claude-code', skill: 'work-issue', note: '', start: 'new', permissionMode: '',
  trigger: { kind: 'followUp', priority: 'normal' }, timing: { kind: 'every', hours: 4 }, maxOpen: 2, paused: false,
  scheduledFrom: 0, checkedThrough: 0, sessionIds: ['t1'], lastOutcome: { at: 1, sessionId: 't1' },
};

afterEach(() => {
  cleanup();
  schedulesStore.list = [];
  followUpsStore.list = [];
  skillsPanelStore.close();
});

describe('ThreadStartedBy', () => {
  it("is left out on a thread no automation started", () => {
    schedulesStore.list = [automation];
    render(ThreadStartedBy, { sessionId: 'mine' });
    expect(screen.queryByTestId('started-by')).toBeNull();
  });

  it('names the automation and the follow-up the thread is for', async () => {
    schedulesStore.list = [automation];
    followUpsStore.list = [{
      id: 'f1', repoPath: '/repo', title: 'Crash on save', details: '', createdAt: 1, startedSessionIds: ['t1'],
    }];
    render(ThreadStartedBy, { sessionId: 't1' });
    await fireEvent.click(screen.getByRole('button', { name: 'Started by the automation work-issue' }));
    expect(screen.getByText('When a follow-up is added (normal or high priority)')).toBeInTheDocument();
    expect(screen.getByText('Crash on save')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Open in Automations' }));
    expect(skillsPanelStore).toMatchObject({ open: true, tab: 'scheduled', focusRepo: '/repo' });
  });

  it('pauses the automation, sending only what the form edits', async () => {
    schedulesStore.list = [automation];
    mockGroveBench.saveSkillSchedule.mockImplementation(async (input: SkillScheduleInput) => ({ ...automation, ...input, id: 'auto' }));
    render(ThreadStartedBy, { sessionId: 't1' });
    await fireEvent.click(screen.getByTestId('started-by'));
    await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(mockGroveBench.saveSkillSchedule).toHaveBeenCalled());
    const { scheduledFrom: _f, checkedThrough: _c, sessionIds: _s, lastOutcome: _o, ...fields } = automation;
    expect(mockGroveBench.saveSkillSchedule.mock.calls[0][0]).toEqual({ ...fields, paused: true });
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByTestId('started-by')).toHaveAccessibleName('Started by the automation work-issue (paused)');
  });
});
