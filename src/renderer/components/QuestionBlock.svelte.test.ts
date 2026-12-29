import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';

import QuestionBlock from './QuestionBlock.svelte';
import { PROMPT_KEY_GUARD_MS } from '../lib/prompt-keys.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';

const questions = [
  {
    header: 'Database',
    question: 'Which database should the tests use?',
    multiSelect: false,
    options: [{ label: 'SQLite', description: 'In memory' }, { label: 'Postgres', description: 'Docker' }],
  },
  { header: 'Seed data', question: 'Seed the fixtures?', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] },
];
const props = { sessionId: 's1', requestId: 'r1', questions };

afterEach(() => {
  cleanup();
  settingsStore.current = { ...settingsStore.current, groveCharacters: true };
});

describe('QuestionBlock grove character', () => {
  it('asks once, above the first question, until answered', () => {
    render(QuestionBlock, { ...props, resolved: false });
    expect(screen.getAllByRole('img', { name: 'Asking you a question' })).toHaveLength(1);
  });

  it('shows it was answered', () => {
    render(QuestionBlock, { ...props, resolved: true, response: 'SQLite', selectedLabels: ['SQLite'] });
    expect(screen.getByRole('img', { name: 'Answered' })).toBeInTheDocument();
  });

  it('is left out when grove characters are off', () => {
    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    render(QuestionBlock, { ...props, resolved: false });
    expect(screen.queryByRole('img', { name: 'Asking you a question' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Answer' })).toBeInTheDocument();
  });
});

describe('QuestionBlock timeout', () => {
  it('says nobody answered instead of showing it as answered', () => {
    render(QuestionBlock, { ...props, resolved: true, timedOut: true });
    expect(screen.getByText('no answer after 30 minutes, so the question was closed')).toBeInTheDocument();
    expect(screen.queryByText(/^answered/)).toBeNull();
  });
});

describe('QuestionBlock number keys', () => {
  const one = [questions[0]];

  afterEach(() => {
    store.activeSessionId = null;
    messageStore.messagesBySession = {};
    vi.restoreAllMocks();
  });

  /** The clock the keys' guard reads. */
  let now = 0;
  /** The prompt has been on screen long enough to take keys. */
  const settle = () => { now += PROMPT_KEY_GUARD_MS; };
  beforeEach(() => { vi.spyOn(performance, 'now').mockImplementation(() => now); });

  function openThread() {
    store.activeSessionId = 's1';
    messageStore.messagesBySession = {
      s1: [{ kind: 'question', id: 'q', requestId: 'r1', toolUseId: 't', questions: one, resolved: false }] as never,
    };
  }

  it('pick an option and send it, and show their numbers', async () => {
    const answer = vi.spyOn(messageStore, 'resolveQuestion').mockImplementation(() => {});
    openThread();
    render(QuestionBlock, { ...props, questions: one, resolved: false });
    expect(screen.getByRole('button', { name: /Postgres/ })).toHaveAttribute('aria-keyshortcuts', '2');
    // Too soon to have read it.
    await fireEvent.keyDown(window, { key: '1' });
    expect(answer).not.toHaveBeenCalled();
    settle();
    await fireEvent.keyDown(window, { key: '2' });
    expect(answer).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres']);
  });

  it('take no number past the options, or on a prompt with more than one choice to make', async () => {
    const answer = vi.spyOn(messageStore, 'resolveQuestion').mockImplementation(() => {});
    openThread();
    render(QuestionBlock, { ...props, questions: one, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: '3' });
    expect(answer).not.toHaveBeenCalled();

    cleanup();
    render(QuestionBlock, { ...props, resolved: false });
    settle();
    await fireEvent.keyDown(window, { key: '1' });
    expect(answer).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /SQLite/ })).not.toHaveAttribute('aria-keyshortcuts');
  });
});

describe('QuestionBlock with only its own answers', () => {
  it('takes no typed answer, and sends the one picked', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockResolvedValue(undefined);
    render(QuestionBlock, { ...props, questions: [questions[0]], choicesOnly: true, resolved: false });
    expect(screen.queryByRole('textbox')).toBeNull();
    const answer = screen.getByRole('button', { name: 'Answer' });
    expect(answer).toBeDisabled();
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    await fireEvent.click(answer);
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres']);
    resolve.mockRestore();
  });
});

describe('QuestionBlock for a screen reader', () => {
  it('groups the answers under their question, and says which are chosen', async () => {
    render(QuestionBlock, { ...props, resolved: false });
    const group = screen.getByRole('group', { name: 'Which database should the tests use?' });
    const [sqlite, postgres] = within(group).getAllByRole('button');
    expect(sqlite).toHaveAttribute('aria-pressed', 'false');
    await fireEvent.click(postgres);
    expect(sqlite).toHaveAttribute('aria-pressed', 'false');
    expect(postgres).toHaveAttribute('aria-pressed', 'true');
  });
});
