import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { memoryStore } from '../stores/memory.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { helpStore } from '../stores/help.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { SETTINGS_SECTIONS } from './settings-search.js';

/**
 * The pages the finder and the command palette (lib/app-commands.ts) can go
 * to beside threads: a project's Follow-ups, Memory and Skills, the board,
 * Bookmarks, Help and each part of Settings.
 * So a page you rarely use is a few letters away ("mem api") and needs no
 * button of its own.
 */

export interface FinderPage {
  /** Stays the same between runs of the app. */
  id: string;
  /** Its name: "Memory", "Settings: Git". */
  label: string;
  /** The project it is about, when there is more than one. */
  project?: string;
  /** Beside the thread already, so opening it would do nothing. */
  showing?: boolean;
  open: () => void;
}

/** Every page there is to go to. A project's opens with the project picked
 *  in the sidebar's tiles, as picking it there first would. */
export function allPages(): FinderPage[] {
  const many = store.repos.length > 1;
  const inProject = (id: string, repo: string, label: string, openPage: () => void, showing = false): FinderPage => ({
    id: `${id}:${repo}`,
    label,
    project: many ? store.repoDisplayName(repo) : undefined,
    showing: showing && (!many || pickedProjectStore.path === repo),
    open: () => { if (many) pickedProjectStore.pick(repo); openPage(); },
  });
  return [
    ...store.repos.flatMap((repo) => [
      inProject('follow-ups', repo, 'Follow-ups', () => followUpsStore.toggleDrawer(true), followUpsStore.drawerOpen),
      inProject('memory', repo, 'Memory', () => { memoryStore.panelOpen = true; }),
      inProject('skills', repo, 'Skills', () => skillsPanelStore.showScheduled(repo)),
    ]),
    ...(settingsStore.current.boardView ? [{ id: 'board', label: 'Board', showing: boardStore.open, open: () => boardStore.show() }] : []),
    { id: 'bookmarks', label: 'Bookmarks', showing: bookmarkStore.drawerOpen, open: () => { if (!bookmarkStore.drawerOpen) bookmarkStore.toggleDrawer(); } },
    { id: 'help', label: 'Help', open: () => helpStore.show() },
    ...SETTINGS_SECTIONS.map((s) => ({ id: `settings:${s.id}`, label: `Settings: ${s.label}`, open: () => settingsStore.openAt(s.id) })),
  ];
}

const MAX_PAGES = 6;
/** Shorter than this, a word would match half the pages. */
const MIN_LETTERS = 3;

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Pages the query names. Every word of it must start a word of the page's
 * name or its project's, and one of them, of three letters or more, the
 * page's own name: they go above the threads, so a query about a thread
 * must not bring them up.
 */
export function matchPages(pages: readonly FinderPage[], query: string): FinderPage[] {
  const asked = words(query);
  if (asked.length === 0) return [];
  return pages.filter((p) => {
    const own = words(p.label);
    const all = [...own, ...words(p.project ?? '')];
    return asked.every((q) => all.some((w) => w.startsWith(q)))
      && asked.some((q) => q.length >= MIN_LETTERS && own.some((w) => w.startsWith(q)));
  }).slice(0, MAX_PAGES);
}
