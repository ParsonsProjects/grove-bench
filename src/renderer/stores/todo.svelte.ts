import { ThreadFlagStore } from './saved-thread-state.svelte.js';

/**
 * Threads flagged To do: ones you mean to come back to. The unread flag goes
 * as soon as a thread is opened; a To do flag stays until you clear it, so a
 * follow-up isn't lost once you've looked at the thread. Any thread can carry
 * one, whatever its status.
 */
export const todoStore = new ThreadFlagStore({
  label: 'todo',
  empty: [],
  read: () => window.groveBench.getTodoSessions(),
  write: (ids) => window.groveBench.setTodoSessions(ids),
});
