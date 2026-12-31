<script lang="ts">
  /** Clean up notes: a project's old thread notes, current and archived, to
   *  tick and delete for good. */
  import { memoryStore, type OldNote } from '../stores/memory.svelte.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { moveFocus } from '../lib/return-focus.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';

  let { onclose, ondelete }: {
    onclose: () => void;
    /** Delete these: the user has confirmed. */
    ondelete: (notes: OldNote[]) => void;
  } = $props();

  let days = $state<string | number | null>('30');
  /** The cutoff, or null while the field doesn't hold a whole number of days. */
  const cutoff = $derived(/^\d+$/.test(String(days ?? '')) && Number(days) > 0 ? Number(days) : null);
  const notes = $derived(memoryStore.notesOlderThan(cutoff));
  /** Only the cutoffs that would list something. */
  const presets = $derived([7, 30, 90, 180].filter((d) => memoryStore.notesOlderThan(d).some((n) => n.ts > 0)));

  /** The notes there were on opening. One that turns up later (a compaction
   *  archiving a note moves it) starts unticked, never chosen unseen. */
  const atOpen = new Set([
    ...memoryStore.files.map((f) => f.relativePath),
    ...memoryStore.archived.map((n) => n.relativePath),
  ]);
  /** What the user ticked or unticked, by path, so the list being read again
   *  under the dialog never undoes it. A new cutoff starts over. */
  let picks = $state<Record<string, boolean>>({});
  /** Ticked, unless there is no date to say it's old. */
  const isPicked = (n: OldNote) => picks[n.path] ?? (n.ts > 0 && atOpen.has(n.path));
  const picked = $derived(notes.filter(isPicked));

  /** The notes the question names, by path. One an agent wrote to since is no
   *  longer old, and leaves the question. */
  let askedAbout = $state<string[]>([]);
  const asking = $derived(notes.filter((n) => askedAbout.includes(n.path)));
  let deleteButton = $state<HTMLElement | null>(null);

  function setDays(value: string | number | null) {
    days = value;
    picks = {};
  }

  function pickAll(on: boolean) {
    picks = Object.fromEntries(notes.map((n) => [n.path, on]));
  }

  function closeQuestion() {
    askedAbout = [];
    void moveFocus(() => deleteButton);
  }

  const countNotes = (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`;

  function question(list: OldNote[]): string {
    const archived = list.filter((n) => n.archived).length;
    return `Delete ${countNotes(list.length)}${archived > 0 ? ` (${archived} archived)` : ''} for good? Backups don't include thread notes.`;
  }
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o) onclose(); }}>
  <Dialog.Content
    class="sm:max-w-lg max-h-[90vh] flex flex-col"
    onEscapeKeydown={(e: KeyboardEvent) => {
      // Goes back from the question, and closes only without one.
      if (asking.length === 0) return;
      e.preventDefault();
      closeQuestion();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>Clean up thread notes</Dialog.Title>
      <Dialog.Description>
        Delete old notes agents wrote about past work. Your threads are never touched.
        Grove archives notes by itself after 30 days without a change, so most old ones are archived. Agents still find those when they search memory.
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-wrap items-center gap-2">
      <Label for="memory-cleanup-days">Older than</Label>
      <Input
        id="memory-cleanup-days"
        type="number"
        min="1"
        class="h-8 w-20"
        bind:value={() => days, setDays}
        disabled={asking.length > 0}
        aria-label="Older than, in days"
        aria-invalid={cutoff === null}
      />
      <span class="text-xs text-muted-foreground">days</span>
      {#if presets.length > 1}
        <Segmented.Root value={String(cutoff ?? '')} onValueChange={(v: string) => { if (v) setDays(v); }} disabled={asking.length > 0} aria-label="Older than, in days: presets">
          {#each presets as d (d)}
            <Segmented.Item value={String(d)}>{d}</Segmented.Item>
          {/each}
        </Segmented.Root>
      {/if}
    </div>

    {#if cutoff === null}
      <p class="text-xs text-muted-foreground">Enter a whole number of days, 1 or more.</p>
    {:else if notes.length === 0}
      <p class="text-xs text-muted-foreground">No thread notes older than {cutoff} {cutoff === 1 ? 'day' : 'days'}.</p>
    {:else}
      <div class="flex items-center gap-2 text-xs text-muted-foreground">
        <span class="flex-1">{picked.length} of {countNotes(notes.length)} selected</span>
        <Button size="2xs" variant="link" disabled={asking.length > 0 || picked.length === notes.length} onclick={() => pickAll(true)}>Select all</Button>
        <Button size="2xs" variant="link" disabled={asking.length > 0 || picked.length === 0} onclick={() => pickAll(false)}>Select none</Button>
      </div>
      <!-- Keeps room for a note or two in a small window, where the dialog
           scrolls. -->
      <div class="flex min-h-28 flex-1 flex-col gap-1 overflow-auto">
        {#each notes as note (note.path)}
          <label class="flex items-center gap-2 px-2 py-1.5 bg-card border border-border cursor-pointer">
            <Checkbox checked={isPicked(note)} disabled={asking.length > 0} onCheckedChange={(v) => { picks[note.path] = v === true; }} />
            <span class="min-w-0 flex-1">
              <span class="block text-sm text-foreground break-words">{note.title}</span>
              <span class="block text-xs text-muted-foreground break-words">
                {note.shownPath} · {note.ts > 0 ? new Date(note.ts).toLocaleDateString() : 'unknown date'}
              </span>
            </span>
            {#if note.archived}<Badge tone="muted">archived</Badge>{/if}
          </label>
        {/each}
      </div>
    {/if}

    {#if asking.length > 0}
      <Confirm message={question(asking)} confirm="Delete" size="sm" onconfirm={() => ondelete(asking)} oncancel={closeQuestion} />
    {:else}
      <Dialog.Footer>
        <Button size="sm" variant="subtle" onclick={onclose}>Cancel</Button>
        <Button size="sm" variant="outline-destructive" bind:ref={deleteButton} disabled={picked.length === 0} onclick={() => { askedAbout = picked.map((n) => n.path); }}>
          Delete {countNotes(picked.length)}
        </Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
