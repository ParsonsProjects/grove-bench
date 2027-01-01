<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { store } from '../../stores/sessions.svelte.js';
  import { agentsStore } from '../../stores/agents.svelte.js';
  import RegistryAgents from './RegistryAgents.svelte';
  import AgentEnvFields from './AgentEnvFields.svelte';
  import { prerequisitesStore } from '../../stores/prerequisites.svelte.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import { defaultModelChoices, DEFAULT_MODEL_VALUE } from '$lib/model-choices.js';
  import type { AcpAgentSetting, AgentStage, CavemanMode, ControlDescriptor, ControlOption, RegistryLaunch } from '../../../shared/types.js';
  import { CONTROL_IDS, controlShortcut } from '../../../shared/types.js';
  import SettingRow from './SettingRow.svelte';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import ListSetting from './ListSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import AlphaBadge from '../AlphaBadge.svelte';
  import ClaudeAccountDialog from './ClaudeAccountDialog.svelte';
  import AgentSignIn from './AgentSignIn.svelte';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { hasSignIn, signInBadge, signInKind } from '$lib/sign-in-state.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import MarkdownBlock from '../MarkdownBlock.svelte';
  import { lazyComponent } from '$lib/lazy-component.js';
  import { errorMessage } from '../../../shared/error-message.js';
  import { keepFocus, moveFocus } from '../../lib/return-focus.js';
  import { joinArgs, splitArgs } from '$lib/split-args.js';
  import { CUSTOM_ACP_PREFIX, unquoted } from '../../../shared/acp-agents.js';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import XIcon from '@lucide/svelte/icons/x';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import Maximize2Icon from '@lucide/svelte/icons/maximize-2';

  // ── Per-agent defaults ──
  // One group per registered agent: its credentials, its default model and
  // the session controls it declares for that model (permission mode,
  // thinking, speed, ...). Each folds; only the default agent's starts open.
  // Everything comes from the adapter's own descriptors, so a new agent needs
  // no Settings changes. Models are picked from a list rather than typed, so
  // a typo can't break every new conversation.
  interface AgentGroup {
    id: string;
    displayName: string;
    /** 'alpha' for an agent that is off until the user turns it on. */
    stage?: AgentStage;
    models: Array<{ id: string; label: string }>;
    controls: ControlDescriptor[];
    /** The adapter's own model for background tasks, if it declares one. */
    backgroundModel?: string;
    noCheapModel?: boolean;
    /** Offers the Show thinking summaries setting. */
    thinkingSummaries: boolean;
    /** Other accounts with this provider can be added (Add account). */
    addsAccounts: boolean;
    /** Set for one of the user's other Claude accounts. */
    account?: { name: string; configDir: string };
  }
  let agentGroups = $state<AgentGroup[]>([]);
  let agentGroupsLoading = $state(false);
  let agentGroupsRequest = 0;

  // People sign in from their own terminal, so look again when this section
  // opens and when they come back to the window, while an agent here waits
  // for something the core check can see: an install, or a sign-in it reads
  // itself (`claude auth status`). That check starts no agent; agents that
  // need starting to tell (signInCheckable) wait for Check sign-in.
  let lookedOnOpen = false;
  function waitsForSignIn(): boolean {
    const agents = store.prerequisites?.agents ?? {};
    return agentGroups.some((a) => {
      const status = agents[a.id];
      if (!hasSignIn(status) || (a.stage === 'alpha' && !settingsStore.isAlphaEnabled(a.id))) return false;
      const kind = signInKind(status);
      return kind === 'not-installed' || (kind === 'signed-out' && (!status.available || !status.signInCheckable));
    });
  }
  $effect(() => window.groveBench.onWindowFocus(() => {
    if (waitsForSignIn()) void prerequisitesStore.refresh();
  }));

  async function loadAgentGroups(defaultModels: Record<string, string>) {
    const request = ++agentGroupsRequest;
    agentGroupsLoading = true;
    try {
      await agentsStore.load();
      // An account taken out this run stays registered for its threads, but
      // has no settings to show.
      const listed = agentsStore.list.filter((a) => !a.account?.removed);
      const groups = await Promise.all(listed.map(async (a): Promise<AgentGroup> => {
        const [models, controls] = await Promise.all([
          window.groveBench.getModels(a.id).catch(() => []),
          window.groveBench.getAdapterControls(a.id, defaultModels[a.id] || null).catch(() => [] as ControlDescriptor[]),
        ]);
        return {
          id: a.id,
          displayName: a.displayName,
          stage: a.stage,
          models,
          controls,
          backgroundModel: a.backgroundModel,
          noCheapModel: a.noCheapModel,
          thinkingSummaries: !!a.capabilities.thinkingSummaries,
          addsAccounts: !!a.capabilities.accounts && !a.account,
          ...(a.account ? { account: { name: a.account.name, configDir: a.account.configDir } } : {}),
        };
      }));
      if (request === agentGroupsRequest) {
        agentGroups = groups;
        if (!lookedOnOpen) {
          lookedOnOpen = true;
          // A thread may have found out about a saved key since the last look.
          const keySaved = groups.some((a) => store.prerequisites?.agents[a.id]?.apiKey?.saved);
          if (keySaved || waitsForSignIn()) void prerequisitesStore.refresh();
        }
      }
    } catch {
      if (request === agentGroupsRequest) agentGroups = [];
    } finally {
      if (request === agentGroupsRequest) agentGroupsLoading = false;
    }
  }

  // Control descriptors depend on the model (e.g. adaptive thinking, fast
  // mode), so reload when a default model changes, and when an agent reports
  // a new model list.
  let modelsVersion = $state(0);
  $effect(() => window.groveBench.onModelsChanged(() => {
    void agentsStore.refresh().finally(() => { modelsVersion++; });
  }));
  // Keyed on the default models' value, not the draft object: other saves
  // (a status-bar toggle) replace the draft without changing them.
  const defaultModelsKey = $derived(JSON.stringify(settingsStore.draft.defaultModels ?? {}));
  $effect(() => {
    const defaults = JSON.parse(defaultModelsKey) as Record<string, string>;
    void modelsVersion;
    // Untracked: the load reads agentsStore.loaded, which a models-changed
    // refresh flips twice, and each re-run would fetch every agent's models.
    void untrack(() => loadAgentGroups(defaults));
  });

  function controlValue(adapterId: string, control: ControlDescriptor): string {
    const saved = settingsStore.adapterDefault(adapterId, control.id);
    return saved && control.options.some((o) => o.value === saved) ? saved : control.default;
  }

  /** Options from another source (e.g. Grove's own Read-safe mode) grouped
   *  by that source, so they render under a divider with it as the heading.
   *  Ungrouped options come first (see ControlOption.group). */
  function optionGroups(options: ControlOption[]): { name: string; options: ControlOption[] }[] {
    const groups: { name: string; options: ControlOption[] }[] = [];
    for (const option of options) {
      if (!option.group) continue;
      const group = groups.find((g) => g.name === option.group);
      if (group) group.options.push(option);
      else groups.push({ name: option.group, options: [option] });
    }
    return groups;
  }

  function controlLabel(control: ControlDescriptor): string {
    return `Default ${control.id === CONTROL_IDS.permissionMode ? 'permission mode' : control.label.toLowerCase()}`;
  }

  // Caveman mode trims the agent's wording, so its replies are shorter.
  const responseStyles: { value: CavemanMode; label: string; description: string }[] = [
    { value: 'off', label: 'Normal', description: 'Full, normal wording' },
    { value: 'lite', label: 'Caveman lite', description: 'Drops filler and hedging, keeps articles' },
    { value: 'full', label: 'Caveman full', description: 'Drops articles; sentence fragments are fine' },
    { value: 'ultra', label: 'Caveman ultra', description: 'Most compressed, with abbreviations' },
  ];
  const responseStyle = $derived(responseStyles.find((s) => s.value === settingsStore.draft.cavemanMode) ?? responseStyles[0]);

  // The agent new threads start on. "Same as the open thread" (saved as '')
  // keeps a new thread on the open one's agent, else the built-in default.
  const SAME_AS_OPEN = '__same-as-open__';
  const defaultAgentChoices = $derived(agentsStore.offered(settingsStore.draft.enabledAlphaAgents));
  const selectedDefaultAgent = $derived(
    defaultAgentChoices.some((a) => a.id === settingsStore.draft.defaultAgent) ? settingsStore.draft.defaultAgent : SAME_AS_OPEN,
  );
  const builtInDefaultName = $derived(agentsStore.get(agentsStore.builtInDefaultId)?.displayName ?? 'the built-in agent');

  /** Thinking summaries is one setting, offered only by some agents. */
  const summaryAgents = $derived(agentGroups.filter((a) => a.thinkingSummaries));

  // Other Claude accounts: added from the Claude agent's group (a dialog
  // checks and registers the account straight away), removed from their own.
  let addingAccount = $state(false);
  let removingAccount = $state<AgentGroup | null>(null);
  let removeError = $state<string | null>(null);

  /** Show the agent groups again after an account came or went, and bring a
   *  new account's group into view, open, to sign in. */
  async function reloadGroups(openId?: string) {
    if (openId) settingsStore.folds.set(`agent:${openId}`, true);
    await loadAgentGroups(JSON.parse(defaultModelsKey) as Record<string, string>);
    if (!openId) return;
    await tick();
    document.querySelector(`[data-agent-group="${openId}"]`)?.firstElementChild?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  const keySaved = (id: string) => store.prerequisites?.agents[id]?.apiKey?.saved === true;

  async function removeAccount() {
    const account = removingAccount;
    if (!account) return;
    removeError = null;
    const accounts = $state.snapshot(settingsStore.draft.claudeAccounts);
    settingsStore.removeClaudeAccount(account.id);
    await settingsStore.save();
    if (settingsStore.error) {
      removeError = settingsStore.error;
      // Still there, so the next setting saved doesn't take it away.
      settingsStore.draft.claudeAccounts = accounts;
      return;
    }
    // Its key went unseen otherwise, and an account added later under the
    // same name would use it.
    if (keySaved(account.id)) {
      try {
        await prerequisitesStore.clearApiKey(account.id, true);
      } catch (e) {
        removeError = `The account is removed, but not its saved API key. ${errorMessage(e)}`;
        return;
      }
    }
    removingAccount = null;
    await agentsStore.refresh();
    await reloadGroups();
  }

  // System prompt append: Write shows the text to edit, Preview its Markdown
  // rendered. The larger editor shares the choice, and loads when first
  // opened, then stays mounted so it closes with its animation.
  let promptView = $state<'write' | 'preview'>('write');
  let promptExpanded = $state(false);
  let promptEditorWanted = $state(false);
  const loadTextEditor = lazyComponent(() => import('../TextEditorDialog.svelte'));
  function expandPrompt() {
    promptEditorWanted = true;
    promptExpanded = true;
  }

  // The user's own ACP agents (read at launch).
  let acpNameInput = $state<HTMLElement | null>(null);
  let acpCommandInput = $state<HTMLElement | null>(null);
  let acpName = $state('');
  let acpCommand = $state('');
  let acpArgs = $state('');
  /** Its environment variables, the values encrypted. */
  let acpEnv = $state<Record<string, string>>({});
  /** Variables from the registry, shown with their values until it is added. */
  let acpSuggestedEnv = $state<Record<string, string>>({});
  let acpEnvFields = $state<{ commit(): Promise<boolean>; clear(): void } | null>(null);
  let addingAcp = $state(false);
  /** The saved agent the form changes, by its id. Null: it adds one. */
  let editingAcp = $state<string | null>(null);
  let acpError = $state('');
  /** Put an agent picked from the registry in the form. For a download, the
   *  command is left to type. */
  function fillAcpAgent(agent: RegistryLaunch & { name: string }) {
    clearAcpForm();
    acpName = agent.name;
    acpCommand = agent.command;
    acpArgs = joinArgs(agent.args);
    acpSuggestedEnv = agent.env ?? {};
    void moveFocus(() => (agent.command ? acpNameInput : acpCommandInput));
  }
  function editAcpAgent(agent: AcpAgentSetting) {
    fillAcpAgent({ name: agent.name, command: agent.command, args: agent.args });
    acpEnv = $state.snapshot(agent.env) ?? {};
    editingAcp = agent.id;
  }
  function clearAcpForm() {
    acpName = '';
    acpCommand = '';
    acpArgs = '';
    acpError = '';
    editingAcp = null;
    // Variables set for another agent, such as its key, don't go to the next
    acpEnvFields?.clear();
  }
  /** Whether another agent, built in or the user's, has this name. The
   *  user's own are read from the settings, as they may have changed since
   *  they were registered at launch. */
  function acpNameTaken(name: string): boolean {
    const same = (other: string) => other.trim().toLowerCase() === name.toLowerCase();
    return settingsStore.draft.acpAgents.some((a) => a.id !== editingAcp && same(a.name || a.command))
      || agentsStore.list.some((a) => !a.id.startsWith(CUSTOM_ACP_PREFIX) && same(a.displayName));
  }
  /** Remove an agent, and stay by it: its button now removes the next one,
   *  unless it was the last. */
  function removeAcpAgent(index: number, e: MouseEvent) {
    const list = (e.currentTarget as HTMLElement).closest('ul');
    if (settingsStore.draft.acpAgents[index]?.id === editingAcp) clearAcpForm();
    settingsStore.removeAcpAgent(index);
    const last = settingsStore.draft.acpAgents.length - 1;
    void moveFocus(() => [...(list?.isConnected ? list.querySelectorAll<HTMLElement>('[data-remove-agent]') : [])].at(Math.min(index, last)), () => acpNameInput);
  }
  async function addAcpAgent() {
    const command = unquoted(acpCommand);
    if (!command || addingAcp) return;
    const name = acpName.trim() || command;
    acpError = acpNameTaken(name) ? `There is already an agent called ${name}. Give this one another name, so you can tell them apart.` : '';
    if (acpError) return;
    addingAcp = true;
    try {
      // A variable typed but not added yet counts too
      if (acpEnvFields && !(await acpEnvFields.commit())) return;
    } finally {
      addingAcp = false;
    }
    const agent = {
      name,
      command,
      args: splitArgs(acpArgs),
      ...(Object.keys(acpEnv).length > 0 ? { env: $state.snapshot(acpEnv) } : {}),
    };
    if (editingAcp) settingsStore.updateAcpAgent(editingAcp, agent);
    else settingsStore.addAcpAgent(agent);
    clearAcpForm();
    // Add is off again now the form is empty
    acpNameInput?.focus();
  }
</script>

{#if agentGroups.length === 0}
  <p class="text-xs text-muted-foreground">
    {agentGroupsLoading ? 'Loading agents…' : 'No agents registered.'}
  </p>
{/if}

{#each agentGroups as agent (agent.id)}
  {@const status = store.prerequisites?.agents[agent.id]}
  {@const currentModel = settingsStore.defaultModel(agent.id)}
  {@const modelChoices = defaultModelChoices(agent.models, currentModel)}
  {@const selectedModel = currentModel || DEFAULT_MODEL_VALUE}
  {@const currentBackground = settingsStore.backgroundModel(agent.id)}
  {@const backgroundChoices = defaultModelChoices(agent.models, currentBackground, agent.backgroundModel ?? null)}
  {@const selectedBackground = currentBackground || DEFAULT_MODEL_VALUE}
  <!-- display: contents, so the group stays a direct item of the section;
       the attribute lets a new account's group be scrolled to. -->
  <div class="contents" data-agent-group={agent.id}>
  <SettingsGroup
    title={agent.displayName}
    description={agent.stage === 'alpha'
      ? `Grove Bench's support for ${agent.displayName} is still being tested, so expect rough edges.`
      : agent.account ? `Claude Code folder: ${agent.account.configDir}` : undefined}
    card
    collapse={{ key: `agent:${agent.id}`, open: agent.id === agentsStore.defaultId }}
  >
    {#snippet titleAside()}
      {#if agent.stage === 'alpha'}<AlphaBadge />{/if}
      <!-- Where its sign-in stands, so it shows with the group folded -->
      {#if (agent.stage !== 'alpha' || settingsStore.isAlphaEnabled(agent.id)) && hasSignIn(status)}
        {@const badge = signInBadge(signInKind(status))}
        <Badge tone={badge.tone} data-testid="sign-in-badge">{badge.label}</Badge>
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if agent.addsAccounts}
        <span data-setting="claude-accounts">
          <Button data-add-account variant="subtle-primary" size="xs" onclick={() => (addingAccount = true)}>
            <PlusIcon aria-hidden="true" />
            Add account
          </Button>
        </span>
      {:else if agent.account}
        <Button variant="quiet-destructive" size="xs" aria-label="Remove the {agent.account.name} account" onclick={() => { removeError = null; removingAccount = agent; }}>
          Remove
        </Button>
      {/if}
    {/snippet}
    {#if agent.stage === 'alpha'}
      <CheckboxSetting
        setting="alpha-agents"
        label="Enable {agent.displayName}"
        description="Offer {agent.displayName} as an agent for new threads. Threads already on it keep working either way."
        bind:checked={() => settingsStore.isAlphaEnabled(agent.id), (on) => settingsStore.setAlphaEnabled(agent.id, on)}
      />
    {/if}

    {#if agent.stage !== 'alpha' || settingsStore.isAlphaEnabled(agent.id)}
      <!-- Credentials: asked for when a thread starts, changed here -->
      <AgentSignIn adapterId={agent.id} displayName={agent.displayName} />

      {#if status?.testedVersion}
        {#if status.version && parseInt(status.version) > parseInt(status.testedVersion)}
          <Notice tone="warning">
            <p>{agent.displayName} {status.version} is installed. Grove Bench is tested with {status.testedVersion}, not with version {parseInt(status.version)}, so threads may fail, or act without asking you first. Version {parseInt(status.testedVersion)} is the one to use for now.</p>
          </Notice>
        {:else}
          <p class="text-xs text-muted-foreground">Tested with {agent.displayName} {status.testedVersion}{status.version ? `. You have ${status.version}` : ''}.</p>
        {/if}
      {/if}

      <SettingRow
        setting="default-model"
        label="Default model"
        for="settings-{agent.id}-model"
        description="New threads with this agent start on this model. Each thread can switch from its message box."
      >
        <Select.Root
          type="single"
          value={selectedModel}
          onValueChange={(v) => { if (v) settingsStore.setDefaultModel(agent.id, v === DEFAULT_MODEL_VALUE ? '' : v); }}
        >
          <Select.Trigger id="settings-{agent.id}-model" class="w-64" aria-label={`${agent.displayName} default model`}>
            {modelChoices.find((c) => c.value === selectedModel)?.label ?? selectedModel}
          </Select.Trigger>
          <Select.Content>
            {#each modelChoices as choice (choice.value)}
              <Select.Item value={choice.value} label={choice.label} />
            {/each}
          </Select.Content>
        </Select.Root>
      </SettingRow>

      <SettingRow
        setting="background-model"
        label="Background model"
        for="settings-{agent.id}-background-model"
        description="Used for this agent's background jobs: memory notes, memory compaction, commit messages, branch names, thread goals and skill suggestions. These run often, so a cheap model is best.{agent.noCheapModel ? ` Default is the model ${agent.displayName} starts on by itself, which may be a large one: pick a small one here.` : ''}"
      >
        <Select.Root
          type="single"
          value={selectedBackground}
          onValueChange={(v) => { if (v) settingsStore.setBackgroundModel(agent.id, v === DEFAULT_MODEL_VALUE ? '' : v); }}
        >
          <Select.Trigger id="settings-{agent.id}-background-model" class="w-64" aria-label={`${agent.displayName} background model`}>
            {backgroundChoices.find((c) => c.value === selectedBackground)?.label ?? selectedBackground}
          </Select.Trigger>
          <Select.Content>
            {#each backgroundChoices as choice (choice.value)}
              <Select.Item value={choice.value} label={choice.label} />
            {/each}
          </Select.Content>
        </Select.Root>
      </SettingRow>

      {#if agent.controls.length === 0}
        <p class="text-xs text-muted-foreground">This agent has no thread controls to set.</p>
      {:else}
        <div data-setting="default-controls" class="flex flex-col gap-5">
          <p class="text-xs text-muted-foreground">Options depend on the default model above. They apply to new threads.</p>
          {#each agent.controls as control (control.id)}
            {@const value = controlValue(agent.id, control)}
            {@const selected = control.options.find((o) => o.value === value)}
            <SettingRow setting="default-{control.id}" label={controlLabel(control)} for="settings-{agent.id}-{control.id}">
              {#snippet help()}
                {selected?.description ? selected.description.replace(/[.\s]*$/, '') + '.' : ''}
                {#if controlShortcut(control)}
                  Each thread can change it from its message box ({controlShortcut(control)}).
                {/if}
              {/snippet}
              <Select.Root type="single" {value} onValueChange={(v) => { if (v) settingsStore.setAdapterDefault(agent.id, control.id, v === control.default ? null : v); }}>
                <Select.Trigger id="settings-{agent.id}-{control.id}" class="w-48" aria-label={`${agent.displayName} default ${control.label.toLowerCase()}`}>
                  {selected?.label ?? value}
                </Select.Trigger>
                <Select.Content>
                  {#each control.options.filter((o) => !o.group) as option (option.value)}
                    <Select.Item value={option.value} label={option.label} />
                  {/each}
                  {#each optionGroups(control.options) as group (group.name)}
                    <Select.Separator />
                    <Select.Group>
                      <Select.GroupHeading>{group.name}</Select.GroupHeading>
                      {#each group.options as option (option.value)}
                        <Select.Item value={option.value} label={option.label} />
                      {/each}
                    </Select.Group>
                  {/each}
                </Select.Content>
              </Select.Root>
            </SettingRow>
          {/each}
        </div>
      {/if}
    {/if}
  </SettingsGroup>
  </div>
{/each}

{#if addingAccount}
  <ClaudeAccountDialog onclose={() => (addingAccount = false)} onadded={(id) => reloadGroups(id)} />
{/if}

{#if removingAccount?.account}
  {@const account = removingAccount.account}
  <Dialog.Root open onOpenChange={(o) => { if (!o) removingAccount = null; }}>
    <!-- The account's Remove button goes with it -->
    <Dialog.Content class="sm:max-w-md" onCloseAutoFocus={() => void keepFocus(() => document.querySelector('[data-add-account]'))}>
      <Dialog.Header>
        <Dialog.Title>Remove the {account.name} account?</Dialog.Title>
        <Dialog.Description>
          It won't be offered for new threads. Threads already on it keep working until Grove Bench restarts, then can't start again until you add it back. Its folder stays on this computer with its sign-in and history, so adding an account with the same name and folder brings them back.{#if keySaved(removingAccount.id)}{' '}Its saved API key is deleted.{/if}
        </Dialog.Description>
      </Dialog.Header>
      {#if removeError}
        <Notice tone="danger"><p>{removeError}</p></Notice>
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => (removingAccount = null)}>Cancel</Button>
        <Button variant="destructive" onclick={removeAccount}>Remove account</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<SettingsGroup title="All agents" description="These apply to every agent's threads." card collapse={{ key: 'all-agents', open: true }}>
  {#if defaultAgentChoices.length > 1}
    <SettingRow
      setting="default-agent"
      label="Default agent"
      for="settings-default-agent"
      description={selectedDefaultAgent === SAME_AS_OPEN
        ? `New threads start on the open thread's agent, or ${builtInDefaultName} when none is open. Each can pick another before it starts.`
        : 'New threads start on this agent. Each can pick another before it starts.'}
    >
      <Select.Root
        type="single"
        value={selectedDefaultAgent}
        onValueChange={(v) => { if (v) settingsStore.draft.defaultAgent = v === SAME_AS_OPEN ? '' : v; }}
      >
        <Select.Trigger id="settings-default-agent" class="w-64">
          {selectedDefaultAgent === SAME_AS_OPEN ? 'Same as the open thread' : agentsStore.get(selectedDefaultAgent)?.displayName ?? selectedDefaultAgent}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value={SAME_AS_OPEN} label="Same as the open thread" />
          <Select.Separator />
          {#each defaultAgentChoices as choice (choice.id)}
            <Select.Item value={choice.id} label={choice.displayName} />
          {/each}
        </Select.Content>
      </Select.Root>
    </SettingRow>
  {/if}

  <SettingRow
    setting="system-prompt"
    label="System prompt append"
    for={promptView === 'write' ? 'settings-prompt' : undefined}
    description="Instructions added to every thread."
  >
    {#snippet actions()}
      <Segmented.Root bind:value={() => promptView, (v) => (promptView = v === 'preview' ? 'preview' : 'write')} aria-label="System prompt view">
        <Segmented.Item value="write">Write</Segmented.Item>
        <Segmented.Item value="preview">Preview</Segmented.Item>
      </Segmented.Root>
      <Button
        variant="quiet"
        size="icon-xs"
        onclick={expandPrompt}
        title="Open in a larger editor"
        aria-label="Expand the system prompt"
      >
        <Maximize2Icon aria-hidden="true" />
      </Button>
    {/snippet}
    {#if promptView === 'preview'}
      <div
        role="region"
        aria-label="System prompt append preview"
        class="min-h-20 max-h-52 overflow-auto border border-input bg-background dark:bg-input/30 px-3 py-2 text-sm"
      >
        {#if settingsStore.draft.defaultSystemPromptAppend.trim()}
          <MarkdownBlock content={settingsStore.draft.defaultSystemPromptAppend} />
        {:else}
          <p class="text-muted-foreground">Nothing to preview.</p>
        {/if}
      </div>
    {:else}
      <Textarea
        id="settings-prompt"
        bind:value={settingsStore.draft.defaultSystemPromptAppend}
        class="min-h-20 max-h-52 resize-y"
      />
    {/if}
  </SettingRow>

  {#if promptEditorWanted}
    {#await loadTextEditor() then TextEditor}
      <TextEditor
        bind:open={promptExpanded}
        bind:value={settingsStore.draft.defaultSystemPromptAppend}
        bind:view={promptView}
        title="System prompt append"
        description="Instructions added to every thread. Changes save as you type."
        markdown
        spellcheck={settingsStore.current.spellcheck}
      />
    {/await}
  {/if}

  <ListSetting
    setting="working-directories"
    label="Additional working directories"
    layout="rows"
    needsAdd
    items={settingsStore.draft.workingDirectories}
    placeholder="e.g. C:\dev\shared-config"
    removeLabel="Remove directory"
    onadd={(v) => settingsStore.addWorkingDirectory(v)}
    onremove={(i) => settingsStore.removeWorkingDirectory(i)}
  >
    {#snippet help()}Folders outside the project that agents can also use.{/snippet}
  </ListSetting>

  <SettingRow
    setting="response-style"
    label="Response style"
    for="settings-response-style"
    description="{responseStyle.description}.{settingsStore.draft.cavemanMode !== 'off' ? ' Applies to the agent\'s replies, not its thinking or tool calls. Code blocks stay normal.' : ''}"
  >
    <Select.Root type="single" value={settingsStore.draft.cavemanMode} onValueChange={(v) => { if (v) settingsStore.draft.cavemanMode = v as CavemanMode; }}>
      <Select.Trigger id="settings-response-style" class="w-48">
        {responseStyle.label}
      </Select.Trigger>
      <Select.Content>
        {#each responseStyles as style (style.value)}
          <Select.Item value={style.value} label={style.label} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>

  {#if summaryAgents.length > 0}
    <CheckboxSetting
      setting="thinking-summaries"
      label="Show thinking summaries"
      description="Show a short summary of the model's thinking in the thread. Doesn't change how much the model thinks or what it costs. Applies to agents started after the change.{summaryAgents.length < agentGroups.length ? ` Only ${summaryAgents.map((a) => a.displayName).join(' and ')} can show these.` : ''}"
      bind:checked={settingsStore.draft.showThinkingSummaries}
    />
  {/if}

  <CheckboxSetting
    setting="preview-agent-tools"
    label="Let the agent use the Preview browser"
    description="Gives the agent its own page in the Preview tab to open, screenshot, read, click and type in. Local addresses only. Applies to agents started after the change."
    bind:checked={settingsStore.draft.previewAgentTools}
  />
</SettingsGroup>

<SettingsGroup
  title="Other agents (ACP)"
  description="Any agent that speaks the Agent Client Protocol over stdio, such as Codex through codex-acp: type its command, or pick one from the public ACP Registry. Gemini CLI, GitHub Copilot CLI, OpenCode, Kiro CLI and Antigravity CLI are built in. Restart Grove Bench after a change."
  card
  collapse={{ key: 'acp-agents', open: false }}
>
  <div data-setting="acp-agents" class="flex flex-col gap-2">
    {#if settingsStore.draft.acpAgents.length > 0}
      <ul class="flex flex-col gap-1" aria-label="Other agents">
        {#each settingsStore.draft.acpAgents as agent, i (i)}
          {@const name = agent.name || agent.command}
          <li class="flex items-center justify-between gap-1 pl-2 text-xs min-w-0 bg-muted">
            <span class="truncate"><span class="text-foreground">{name}</span> <code class="text-muted-foreground">{joinArgs([agent.command, ...agent.args])}</code>{#if agent.env}{' '}<span class="text-muted-foreground">with {Object.keys(agent.env).join(', ')}</span>{/if}</span>
            <span class="flex shrink-0">
              <Button size="icon-xs" variant="quiet" onclick={() => editAcpAgent(agent)} aria-label="Edit agent {name}">
                <PencilIcon aria-hidden="true" />
              </Button>
              <Button
                size="icon-xs"
                variant="quiet-destructive"
                data-remove-agent
                onclick={(e: MouseEvent) => removeAcpAgent(i, e)}
                aria-label="Remove agent {name}"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="flex items-center gap-2 max-w-2xl">
      <Input type="text" bind:ref={acpNameInput} bind:value={acpName} placeholder="Name" aria-label="Agent name" class="w-32" />
      <Input type="text" bind:ref={acpCommandInput} bind:value={acpCommand} placeholder="Command" aria-label="Agent command" class="w-40" />
      <Input
        type="text"
        bind:value={acpArgs}
        placeholder='Arguments ("C:\My Files" for one with spaces)'
        aria-label="Agent arguments"
        onkeydown={(e) => { if (e.key === 'Enter') void addAcpAgent(); }}
        class="flex-1"
      />
    </div>
    <AgentEnvFields bind:this={acpEnvFields} bind:env={acpEnv} bind:suggested={acpSuggestedEnv} />
    {#if acpError}<p class="text-xs text-destructive" role="alert">{acpError}</p>{/if}
    <div class="flex gap-2 mb-2">
      <Button variant="subtle-primary" onclick={addAcpAgent} busy={addingAcp} disabled={!acpCommand.trim()} title={acpCommand.trim() ? undefined : 'Type its command first'}>{editingAcp ? 'Save agent' : 'Add agent'}</Button>
      {#if editingAcp}<Button variant="subtle" onclick={() => { clearAcpForm(); acpNameInput?.focus(); }}>Cancel</Button>{/if}
    </div>
    <RegistryAgents onUse={fillAcpAgent} />
  </div>
</SettingsGroup>
