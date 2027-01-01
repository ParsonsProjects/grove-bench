<script lang="ts">
  /**
   * Where a draft conversation will run: a new branch (optionally named, from
   * a base), an existing branch or open PR, or the project folder itself.
   * The middle of the Where it runs popup (DraftWhere), which also says what
   * the choice means. Choices apply as they're made.
   */
  import { onMount, tick } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore, type DraftStart } from '../stores/draft.svelte.js';
  import type { OpenPrSummary } from '../../shared/types.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItem, menuItemActive, menuPanel } from '$lib/components/ui/menu/index.js';
  import { tabTrigger } from '$lib/components/ui/tabs/index.js';
  import { cn } from '$lib/utils.js';
  import { comboboxAria, optionId } from '../lib/combobox.js';

  let { onclose }: { onclose: () => void } = $props();

  const draft = $derived(draftStore.draft);
  const repoPath = $derived(draft?.repoPath ?? '');
  const start = $derived(draft?.start);

  type Tab = DraftStart['kind'];
  let tab = $state<Tab>(draftStore.draft?.start.kind ?? 'new');
  /** A project that isn't a git repository can only run in its folder. */
  const folderProject = $derived(store.isFolderProject(repoPath));
  const TABS: [Tab, string][] = [['new', 'New branch'], ['existing', 'Branch or PR'], ['folder', 'Project folder']];
  const tabs = $derived(folderProject ? TABS.filter(([value]) => value === 'folder') : TABS);

  let branches = $state<string[]>([]);
  let loadingBranches = $state(true);
  let prs = $state<OpenPrSummary[]>([]);
  let loadingPrs = $state(true);
  let prsError = $state('');
  let search = $state('');
  /** Branch → the folder it is checked out in, the project folder included. */
  let checkedOut = $state<Record<string, string>>({});
  let searchEl = $state<HTMLInputElement | null>(null);

  onMount(() => {
    const repo = repoPath;
    if (!repo || store.isFolderProject(repo)) return;
    // Local refs first so the list shows at once, then again after a fetch.
    window.groveBench.listBranches(repo, { fetch: false })
      .then((list) => { if (repo === repoPath) branches = list; })
      .catch(() => {})
      .finally(() => {
        loadingBranches = false;
        window.groveBench.listBranches(repo).then((list) => { if (repo === repoPath) branches = list; }).catch(() => {});
      });
    window.groveBench.listOpenPrs(repo)
      .then((list) => { if (repo === repoPath) prs = list; })
      .catch(() => { prsError = 'Pull requests could not be listed. Check that the GitHub CLI is installed and signed in.'; })
      .finally(() => { loadingPrs = false; });
    window.groveBench.listCheckedOutBranches(repo)
      .then((map) => { if (repo === repoPath) checkedOut = map; })
      .catch(() => {});
  });

  // ─── Branches checked out already ───
  // Git checks a branch out in one place at a time, so a thread can't open
  // one checked out in the project folder, another thread's copy or a
  // worktree made outside Grove Bench. They're listed apart, greyed out,
  // saying where they are, so a missing branch isn't a mystery. (Main
  // refuses them too, for one checked out after this list was made.)

  const pathKey = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

  /** The thread whose own copy has `branch`. One in the project folder has
   *  none: what is checked out there now is in `checkedOut`. */
  const threadHolding = (branch: string) => store.sessions.find((s) => s.repoPath === repoPath && !s.direct && s.branch === branch);

  /** Where `branch` is checked out already, in words, or null when a
   *  thread can open it. */
  function heldBy(branch: string): string | null {
    const thread = threadHolding(branch);
    if (thread) return thread.displayName ? `used by ${thread.displayName}` : 'used by another thread';
    const at = checkedOut[branch];
    if (!at) return null;
    return pathKey(at) === pathKey(repoPath) ? 'checked out in the project folder' : `checked out at ${at}`;
  }

  /** Rows a thread can't open, with why: PRs first, then branches. */
  type HeldRow = { branch: string; pr?: OpenPrSummary; held: string };
  const heldRows = $derived.by((): HeldRow[] => {
    const rows: HeldRow[] = [];
    for (const pr of prs) {
      const held = !pr.isCrossRepository ? heldBy(pr.headRefName) : null;
      if (held) rows.push({ branch: pr.headRefName, pr, held });
    }
    const prHeads = new Set(prs.map((p) => p.headRefName));
    for (const b of branches) {
      const held = prHeads.has(b) ? null : heldBy(b);
      if (held) rows.push({ branch: b, held });
    }
    return rows.filter((r) => !query || looseMatch(`${r.pr ? `#${r.pr.number} ${r.pr.title} ` : ''}${r.branch}`, query));
  });

  $effect(() => {
    if (tab === 'existing') searchEl?.focus();
  });

  /** Branches checked out already: by another conversation in this
   *  project, or anywhere git knows of. Git allows a branch in only one
   *  worktree at a time. Listed apart (heldRows), not as choices. */
  const usedBranches = $derived(new Set([
    ...store.sessions.filter((s) => s.repoPath === repoPath && !s.direct).map((s) => s.branch),
    ...Object.keys(checkedOut),
  ]));

  function looseMatch(text: string, query: string): boolean {
    const lower = text.toLowerCase();
    return query.split(/\s+/).every((token) => lower.includes(token));
  }

  // Fork PRs have no branch in this repo to check out, so they aren't listed.
  const reviewablePrs = $derived(prs.filter((p) => !p.isCrossRepository && !usedBranches.has(p.headRefName)));
  const forkPrCount = $derived(prs.filter((p) => p.isCrossRepository).length);
  const plainBranches = $derived.by(() => {
    const prHeads = new Set(reviewablePrs.map((p) => p.headRefName));
    return branches.filter((b) => !usedBranches.has(b) && !prHeads.has(b));
  });
  const query = $derived(search.toLowerCase().trim());
  const filteredPrs = $derived(query
    ? reviewablePrs.filter((p) => looseMatch(`#${p.number} ${p.title} ${p.headRefName} ${p.author}`, query))
    : reviewablePrs);
  const filteredBranches = $derived(query ? plainBranches.filter((b) => looseMatch(b, query)) : plainBranches);

  // New branch fields edit the draft directly while that tab is chosen.
  const newStart = $derived(start?.kind === 'new' ? start : null);
  let baseListOpen = $state(false);
  const baseMatches = $derived.by(() => {
    const q = (newStart?.baseBranch ?? '').toLowerCase().trim();
    const list = q ? branches.filter((b) => looseMatch(b, q)) : branches;
    return list.slice(0, 50);
  });

  const uid = $props.id();
  const baseListId = `${uid}-base`;
  const baseShown = $derived(baseListOpen && baseMatches.length > 0);
  /** The suggestion the arrow keys are on. None at first, so Enter leaves
   *  what was typed (a commit hash, say). */
  let baseActive = $state(-1);
  let baseListEl = $state<HTMLElement | null>(null);

  function closeBaseList() {
    baseListOpen = false;
    baseActive = -1;
  }

  function pickBase(name: string) {
    setNew({ baseBranch: name });
    closeBaseList();
  }

  async function onBaseKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && baseMatches.length > 0) {
      e.preventDefault();
      const n = baseMatches.length;
      if (!baseShown) baseListOpen = true;
      baseActive = e.key === 'ArrowDown' ? (baseActive + 1) % n : (baseActive <= 0 ? n : baseActive) - 1;
      await tick();
      // Not implemented in jsdom.
      baseListEl?.children[baseActive]?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter' && baseShown && baseMatches[baseActive]) {
      e.preventDefault();
      pickBase(baseMatches[baseActive]);
    } else if (e.key === 'Escape' && baseShown) {
      // The list only: the popup around it leaves this key alone.
      e.preventDefault();
      e.stopPropagation();
      closeBaseList();
    }
  }

  function chooseTab(next: Tab) {
    tab = next;
    if (next === 'new' && start?.kind !== 'new') {
      draftStore.resetToNewBranch();
    } else if (next === 'folder') {
      draftStore.setStart({ kind: 'folder' });
    }
  }

  function setNew(patch: Partial<{ branchName: string; baseBranch: string }>) {
    if (!newStart) return;
    draftStore.setStart({ ...newStart, ...patch });
  }

  function pickPr(pr: OpenPrSummary) {
    draftStore.setStart({ kind: 'existing', branch: pr.headRefName, pr: { number: pr.number, title: pr.title } });
    onclose();
  }

  function pickBranch(name: string) {
    draftStore.setStart({ kind: 'existing', branch: name });
    onclose();
  }

  const isPr = (pr: OpenPrSummary) => start?.kind === 'existing' && start.pr?.number === pr.number;
  const isBranch = (name: string) => start?.kind === 'existing' && !start.pr && start.branch === name;
</script>

<div class="border-y border-border">
  <div class="flex border-b border-border" role="group" aria-label="Where it runs">
    {#each tabs as [value, label] (value)}
      <button
        type="button"
        onclick={() => chooseTab(value)}
        aria-pressed={tab === value}
        class={cn(tabTrigger({ active: tab === value }), 'flex-1 justify-center')}
      >
        {label}
      </button>
    {/each}
  </div>

  <div class="p-3">
    {#if tab === 'new'}
      <label class="block mb-1 text-muted-foreground" for="draft-branch-name">Branch name</label>
      <input
        id="draft-branch-name"
        type="text"
        value={newStart?.branchName ?? ''}
        oninput={(e) => setNew({ branchName: e.currentTarget.value })}
        placeholder="Named from your message, ticket ID included"
        class="w-full bg-background border border-input px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <label class="block mt-3 mb-1 text-muted-foreground" for="draft-base">Base branch</label>
      <div class="relative">
        <input
          id="draft-base"
          type="text"
          value={newStart?.baseBranch ?? ''}
          oninput={(e) => { setNew({ baseBranch: e.currentTarget.value }); baseListOpen = true; baseActive = -1; }}
          onfocus={() => baseListOpen = true}
          onblur={closeBaseList}
          onkeydown={onBaseKeydown}
          {...comboboxAria(baseShown, baseListId, baseActive >= 0 ? optionId(baseListId, baseActive) : undefined)}
          placeholder="branch, tag, or commit hash"
          class="w-full bg-background border border-input px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />
        {#if baseShown}
          <!-- mousedown is cancelled so a click leaves the keyboard in the box,
               which closes this when it loses it. -->
          <div bind:this={baseListEl} id={baseListId} role="listbox" tabindex="-1" aria-label="Branches" onmousedown={(e) => e.preventDefault()} class="{menuPanel()} absolute z-10 bottom-full left-0 right-0 mb-1 max-h-32 overflow-y-auto">
            {#each baseMatches as b, i (b)}
              <button
                type="button"
                role="option"
                id={optionId(baseListId, i)}
                tabindex="-1"
                aria-selected={i === baseActive}
                class={cn(menuItem({ selected: b === newStart?.baseBranch }), i === baseActive && menuItemActive)}
                onclick={() => pickBase(b)}
              >
                <span class="truncate">{b}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {:else if tab === 'existing'}
      <input
        bind:this={searchEl}
        bind:value={search}
        type="text"
        placeholder="Search by number, title, branch or author"
        aria-label="Search pull requests and branches"
        class="w-full bg-background border border-input px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <div class="mt-2 max-h-64 overflow-y-auto -mx-1">
        {#if (loadingPrs || loadingBranches) && filteredPrs.length === 0 && filteredBranches.length === 0}
          <div class="px-2 py-4 text-muted-foreground text-center">Loading…</div>
        {:else if filteredPrs.length === 0 && filteredBranches.length === 0 && heldRows.length === 0}
          <div class="px-2 py-4 text-muted-foreground text-center">{query ? 'Nothing matches' : 'No branches available'}</div>
        {:else}
          {#if filteredPrs.length > 0}
            <SectionLabel class="px-2 pt-1 pb-0.5">Open pull requests</SectionLabel>
            {#each filteredPrs as pr (pr.number)}
              <button
                type="button"
                onclick={() => pickPr(pr)}
                aria-pressed={isPr(pr)}
                class={cn(menuItem({ selected: isPr(pr) }), 'flex-col items-stretch gap-0 py-1.5')}
              >
                <span dir="auto" class="truncate text-foreground"><span class="text-muted-foreground">#{pr.number}</span> {pr.title}</span>
                <span class="truncate text-caption text-muted-foreground">{pr.headRefName}{pr.author ? ` · ${pr.author}` : ''}{pr.isDraft ? ' · draft' : ''}</span>
              </button>
            {/each}
          {/if}
          {#if filteredBranches.length > 0}
            <SectionLabel class="px-2 pt-2 pb-0.5">Branches</SectionLabel>
            {#each filteredBranches as name (name)}
              <button
                type="button"
                onclick={() => pickBranch(name)}
                aria-pressed={isBranch(name)}
                class={menuItem({ selected: isBranch(name) })}
              >
                <span class="truncate">{name}</span>
              </button>
            {/each}
          {/if}
          {#if heldRows.length > 0}
            <SectionLabel class="px-2 pt-2 pb-0.5">Checked out already</SectionLabel>
            {#each heldRows as row (`${row.pr?.number ?? ''} ${row.branch}`)}
              <button
                type="button"
                disabled
                class={cn(menuItem(), 'flex-col items-stretch gap-0 py-1.5 cursor-not-allowed')}
                title="Git checks a branch out in one place only, so a new thread can't open {row.branch}"
              >
                <span dir="auto" class="truncate">{row.pr ? `#${row.pr.number} ${row.pr.title}` : row.branch}</span>
                <span class="truncate text-caption text-muted-foreground">{row.pr ? `${row.branch} · ` : ''}{row.held}</span>
              </button>
            {/each}
          {/if}
        {/if}
      </div>
      {#if prsError}
        <p class="text-muted-foreground mt-2">{prsError}</p>
      {/if}
      {#if forkPrCount > 0}
        <p class="text-muted-foreground mt-2">
          {forkPrCount === 1 ? '1 pull request from a fork is' : `${forkPrCount} pull requests from forks are`} not listed yet.
        </p>
      {/if}
    {:else if folderProject}
      <p class="text-muted-foreground">
        For a separate copy per thread and undo, run <code class="text-foreground">git init</code> in the folder, then commit its files.
      </p>
    {:else}
      <p class="text-muted-foreground">
        No separate copy is made: the agent's changes land in your checkout, and your editor sees them straight away.
      </p>
    {/if}
  </div>
</div>
