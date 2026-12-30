import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import type { UsageSummary } from '../../shared/types.js';
import { store } from '../stores/sessions.svelte.js';
import { usageReportStore } from '../stores/usageReport.svelte.js';
import UsageDialog from './UsageDialog.svelte';

afterEach(() => {
  cleanup();
  usageReportStore.open = false;
  vi.restoreAllMocks();
  store.sessions = [];
  store.activeSessionId = null;
  store.needsAttention = {};
  store.messageBoxFocus = null;
});

const used = { usd: 1, input: 10, output: 1, ms: 1000, turns: 1 };
const SUMMARY: UsageSummary = {
  total: used,
  byModel: [],
  byThread: [{ thread: 't1', title: 'Fix the parser', repoPath: '/code/app', agent: 'claude-code', removed: false, ...used }],
  byDay: [],
  undated: { usd: 0, input: 0, output: 0, ms: 0, turns: 0 },
  recordingSince: null,
  backfilling: false,
};

describe('UsageDialog', () => {
  it('shows every thread\'s usage while open, and closes on Escape', async () => {
    usageReportStore.open = true;
    render(UsageDialog);
    const dialog = await screen.findByRole('dialog', { name: 'Usage' });
    expect(dialog).toContainElement(await screen.findByTestId('usage-report'));
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(usageReportStore.open).toBe(false));
  });

  // The thread may be another one or the one already open, whose control had
  // the keyboard before the dialog.
  it.each([['another thread', null], ['the thread already open', 't1']])('opens %s from its row, with the keyboard for its message box', async (_, active) => {
    vi.spyOn(window.groveBench, 'getUsageSummary').mockResolvedValue(SUMMARY);
    store.sessions = [{ id: 't1', branch: 'fix', repoPath: '/code/app', status: 'stopped' }] as any;
    store.activeSessionId = active;
    store.markNeedsAttention('t1');
    const before = document.body.appendChild(document.createElement('button'));
    try {
      before.focus();
      usageReportStore.open = true;
      render(UsageDialog);
      const row = await screen.findByRole('button', { name: 'Fix the parser' });
      row.focus();
      await fireEvent.click(row);
      expect(usageReportStore.open).toBe(false);
      expect(store.activeSessionId).toBe('t1');
      expect(store.needsAttention).toEqual({});
      await waitFor(() => expect(store.messageBoxFocus).toBe('t1'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // Nothing has it, so the message box takes it.
      expect(document.body).toHaveFocus();
    } finally {
      before.remove();
    }
  });

  // The row can still be clicked while the dialog fades out.
  it('gives the keyboard back the next time, after a double-click on a row', async () => {
    store.sessions = [{ id: 't1', branch: 'fix', repoPath: '/code/app', status: 'stopped' }] as any;
    const before = document.body.appendChild(document.createElement('button'));
    try {
      usageReportStore.open = true;
      render(UsageDialog);
      await screen.findByRole('dialog', { name: 'Usage' });
      usageReportStore.openThread('t1');
      await waitFor(() => expect(store.messageBoxFocus).toBe('t1'));
      usageReportStore.openThread('t1');
      store.messageBoxFocus = null;

      before.focus();
      usageReportStore.open = true;
      await waitFor(() => expect(before).not.toHaveFocus());
      usageReportStore.open = false;
      await waitFor(() => expect(before).toHaveFocus());
      expect(store.messageBoxFocus).toBeNull();
    } finally {
      before.remove();
    }
  });

  it('gives the keyboard back when closed without opening a thread', async () => {
    const before = document.body.appendChild(document.createElement('button'));
    try {
      before.focus();
      usageReportStore.open = true;
      render(UsageDialog);
      await screen.findByRole('dialog', { name: 'Usage' });
      await waitFor(() => expect(before).not.toHaveFocus());
      usageReportStore.open = false;
      await waitFor(() => expect(before).toHaveFocus());
      expect(store.messageBoxFocus).toBeNull();
    } finally {
      before.remove();
    }
  });
});
