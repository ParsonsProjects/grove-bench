import { describe, it, expect, afterEach } from 'vitest';
import { firstOpenPrompt, isTypingTarget, promptKey, promptKeysLive } from './prompt-keys.js';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

afterEach(() => {
  document.body.innerHTML = '';
  store.activeSessionId = null;
  messageStore.messagesBySession = {};
  messageStore.activeTabBySession = {};
  boardStore.open = false;
  settingsStore.panelOpen = false;
});

function el(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.querySelector('[data-t]')!;
}

const press = (key: string, target: EventTarget, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};

describe('typing targets', () => {
  it('are text boxes, editors, the terminal, menus and dialogs', () => {
    for (const html of [
      '<input data-t type="text">', '<input data-t>', '<textarea data-t></textarea>', '<select data-t></select>',
      '<div data-t contenteditable="true"></div>', '<div class="xterm"><span data-t></span></div>',
      '<div role="dialog"><button data-t></button></div>', '<div role="menu"><div data-t></div></div>',
      // The Follow-ups and Bookmarks drawers and the panel beside the thread.
      '<aside data-own-keys><button data-t></button></aside>',
    ]) {
      const t = el(html);
      // jsdom has no isContentEditable; a browser sets it from the attribute.
      if (t.hasAttribute('contenteditable')) Object.defineProperty(t, 'isContentEditable', { value: true });
      expect(isTypingTarget(t), html).toBe(true);
    }
  });

  it('are not buttons, checkboxes or the page', () => {
    for (const html of ['<button data-t></button>', '<input data-t type="checkbox">', '<div data-t></div>']) {
      expect(isTypingTarget(el(html)), html).toBe(false);
    }
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('prompt keys', () => {
  it('take a bare key press, in lower case', () => {
    const page = el('<div data-t></div>');
    expect(promptKey(press('A', page))).toBe('a');
    expect(promptKey(press('3', page))).toBe('3');
  });

  it('leave out modifiers, held keys, handled keys, named keys and typing', () => {
    const page = el('<div data-t></div>');
    expect(promptKey(press('a', page, { ctrlKey: true }))).toBeNull();
    expect(promptKey(press('a', page, { altKey: true }))).toBeNull();
    expect(promptKey(press('a', page, { metaKey: true }))).toBeNull();
    expect(promptKey(press('a', page, { repeat: true }))).toBeNull();
    expect(promptKey(press('Enter', page))).toBeNull();
    const handled = press('a', page);
    handled.preventDefault();
    expect(promptKey(handled)).toBeNull();
    expect(promptKey(press('a', el('<textarea data-t></textarea>')))).toBeNull();
  });
});

const permission = (requestId: string, resolved = false) => ({
  kind: 'permission', id: requestId, requestId, toolName: 'Bash', toolInput: {}, toolUseId: requestId, resolved,
}) as ChatMessage;
const question = (requestId: string) => ({
  kind: 'question', id: requestId, requestId, toolUseId: requestId, questions: [], resolved: false,
}) as ChatMessage;

describe('the first open prompt', () => {
  it('is the first unanswered one, skipping one named', () => {
    const msgs = [permission('r1', true), question('r2'), permission('r3')];
    expect(firstOpenPrompt(msgs)).toBe('r2');
    expect(firstOpenPrompt(msgs, 'r2')).toBe('r3');
    expect(firstOpenPrompt([permission('r1', true)])).toBeNull();
  });
});

describe('when keys are live', () => {
  it('only on the open thread\'s Thread tab, for its first prompt, with nothing over it', () => {
    messageStore.messagesBySession = { s1: [permission('r1'), permission('r2')] };
    expect(promptKeysLive('s1', 'r1')).toBe(false);
    store.activeSessionId = 's1';
    expect(promptKeysLive('s1', 'r1')).toBe(true);
    expect(promptKeysLive('s1', 'r2')).toBe(false);

    messageStore.setActiveTab('s1', 'terminal');
    expect(promptKeysLive('s1', 'r1')).toBe(false);
    messageStore.setActiveTab('s1', 'activity');

    boardStore.open = true;
    expect(promptKeysLive('s1', 'r1')).toBe(false);
    boardStore.open = false;
    settingsStore.panelOpen = true;
    expect(promptKeysLive('s1', 'r1')).toBe(false);
  });
});
