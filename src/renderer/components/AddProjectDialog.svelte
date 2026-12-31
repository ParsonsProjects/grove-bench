<script lang="ts">
  /**
   * Add a project: a folder on this computer, a repository to clone, or a
   * new, empty one. The folder goes straight to Windows' own picker; the
   * other two are filled in here (addProjectStore). It can be closed while a
   * clone runs, which carries on (AddProjectToast).
   */
  import FolderIcon from '@lucide/svelte/icons/folder';
  import DownloadIcon from '@lucide/svelte/icons/folder-down';
  import FolderPlusIcon from '@lucide/svelte/icons/folder-plus';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import PixelMeter from './PixelMeter.svelte';
  import GitNotice from './GitNotice.svelte';
  import GitIdentityNotice from './GitIdentityNotice.svelte';
  import { addProjectStore as add } from '../stores/addProject.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { cloneAddress, folderNameProblem } from '../../shared/new-project.js';
  import { gitReady } from '../../shared/prerequisites.js';

  let view = $derived(add.view ?? 'choose');
  let cloning = $derived(view === 'clone' ? add.cloning : null);
  let noGit = $derived(!!store.prerequisites && !gitReady(store.prerequisites));

  let address = $derived(cloneAddress(add.address));
  let creating = $state(false);

  /** Said once there is something to say it about. */
  let addressProblem = $derived(add.address.trim() && !address ? "That isn't an address git can clone." : null);
  let nameProblem = $derived(add.name ? folderNameProblem(add.name) : null);
  let ready = $derived(!noGit && !!add.parent && !folderNameProblem(add.name) && (view === 'new' || !!address));

  let where = $derived.by(() => {
    if (!add.parent || !add.name || nameProblem) return null;
    const slash = add.parent.includes('\\') ? '\\' : '/';
    return `${add.parent.replace(/[\\/]+$/, '')}${slash}${add.name}`;
  });

  /** git has no name and email, so it would refuse the first commit. */
  let identityMissing = $state(false);
  $effect(() => {
    if (view !== 'new' || !add.parent) return;
    let stale = false;
    window.groveBench.hasGitIdentity(add.parent).then((has) => { if (!stale) identityMissing = !has; }).catch(() => {});
    return () => { stale = true; };
  });

  /** The folder's name follows the address until the user changes it. */
  function setAddress(text: string) {
    add.address = text;
    if (!add.nameEdited) add.name = cloneAddress(text)?.name ?? '';
  }

  async function browse() {
    const picked = await window.groveBench.pickProjectParent(add.parent);
    if (picked) add.parent = picked;
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!ready || creating) return;
    if (view === 'clone') { await add.clone(); return; }
    creating = true;
    await add.create();
    creating = false;
  }

  const focus = (el: HTMLElement) => { el.focus(); };

  const TITLES = { choose: 'Add a Project', clone: 'Clone a Repository', new: 'New Project' } as const;
  const ABOUT = {
    choose: 'Threads run in a project: a folder on this computer, ideally a git repository.',
    clone: 'Downloads it from GitHub or another git server into a new folder, and adds that as a project.',
    new: 'Makes an empty folder with git set up and a first commit, and adds it as a project.',
  } as const;
</script>

{#snippet way(Icon: typeof FolderIcon, title: string, about: string, onclick: () => void, disabled = false)}
  <button
    type="button"
    class="flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent"
    {onclick}
    {disabled}
  >
    <Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="min-w-0">
      <span class="block text-sm text-foreground">{title}</span>
      <span class="block text-xs text-muted-foreground">{about}</span>
    </span>
  </button>
{/snippet}

<Dialog.Root open onOpenChange={(o) => { if (!o) add.close(); }}>
  <!-- Opened from a menu that has closed since: with nothing to go back to,
       the keyboard goes to the message box. -->
  <Dialog.Content onCloseAutoFocus={() => void keepFocus()}>
    <Dialog.Header>
      <Dialog.Title>{TITLES[view]}</Dialog.Title>
      <Dialog.Description>{ABOUT[view]}</Dialog.Description>
    </Dialog.Header>

    {#if view === 'choose'}
      <div class="border border-border">
        {@render way(FolderIcon, 'A folder on this computer', 'One you already have. It works without git too.', () => void add.addFolder())}
        {@render way(DownloadIcon, 'Clone a repository', add.cloning ? `Cloning ${add.cloning.name} now` : 'From GitHub or any other git address', () => add.show('clone'), noGit)}
        {@render way(FolderPlusIcon, 'A new project', 'An empty folder with git set up', () => add.show('new'), noGit)}
      </div>
      {#if noGit}<GitNotice boxed />{/if}
    {:else if cloning}
      <div class="space-y-2">
        <p class="text-sm">{cloning.stopping ? 'Stopping' : 'Cloning'} <span class="font-medium">{cloning.name}</span></p>
        <div
          role="progressbar"
          aria-label="Cloning {cloning.name}"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={cloning.progress?.percent}
          aria-valuetext={cloning.progress?.text ?? 'Connecting'}
        >
          <PixelMeter percent={cloning.progress?.percent ?? 0} cells={40} fillClass="bg-primary" class="h-3 w-full" />
        </div>
        <p class="text-xs text-muted-foreground" data-testid="clone-progress">{cloning.progress?.text ?? 'Connecting. Git may open a window to sign in.'}</p>
        <p class="text-xs text-muted-foreground">It carries on if you close this.</p>
      </div>
      <Dialog.Footer>
        <Button variant="secondary" disabled={cloning.stopping} onclick={() => void add.stopClone()}>Stop</Button>
        <!-- Enter, pressed once more after Clone, must not stop it. -->
        <Button {@attach focus} onclick={() => add.close()}>Close</Button>
      </Dialog.Footer>
    {:else}
      <form class="grid gap-4" onsubmit={submit}>
        {#if view === 'clone'}
          <div class="space-y-1.5">
            <Label for="clone-address">Address</Label>
            <Input
              id="clone-address"
              bind:value={() => add.address, setAddress}
              placeholder="https://github.com/owner/repo or owner/repo"
              spellcheck={false}
              autocomplete="off"
              aria-invalid={!!addressProblem}
              aria-describedby={addressProblem ? 'clone-address-problem' : undefined}
              {@attach focus}
            />
            {#if addressProblem}<p id="clone-address-problem" class="text-xs text-destructive">{addressProblem}</p>{/if}
          </div>
        {/if}
        <div class="space-y-1.5">
          <Label for="project-name">Folder name</Label>
          <Input
            id="project-name"
            bind:value={() => add.name, (v: string) => { add.name = v; add.nameEdited = v !== ''; }}
            placeholder="my-project"
            spellcheck={false}
            autocomplete="off"
            aria-invalid={!!nameProblem}
            aria-describedby={nameProblem ? 'project-name-problem' : undefined}
            {@attach (el: HTMLElement) => { if (view === 'new') el.focus(); }}
          />
          {#if nameProblem}<p id="project-name-problem" class="text-xs text-destructive">{nameProblem}</p>{/if}
        </div>
        <div class="space-y-1.5">
          <Label for="project-parent">Goes in</Label>
          <div class="flex gap-2">
            <Input id="project-parent" bind:value={add.parent} spellcheck={false} autocomplete="off" />
            <Button variant="secondary" onclick={browse}>Browse…</Button>
          </div>
          {#if where}<p class="text-xs text-muted-foreground" data-testid="project-where">Makes <span class="text-foreground">{where}</span></p>{/if}
        </div>

        {#if noGit}<GitNotice boxed />{/if}
        {#if view === 'new' && identityMissing && !noGit}<GitIdentityNotice beforeStart />{/if}
        {#if add.failed?.way === view}
          <Notice tone="danger"><p class="whitespace-pre-line">{add.failed.why}</p></Notice>
        {/if}

        <Dialog.Footer>
          <Button variant="secondary" onclick={() => add.show('choose')}>Back</Button>
          <Button type="submit" disabled={!ready} busy={creating}>{view === 'clone' ? 'Clone' : 'Create'}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
