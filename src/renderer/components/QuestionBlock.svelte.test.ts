import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';

import QuestionBlock from './QuestionBlock.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { forgetAllTyped } from '../lib/typed-text.js';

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
  forgetAllTyped('s1');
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

describe('QuestionBlock half answered', () => {
  const own = () => screen.getByRole('textbox', { name: 'Your own answer' });
  const open = (requestId: string, over = {}) => render(QuestionBlock, { ...props, sessionId: 'half', requestId, resolved: false, ...over });
  const saved = () => localStorage.getItem('grove-bench:typed:half');
  afterEach(() => messageStore.destroySession('half'));

  it('has what was picked and typed after a reload, until it is answered', async () => {
    open('q1');
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    await fireEvent.input(own(), { target: { value: 'version 16' } });
    cleanup();

    open('q2');
    expect(own()).toHaveValue('');
    cleanup();
    open('q1');
    expect(own()).toHaveValue('version 16');
    expect(screen.getByRole('button', { name: /Postgres/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /SQLite/ })).toHaveAttribute('aria-pressed', 'false');

    await fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(saved()).toBeNull();
  });

  it('is forgotten once the agent stopped waiting', async () => {
    open('q1');
    await fireEvent.input(own(), { target: { value: 'version 16' } });
    messageStore.resolveReplayedPermissions('half', new Set(['q1']));
    expect(saved()).toContain('version 16');
    messageStore.resolveReplayedPermissions('half', new Set());
    expect(saved()).toBeNull();
  });

  const ask = (question: string) => open('q1', { questions: [{ header: 'Setup', question, multiSelect: false, options: [] }] });

  it.each([
    'What is the API key for staging?', 'What is your AWS access key?', 'Paste the Stripe live key', 'SSH key for the server?', 'What is the license key?',
    'What is STRIPE_KEY set to?', 'Enter the encryption key', '2FA code from your authenticator', 'Which verification code did you get?',
    'Database connection string for production?', 'What is the DATABASE_URL?', 'Your GitHub PAT?', 'pwd for the admin user', 'What is your sudo password?',
  ])('is never saved when it may be a password or a key: %s', async (question) => {
    ask(question);
    await fireEvent.input(own(), { target: { value: 'abc123' } });
    expect(saved()).toBeNull();
  });

  it.each([
    'Which keyboard layout?', 'Which hotkey opens it?', 'What should the primary key be?', 'Which path should the docs go in?', 'Should it compare patterns or strings?', 'Which status code should it return?',
  ])('is saved when it is an ordinary one: %s', async (question) => {
    ask(question);
    await fireEvent.input(own(), { target: { value: 'the second one' } });
    expect(saved()).toContain('the second one');
  });

  it.each([
    'use abc_16C7e42F292c6912E7710c83', 'madeUp4Key39HqLyjW', 'postgres://app:hunter2@db.example.com/app', '-----BEGIN PRIVATE KEY-----',
  ])('is not saved, nor what was of it, once it reads like a key: %s', async (key) => {
    open('q1');
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    await fireEvent.input(own(), { target: { value: 'use' } });
    expect(saved()).toContain('use');
    await fireEvent.input(own(), { target: { value: key } });
    expect(JSON.parse(saved()!)).toEqual({ q1: { text: '', picked: expect.any(Array) } });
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
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres'], []);
    expect(screen.queryByRole('button', { name: 'Attach files to your answer' })).toBeNull();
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

describe('QuestionBlock with files attached to the answer', () => {
  const png = () => new File(['x'], 'image.png', { type: 'image/png' });
  const clipboard = (...files: File[]) => ({ items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })), getData: () => '' });
  const input = () => screen.getByRole('textbox', { name: 'Your own answer' });
  const answer = () => screen.getByRole('button', { name: 'Answer' });

  it('sends pasted screenshots, with nothing typed', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockReturnValue(undefined);
    render(QuestionBlock, { ...props, resolved: false });
    expect(answer()).toBeDisabled();
    await fireEvent.paste(input(), { clipboardData: clipboard(png(), png()) });
    // Not without them.
    await fireEvent.keyDown(input(), { key: 'Enter' });
    expect(resolve).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove image-2.png' })).toBeInTheDocument());
    await fireEvent.click(screen.getByRole('button', { name: 'Remove image.png' }));
    await fireEvent.keyDown(input(), { key: 'Enter' });
    expect(resolve).toHaveBeenCalledExactlyOnceWith('s1', 'r1', '', undefined, [expect.objectContaining({ type: 'image', name: 'image-2.png' })]);
    resolve.mockRestore();
  });

  it('takes dropped files, a text file as a file too, along with the choice', async () => {
    const resolve = vi.spyOn(messageStore, 'resolveQuestion').mockReturnValue(undefined);
    render(QuestionBlock, { ...props, questions: [questions[0]], resolved: false });
    await fireEvent.click(screen.getByRole('button', { name: /Postgres/ }));
    await fireEvent.drop(screen.getByRole('group'), { dataTransfer: { types: ['Files'], files: [new File(['a'], 'app.ts')] } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove app.ts' })).toBeInTheDocument());
    await fireEvent.click(answer());
    expect(resolve).toHaveBeenCalledWith('s1', 'r1', 'Postgres', ['Postgres'], [expect.objectContaining({ type: 'file', name: 'app.ts', mediaType: 'text/plain' })]);
    resolve.mockRestore();
  });

  it('says why one was left out', async () => {
    render(QuestionBlock, { ...props, resolved: false });
    const big = new File(['x'], 'big.zip');
    Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 });
    await fireEvent.drop(input(), { dataTransfer: { types: ['Files'], files: [big] } });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Skipped: big.zip (too large, max 25MB)'));
  });

  it('shows them once answered', () => {
    render(QuestionBlock, {
      ...props, resolved: true, response: 'Like this',
      images: [{ file: 'aa.png', name: 'shot.png' }], attachments: [{ file: 'bb.pdf', name: 'spec.pdf', mediaType: 'application/pdf', size: 10 }],
    });
    expect(screen.getByRole('img', { name: 'shot.png' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'spec.pdf' })).toBeInTheDocument();
  });
});

describe('QuestionBlock and the keyboard', () => {
  it('gives it to the answer box, not the paperclip, when there is nothing to pick', () => {
    render(QuestionBlock, { ...props, questions: [{ ...questions[0], options: [] }], resolved: false });
    expect(screen.getByRole('textbox', { name: 'Your own answer' })).toHaveAttribute('data-waiting-focus');
  });

  it('leaves it to the first choice otherwise', () => {
    render(QuestionBlock, { ...props, resolved: false });
    expect(screen.getByRole('textbox', { name: 'Your own answer' })).not.toHaveAttribute('data-waiting-focus');
  });
});

it('says when the answer never reached the agent', () => {
  render(QuestionBlock, { ...props, resolved: true, response: 'Like this', unsent: true });
  expect(screen.getByText(/not sent, as the agent had stopped waiting/)).toHaveTextContent('Like this');
});
