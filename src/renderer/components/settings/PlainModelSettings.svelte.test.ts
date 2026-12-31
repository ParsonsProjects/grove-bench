import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../../__mocks__/setup.js';
import PlainModelSettings from './PlainModelSettings.svelte';
import { settingsStore } from '../../stores/settings.svelte.js';
import type { PlainModelSettings as Settings } from '../../../shared/plain-model.js';

const show = (s: Partial<Settings>) => {
  settingsStore.draft.plainModel = { provider: '', baseUrl: '', model: '', jobs: [], ...s };
  render(PlainModelSettings);
};
const saved = () => settingsStore.draft.plainModel;
const job = (name: string) => screen.getByRole('checkbox', { name });

// jsdom lacks scrollIntoView, which bits-ui calls on the highlighted option.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

afterEach(() => {
  settingsStore.draft.plainModel = { provider: '', baseUrl: '', model: '', jobs: [] };
});

beforeEach(() => {
  vi.clearAllMocks();
  mockGroveBench.plainModelKeyState.mockResolvedValue({ saved: false, canStore: true });
  mockGroveBench.listPlainModels.mockResolvedValue(['llama', 'qwen']);
});

describe('PlainModelSettings', () => {
  it('asks nothing of any server while it is off', () => {
    show({});
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    expect(mockGroveBench.listPlainModels).not.toHaveBeenCalled();
  });

  it('offers a local server\'s models with no key, and each job once a model is picked', async () => {
    show({ provider: 'ollama' });
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveAttribute('placeholder', 'Pick or type one of 2 models'));
    expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
    expect(job('Commit messages')).toBeDisabled();
    await fireEvent.input(screen.getByLabelText('Model'), { target: { value: 'qwen' } });
    await fireEvent.click(job('Commit messages'));
    expect(saved()).toMatchObject({ provider: 'ollama', model: 'qwen', jobs: ['commitMessages'] });
  });

  it('keeps a ticked job ticked, and free to untick, while the model is empty', async () => {
    show({ provider: 'ollama', model: 'qwen', jobs: ['goals'] });
    await fireEvent.input(screen.getByLabelText('Model'), { target: { value: '' } });
    expect(screen.getByText(/Until then the ticked jobs fail/)).toBeInTheDocument();
    expect(job('Commit messages')).toBeDisabled();
    await fireEvent.click(job('Thread goals'));
    expect(saved().jobs).toEqual([]);
  });

  it('waits for a key before asking a provider for its models', async () => {
    show({ provider: 'openai' });
    await waitFor(() => expect(mockGroveBench.plainModelKeyState).toHaveBeenCalled());
    expect(mockGroveBench.listPlainModels).not.toHaveBeenCalled();
    await fireEvent.input(screen.getByLabelText('API key'), { target: { value: 'sk-1' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(mockGroveBench.listPlainModels).toHaveBeenCalledWith({ provider: 'openai', baseUrl: '' }));
    expect(screen.getByLabelText('API key')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Remove saved key' })).toBeInTheDocument();
  });

  it('says a pasted key is not saved, and that the ticked jobs fail without one, until it is', async () => {
    show({ provider: 'openai', model: 'small', jobs: ['goals'] });
    expect(await screen.findByText(/No API key is saved\. Until one is, the ticked jobs fail/)).toBeInTheDocument();
    expect(screen.queryByText(/This key isn't saved yet/)).toBeNull();
    await fireEvent.input(screen.getByLabelText('API key'), { target: { value: 'sk-1' } });
    expect(await screen.findByText("This key isn't saved yet. Click Save key to use it.")).toBeInTheDocument();
    expect(mockGroveBench.savePlainModelKey).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    expect(await screen.findByText(/A ticked job sends the text listed under it to OpenAI/)).toBeInTheDocument();
    expect(screen.queryByText(/This key isn't saved yet/)).toBeNull();
  });

  it('clears the model and the ticks when the provider changes', async () => {
    show({ provider: 'ollama', model: 'qwen', jobs: ['memoryNotes'] });
    await fireEvent.keyDown(screen.getByLabelText('Model API provider'), { key: 'Enter' });
    await fireEvent.pointerUp(await screen.findByRole('option', { name: 'OpenAI' }));
    await waitFor(() => expect(saved()).toEqual({ provider: 'openai', baseUrl: '', model: '', jobs: [] }));
  });

  it('keeps a bad address out of the settings, and warns about a plain http one', async () => {
    show({ provider: 'custom' });
    const address = screen.getByLabelText('Address');
    await fireEvent.change(address, { target: { value: 'nas:8080' } });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(saved().baseUrl).toBe('');
    await fireEvent.change(address, { target: { value: 'http://nas:8080/v1' } });
    expect(saved().baseUrl).toBe('http://nas:8080/v1');
    expect(screen.getByText(/can be read by others/)).toBeInTheDocument();
  });

  it('says how trying the model went', async () => {
    mockGroveBench.testPlainModel.mockResolvedValueOnce(1200).mockRejectedValueOnce(new Error("Couldn't reach Ollama."));
    show({ provider: 'ollama', model: 'qwen' });
    await fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    expect(await screen.findByText('It answered in 1.2 seconds.')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Try it' }));
    expect(await screen.findByText("Couldn't reach Ollama.")).toBeInTheDocument();
  });
});
