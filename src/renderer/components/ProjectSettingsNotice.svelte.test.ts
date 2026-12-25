import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
import ProjectSettingsNotice from './ProjectSettingsNotice.svelte';

const props = { agentId: 'claude-code', agentName: 'Claude Agent', repoPath: '/repo/app' };
const question = { added: false, items: [{ id: 'h1', text: 'Hook after Edit: npx prettier' }, { id: 'm1', text: 'MCP server "db"' }] };

afterEach(() => {
  cleanup();
  mockGroveBench.getProjectRunsQuestion.mockReset().mockResolvedValue(null);
  mockGroveBench.answerProjectRuns.mockReset().mockResolvedValue(undefined);
});

describe('ProjectSettingsNotice', () => {
  it('shows nothing when there is nothing to ask', async () => {
    render(ProjectSettingsNotice, props);
    await waitFor(() => expect(mockGroveBench.getProjectRunsQuestion).toHaveBeenCalledWith('claude-code', '/repo/app'));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it.each([['Use them', true], ['Start without them', false]])('saves %s for what it listed, and goes', async (name, use) => {
    mockGroveBench.getProjectRunsQuestion.mockResolvedValueOnce(question);
    render(ProjectSettingsNotice, props);
    expect(await screen.findByText('Hook after Edit: npx prettier')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name }));
    expect(mockGroveBench.answerProjectRuns).toHaveBeenCalledWith('claude-code', '/repo/app', ['h1', 'm1'], use);
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  });

  it("asks again about what changed while it was being answered, as that wasn't saved", async () => {
    mockGroveBench.getProjectRunsQuestion
      .mockResolvedValueOnce(question)
      .mockResolvedValueOnce({ added: false, items: [{ id: 'h2', text: 'Hook after Edit: npx eslint --fix' }] });
    render(ProjectSettingsNotice, props);
    await fireEvent.click(await screen.findByRole('button', { name: 'Use them' }));
    expect(await screen.findByText('Hook after Edit: npx eslint --fix')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('changed while you were answering');
    expect(screen.queryByText('Hook after Edit: npx prettier')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Use them' }));
    expect(mockGroveBench.answerProjectRuns).toHaveBeenLastCalledWith('claude-code', '/repo/app', ['h2'], true);
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  });

  it('stays, and says why, when the answer could not be saved', async () => {
    mockGroveBench.getProjectRunsQuestion.mockResolvedValue(question);
    mockGroveBench.answerProjectRuns.mockRejectedValue(new Error('disk full'));
    render(ProjectSettingsNotice, props);
    await fireEvent.click(await screen.findByRole('button', { name: 'Use them' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('disk full');
    expect(screen.getByRole('button', { name: 'Use them' })).toBeEnabled();
  });

  it("drops one project's question when another is picked", async () => {
    mockGroveBench.getProjectRunsQuestion.mockResolvedValueOnce(question);
    const { rerender } = render(ProjectSettingsNotice, props);
    await screen.findByRole('note');
    await rerender({ ...props, repoPath: '/repo/other' });
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  });
});
