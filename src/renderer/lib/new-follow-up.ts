import { store } from '../stores/sessions.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';

/** Open the New follow-up dialog in the project you are in: the one picked in
 *  the sidebar's tiles, else that of the thread or new thread open. */
export function openNewFollowUp(): void {
  followUpsStore.openAdd(pickedProjectStore.path ?? store.activeSession?.repoPath ?? draftStore.draft?.repoPath ?? '');
}
