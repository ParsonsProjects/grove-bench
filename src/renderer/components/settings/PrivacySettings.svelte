<script lang="ts">
  import { settingsStore } from '../../stores/settings.svelte.js';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
</script>

<SettingsGroup>
  <CheckboxSetting
    setting="analytics"
    label="Send anonymous usage data"
    description="No names, folders, prompts or code are sent."
    bind:checked={settingsStore.draft.analyticsEnabled}
  />
  <CheckboxSetting
    setting="crash-reports"
    label="Send crash reports"
    description="The error message and stack trace, with folders, commands and quoted text cut out first. Needs usage data on."
    disabled={!settingsStore.draft.analyticsEnabled}
    bind:checked={settingsStore.draft.crashReportsEnabled}
  />
  <CheckboxSetting
    setting="online-catalogs"
    label="Look up agents and models online"
    description="Once a day, download the public lists of the ACP Registry and models.dev. Nothing about you or your projects is sent."
    bind:checked={settingsStore.draft.onlineCatalogs}
  />
</SettingsGroup>
