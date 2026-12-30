<script lang="ts">
  /**
   * What Agent settings holds, for a thread (SessionControlsPopover) and for
   * one not started yet (DraftAgentControl): a line per setting, with the
   * model's list open, as it is changed most. Opening another line folds
   * the one before. A setting with two or three short choices has them on
   * its line. Choices apply on click, and the popup stays open.
   */
  import type { ControlDescriptor, ControlOption } from '../../shared/types.js';
  import { CONTROL_IDS, controlShortcut } from '../../shared/types.js';
  import { toneText } from '../lib/control-tones.js';
  import AlphaBadge from './AlphaBadge.svelte';
  import PopupRow from './PopupRow.svelte';
  import UsageSection from './UsageSection.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItem, menuSeparator } from '$lib/components/ui/menu/index.js';
  import { cn } from '$lib/utils.js';

  let { agentId, agentName, agents, onagent, started = false, models, model, onmodel, controls, valueOf, oncontrol, onaskproject, initial = 'model' }: {
    agentId: string;
    agentName: string;
    agents: { id: string; displayName: string; stage?: string; capabilities?: Record<string, boolean> }[];
    onagent: (id: string) => void;
    /** The thread has begun, so another agent is a switch, which asks first. */
    started?: boolean;
    models: { value: string; label: string; contextWindow?: number }[];
    model: string;
    onmodel: (value: string) => void;
    controls: readonly ControlDescriptor[];
    valueOf: (controlId: string) => string | undefined;
    oncontrol: (controlId: string, value: string) => void;
    /** Asks again whether the agent may use the project's own settings, for
     *  an agent Grove asks that about. Resolves to what to say about it. */
    onaskproject?: () => Promise<string>;
    /** The line that starts open: 'model', 'usage', 'agent' or a control. */
    initial?: string;
  } = $props();

  const uid = $props.id();
  let askedProject = $state('');
  async function askProject() {
    askedProject = '';
    try {
      askedProject = await onaskproject!();
    } catch {
      askedProject = "That didn't work. Try again.";
    }
  }
  // svelte-ignore state_referenced_locally
  let openRow = $state<string | null>(initial);
  const toggle = (row: string) => { openRow = openRow === row ? null : row; };

  const agentChoices = $derived(agents.length > 0 ? agents : [{ id: agentId, displayName: agentName, stage: undefined, capabilities: undefined }]);
  const modelLabel = $derived(models.find((m) => m.value === model)?.label ?? (model || 'Provider default'));

  /** Few and short enough to stand on the line itself. Never the mode: what
   *  each one lets the agent do needs its words. */
  const inline = (c: ControlDescriptor) => c.id !== CONTROL_IDS.permissionMode && c.options.length <= 3
    && c.options.every((o) => !o.group) && c.options.reduce((n, o) => n + o.label.length, 0) <= 18;
  const chosen = (c: ControlDescriptor): ControlOption | undefined => c.options.find((o) => o.value === (valueOf(c.id) ?? c.default));
</script>

<PopupRow label="Model" value={modelLabel} open={openRow === 'model'} ontoggle={() => toggle('model')}>
  {#each models as opt (opt.value)}
    {@const current = opt.value === model}
    <button
      type="button"
      onclick={() => onmodel(opt.value)}
      class={menuItem({ selected: current, class: 'pl-3' })}
      aria-pressed={current}
    >
      {opt.label}
      {#if opt.contextWindow}<span class="ml-auto text-caption text-muted-foreground" title="How much of the thread it can hold at once">{opt.contextWindow >= 1_000_000 ? `${opt.contextWindow / 1_000_000}M` : `${Math.round(opt.contextWindow / 1000)}k`}</span>{/if}
    </button>
  {:else}
    <p class="px-3 py-1 text-muted-foreground">{agentName} picks its own model.</p>
  {/each}
</PopupRow>

{#each controls as ctl (ctl.id)}
  {@const current = chosen(ctl)}
  {@const keys = controlShortcut(ctl)}
  {#if inline(ctl)}
    <div class="flex items-center gap-2 px-3 py-1" title={current?.description}>
      <span class="text-muted-foreground">{ctl.label}</span>
      {#if keys}<Kbd {keys} />{/if}
      <Segmented.Root class="ml-auto" value={current?.value ?? ''} onValueChange={(v: string) => { if (v) oncontrol(ctl.id, v); }} aria-label={ctl.label}>
        {#each ctl.options as opt (opt.value)}
          <Segmented.Item value={opt.value} title={opt.description}>{opt.label}</Segmented.Item>
        {/each}
      </Segmented.Root>
    </div>
  {:else}
    {#snippet value()}<span class={current?.tone ? toneText(current.tone) : ''}>{current?.label ?? valueOf(ctl.id)}</span>{/snippet}
    {#snippet note()}{#if keys}<Kbd {keys} />{/if}{/snippet}
    <PopupRow label={ctl.label} {value} {note} open={openRow === ctl.id} ontoggle={() => toggle(ctl.id)}>
      {#each ctl.options as opt, i (opt.value)}
        {@const on = opt.value === current?.value}
        {#if opt.group && opt.group !== ctl.options[i - 1]?.group}
          <!-- Options from another source (Grove's own modes) sit under a
               line with their source as the heading. -->
          <SectionLabel class="mt-1 border-t border-border/60 px-3 pt-1.5 pb-0.5" title="Not a {agentName} option">{opt.group}</SectionLabel>
        {/if}
        <button
          type="button"
          onclick={() => oncontrol(ctl.id, opt.value)}
          class={cn(menuItem({ selected: on, class: 'flex-col items-start gap-0 pl-3' }), on && 'border-current', on && toneText(opt.tone))}
          aria-pressed={on}
          aria-label={opt.label}
          aria-describedby={opt.description ? `${uid}-${ctl.id}-${opt.value}` : undefined}
        >
          {opt.label}
          {#if opt.description}<span id="{uid}-{ctl.id}-{opt.value}" class="text-caption text-muted-foreground">{opt.description}</span>{/if}
        </button>
      {/each}
    </PopupRow>
  {/if}
{/each}

<div class={menuSeparator}></div>

<PopupRow label="Agent" value={agentName} open={openRow === 'agent'} ontoggle={() => toggle('agent')}>
  {#each agentChoices as a (a.id)}
    {@const current = a.id === agentId}
    <button
      type="button"
      onclick={() => { if (!current) onagent(a.id); }}
      class={menuItem({ selected: current, class: 'pl-3' })}
      aria-pressed={current}
      title={current ? 'This thread\'s agent' : started ? `Switch this thread to ${a.displayName}, or start a new one with it` : undefined}
    >
      {a.displayName}
      {#if a.stage === 'alpha'}<AlphaBadge />{/if}
      {#if started && !current}<span class="ml-auto text-caption text-muted-foreground">switch…</span>{/if}
    </button>
  {/each}
  {#if agentChoices.find((a) => a.id === agentId)?.capabilities?.asksProjectSettings === false}
    <p class="px-3 py-1 text-caption text-muted-foreground">{agentName} loads a project's own settings without asking you first. They can run programs.</p>
  {/if}
  {#if onaskproject}
    <div class="flex items-center gap-2 px-3 py-1 text-caption text-muted-foreground">
      <span>Grove Bench asks before {agentName} uses this project's settings.</span>
      <Button variant="subtle" size="2xs" class="ml-auto" onclick={askProject} title="Forget your answer for this project and ask again. The agent restarts for it">Ask again</Button>
    </div>
    <p class="px-3 text-caption text-muted-foreground" role="status">{askedProject}</p>
  {/if}
</PopupRow>
<UsageSection providerId={agentId} {agentName} open={openRow === 'usage'} ontoggle={() => toggle('usage')} />
