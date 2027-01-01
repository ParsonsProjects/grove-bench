import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import AppLogDialog from './AppLogDialog.svelte';
import { appLogStore } from '../stores/appLog.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

const line = (n: number, level: string, message: string) => `[${new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString()}] [${level}] ${message}`;
const LOG = [line(1, 'INFO', 'Started'), line(2, 'ERROR', 'Broke'), '    at here', line(3, 'DEBUG', 'Idle')].join('\n') + '\n';
const rows = () => [...document.querySelectorAll('[data-log-entry]')].map((r) => r.lastElementChild!.textContent);
const count = () => screen.getByTestId('log-count').textContent?.trim();
const writeText = vi.fn(async (_text: string) => {});

async function open(text = LOG, more = false) {
  mockGroveBench.readAppLog.mockResolvedValue({ text, more });
  appLogStore.show();
  render(AppLogDialog);
  await waitFor(() => expect(count()).toMatch(/entr/));
}

beforeEach(() => {
  writeText.mockClear();
  mockGroveBench.showAppLog.mockClear();
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  appLogStore.hide();
  mockGroveBench.readAppLog.mockReset().mockResolvedValue({ text: '', more: false });
});

describe('AppLogDialog', () => {
  it('shows the log newest first, and by level', async () => {
    await open();
    expect(rows()).toEqual(['Idle', 'Broke\n    at here', 'Started']);
    expect(count()).toBe('3 entries');
    await fireEvent.click(screen.getByRole('radio', { name: 'Errors' }));
    expect(rows()).toEqual(['Broke\n    at here']);
    expect(count()).toBe('1 of 3 entries');
  });

  it('writes the day above where it changes, but not above today', async () => {
    const now = new Date(); now.setHours(12, 0, 0, 0);
    const before = new Date(now); before.setDate(now.getDate() - 1);
    await open([before, before, now, now].map((d, i) => `[${d.toISOString()}] [INFO] n${i}`).join('\n'));
    expect([...document.querySelectorAll('li')].map((li) => (li.hasAttribute('data-log-entry') ? li.lastElementChild!.textContent : li.textContent)))
      .toEqual(['n3', 'n2', 'Yesterday', 'n1', 'n0']);
  });

  it('copies what matches, as it is in the file and in its order', async () => {
    await open();
    await fireEvent.click(screen.getByRole('radio', { name: 'Info' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Copy 2 entries' }));
    expect(writeText).toHaveBeenCalledWith([line(1, 'INFO', 'Started'), line(2, 'ERROR', 'Broke'), '    at here'].join('\n'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'broke' } });
    expect(screen.getByRole('button', { name: 'Copy 1 entry' })).toBeInTheDocument();
  });

  it('says when it can\'t copy, until a copy works', async () => {
    await open();
    writeText.mockRejectedValueOnce(new Error('Clipboard busy'));
    await fireEvent.click(screen.getByRole('button', { name: 'Copy all' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Clipboard busy');
    await fireEvent.click(screen.getByRole('button', { name: 'Copy all' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws a long log a page at a time, and says when the files go further back', async () => {
    await open(Array.from({ length: 650 }, (_, i) => line(i, 'INFO', `n${i}`)).join('\n'), true);
    expect(rows()).toHaveLength(300);
    expect(screen.queryByText(/files in the log's folder go further back/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Show older (350)' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Show older (50)' }));
    expect(rows()).toHaveLength(650);
    expect(screen.getByText(/files in the log's folder go further back/)).toBeInTheDocument();
  });

  it('reads it again on Refresh, keeping what it has when that fails', async () => {
    await open();
    mockGroveBench.readAppLog.mockRejectedValueOnce(new Error('EACCES'));
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('EACCES');
    expect(rows()).toHaveLength(3);
    mockGroveBench.readAppLog.mockResolvedValue({ text: LOG + line(4, 'WARN', 'New'), more: false });
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(rows()[0]).toBe('New'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when there is nothing, and shows the file in its folder', async () => {
    await open('');
    expect(screen.getByText('The log is empty.')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }));
    expect(mockGroveBench.showAppLog).toHaveBeenCalledOnce();
  });
});
