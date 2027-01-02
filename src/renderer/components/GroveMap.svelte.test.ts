import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import GroveMap from './GroveMap.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';

// jsdom has no canvas: say so quietly, as a real one would draw the scenery.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  // Here, not at a test's end, so a failed test can't leave them stubbed.
  vi.unstubAllGlobals();
  cleanup();
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  store.needsAttention = {};
  store.deferredResume = {};
  messageStore.messagesBySession = {};
  messageStore.isRunning = {};
});

function seed() {
  store.repos = ['/code/app', '/code/site'];
  store.sessions = [
    { id: 'a', branch: 'feat-a', repoPath: '/code/app', status: 'running', displayName: 'Fix the dates', lastActiveAt: 4 },
    { id: 'b', branch: 'feat-b', repoPath: '/code/app', status: 'running', displayName: 'Console filters', lastActiveAt: 3 },
    { id: 'c', branch: 'feat-c', repoPath: '/code/site', status: 'error', displayName: 'Refund export', lastActiveAt: 2 },
    { id: 'd', branch: 'feat-d', repoPath: '/code/site', status: 'stopped', lastActiveAt: 1 },
  ] as never;
  messageStore.setIsRunning('a', true);
  messageStore.messagesBySession['b'] = [
    { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Bash', toolInput: {}, toolUseId: 't1', resolved: false },
  ] as never;
}

describe('GroveMap', () => {
  it('seats each open thread in its project room, with its status', () => {
    seed();
    render(GroveMap);
    expect(screen.getByRole('heading', { name: 'Pick a thread' })).toBeInTheDocument();

    const app = screen.getByRole('region', { name: 'app' });
    expect(within(app).getByRole('button', { name: 'Fix the dates: Working' })).toBeInTheDocument();
    expect(within(app).getByRole('button', { name: 'Console filters: Waiting for you' })).toBeInTheDocument();
    const site = screen.getByRole('region', { name: 'site' });
    expect(within(site).getByRole('button', { name: 'Refund export: Error' })).toBeInTheDocument();
    // Closed threads are left out, as in Pick a thread and the sidebar.
    expect(screen.queryByRole('button', { name: /feat-d/ })).toBeNull();
  });

  it("keeps a long project name's sign within its room, the name whole in its title", () => {
    seed();
    const name = 'platform-services-notifications-and-billing-monorepo';
    store.sessions = store.sessions.map((s) => ({ ...s, repoPath: `/code/${name}` }));
    render(GroveMap);
    const heading = within(screen.getByRole('region', { name })).getByRole('heading', { name });
    expect(heading).toHaveClass('truncate');
    expect(heading).toHaveAttribute('title', name);
    expect(heading.parentElement).toHaveClass('max-w-full');
  });

  it('puts a banner over threads that need you or failed', () => {
    seed();
    render(GroveMap);
    expect(within(screen.getByRole('button', { name: /Console filters/ })).getByText('Needs you')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: /Refund export/ })).getByText('Error')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: /Fix the dates/ })).queryByText('Needs you')).toBeNull();
  });

  it('is night in the dark theme and day in the light one, following the theme as it changes', async () => {
    let light = false;
    const listeners = new Set<(e: { matches: boolean }) => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query.includes('light') && light; },
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
    }));
    seed();
    render(GroveMap);
    const map = document.querySelector('[data-grove-map]')!;
    expect(map.getAttribute('data-time')).toBe('night');
    expect(document.querySelector('.firefly')).not.toBeNull();
    expect(document.querySelector('[data-cloud]')).toBeNull();

    light = true;
    for (const fn of listeners) fn({ matches: true });
    await tick();
    expect(map.getAttribute('data-time')).toBe('day');
    expect(document.querySelector('.firefly')).toBeNull();
    expect(document.querySelector('.butterfly')).not.toBeNull();
    expect(document.querySelector('[data-cloud]')).not.toBeNull();
    // The same people in the same places.
    expect(screen.getByRole('button', { name: 'Fix the dates: Working' })).toBeInTheDocument();
  });

  it('fills the width of the view, its rooms side by side when they fit', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2000);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    seed();
    render(GroveMap);
    await tick();
    const map = document.querySelector<HTMLElement>('[data-grove-map]')!;
    // Whole art units (6px) of the 2000px view.
    expect(map.style.width).toBe('1998px');
    const app = screen.getByRole('region', { name: 'app' });
    const site = screen.getByRole('region', { name: 'site' });
    expect(app.style.top).toBe(site.style.top);
    expect(parseInt(site.style.left)).toBeGreaterThan(parseInt(app.style.left));
  });

  it('opens a thread when you click its person', async () => {
    seed();
    store.needsAttention = { c: true };
    render(GroveMap);
    await fireEvent.click(screen.getByRole('button', { name: /Refund export/ }));
    expect(store.activeSessionId).toBe('c');
    expect(store.needsAttention.c).toBeFalsy();
    // With the keyboard in its message box.
    expect(store.messageBoxFocus).toBe('c');
  });

  it("doesn't open anyone at the end of a drag", async () => {
    seed();
    render(GroveMap);
    const seat = screen.getByRole('button', { name: /Fix the dates/ });
    const viewport = seat.closest('.map-viewport')!;
    await fireEvent.pointerDown(viewport, { button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 1 });
    await fireEvent.pointerMove(viewport, { buttons: 1, clientX: 160, clientY: 130, pointerId: 1 });
    await fireEvent.pointerUp(viewport, { pointerId: 1 });
    await fireEvent.click(seat);
    expect(store.activeSessionId).toBeNull();

    // A plain click afterwards opens it.
    await fireEvent.pointerDown(viewport, { button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 1 });
    await fireEvent.pointerUp(viewport, { pointerId: 1 });
    await fireEvent.click(seat);
    expect(store.activeSessionId).toBe('a');
  });

  it('opens someone from the keyboard after a drag', async () => {
    seed();
    render(GroveMap);
    const seat = screen.getByRole('button', { name: /Fix the dates/ });
    const viewport = seat.closest('.map-viewport')!;
    await fireEvent.pointerDown(viewport, { button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 1 });
    await fireEvent.pointerMove(viewport, { buttons: 1, clientX: 160, clientY: 130, pointerId: 1 });
    await fireEvent.pointerUp(viewport, { pointerId: 1 });
    await new Promise((r) => setTimeout(r, 0));
    // Enter on a focused button: a click with no pointer before it.
    await fireEvent.click(seat);
    expect(store.activeSessionId).toBe('a');
  });

  it('ends a drag whose button came up somewhere else', async () => {
    seed();
    render(GroveMap);
    const seat = screen.getByRole('button', { name: /Fix the dates/ });
    const viewport = seat.closest('.map-viewport')!;
    await fireEvent.pointerDown(viewport, { button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 1 });
    // Back over the map with no button held: no drag, so nothing to stop the click.
    await fireEvent.pointerMove(viewport, { buttons: 0, clientX: 300, clientY: 300, pointerId: 1 });
    await fireEvent.pointerUp(viewport, { pointerId: 1 });
    await fireEvent.click(seat);
    expect(store.activeSessionId).toBe('a');
  });

  it('keeps rooms in Projects order and people in the order their threads started, whatever the sort', () => {
    store.repos = ['/code/site', '/code/app'];
    store.sessions = [
      { id: 'late', branch: 'b1', repoPath: '/code/app', status: 'running', displayName: 'Started last', createdAt: 30, lastActiveAt: 99 },
      { id: 'early', branch: 'b2', repoPath: '/code/app', status: 'running', displayName: 'Started first', createdAt: 10, lastActiveAt: 1 },
      { id: 'site', branch: 'b3', repoPath: '/code/site', status: 'running', displayName: 'Site work', createdAt: 20, lastActiveAt: 50 },
    ] as never;
    render(GroveMap);
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['site', 'app']);
    const app = screen.getByRole('region', { name: 'app' });
    expect([...app.querySelectorAll('[data-seat]')].map((el) => el.getAttribute('data-seat'))).toEqual(['early', 'late']);
  });
});
