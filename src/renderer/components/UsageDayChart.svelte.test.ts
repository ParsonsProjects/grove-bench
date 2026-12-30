import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import { rangeSince } from '../lib/usage-report.js';
import UsageDayChart from './UsageDayChart.svelte';

const used = (day: string, usd: number, turns = 3) => ({ day, usd, input: 1_200_000, output: 30_400, ms: 60_000, turns });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 17, 15, 30));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('UsageDayChart', () => {
  it('draws a column per day of the range, with the largest as the top value', () => {
    render(UsageDayChart, { days: [used('2026-11-12', 4.2), used('2026-11-15', 2.1)], since: rangeSince('week') });
    expect(screen.getByTestId('usage-by-day')).toHaveTextContent('Cost per day');
    const heights = screen.getAllByTestId('usage-day-bar').map((c) => (c.firstElementChild as HTMLElement | null)?.style.height ?? '');
    expect(heights).toEqual(['', '100%', '', '', '50%', '', '']);
    expect(screen.getByTestId('usage-day-top')).toHaveTextContent('$4.20');
    expect(screen.getByTestId('usage-day-ends')).toHaveTextContent(/11.*17/);
  });

  it('draws nothing for one day, or when only one day has turns', async () => {
    const { rerender } = render(UsageDayChart, { days: [used('2026-11-17', 4.2)], since: rangeSince('today') });
    expect(screen.queryByTestId('usage-by-day')).toBeNull();
    await rerender({ since: rangeSince('week') });
    expect(screen.queryByTestId('usage-by-day')).toBeNull();
  });

  it('shows tokens when no turn cost anything', () => {
    render(UsageDayChart, { days: [used('2026-11-12', 0), used('2026-11-15', 0)], since: rangeSince('week') });
    expect(screen.getByRole('slider', { name: 'Tokens per day' })).toBeInTheDocument();
    expect(screen.getByTestId('usage-day-top')).toHaveTextContent('1.2M');
  });

  it('says when a bar is a week', () => {
    render(UsageDayChart, { days: [used('2026-06-03', 1), used('2026-11-15', 2)], since: null });
    expect(screen.getByRole('slider', { name: 'Cost per week' })).toBeInTheDocument();
  });

  it('shows a column\'s figures while the pointer is on it, used or not', async () => {
    render(UsageDayChart, { days: [used('2026-11-12', 4.2, 1), used('2026-11-15', 2.1)], since: rangeSince('week') });
    const columns = screen.getAllByTestId('usage-day-bar');
    expect(screen.queryByTestId('usage-day-tooltip')).toBeNull();
    await fireEvent.pointerEnter(columns[1]);
    expect(screen.getByTestId('usage-day-tooltip')).toHaveTextContent(/\$4\.20.*12.*1\.2M tokens in, 30\.4k out, 1 turn$/);
    await fireEvent.pointerEnter(columns[2]);
    expect(screen.getByTestId('usage-day-tooltip')).toHaveTextContent(/\$0\.00.*13.*0 turns/);
    await fireEvent.pointerLeave(screen.getByRole('slider'));
    expect(screen.queryByTestId('usage-day-tooltip')).toBeNull();
  });

  it('is one tab stop, read bar by bar with the arrow keys', async () => {
    render(UsageDayChart, { days: [used('2026-11-12', 4.2), used('2026-11-17', 2.1)], since: rangeSince('week') });
    const chart = screen.getByRole('slider');
    expect(chart).toHaveAccessibleDescription(/Most: \$4\.20/);
    // Starts at today
    expect(chart).toHaveAttribute('aria-valuenow', '7');
    expect(chart.getAttribute('aria-valuetext')).toMatch(/17.*: \$2\.10, 1\.2M tokens in, 30\.4k out, 3 turns/);
    await fireEvent.focus(chart);
    expect(screen.getByTestId('usage-day-tooltip')).toHaveTextContent('$2.10');
    await fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(chart).toHaveAttribute('aria-valuenow', '7');
    await fireEvent.keyDown(chart, { key: 'Home' });
    await fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(chart).toHaveAttribute('aria-valuenow', '2');
    expect(screen.getByTestId('usage-day-tooltip')).toHaveTextContent('$4.20');
    await fireEvent.blur(chart);
    expect(screen.queryByTestId('usage-day-tooltip')).toBeNull();
  });

  it('stays on the day being read when older days are added in front', async () => {
    const days = [used('2026-11-12', 4.2), used('2026-11-15', 2.1)];
    const { rerender } = render(UsageDayChart, { days, since: null });
    const chart = screen.getByRole('slider');
    await fireEvent.keyDown(chart, { key: 'Home' });
    await rerender({ days: [used('2026-11-10', 1), ...days] });
    expect(chart).toHaveAttribute('aria-valuenow', '3');
    expect(chart.getAttribute('aria-valuetext')).toContain('$4.20');
  });
});
