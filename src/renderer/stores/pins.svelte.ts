import { ThreadFlagStore } from './saved-thread-state.svelte.js';

/** Threads pinned to the top of the sidebar. A pin moves a thread up in the
 *  views that list it; it doesn't add it to the ones that don't. */
export const pinStore = new ThreadFlagStore({
  label: 'pins',
  empty: [],
  read: () => window.groveBench.getPinnedSessions(),
  write: (ids) => window.groveBench.setPinnedSessions(ids),
});
