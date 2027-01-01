<script lang="ts">
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { MEMORY_COMPACT_MAX_TIMEOUT_SECONDS, MEMORY_COMPACT_MIN_TIMEOUT_SECONDS } from '../../../shared/compact-timeout.js';
  import type { SettingsSectionId } from '$lib/settings-search.js';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import NumberSetting from './NumberSetting.svelte';
  import PlainModelSettings from './PlainModelSettings.svelte';
  import SettingsGroup from './SettingsGroup.svelte';

  let { ongoto }: { ongoto: (section: SettingsSectionId) => void } = $props();
</script>

<p class="text-xs text-muted-foreground leading-relaxed">
  Memory notes, compaction, skill suggestions and thread goals run on each thread's own agent, using its background model, set under
  <Button variant="link" size="inline" onclick={() => ongoto('agents')}>Grovekeepers (Agents)</Button>.
  Of these, only memory notes and thread goals can go to a model API instead.
</p>

<SettingsGroup title="Project memory">
  <CheckboxSetting
    setting="memory-auto-save"
    label="Auto-save project memory"
    description="Save what threads learn about the project. Each save is a model call on your plan or API key, at most every 3 minutes per thread. For agents other than Claude Agent, pick a cheap background model first."
    bind:checked={settingsStore.draft.memoryAutoSave}
  />
  <NumberSetting
    setting="memory-compact-timeout"
    label="Compaction timeout"
    unit="seconds"
    min={MEMORY_COMPACT_MIN_TIMEOUT_SECONDS}
    max={MEMORY_COMPACT_MAX_TIMEOUT_SECONDS}
    value={settingsStore.draft.memoryCompactTimeoutSeconds}
    onchange={(v) => { settingsStore.draft.memoryCompactTimeoutSeconds = v; }}
    description="Stops a step of a memory compaction that runs longer than this."
  />
</SettingsGroup>

<SettingsGroup title="Threads">
  <CheckboxSetting
    setting="prompt-suggestions"
    label="Suggest the next prompt"
    description="After each turn, show a guess at your next message in the message box. Press Tab to use it. With Claude Code this costs little."
    bind:checked={settingsStore.draft.promptSuggestions}
  />
  <CheckboxSetting
    setting="background-prompt-suggestions"
    label="Also suggest with other agents"
    description="Each suggestion is a model call, after every turn, and starts the agent once more."
    disabled={!settingsStore.draft.promptSuggestions}
    bind:checked={settingsStore.draft.backgroundPromptSuggestions}
  />
  <CheckboxSetting
    setting="skill-suggestions"
    label="Suggest skills automatically"
    description="For requests and commands you repeat. Costs a model call each time something new recurs."
    bind:checked={settingsStore.draft.autoSkillSuggestions}
  />
  <CheckboxSetting
    setting="conversation-goal"
    label="Show the thread goal"
    description="Pin a line at the top saying what the thread is for. Costs one model call per thread, plus one each time you press Refresh."
    bind:checked={settingsStore.draft.showConversationGoal}
  />
  <NumberSetting
    setting="idle-sleep"
    label="Sleep idle threads after"
    unit="minutes"
    min={0}
    value={settingsStore.draft.idleSleepMinutes}
    onchange={(v) => { settingsStore.draft.idleSleepMinutes = v; }}
    description="Stops the agent to save memory and CPU. It wakes when you open the thread. 0 turns this off."
  />
</SettingsGroup>

<PlainModelSettings />
