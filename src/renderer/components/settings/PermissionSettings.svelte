<script lang="ts">
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { store } from '../../stores/sessions.svelte.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { SettingsSectionId } from '$lib/settings-search.js';
  import { checkAllowRulePattern, checkToolRulePattern } from '../../../shared/tool-rules.js';
  import ListSetting from './ListSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';

  let { ongoto, onhelp }: {
    ongoto: (section: SettingsSectionId) => void;
    /** Open the Settings help page. */
    onhelp: () => void;
  } = $props();
</script>

<!-- The default mode depends on the agent and model, so it lives with each
     agent's other defaults. -->
<p class="text-xs text-muted-foreground leading-relaxed">
  The permission mode new threads start in is set per agent, under
  <Button variant="link" size="inline" onclick={() => ongoto('agents')}>Agents</Button>.
</p>

<SettingsGroup>
  <ListSetting
    setting="allow-rules"
    label="Tool allow rules"
    items={settingsStore.draft.toolAllowRules.map((r) => r.pattern)}
    placeholder="e.g. shell(npm run *)"
    removeLabel="Remove allow rule"
    examples={['shell(npm run *)', 'shell(git status)', 'web(*github.com*)', 'mcp(github__*)', 'question']}
    check={checkAllowRulePattern}
    onadd={(v) => settingsStore.addToolAllowRule(v)}
    onremove={(i) => settingsStore.removeToolAllowRule(i)}
  >
    {#snippet help()}
      Matching actions run without asking. Write a keyword that works for any agent
      (<code>shell</code>, <code>edit</code>, <code>read</code>, <code>web</code>, <code>mcp</code>, <code>agent</code>, <code>question</code>),
      or a provider's own tool name such as <code>Bash</code>, with an optional pattern in brackets.
      <Button variant="link" size="inline" onclick={onhelp}>How rules match</Button>
    {/snippet}
  </ListSetting>

  <ListSetting
    setting="deny-rules"
    label="Tool deny rules"
    tone="destructive"
    items={settingsStore.draft.toolDenyRules.map((r) => r.pattern)}
    placeholder="e.g. shell(git push *)"
    removeLabel="Remove deny rule"
    examples={['shell(git push *)', 'shell(rm *)', 'shell(Remove-Item *)', 'web(*)']}
    check={checkToolRulePattern}
    onadd={(v) => settingsStore.addToolDenyRule(v)}
    onremove={(i) => settingsStore.removeToolDenyRule(i)}
  >
    {#snippet help()}
      Matching actions are refused without asking. Deny rules win over allow rules.
    {/snippet}
  </ListSetting>

  <div data-setting="project-commands" class="flex flex-col gap-2">
    <Label>Commands allowed in a project</Label>
    <p class="text-xs text-muted-foreground leading-relaxed">
      Each runs without asking in that project's threads, only exactly as written. A prompt for a command adds one with
      <span class="text-foreground">Allow … in this project</span>. Deny rules win over these too.
    </p>
    {#if settingsStore.draft.projectCommands.length > 0}
      <ul class="flex flex-col gap-1" aria-label="Commands allowed in a project">
        {#each settingsStore.draft.projectCommands as item, i (i)}
          <li class="flex items-center gap-2 pl-2 text-xs min-w-0 bg-muted">
            <code class="truncate min-w-0" title={item.command}>{item.command}</code>
            <span class="ml-auto shrink-0 text-muted-foreground" title={item.repoPath}>{store.repoDisplayName(item.repoPath)}</span>
            <Button
              size="icon-xs"
              variant="quiet-destructive"
              onclick={() => settingsStore.removeProjectCommand(i)}
              aria-label="Remove {item.command} in {store.repoDisplayName(item.repoPath)}"
            >
              <XIcon aria-hidden="true" />
            </Button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="text-xs text-muted-foreground">None yet.</p>
    {/if}
  </div>
</SettingsGroup>
