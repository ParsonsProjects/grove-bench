import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';

import QuestionBlock from './QuestionBlock.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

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

describe('QuestionBlock with only its own answers', () => {
  it('takes no typed answer, and sends the one picked', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockResolvedValue(undefined);
    render(QuestionBlock, { ...props, questions: [questions[0]], choicesOnly: true, resolved: false });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres']);
    resolve.mockRestore();
  });
});

describe('QuestionBlock with one answer to pick', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('answers on the click', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockResolvedValue(undefined);
    render(QuestionBlock, { ...props, questions: [questions[0]], resolved: false });
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres']);
  });

  it('waits once something is typed, so both go together', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockResolvedValue(undefined);
    render(QuestionBlock, { ...props, questions: [questions[0]], resolved: false });
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'version 16' } });
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    expect(resolve).not.toHaveBeenCalled();
  });

  it('waits when several can be picked, or there are more questions', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockResolvedValue(undefined);
    render(QuestionBlock, { ...props, questions: [{ ...questions[0], multiSelect: true }], resolved: false });
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    cleanup();
    render(QuestionBlock, { ...props, questions: [questions[0], { ...questions[0], question: 'And for tests?' }], resolved: false });
    await fireEvent.click(screen.getAllByRole('button', { name: /Postgres/ })[0]);
    expect(resolve).not.toHaveBeenCalled();
  });
});
