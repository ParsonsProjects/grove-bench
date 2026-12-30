<script lang="ts">
  import { settingsStore } from '../../stores/settings.svelte.js';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
</script>

<SettingsGroup>
  <CheckboxSetting
    setting="analytics"
    label="Send anonymous usage data"
    description="Helps improve Grove Bench. No names, folders, prompts or code are sent."
    bind:checked={settingsStore.draft.analyticsEnabled}
  />
  <CheckboxSetting
    setting="crash-reports"
    label="Send crash reports"
    description="When something goes wrong, send the error message and stack trace with the usage data. Needs usage data on. Folders, commands and quoted text are cut out first, to keep your prompts, code and projects out of it."
    disabled={!settingsStore.draft.analyticsEnabled}
    bind:checked={settingsStore.draft.crashReportsEnabled}
  />
  <CheckboxSetting
    setting="online-catalogs"
    label="Look up agents and models online"
    description="Once a day, download the public ACP Registry (agents and their install commands) and models.dev (model context sizes and prices). Nothing about you or your projects is sent."
    bind:checked={settingsStore.draft.onlineCatalogs}
  />
</SettingsGroup>
