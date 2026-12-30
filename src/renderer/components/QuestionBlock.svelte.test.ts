import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';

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

describe('QuestionBlock with a question cut short', () => {
  it('shows all of it on request, and offers that only then', async () => {
    render(QuestionBlock, { ...props, questions: [{ ...questions[0], full: 'All of the question' }, questions[1]], resolved: false });
    expect(screen.queryByText('All of the question')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Show all of it' }));
    expect(screen.getByText('All of the question')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getByText('Which database should the tests use?')).toBeInTheDocument();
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
