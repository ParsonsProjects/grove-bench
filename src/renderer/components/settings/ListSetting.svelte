<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { moveFocus } from '../../lib/return-focus.js';
  import { settingsStore } from '../../stores/settings.svelte.js';

  type Issue = { error: string } | { hint: string } | null;

  /** An editable list of short strings, such as permission rules. */
  let { setting, label, items, placeholder, removeLabel, tone = 'neutral', layout = 'chips', needsAdd = false, help, examples, check, onadd, onremove }: {
    setting: string;
    label: string;
    items: string[];
    placeholder?: string;
    /** Start of each remove button's name; the item is appended. */
    removeLabel: string;
    tone?: 'neutral' | 'destructive';
    /** Chips for short items, rows for long ones such as paths. */
    layout?: 'chips' | 'rows';
    /** Only Add adds to it, as half an item could allow more than was meant.
     *  What is typed and not added is said to be, and kept for this run. */
    needsAdd?: boolean;
    help?: Snippet;
    /** Items to start from: clicking one puts it in the field to edit. */
    examples?: string[];
    /** Checked on Add. An error refuses the item; a hint shows once and the
     *  next Add adds it anyway. Saved items with an error are marked too. */
    check?: (value: string) => Issue;
    onadd: (value: string) => void;
    onremove: (index: number) => void;
  } = $props();

  const uid = $props.id();
  const kept = untrack(() => (needsAdd ? settingsStore.notAdded.get(setting) : undefined));
  let value = $state(kept ?? '');
  let input = $state<HTMLInputElement | null>(null);
  let root = $state<HTMLElement | null>(null);
  /** What the last Add found, until the field changes. */
  let issue = $state<Issue>(null);
  /** The field was left with an item that only Add adds. */
  let waiting = $state(kept !== undefined);
  const trimmed = $derived(value.trim());
  const duplicate = $derived(trimmed !== '' && items.includes(trimmed));
  const error = $derived(issue && 'error' in issue ? issue.error : null);
  const hint = $derived(issue && 'hint' in issue ? issue.hint : null);

  /** The example put in the field and not edited: nothing to add yet. */
  let untouched = '';

  function add(stay = true) {
    if (!trimmed || duplicate) return;
    const found = check?.(trimmed) ?? null;
    // A hint already shown for this text: the second Add means it.
    if (found && !(hint && 'hint' in found)) {
      issue = found;
      // An error turns Add off, and this is what to fix
      if ('error' in found && stay) input?.focus();
      return;
    }
    onadd(trimmed);
    value = '';
    issue = null;
    waiting = false;
    // Ready for the next one: Add is off again now the field is empty.
    if (stay) input?.focus();
  }

  // Other fields here save as they are typed in, so a whole item typed and
  // left without pressing Add goes in too. One with something to say about it
  // says so, and waits, as does one in a list that needs Add.
  function left(e: FocusEvent) {
    const to = e.relatedTarget;
    if (to instanceof Node && root?.contains(to)) return;
    if (document.activeElement === input) return; // another window came up
    if (!trimmed || trimmed === untouched || issue) return;
    if (!needsAdd) return add(false);
    issue = check?.(trimmed) ?? null;
    waiting = true;
  }
  onDestroy(() => {
    if (needsAdd) {
      if (trimmed && trimmed !== untouched && !duplicate) settingsStore.notAdded.set(setting, trimmed);
      else settingsStore.notAdded.delete(setting);
      return;
    }
    if (trimmed && trimmed !== untouched && !duplicate && !check?.(trimmed)) onadd(trimmed);
  });

  /** Remove an item, and stay by it: its button now removes the next one,
   *  unless it was the last. */
  function remove(index: number, e: MouseEvent) {
    const list = (e.currentTarget as HTMLElement).closest('ul');
    onremove(index);
    void moveFocus(() => [...(list?.isConnected ? list.querySelectorAll('button') : [])].at(Math.min(index, items.length - 1)), () => input);
  }

  function useExample(example: string) {
    value = untouched = example;
    issue = null;
    waiting = false;
    input?.focus();
  }

  function brokenItem(item: string): string | null {
    const found = check?.(item);
    return found && 'error' in found ? found.error : null;
  }
</script>

<div bind:this={root} data-setting={setting} class="flex flex-col gap-2" onfocusout={left}>
  <Label for="{uid}-input">{label}</Label>
  {#if help}
    <div id="{uid}-help" class="text-xs text-muted-foreground leading-relaxed">{@render help()}</div>
  {/if}
  {#if items.length > 0}
    <ul class={layout === 'chips' ? 'flex flex-wrap gap-1' : 'flex flex-col gap-1'} aria-label={label}>
      {#each items as item, i (i)}
        {@const broken = brokenItem(item)}
        <li
          class="flex items-center gap-1 pl-2 text-xs min-w-0 {tone === 'destructive' ? 'bg-destructive/10' : 'bg-muted'} {layout === 'rows' ? 'justify-between' : ''} {broken ? 'outline outline-1 -outline-offset-1 outline-amber-500/70' : ''}"
          title={broken ?? undefined}
        >
          {#if broken}
            <span class="text-amber-500 font-semibold" aria-hidden="true">!</span>
          {/if}
          <code class="truncate">{item}</code>
          {#if broken}
            <span class="sr-only">(never matches)</span>
          {/if}
          <Button
            size="icon-xs"
            variant="quiet-destructive"
            onclick={(e: MouseEvent) => remove(i, e)}
            aria-label="{removeLabel} {item}"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="flex items-center gap-2 max-w-xl">
    <Input
      id="{uid}-input"
      type="text"
      data-own-button
      bind:value
      bind:ref={input}
      {placeholder}
      spellcheck={false}
      aria-invalid={error ? true : undefined}
      aria-describedby={[(issue || waiting) && `${uid}-issue`, help && `${uid}-help`].filter(Boolean).join(' ') || undefined}
      oninput={() => { issue = null; waiting = false; }}
      onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') add(); }}
    />
    <!-- Grey once a hint warns against it: Add anyway isn't the action to take. -->
    <Button variant={hint ? 'subtle' : 'subtle-primary'} onclick={() => add()} disabled={!trimmed || duplicate || error !== null}>
      {hint ? 'Add anyway' : 'Add'}
    </Button>
  </div>
  {#if duplicate}
    <p class="text-xs text-muted-foreground">Already in the list.</p>
  {:else if error}
    <p id="{uid}-issue" class="text-xs text-destructive" role="alert">{error}</p>
  {:else if hint}
    <p id="{uid}-issue" class="text-xs text-amber-500" role="status">{hint}</p>
  {:else if waiting && trimmed}
    <p id="{uid}-issue" class="text-xs text-amber-500" role="status">Not added yet. Press Add to use it.</p>
  {/if}
  {#if examples?.length}
    <div class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
      <span class="mr-0.5">Examples:</span>
      {#each examples as example (example)}
        <Button
          variant="secondary"
          size="xs"
          onclick={() => useExample(example)}
          title="Start from this rule"
        ><code>{example}</code></Button>
      {/each}
    </div>
  {/if}
</div>
