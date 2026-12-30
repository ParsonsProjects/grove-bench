<script lang="ts">
  /**
   * Cost per day over the Usage report's range, or per week or month once
   * that is too many bars. Tokens instead when no agent reported a cost, and
   * nothing when there is nothing to compare.
   */
  import type { UsageSummary } from '../../shared/types.js';
  import { formatUsd } from '../../shared/limits.js';
  import { formatTokens } from '../lib/context-usage.js';
  import { barLabel, dayLabel, usageBars, usageMeasure, type UsageBar } from '../lib/usage-report.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';

  let { days, since }: {
    days: UsageSummary['byDay'];
    /** Where the range starts (epoch ms), or null for all time. */
    since: number | null;
  } = $props();

  const uid = $props.id();

  let chart = $derived(usageBars(days, since));
  let bars = $derived(chart.bars);
  let measure = $derived(usageMeasure(bars));
  let title = $derived(`${measure === 'tokens' ? 'Tokens' : 'Cost'} per ${chart.unit}`);

  const value = (b: UsageBar) => (measure === 'tokens' ? b.input + b.output : b.usd);
  const format = (n: number) => (measure === 'tokens' ? formatTokens(n) : formatUsd(n));
  let top = $derived(bars.reduce((a, b) => (value(b) > value(a) ? b : a), bars[0]));

  /** The bar being read, by its first day: older history still being added
   *  up puts bars in front of it. The latest until one is picked. */
  let picked = $state('');
  let hovered = $state(false);
  let focused = $state(false);
  let index = $derived.by(() => {
    const i = bars.findIndex((b) => b.from === picked);
    return i < 0 ? bars.length - 1 : i;
  });
  let current = $derived(bars[index]);
  /** How far along the chart it is, in percent, for the tooltip. */
  let along = $derived(((index + 0.5) / bars.length) * 100);

  const details = (b: UsageBar) => `${formatTokens(b.input)} tokens in, ${formatTokens(b.output)} out, ${b.turns} ${b.turns === 1 ? 'turn' : 'turns'}`;

  function onkeydown(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const to = {
      ArrowLeft: index - 1, ArrowDown: index - 1,
      ArrowRight: index + 1, ArrowUp: index + 1,
      Home: 0, End: bars.length - 1,
    }[e.key];
    if (to === undefined) return;
    // The arrows would scroll the dialog too
    e.preventDefault();
    picked = bars[Math.min(bars.length - 1, Math.max(0, to))].from;
  }
</script>

{#if measure}
  <section data-testid="usage-by-day">
    <div class="flex items-end justify-between gap-3">
      <SectionLabel>{title}</SectionLabel>
      <!-- The top line's value -->
      <span class="text-caption text-muted-foreground tabular-nums" aria-hidden="true" data-testid="usage-day-top">{format(value(top))}</span>
    </div>
    <p id="{uid}-summary" class="sr-only">
      {dayLabel(bars[0].from)} to {dayLabel(bars[bars.length - 1].to)}. Most: {format(value(top))}, {barLabel(top, chart.unit)}.
    </p>
    <div class="relative mt-1">
      <!-- One tab stop for all the bars: a slider, so the arrow keys move
           along them and a screen reader says each one. -->
      <div
        role="slider"
        tabindex="0"
        aria-label={title}
        aria-describedby="{uid}-summary"
        aria-valuemin={1}
        aria-valuemax={bars.length}
        aria-valuenow={index + 1}
        aria-valuetext="{barLabel(current, chart.unit)}: {formatUsd(current.usd)}, {details(current)}"
        class="flex h-24 border-y border-border outline-none focus-visible:ring-1 focus-visible:ring-ring"
        {onkeydown}
        onfocus={() => { focused = true; }}
        onblur={() => { focused = false; }}
        onpointerleave={() => { hovered = false; }}
      >
        {#each bars as bar, i (bar.from)}
          <!-- The whole column takes the pointer, so a short bar is as easy to reach -->
          <div
            role="presentation"
            class="flex h-full min-w-0 flex-1 items-end justify-center px-px {(hovered || focused) && i === index ? 'bg-accent' : ''}"
            onpointerenter={() => { picked = bar.from; hovered = true; }}
            data-testid="usage-day-bar"
          >
            {#if value(bar) > 0}
              <!-- Windows' contrast themes drop backgrounds, and the bar with them -->
              <div
                class="min-h-px w-full max-w-6 bg-chart-1 forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none"
                style:height="{(value(bar) / value(top)) * 100}%"
              ></div>
            {/if}
          </div>
        {/each}
      </div>
      {#if hovered || focused}
        <!-- Shifted left by as much of its width as the bar is along the
             chart, so it never passes either edge -->
        <div
          class="pointer-events-none absolute bottom-full z-10 mb-1 w-max max-w-full border border-border bg-popover px-2 py-1 text-caption text-muted-foreground shadow-xl"
          style:left="{along}%"
          style:transform="translateX(-{along}%)"
          aria-hidden="true"
          data-testid="usage-day-tooltip"
        >
          <div><span class="font-semibold text-foreground">{format(value(current))}</span> {barLabel(current, chart.unit)}</div>
          <div>{details(current)}</div>
        </div>
      {/if}
    </div>
    <div class="mt-1 flex justify-between text-caption text-muted-foreground" aria-hidden="true" data-testid="usage-day-ends">
      <span>{dayLabel(bars[0].from)}</span>
      <span>{dayLabel(bars[bars.length - 1].to)}</span>
    </div>
  </section>
{/if}
