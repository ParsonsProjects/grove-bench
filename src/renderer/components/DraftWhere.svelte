<script lang="ts">
  /**
   * Where a new thread runs, in its message box's foot where a running
   * thread shows its branch: the project and the branch, in one lozenge.
   * Its popup changes them, and the other projects the thread works in.
   * Everything here can still change because nothing exists yet; sending
   * the first message fixes it.
   */
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { lozenge } from '../lib/lozenge.js';
  import { keepFocus } from '../lib/return-focus.js';
  import DraftStartPicker from './DraftStartPicker.svelte';
  import PopupRow from './PopupRow.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import { menuItem } from '$lib/components/ui/menu/index.js';
  import CheckIcon from '@lucide/svelte/icons/check';
  import FolderIcon from '@lucide/svelte/icons/folder';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';

  let open = $state(false);
  /** The line that is unfolded, of Project and Also works in. */
  let openRow = $state<'project' | 'linked' | null>(null);
  $effect(() => { if (!open) openRow = null; });
  const toggle = (row: 'project' | 'linked') => { openRow = openRow === row ? null : row; };

  let projectEl = $state<HTMLElement | null>(null);
  function pickProject(repo: string) {
    draftStore.setRepo(repo);
    openRow = null;
    // The list folds with what was pressed: back to its line.
    void keepFocus(() => projectEl?.querySelector('button'));
  }

  const draft = $derived(draftStore.draft);
  const start = $derived(draft?.start);
  const project = $derived(draft ? store.repoDisplayName(draft.repoPath, store.repos) : '');

  const whereLabel = $derived.by(() => {
    if (!start) return '';
    if (start.kind === 'folder') return 'project folder';
    if (start.kind === 'existing') return start.pr ? `#${start.pr.number} ${start.branch}` : start.branch || 'pick a branch';
    return start.branchName.trim() || 'new branch';
  });

  /** One line on what sending will do, so nothing about it is a surprise. */
  const plan = $derived.by(() => {
    if (!draft || !start) return '';
    if (start.kind === 'folder') {
      return store.isFolderProject(draft.repoPath)
        ? 'Works in the project folder itself, without git, so its edits land in place and can\'t be rewound.'
        : 'Works in the project folder itself, on the branch it has checked out.';
    }
    if (start.kind === 'existing') {
      return start.pr ? `Opens pull request #${start.pr.number} (${start.pr.title}) in a separate copy.` : `Opens ${start.branch || 'the branch you pick'} in a separate copy.`;
    }
    const from = start.baseBranch.trim() || 'the default branch';
    if (draftStore.onGroupBranch) {
      return `Works on ${start.branchName.trim()}, the group's branch, in a separate copy: the project's own branch if it has one, else a new one from ${from}.`;
    }
    return start.branchName.trim()
      ? `Works on a new branch from ${from}, in a separate copy.`
      : `Works on a new branch from ${from}, in a separate copy, named from your message.`;
  });

  // ── Other projects the thread also works in (docs/linked-projects-plan.md) ──
  const linkable = $derived(draftStore.linkableRepos);
  const linked = $derived((draft?.linkedRepos ?? []).filter((r) => linkable.includes(r)));
  /** Links need a worktree of the thread's own, for its branch name. */
  const inFolder = $derived(start?.kind === 'folder');
  const linkedLabel = $derived(inFolder || linked.length === 0 ? 'none' : linked.map((r) => store.repoDisplayName(r, store.repos)).join(', '));
  /** Claude Code's adapter is the one known to take folders outside the
   *  project (it loads their CLAUDE.md too); another agent may not say it
   *  can until it starts. */
  const agentId = $derived(draft?.agentId || agentsStore.defaultId);
  const mayNotTakeFolders = $derived(!!agentsStore.get(agentId) && agentsStore.get(agentId)?.capabilities.additionalDirectoryInstructions !== true);

  const title = $derived(`Where this thread runs: ${project}, ${whereLabel}${linkedLabel === 'none' ? '' : `, also in ${linkedLabel}`}. ${plan} Click to change`);
</script>

{#if draft && start}
  <StatusBarPopover bind:open label="Where this thread runs" surface="list" panelClass="w-88 max-h-[70vh] overflow-y-auto" class="flex min-w-0">
    {#snippet trigger()}
      <button
        type="button"
        class={lozenge({ open, class: 'max-w-full' })}
        onclick={() => (open = !open)}
        {title}
        aria-label="Where this thread runs: {project}, {whereLabel}"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {#if inFolder}<FolderIcon class="size-3" />{:else}<GitBranchIcon class="size-3" />{/if}
        <span dir="auto" class="hidden @[16rem]:inline truncate max-w-20 @sm:max-w-32 @2xl:max-w-48">{project}</span>
        <span class="hidden @[16rem]:inline text-muted-foreground/40">/</span>
        <span class="truncate max-w-20 @sm:max-w-32 @2xl:max-w-56 text-foreground">{whereLabel}</span>
        {#if linked.length > 0 && !inFolder}<span>+{linked.length}</span>{/if}
      </button>
    {/snippet}

    <div class="contents" bind:this={projectEl}>
    <PopupRow label="Project" value={project} title={draft.repoPath} open={openRow === 'project'} ontoggle={store.repos.some((r) => r !== draft.repoPath) ? () => toggle('project') : undefined}>
      {#each store.repos as repo (repo)}
        <button
          type="button"
          onclick={() => pickProject(repo)}
          class={menuItem({ selected: repo === draft.repoPath, class: 'pl-3' })}
          aria-pressed={repo === draft.repoPath}
          title={repo}
        >
          <span dir="auto" class="truncate">{store.repoDisplayName(repo, store.repos)}</span>
        </button>
      {/each}
    </PopupRow>
    </div>

    {#key draft.repoPath}
      <DraftStartPicker onclose={() => { open = false; }} />
    {/key}

    {#if linkable.length > 0}
      <PopupRow
        label="Also works in"
        value={linkedLabel}
        open={openRow === 'linked'}
        ontoggle={inFolder ? undefined : () => toggle('linked')}
        title={inFolder
          ? 'Working in another project needs this thread on a branch of its own: pick a new or existing branch first'
          : 'Other projects the agent also works in, each through a worktree of its own on this thread\'s branch name'}
        testid="draft-linked"
      >
        {#each linkable as repo (repo)}
          <button
            type="button"
            role="checkbox"
            aria-checked={linked.includes(repo)}
            onclick={() => draftStore.toggleLinkedRepo(repo)}
            class={menuItem({ selected: linked.includes(repo), class: 'pl-3' })}
            title={repo}
          >
            <!-- Ticks: more than one can be picked. -->
            <CheckIcon class="size-3 shrink-0 {linked.includes(repo) ? '' : 'invisible'}" aria-hidden="true" />
            <span dir="auto" class="truncate">{store.repoDisplayName(repo, store.repos)}</span>
          </button>
        {/each}
        {#if linked.length > 0 && mayNotTakeFolders}
          <p class="px-3 pt-1 text-muted-foreground">{agentsStore.get(agentId)?.displayName ?? 'This agent'} is told where they are, but may not be able to edit there.</p>
        {/if}
      </PopupRow>
    {/if}
    <p class="border-t border-border px-3 pt-2 pb-1 text-muted-foreground">{plan}</p>
  </StatusBarPopover>
{/if}
