import { boardStore } from '../stores/board.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { AGENT_SPRITES, type AgentSpriteState } from './agent-sprite.js';
import { sessionSpriteState } from './session-sprite-state.js';
import { threadLabel } from './thread-label.js';

/** States worth a word in the title. The rest are quiet. */
const SAID: ReadonlySet<AgentSpriteState> = new Set(['permission', 'asking', 'working', 'starting', 'installing', 'error']);

/** The window's title, for the taskbar, Alt+Tab and screen readers (the
 *  window has no title bar of Windows' own): how many threads need you, then
 *  what the main pane shows. The count and the state go first, as Windows
 *  cuts long titles at the end. */
export function windowTitle(needYou: number): string {
  const parts = ['Grove Bench'];
  const thread = store.activeSession;
  if (boardStore.open) parts.unshift('Board');
  else if (thread) {
    parts.unshift(threadLabel(thread));
    const state = sessionSpriteState(thread);
    if (SAID.has(state)) parts.unshift(AGENT_SPRITES[state].label);
  } else if (draftStore.visible) parts.unshift('New thread');
  return `${needYou > 0 ? `(${needYou}) ` : ''}${parts.join(' · ')}`;
}
