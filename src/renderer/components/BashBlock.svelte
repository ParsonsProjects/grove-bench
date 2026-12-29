<script lang="ts">
  import CopyButton from './CopyButton.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { linkifyLocalhost, hasLocalhostUrl } from '$lib/linkify.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { openLink } from '$lib/preview-links.js';

  let {
    toolInput,
    command: commandProp,
    result,
    isError,
    pending,
    summaryMode = false,
    headless = false,
  }: {
    toolInput: unknown;
    /** The command, when the caller already knows it (from the tool's view). */
    command?: string;
    result?: string;
    isError?: boolean;
    pending: boolean;
    summaryMode?: boolean;
    /** Only the body (output, diff, input): a Summary turn's step line
     *  already says what the call is (TurnStep). */
    headless?: boolean;
  } = $props();


  let command = $derived(
    commandProp !== undefined ? commandProp
    : (typeof toolInput === 'object' && toolInput !== null && 'command' in toolInput)
      ? String((toolInput as Record<string, unknown>).command)
      : ''
  );

  const PREVIEW_LINES = 20;

  /** Number of lines without materializing a split array of the whole output. */
  function countLines(text: string): number {
    let n = 1;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
    return n;
  }

  /** The first `count` lines of `text`. */
  function firstLines(text: string, count: number): string {
    let idx = -1;
    for (let i = 0; i < count; i++) {
      idx = text.indexOf('\n', idx + 1);
      if (idx === -1) return text;
    }
    return text.slice(0, idx);
  }

  let lineCount = $derived(result ? countLines(result) : 0);
  let isLong = $derived(lineCount > PREVIEW_LINES);
  let collapsed = $state(true);
  let summaryOutputExpanded = $state(false);
  let summaryToggle = $state<HTMLElement | null>(null);
  let lengthToggle = $state<HTMLElement | null>(null);

  /** The "hide" under the output goes with it: back to the one above. */
  function hideOutput() {
    summaryOutputExpanded = false;
    void keepFocus(() => summaryToggle);
  }

  /** "Show all" and "Collapse" give way to each other. */
  function setCollapsed(to: boolean) {
    collapsed = to;
    void keepFocus(() => lengthToggle);
  }

  let hasLinks = $derived(result ? hasLocalhostUrl(result) : false);
  // Only computed while the collapsed preview is actually shown.
  let preview = $derived(result && isLong && collapsed && !summaryMode ? firstLines(result, PREVIEW_LINES) : '');

  function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** Escape HTML first, then linkify localhost URLs so tags aren't double-escaped. */
  function linkifyOutput(text: string): string {
    return linkifyLocalhost(escapeHtml(text));
  }

  function handleLinkClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const link = target.closest<HTMLAnchorElement>('a.localhost-link');
    if (link) {
      e.preventDefault();
      const url = link.dataset.url || link.href;
      openLink(url, e);
    }
  }
</script>

<div class={headless ? 'py-0.5' : 'py-1 my-1 border-l-4 border-border pl-3'}>
  {#if !headless}
  <!-- Command -->
  <div class="flex items-center gap-2 group/cmd">
    <span class="text-cyan-400 text-xs select-none font-bold">$</span>
    <code class="text-xs text-foreground flex-1 break-all">{command}</code>
    <CopyButton text={command} class="opacity-0 group-hover/cmd:opacity-100 focus-visible:opacity-100 shrink-0" />
    {#if pending}
      <Pulse />
    {:else if isError}
      <span class="text-xs text-destructive">error</span>
      {#if summaryMode && result !== undefined}
        <Button
          variant="quiet"
          size="inline"
          bind:ref={summaryToggle}
          onclick={() => summaryOutputExpanded = !summaryOutputExpanded}
          aria-expanded={summaryOutputExpanded}
          class="text-xs shrink-0"
        >
          {summaryOutputExpanded ? 'hide' : 'show'} ({lineCount} lines)
        </Button>
      {/if}
    {:else if result !== undefined}
      {#if summaryMode}
        <Button
          variant="quiet"
          size="inline"
          bind:ref={summaryToggle}
          onclick={() => summaryOutputExpanded = !summaryOutputExpanded}
          aria-expanded={summaryOutputExpanded}
          class="text-xs shrink-0"
        >
          {summaryOutputExpanded ? 'hide' : 'show'} ({lineCount} lines)
        </Button>
      {:else}
        <span class="text-xs text-muted-foreground">done</span>
      {/if}
    {/if}
  </div>

  {/if}

  <!-- Output -->
  {#if result !== undefined && summaryMode}
    <!-- Summary mode: show toggle to expand output -->
    {#if summaryOutputExpanded}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="mt-1 relative group/out" onclick={handleLinkClick}>
        <CopyButton text={result} class="absolute top-1 right-1 opacity-0 group-hover/out:opacity-100 focus-visible:opacity-100" />
        {#if hasLinks}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- linkifyOutput escapes the output first -->
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{@html linkifyOutput(result)}</pre>
        {:else}
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{result}</pre>
        {/if}
        <Button
          variant="link"
          size="inline"
          onclick={hideOutput}
          class="text-xs mt-1"
        >
          hide
        </Button>
      </div>
    {/if}
  {:else if result !== undefined}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="mt-1 relative group/out" onclick={handleLinkClick}>
      <CopyButton text={result} class="absolute top-1 right-1 opacity-0 group-hover/out:opacity-100 focus-visible:opacity-100" />
      {#if isLong && collapsed}
        {#if hasLinks}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- linkifyOutput escapes the output first -->
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{@html linkifyOutput(preview)}</pre>
        {:else}
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{preview}</pre>
        {/if}
        <Button
          variant="link"
          size="inline"
          bind:ref={lengthToggle}
          onclick={() => setCollapsed(false)}
          aria-expanded="false"
          class="text-xs mt-1"
        >
          Show all {lineCount} lines
        </Button>
      {:else}
        {#if hasLinks}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- linkifyOutput escapes the output first -->
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{@html linkifyOutput(result)}</pre>
        {:else}
          <pre class="text-xs text-muted-foreground overflow-x-auto max-h-[300px] overflow-y-auto whitespace-pre-wrap {isError ? 'text-red-300' : ''}">{result}</pre>
        {/if}
        {#if isLong}
          <Button
            variant="link"
            size="inline"
            bind:ref={lengthToggle}
            onclick={() => setCollapsed(true)}
            aria-expanded="true"
            class="text-xs mt-1"
          >
            Collapse
          </Button>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  :global(a.localhost-link) {
    color: var(--ok);
    text-decoration: underline;
    cursor: pointer;
  }
  :global(a.localhost-link:hover) {
    color: var(--ok-hover);
  }
</style>
