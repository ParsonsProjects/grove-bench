<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Tabs } from 'bits-ui';
  import { moveFocus } from '../lib/return-focus.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { pluginStore } from '../stores/plugins.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { helpStore } from '../stores/help.svelte.js';
  import { usageReportStore } from '../stores/usageReport.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { projectSettingsStore } from '../stores/projectSettings.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import {
    SETTINGS_SECTIONS, searchSettings, type SettingsEntry, type SettingsSectionId,
  } from '$lib/settings-search.js';
  import GeneralSettings from './settings/GeneralSettings.svelte';
  import AgentSettings from './settings/AgentSettings.svelte';
  import PermissionSettings from './settings/PermissionSettings.svelte';
  import GitSettings from './settings/GitSettings.svelte';
  import ProjectSettings from './settings/ProjectSettings.svelte';
  import NotificationSettings from './settings/NotificationSettings.svelte';
  import LimitSettings from './settings/LimitSettings.svelte';
  import UsageReport from './UsageReport.svelte';
  import BackgroundSettings from './settings/BackgroundSettings.svelte';
  import McpSettings from './settings/McpSettings.svelte';
  import PluginSettings from './settings/PluginSettings.svelte';
  import PrivacySettings from './settings/PrivacySettings.svelte';
  import DiagnosticsSettings from './settings/DiagnosticsSettings.svelte';
  import { PLAIN_MODEL_PROVIDER_INFO, plainModelBaseUrl } from '../../shared/plain-model.js';

  interface Props {
    open: boolean;
    onclose: () => void;
  }

  let { open, onclose }: Props = $props();

  let section = $state<SettingsSectionId>('general');
  let query = $state('');
  let content = $state<HTMLElement | null>(null);

  $effect(() => {
    if (!open) return;
    // Untracked: the loads read store state (agentsStore.loaded), and a
    // change there, such as an agent reporting new models, would re-run
    // this. Settings only change through the settings store, so once loaded
    // they don't need reading again.
    untrack(() => {
      if (!settingsStore.loaded && !settingsStore.loading) void settingsStore.load();
      void pluginStore.refresh();
      void agentsStore.load();
    });
  });

  // Every edit saves itself: watch the whole draft.
  $effect(() => {
    JSON.stringify(settingsStore.draft);
    untrack(() => settingsStore.scheduleSave());
  });

  /** A failure is said in the corner, as this panel is gone. The edit stays
   *  in the panel, so opening it again offers Try again. */
  async function saveOnClose() {
    await settingsStore.save();
    if (open || !settingsStore.dirty || !settingsStore.error) return;
    store.setError(`Your settings changes weren't saved. Open Settings to try again. Reason: ${settingsStore.error}`);
  }

  // However Settings closes (Esc, the X, Close, Ctrl+,), save what is still
  // waiting, such as text typed in the last half second.
  $effect(() => {
    if (!open) untrack(() => {
      void saveOnClose();
      // Said while it was open
      for (const [id, key] of settingsStore.unsavedKeys) if (key.lost) settingsStore.unsavedKeys.delete(id);
      // Reopening starts on the sections, not an old search.
      query = '';
    });
  });

  // The Plugins section configures the built-in agent (its IPC calls don't
  // name an agent), so it only shows when that agent supports it. The MCP
  // section picks its agent, so it shows when any agent can edit MCP config.
  // Until the agent list loads, both stay visible.
  const pluginAgent = $derived(agentsStore.get(agentsStore.builtInDefaultId));
  const visibleSections = $derived(SETTINGS_SECTIONS.filter((s) => {
    if (!pluginAgent) return true;
    if (s.id === 'mcp') return agentsStore.supporting('mcpConfig').length > 0;
    if (s.id === 'plugins') return pluginAgent.capabilities.plugins ?? true;
    return true;
  }));
  $effect(() => {
    if (!visibleSections.some((s) => s.id === section)) section = 'general';
  });

  // Opened at a section (settingsStore.openAt): show that one.
  $effect(() => {
    const wanted = settingsStore.requestedSection;
    if (!open || !wanted) return;
    untrack(() => {
      section = wanted;
      settingsStore.requestedSection = null;
    });
  });

  // A new section starts at its top.
  $effect(() => {
    void section;
    untrack(() => { if (content) content.scrollTop = 0; });
  });

  /** The project Settings > Projects shows has branches and worktrees. */
  function projectHasGit(): boolean {
    const repo = projectSettingsStore.path;
    return !!repo && !store.isFolderProject(repo) && !store.isMissingProject(repo);
  }

  /** Whether the Model API has an address, its provider's or a typed one. */
  function hasModelApi(): boolean {
    return plainModelBaseUrl(settingsStore.draft.plainModel) !== null;
  }

  /** Settings that only show in some setups, and when they do: search
   *  shouldn't offer a row that isn't there. */
  const SHOWN_WHEN: Record<string, () => boolean> = {
    credentials: () => Object.values(store.prerequisites?.agents ?? {}).some((a) => a.apiKey || a.cliSignIn || a.installCommand),
    'thinking-summaries': () => agentsStore.list.some((a) => a.capabilities.thinkingSummaries),
    'alpha-agents': () => agentsStore.list.some((a) => a.stage === 'alpha'),
    'claude-accounts': () => agentsStore.list.some((a) => a.capabilities.accounts && !a.account),
    'project-colors': () => store.repos.length > 0,
    project: () => store.repos.length > 0,
    'project-permission-mode': () => store.repos.length > 0,
    'project-base-branch': projectHasGit,
    'project-branch-rule': projectHasGit,
    'project-copy-files': projectHasGit,
    'project-setup-command': projectHasGit,
    'plain-model-address': () => settingsStore.draft.plainModel.provider === 'custom',
    'plain-model-key': () => hasModelApi() && PLAIN_MODEL_PROVIDER_INFO[settingsStore.draft.plainModel.provider || 'custom'].key !== 'none',
    'plain-model-model': hasModelApi,
    'plain-model-jobs': hasModelApi,
  };
  const results = $derived(
    searchSettings(query, visibleSections.map((s) => s.id)).filter((e) => SHOWN_WHEN[e.id]?.() ?? true),
  );

  function sectionName(id: SettingsSectionId): string {
    return SETTINGS_SECTIONS.find((s) => s.id === id)?.grove ?? id;
  }

  /** Follow a link from one section to another. The link goes with its
   *  section, so the keyboard moves to the new one's tab. */
  function showSection(id: SettingsSectionId) {
    section = id;
    void moveFocus(
      () => document.getElementById(`settings-tab-${id}`),
      () => content?.querySelector('[role="tabpanel"][data-state="active"]'),
    );
  }

  /** Open a search result: its section, scrolled to the setting. */
  async function goTo(entry: SettingsEntry) {
    section = entry.section;
    query = '';
    // A section can still be loading its rows (Agents fetches each agent's
    // models), so look for the row for a little while.
    for (let i = 0; i < 40; i++) {
      await tick();
      // A setting can show once per agent: prefer one that isn't folded away.
      const rows = [...content?.querySelectorAll<HTMLElement>(`[data-setting="${entry.id}"]`) ?? []];
      const row = rows.find((r) => !r.closest('details:not([open])')) ?? rows[0];
      if (row) {
        reveal(row);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Open every fold `el` sits in, up to (not past) `within`. */
  function unfold(el: HTMLElement, within: HTMLElement | null) {
    for (let fold = el.closest('details'); fold && (!within || within.contains(fold)); fold = fold.parentElement?.closest('details') ?? null) {
      fold.open = true;
    }
  }

  function reveal(row: HTMLElement) {
    // Unfold any folded group it sits in, or there is nothing to show.
    unfold(row, null);
    // The control the row's label names, else its first one: a row can have
    // buttons on its label's line (the system prompt's Write / Preview).
    const forId = row.querySelector('label[for]')?.getAttribute('for');
    const named = forId ? document.getElementById(forId) : null;
    const control = named && row.contains(named) ? named : row.querySelector<HTMLElement>('input, textarea, button');
    // A row can fold part of itself away too (an agent's Sign-in, once signed
    // in), and a control in a closed fold can't take focus.
    if (control) unfold(control, row);
    row.scrollIntoView?.({ block: 'center' });
    control?.focus({ preventScroll: true });
    row.animate?.(
      [{ backgroundColor: 'var(--accent)' }, { backgroundColor: 'transparent' }],
      { duration: 1500, easing: 'ease-out' },
    );
  }

  function onSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && results[0]) {
      e.preventDefault();
      void goTo(results[0]);
    } else if (e.key === 'Escape' && query) {
      // Clear the search first; the next Escape closes Settings.
      e.preventDefault();
      e.stopPropagation();
      query = '';
    }
  }

  function openHelp() {
    onclose();
    helpStore.show('settings');
  }
</script>

<Dialog.Root {open} onOpenChange={(o) => { if (!o) onclose(); }}>
  <Dialog.Content
    class="sm:max-w-5xl w-[95vw] h-[85vh] max-h-[90vh] p-0 gap-0 flex flex-col overflow-hidden"
    onInteractOutside={(e) => e.preventDefault()}
    onCloseAutoFocus={usageReportStore.onCloseAutoFocus}
  >
    <Dialog.Header class="px-6 pt-5 pb-4 border-b border-border">
      <Dialog.Title>Settings</Dialog.Title>
      <Dialog.Description>Changes save as you make them.</Dialog.Description>
    </Dialog.Header>

    <Tabs.Root
      value={section}
      onValueChange={(v) => (section = v as SettingsSectionId)}
      orientation="vertical"
      class="flex flex-1 min-h-0"
    >
      <div class="w-52 shrink-0 border-r border-border flex flex-col">
        <!-- Search stays put; the list under it scrolls in a short window. -->
        <div class="p-3 pb-2 shrink-0">
          <Input
            type="search"
            bind:value={query}
            placeholder="Search settings"
            aria-label="Search settings"
            class="h-8"
            onkeydown={onSearchKeydown}
          />
        </div>
        <div class="flex-1 min-h-0 overflow-y-auto px-3 pb-3">

          {#if query.trim()}
            <ul class="flex flex-col gap-0.5" aria-label="Matching settings">
              {#each results as entry (entry.id)}
                <li>
                  <button
                    type="button"
                    onclick={() => goTo(entry)}
                    class="w-full text-left px-2 py-1.5 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span class="block text-sm text-foreground">{entry.label}</span>
                    <span class="block text-xs text-muted-foreground">{sectionName(entry.section)}</span>
                  </button>
                </li>
              {:else}
                <li class="px-2 py-1.5 text-xs text-muted-foreground">No settings match.</li>
              {/each}
            </ul>
          {/if}

          <Tabs.List class="flex flex-col gap-0.5 {query.trim() ? 'hidden' : ''}" aria-label="Settings sections">
            {#each visibleSections as s (s.id)}
              <Tabs.Trigger
                value={s.id}
                id="settings-tab-{s.id}"
                class="w-full text-left px-3 py-1.5 text-sm border-l-2 border-transparent text-muted-foreground transition-colors hover:text-foreground hover:bg-accent/30 data-[state=active]:border-primary data-[state=active]:bg-accent/50 data-[state=active]:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span class="block">
                  {s.grove}
                  {#if s.id === 'plugins' && pluginStore.installed.length > 0}
                    <span class="text-muted-foreground ml-0.5">({pluginStore.installed.length})</span>
                  {/if}
                </span>
                <span class="block text-xs text-muted-foreground">{s.label}</span>
              </Tabs.Trigger>
            {/each}
          </Tabs.List>
        </div>
      </div>

      <div bind:this={content} class="flex-1 min-w-0 overflow-y-auto">
        {#each visibleSections as s (s.id)}
          <Tabs.Content value={s.id} class="px-6 py-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {#if section === s.id}
              <div class="flex flex-col gap-8">
                <div>
                  <h3 class="text-base font-semibold text-foreground">{s.grove}</h3>
                  <p class="text-xs text-muted-foreground mt-1">{s.label}</p>
                </div>

                {#if !settingsStore.loaded && s.id !== 'mcp' && s.id !== 'plugins' && s.id !== 'diagnostics' && s.id !== 'usage'}
                  {#if settingsStore.loading}
                    <div class="flex items-center justify-center py-8 text-muted-foreground">
                      <Pulse class="mr-2" />
                      <span class="text-sm">Loading settings...</span>
                    </div>
                  {:else}
                    <Notice tone="danger">
                      {#snippet actions()}
                        <Button size="2xs" variant="link" onclick={() => settingsStore.load()}>Try again</Button>
                      {/snippet}
                      <p>Couldn't load settings{settingsStore.error ? `: ${settingsStore.error}` : '.'}</p>
                    </Notice>
                  {/if}
                {:else if s.id === 'general'}
                  <GeneralSettings />
                {:else if s.id === 'agents'}
                  <AgentSettings />
                {:else if s.id === 'permissions'}
                  <PermissionSettings ongoto={showSection} onhelp={openHelp} />
                {:else if s.id === 'git'}
                  <GitSettings />
                {:else if s.id === 'projects'}
                  <ProjectSettings ongoto={showSection} />
                {:else if s.id === 'notifications'}
                  <NotificationSettings />
                {:else if s.id === 'limits'}
                  <LimitSettings />
                {:else if s.id === 'usage'}
                  <div data-setting="usage-report"><UsageReport /></div>
                {:else if s.id === 'background'}
                  <BackgroundSettings ongoto={showSection} />
                {:else if s.id === 'mcp'}
                  <McpSettings />
                {:else if s.id === 'plugins'}
                  <PluginSettings />
                {:else if s.id === 'privacy'}
                  <PrivacySettings />
                {:else if s.id === 'diagnostics'}
                  <DiagnosticsSettings />
                {/if}
              </div>
            {/if}
          </Tabs.Content>
        {/each}
      </div>
    </Tabs.Root>

    <div class="px-6 py-3 border-t border-border flex items-center gap-3">
      <div class="flex-1 min-w-0 text-xs" aria-live="polite">
        {#if settingsStore.loaded && settingsStore.error}
          <span class="text-destructive">Couldn't save: {settingsStore.error}</span>
          <Button variant="link" size="inline" class="ml-1" onclick={() => settingsStore.save()}>Try again</Button>
        {:else if settingsStore.saving || settingsStore.dirty}
          <span class="text-muted-foreground">Saving...</span>
        {:else if settingsStore.unsavedKeys.size > 0}
          {#each settingsStore.unsavedKeys as [id, key] (id)}
            <p class="text-amber-400">
              {key.lost ? `The ${key.name} you pasted wasn't saved.` : `The ${key.name} isn't saved yet. Click Save key beside it.`}
            </p>
          {/each}
        {:else if settingsStore.savedAt}
          <span class="text-muted-foreground">All changes saved</span>
        {/if}
      </div>
      <Button variant="quiet" size="sm" onclick={openHelp}>Help</Button>
      <Button variant="secondary" size="sm" onclick={onclose}>Close</Button>
    </div>
  </Dialog.Content>
</Dialog.Root>
