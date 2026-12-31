<script lang="ts">
  /**
   * A model API that does small background jobs in place of the thread's own
   * agent (shared/plain-model.ts): which server, its key, the model, and the
   * jobs it gets. Off until a provider is picked, and each job is ticked on
   * its own, as its text then goes to that provider.
   */
  import { untrack } from 'svelte';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import SettingRow from './SettingRow.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import { errorMessage } from '../../../shared/error-message.js';
  import { focusWhenDone } from '../../lib/return-focus.js';
  import { noteUnsavedKey } from '../../lib/unsaved-key.svelte.js';
  import type { PlainModelKeyState } from '../../../shared/types.js';
  import {
    PLAIN_MODEL_JOBS, PLAIN_MODEL_PROVIDERS, PLAIN_MODEL_PROVIDER_INFO, baseUrlProblem, isUnencrypted, plainModelBaseUrl, plainModelName,
    type PlainModelJob, type PlainModelProvider, type PlainModelServer,
  } from '../../../shared/plain-model.js';

  const OFF = 'off';
  const OFF_LABEL = "Off (the thread's agent)";
  const JOBS: Record<PlainModelJob, { label: string; sends: string }> = {
    commitMessages: { label: 'Commit messages', sends: 'The staged changes and the last 10 commit titles.' },
    branchNames: { label: 'Branch names', sends: "The thread's first message, and recent branch names." },
    goals: { label: 'Thread goals', sends: "Your messages, and the end of the agent's last reply." },
    memoryNotes: { label: 'Memory notes', sends: "What's new in the thread, and the project's memory. Needs Auto-save project memory." },
    nextPrompt: { label: 'Next prompt suggestions', sends: "Your messages and the agent's last reply. Needs Also suggest with other agents; Claude Code makes its own." },
  };

  const picked = $derived(settingsStore.draft.plainModel);
  const info = $derived(picked.provider ? PLAIN_MODEL_PROVIDER_INFO[picked.provider] : null);
  const base = $derived(plainModelBaseUrl(picked));
  const name = $derived(plainModelName(picked));
  const server = (): PlainModelServer => ({ provider: picked.provider, baseUrl: picked.baseUrl });

  let keyState = $state<PlainModelKeyState | null>(null);
  let key = $state('');
  let keyInput = $state<HTMLElement | null>(null);
  let keyBusy = $state(false);
  let keyError = $state('');
  let models = $state<string[]>([]);
  let listing = $state(false);
  let listError = $state('');
  let testing = $state(false);
  let result = $state<{ ok: boolean; text: string } | null>(null);
  let addressError = $state('');

  const unsaved = noteUnsavedKey({
    id: () => 'plain-model',
    typed: () => (key.trim() ? `${name} API key` : null),
    saving: () => keyBusy,
  });
  /** It needs a key and has none, so what is asked of it fails. */
  const noKey = $derived(info?.key === 'needed' && keyState?.saved === false);

  /** Goes up with each server, so an answer about the last one is dropped. */
  let asked = 0;

  // The server's key and models, when the settings open and when it changes.
  $effect(() => {
    void base;
    untrack(() => {
      asked++;
      keyState = null;
      key = '';
      keyError = '';
      models = [];
      listing = false;
      listError = '';
      result = null;
      if (base) void look();
    });
  });

  async function look() {
    const mine = asked;
    try {
      const state = info?.key === 'none' ? null : await window.groveBench.plainModelKeyState(server());
      if (mine !== asked) return;
      keyState = state;
      if (info?.key !== 'needed' || state?.saved) await list();
    } catch (e) {
      if (mine === asked) keyError = errorMessage(e);
    }
  }

  async function list() {
    const mine = asked;
    listing = true;
    listError = '';
    try {
      const found = await window.groveBench.listPlainModels(server());
      if (mine === asked) models = found;
    } catch (e) {
      if (mine === asked) listError = errorMessage(e);
    } finally {
      if (mine === asked) listing = false;
    }
  }

  function pickProvider(value: string) {
    const provider = value === OFF ? '' : (value as PlainModelProvider);
    if (provider === picked.provider) return;
    // A model's name means nothing to another provider, and jobs ticked for
    // one aren't a yes to sending them to the next.
    settingsStore.draft.plainModel = { ...picked, provider, model: '', jobs: [] };
    addressError = '';
  }

  function setAddress(value: string) {
    const address = value.trim();
    addressError = address ? baseUrlProblem(address) ?? '' : '';
    if (addressError || address === picked.baseUrl) return;
    settingsStore.draft.plainModel = { ...picked, baseUrl: address, model: '', jobs: [] };
  }

  function setJob(job: PlainModelJob, on: boolean) {
    const rest = picked.jobs.filter((j) => j !== job);
    settingsStore.draft.plainModel.jobs = on ? [...rest, job] : rest;
  }

  async function changeKey(change: () => Promise<PlainModelKeyState>) {
    if (keyBusy) return;
    const mine = asked;
    keyBusy = true;
    keyError = '';
    result = null;
    const focus = focusWhenDone();
    try {
      const state = await change();
      unsaved.ended(state.saved);
      if (mine !== asked) return;
      keyState = state;
      key = '';
      // The button is off or gone once it has worked
      void focus(() => keyInput);
      if (state.saved || info?.key !== 'needed') void list();
      else models = [];
    } catch (e) {
      unsaved.ended(false);
      if (mine === asked) keyError = errorMessage(e);
    } finally {
      keyBusy = false;
    }
  }
  const saveKey = () => { if (key.trim()) void changeKey(() => window.groveBench.savePlainModelKey(server(), key)); };
  const removeKey = () => void changeKey(() => window.groveBench.clearPlainModelKey(server()));

  async function test() {
    const mine = asked;
    testing = true;
    result = null;
    let said: { ok: boolean; text: string };
    try {
      const ms = await window.groveBench.testPlainModel(server(), picked.model);
      said = { ok: true, text: `It answered in ${(ms / 1000).toFixed(1)} seconds.` };
    } catch (e) {
      said = { ok: false, text: errorMessage(e) };
    }
    testing = false;
    if (mine === asked) result = said;
  }
</script>

<SettingsGroup title="Model API" description="Small jobs normally run on each thread's own agent. A model API, or a model on this computer, can do the ones you tick instead, without starting an agent.">
  <SettingRow setting="plain-model" label="Provider" for="plain-model-provider">
    <Select.Root type="single" value={picked.provider || OFF} onValueChange={(v: string) => { if (v) pickProvider(v); }}>
      <Select.Trigger id="plain-model-provider" class="w-64" aria-label="Model API provider">{info?.name ?? OFF_LABEL}</Select.Trigger>
      <Select.Content>
        <Select.Item value={OFF} label={OFF_LABEL} />
        {#each PLAIN_MODEL_PROVIDERS as provider (provider)}
          <Select.Item value={provider} label={PLAIN_MODEL_PROVIDER_INFO[provider].name} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>

  {#if info}
    {#if picked.provider === 'custom'}
      <SettingRow setting="plain-model-address" label="Address" for="plain-model-address" description="Any server with an OpenAI-compatible API. The address usually ends in /v1.">
        <Input
          id="plain-model-address"
          type="text"
          value={picked.baseUrl}
          placeholder="http://localhost:8080/v1"
          spellcheck={false}
          autocomplete="off"
          aria-invalid={addressError ? 'true' : undefined}
          class="max-w-xl font-mono"
          onchange={(e: Event & { currentTarget: HTMLInputElement }) => setAddress(e.currentTarget.value)}
        />
        {#if addressError}<p class="text-xs text-destructive" role="alert">{addressError}</p>{/if}
        {#if isUnencrypted(picked)}
          <p class="text-xs text-amber-400">This address starts with http://, so what's sent, a saved key included, can be read by others on the network.</p>
        {/if}
      </SettingRow>
    {/if}

    {#if base && info.key !== 'none'}
      <SettingRow setting="plain-model-key" label={info.key === 'optional' ? 'API key (if it needs one)' : 'API key'} for="plain-model-key">
        {#snippet actions()}
          {#if info.keyUrl}
            {@const url = info.keyUrl}
            <Button variant="external" size="inline" class="text-xs" onclick={() => window.groveBench.openExternal(url)}>Get a key</Button>
          {/if}
        {/snippet}
        {#if keyState?.canStore === false}
          <p class="text-xs text-muted-foreground">This computer has no secure storage, so the app can't save a key.</p>
        {:else}
          <div class="flex items-center gap-2 max-w-xl">
            <Input
              id="plain-model-key"
              type="password"
              autocomplete="off"
              spellcheck={false}
              bind:ref={keyInput}
              bind:value={key}
              placeholder={keyState?.saved ? 'Saved. Paste a new key to replace it.' : 'Paste your key'}
              onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') saveKey(); }}
            />
            <Button onclick={saveKey} busy={keyBusy} disabled={!key.trim()}>Save key</Button>
          </div>
          {#if key.trim() && !keyBusy}
            <p class="text-xs text-amber-400" role="status">
              This key isn't saved yet. Click Save key to use it{keyState?.saved ? ' in place of the saved one' : ''}.
            </p>
          {/if}
          <p class="text-xs text-muted-foreground">Stored encrypted on this computer, and only sent to {name}.</p>
          {#if keyState?.saved}
            <Button variant="quiet-destructive" size="inline" class="self-start text-xs" busy={keyBusy} onclick={removeKey}>Remove saved key</Button>
          {/if}
        {/if}
        {#if keyError}<p class="text-xs text-destructive" role="alert">{keyError}</p>{/if}
      </SettingRow>
    {/if}

    {#if base}
      <SettingRow setting="plain-model-model" label="Model" for="plain-model-model">
        <div class="flex items-center gap-2 max-w-xl">
          <Input
            id="plain-model-model"
            type="text"
            list="plain-model-models"
            bind:value={settingsStore.draft.plainModel.model}
            oninput={() => { result = null; }}
            placeholder={models.length > 0 ? `Pick or type one of ${models.length} models` : "Type a model's name"}
            spellcheck={false}
            autocomplete="off"
            class="font-mono scheme-light-dark"
          />
          <Button variant="subtle" onclick={test} busy={testing} disabled={!picked.model.trim()}>{testing ? 'Trying…' : 'Try it'}</Button>
        </div>
        <datalist id="plain-model-models">
          {#each models as model (model)}<option value={model}></option>{/each}
        </datalist>
        {#if result}<Notice tone={result.ok ? 'success' : 'danger'}><p>{result.text}</p></Notice>{/if}
        {#if listing}
          <p class="text-xs text-muted-foreground" role="status">Reading its list of models…</p>
        {:else if listError}
          <p class="text-xs text-destructive" role="alert">
            {listError}
            <Button variant="link" size="inline" class="text-xs" onclick={list}>Try again</Button>
          </p>
        {/if}
        <p class="text-xs text-muted-foreground">
          {#if info.key === 'needed'}
            These jobs run often, so a small, cheap model is best. {name} bills you for them.
          {:else}
            Give the model at least 32,000 tokens of context. With less, it may only see part of a large commit or a long thread.
          {/if}
        </p>
      </SettingRow>

      <div data-setting="plain-model-jobs" class="flex flex-col gap-3" role="group" aria-labelledby="plain-model-jobs-label">
        <div class="flex flex-col gap-1">
          <p id="plain-model-jobs-label" class="text-sm leading-none font-medium text-foreground">Jobs for {name}</p>
          <p class="text-xs {noKey && picked.jobs.length > 0 ? 'text-amber-400' : 'text-muted-foreground'}">
            {#if noKey}
              {picked.jobs.length > 0
                ? 'No API key is saved. Until one is, the ticked jobs fail, as they are never sent to the agent instead.'
                : 'Save an API key first.'}
            {:else}
              {picked.model.trim()
                ? `A ticked job sends the text listed under it to ${name}, whichever agent the thread is on. If it fails, it isn't sent anywhere else.`
                : picked.jobs.length > 0
                  ? 'Pick a model. Until then the ticked jobs fail, as they are never sent to the agent instead.'
                  : 'Pick a model first.'}
            {/if}
          </p>
        </div>
        {#each PLAIN_MODEL_JOBS as job (job)}
          {@const off = !picked.model.trim() && !picked.jobs.includes(job)}
          <div class="flex flex-col gap-1">
            <label class="flex w-fit items-start gap-2 text-sm text-foreground {off ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}">
              <Checkbox
                bind:checked={() => picked.jobs.includes(job), (on: boolean) => setJob(job, on)}
                disabled={off}
                class="mt-0.5"
                aria-describedby="plain-model-job-{job}"
              />
              <span>{JOBS[job].label}</span>
            </label>
            <p id="plain-model-job-{job}" class="text-xs text-muted-foreground ml-6">{JOBS[job].sends}</p>
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</SettingsGroup>
