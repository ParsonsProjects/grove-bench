<script lang="ts">
  import { onMount } from 'svelte';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { store } from '../../stores/sessions.svelte.js';
  import { DEFAULT_REPO_COLORS } from '../../lib/repo-colors.js';
  import { moveFocus } from '../../lib/return-focus.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { VIEW_MODE_DESCRIPTIONS, VIEW_MODE_LABELS } from '$lib/message-view.js';
  import { ACTIVITY_VIEW_MODES, TERMINAL_SHELLS, TERMINAL_SHELL_LABELS, type ActivityViewMode, type GroveBenchSettings, type TerminalShell } from '../../../shared/types.js';
  import SettingRow from './SettingRow.svelte';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import UpdateSettings from '../UpdateSettings.svelte';

  const draft = $derived(settingsStore.draft);

  const THEMES: { value: GroveBenchSettings['theme']; label: string }[] = [
    { value: 'system', label: 'System' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ];

  const WSL_NOTE = " Linux git can't read a thread's worktree: use git.exe there.";
  let foundShells = $state.raw<TerminalShell[]>([]);
  onMount(() => {
    void window.groveBench.terminalShells().then((found) => { foundShells = found; }, () => { /* only the picked one shows */ });
  });
  /** The ones on this PC, and the picked one if it's gone. */
  const shells = $derived(TERMINAL_SHELLS.filter((s) => s === 'cmd' || s === draft.terminalShell || foundShells.includes(s)));

  const DIFF_VIEWS: { value: 'unified' | 'side-by-side'; label: string }[] = [
    { value: 'unified', label: 'Unified' },
    { value: 'side-by-side', label: 'Side-by-side' },
  ];

  /** The same small change, drawn each way (in the diff panel's colours). */
  const EXAMPLE = {
    before: [{ n: 1, text: 'let n = sum(a);' }, { n: 2, text: 'return n;' }],
    after: [{ n: 1, text: 'let n = sum(a);' }, { n: 2, text: 'return n * 2;' }],
  };
</script>

{#snippet diffExample(mode: 'unified' | 'side-by-side')}
  <div class="font-mono text-micro leading-4 border border-border/60 bg-background overflow-hidden" aria-hidden="true">
    {#if mode === 'unified'}
      <div class="flex px-1.5 text-muted-foreground"><span class="w-4 shrink-0">1</span><span class="w-2.5 shrink-0"></span><span class="truncate">{EXAMPLE.before[0].text}</span></div>
      <div class="flex px-1.5 bg-red-950/30 text-red-300"><span class="w-4 shrink-0">2</span><span class="w-2.5 shrink-0">-</span><span class="truncate">{EXAMPLE.before[1].text}</span></div>
      <div class="flex px-1.5 bg-green-950/30 text-green-300"><span class="w-4 shrink-0">2</span><span class="w-2.5 shrink-0">+</span><span class="truncate">{EXAMPLE.after[1].text}</span></div>
    {:else}
      {#each EXAMPLE.before as left, i (i)}
        {@const right = EXAMPLE.after[i]}
        {@const changed = left.text !== right.text}
        <div class="grid grid-cols-2">
          <div class="flex px-1.5 border-r border-border/40 min-w-0 {changed ? 'bg-red-950/30 text-red-300' : 'text-muted-foreground'}"><span class="w-4 shrink-0">{left.n}</span><span class="truncate">{left.text}</span></div>
          <div class="flex px-1.5 min-w-0 {changed ? 'bg-green-950/30 text-green-300' : 'text-muted-foreground'}"><span class="w-4 shrink-0">{right.n}</span><span class="truncate">{right.text}</span></div>
        </div>
      {/each}
      <div class="grid grid-cols-2"><div class="border-r border-border/40 h-4"></div><div></div></div>
    {/if}
  </div>
{/snippet}

<SettingsGroup title="Views">
  <SettingRow
    setting="default-thread-view"
    label="Default thread view"
    for="settings-thread-view"
    description="{VIEW_MODE_DESCRIPTIONS[draft.defaultActivityView] ?? VIEW_MODE_DESCRIPTIONS.summary}."
  >
    <Select.Root type="single" value={draft.defaultActivityView} onValueChange={(v) => { if (v) settingsStore.draft.defaultActivityView = v as ActivityViewMode; }}>
      <Select.Trigger id="settings-thread-view" class="w-48">
        {VIEW_MODE_LABELS[draft.defaultActivityView] ?? 'Summary'}
      </Select.Trigger>
      <Select.Content>
        {#each ACTIVITY_VIEW_MODES as mode (mode)}
          <Select.Item value={mode} label={VIEW_MODE_LABELS[mode]} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>

  <SettingRow
    setting="default-diff-view"
    label="Default diff view"
  >
    <div role="radiogroup" aria-label="Default diff view" class="grid grid-cols-2 gap-3 max-w-xl">
      {#each DIFF_VIEWS as view (view.value)}
        <label
          class="flex flex-col gap-2 border border-border p-3 cursor-pointer transition-colors hover:border-foreground/40 has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
        >
          <span class="flex items-center gap-2 text-sm text-foreground">
            <input type="radio" name="settings-diff-view" value={view.value} bind:group={settingsStore.draft.diffViewMode} class="accent-primary" />
            {view.label}
          </span>
          {@render diffExample(view.value)}
        </label>
      {/each}
    </div>
  </SettingRow>

  <CheckboxSetting
    setting="board-view"
    label="Board (alpha)"
    description="Shows your follow-ups and open threads as cards in columns, from a button in the sidebar."
    bind:checked={settingsStore.draft.boardView}
  />

  <CheckboxSetting
    setting="grove-map"
    label="Grove map (alpha)"
    description="Shows your open threads as people at desks in a pixel grove while no thread is open."
    bind:checked={settingsStore.draft.groveMap}
  />
</SettingsGroup>

<SettingsGroup title="Appearance">
  <SettingRow
    setting="theme"
    label="Theme"
    for="settings-theme"
    description="System follows your Windows setting."
  >
    <Select.Root type="single" value={draft.theme} onValueChange={(v) => { if (v) settingsStore.draft.theme = v as GroveBenchSettings['theme']; }}>
      <Select.Trigger id="settings-theme" class="w-48">
        {THEMES.find((t) => t.value === draft.theme)?.label ?? 'System'}
      </Select.Trigger>
      <Select.Content>
        {#each THEMES as theme (theme.value)}
          <Select.Item value={theme.value} label={theme.label} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>

  <CheckboxSetting
    setting="grove-characters"
    label="Show grove characters"
    description="Small pixel agents that show each thread's status."
    bind:checked={settingsStore.draft.groveCharacters}
  />

  {#if store.repos.length > 0}
    <div data-setting="project-colors" class="flex flex-col gap-1.5">
      <Label>Project colors</Label>
      <ul class="flex flex-col gap-1.5 mt-1">
        {#each store.repos as repo, i (repo)}
          {@const name = store.repoDisplayName(repo)}
          {@const custom = draft.repoColors[repo]}
          {@const currentColor = custom || DEFAULT_REPO_COLORS[i % DEFAULT_REPO_COLORS.length]}
          <li class="flex items-center gap-2 min-w-0">
            <label class="relative size-6 shrink-0 cursor-pointer border border-input hover:border-foreground/40 focus-within:ring-2 focus-within:ring-ring transition-colors" style="background-color: {currentColor}">
              <input
                type="color"
                value={currentColor}
                aria-label="Color for {name}"
                onchange={(e) => {
                  const target = e.target as HTMLInputElement;
                  settingsStore.draft.repoColors = { ...settingsStore.draft.repoColors, [repo]: target.value };
                }}
                class="absolute inset-0 opacity-0 cursor-pointer"
              />
            </label>
            <span class="text-sm text-foreground truncate" title={repo}>{name}</span>
            {#if custom}
              <Button
                variant="link"
                size="inline"
                onclick={(e: MouseEvent) => {
                  // This button goes; the colour it reset is beside it
                  const row = (e.currentTarget as HTMLElement).closest('li');
                  void moveFocus(() => row?.querySelector('input'));
                  const { [repo]: _, ...rest } = settingsStore.draft.repoColors;
                  settingsStore.draft.repoColors = rest;
                }}
                class="text-xs"
                aria-label="Use the default color for {name}"
              >
                Use default
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</SettingsGroup>

<SettingsGroup title="Window and editor">
  <CheckboxSetting
    setting="always-on-top"
    label="Always on top"
    bind:checked={settingsStore.draft.alwaysOnTop}
  />
  <CheckboxSetting
    setting="spellcheck"
    label="Spell checking"
    description="In the message box."
    bind:checked={settingsStore.draft.spellcheck}
  />
  <SettingRow
    setting="enter-while-working"
    label="While the agent works, Enter (steering is alpha)"
    description="Alt+Enter does the other one. Only Claude can be steered so far: other agents always queue."
  >
    <Segmented.Root
      bind:value={() => (draft.steerOnEnter ? 'steer' : 'queue'), (v) => { settingsStore.draft.steerOnEnter = v === 'steer'; }}
      class="self-start"
      aria-label="While the agent works, Enter"
    >
      <Segmented.Item value="queue">Queues the message</Segmented.Item>
      <Segmented.Item value="steer">Steers it into this turn</Segmented.Item>
    </Segmented.Root>
  </SettingRow>
  <SettingRow
    setting="close-window"
    label="When you close the window"
    description="Quitting stops every thread. In the tray, they keep working."
  >
    <Segmented.Root
      bind:value={() => draft.closeWindow ?? 'quit', (v) => { settingsStore.draft.closeWindow = v === 'tray' ? 'tray' : 'quit'; }}
      class="self-start"
      aria-label="When you close the window"
    >
      <Segmented.Item value="quit">Quit Grove Bench</Segmented.Item>
      <Segmented.Item value="tray">Keep running in the tray</Segmented.Item>
    </Segmented.Root>
  </SettingRow>
  <SettingRow
    setting="terminal-shell"
    label="Terminal shell"
    for="settings-terminal-shell"
    description="For new terminals. Restart switches one that's already open.{draft.terminalShell === 'wsl' ? WSL_NOTE : ''}"
  >
    <Select.Root type="single" value={draft.terminalShell} onValueChange={(v) => { if (v) settingsStore.draft.terminalShell = v as TerminalShell; }}>
      <Select.Trigger id="settings-terminal-shell" class="w-48">
        {TERMINAL_SHELL_LABELS[draft.terminalShell] ?? TERMINAL_SHELL_LABELS.cmd}
      </Select.Trigger>
      <Select.Content>
        {#each shells as shell (shell)}
          <Select.Item value={shell} label={TERMINAL_SHELL_LABELS[shell]} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>
</SettingsGroup>

<SettingsGroup title="Updates">
  <UpdateSettings />
</SettingsGroup>
