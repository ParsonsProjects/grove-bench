import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/svelte';
import CreatePrDialog from './CreatePrDialog.svelte';
import { mockGroveBench } from '../__mocks__/setup.js';

afterEach(() => {
  cleanup();
  mockGroveBench.getBranchCommits.mockReset();
});

describe('CreatePrDialog', () => {
  it("fills in the title from the commits the pull request will have, by origin's copy of the base", async () => {
    mockGroveBench.getBranchCommits.mockResolvedValue({ commits: [{ subject: 'Fix the login', body: 'It failed.' }] });
    render(CreatePrDialog, { id: 's1', onclose: () => {} });

    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Fix the login'));
    expect(mockGroveBench.getBranchCommits).toHaveBeenCalledWith('s1', 'main', { asPr: true });
  });
});
