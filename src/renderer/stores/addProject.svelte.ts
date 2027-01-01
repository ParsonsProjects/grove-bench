import { store } from './sessions.svelte.js';
import { movedProjectStore } from './movedProject.svelte.js';
import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
import { restoreAddedProject } from '../lib/restore-worktrees.js';
import { errorMessage } from '../../shared/error-message.js';
import type { CloneProgress } from '../../shared/new-project.js';
import type { ClonedProject, CloneProjectOpts, LeftBehind } from '../../shared/types.js';

/** The ways to add a project that are filled in: a clone or a new one. */
type Way = 'clone' | 'new';

/**
 * Adding a project: a folder on this computer, a clone, or a new one. The
 * dialog (AddProjectDialog) shows while `view` is set. A clone goes on with
 * the dialog closed, or while a new project is filled in, so it keeps what
 * it was given apart from the form. AddProjectToast says how it is getting on.
 */
class AddProjectStore {
  view = $state<'choose' | Way | null>(null);

  // ─── The form ───
  address = $state('');
  name = $state('');
  /** The user gave the name, so it no longer follows the address. */
  nameEdited = $state(false);
  /** The folder it goes in. The one picked last stays. */
  parent = $state('');

  cloning = $state<CloneProjectOpts & { progress: CloneProgress | null; stopping: boolean } | null>(null);
  /** The clone or new project that failed last, and why. */
  failed = $state<CloneProjectOpts & { nameEdited: boolean; way: Way; why: string } | null>(null);
  /** The project just cloned or made, to start a thread in. */
  added = $state<ClonedProject & { moved?: LeftBehind } | null>(null);

  /** Open the dialog, or go to another part of it, with an empty form. */
  show(view: 'choose' | Way = 'choose') {
    this.address = '';
    this.name = '';
    this.nameEdited = false;
    // Seen, or about to be tried anew. Any other failure keeps its toast.
    if (this.failed && (this.failed.way === view || this.failed.way === this.view)) this.failed = null;
    this.view = view;
    if (!this.parent) window.groveBench.newProjectParent().then((parent) => { this.parent ||= parent; }).catch(() => {});
  }

  close() {
    if (this.failed?.way === this.view) this.failed = null;
    this.view = null;
  }

  /** Back to the form of what failed, as it was. */
  tryAgain() {
    if (!this.failed) return;
    const { way, address, parent, name, nameEdited } = this.failed;
    Object.assign(this, { address, parent, name, nameEdited, view: way });
  }

  /** Pick a folder on this computer. Cancelling does nothing; one that can't
   *  be a project shows why. A folder that isn't a git repository is added
   *  as a plain folder. */
  async addFolder(): Promise<void> {
    this.close();
    try {
      const picked = await window.groveBench.addRepo();
      if (picked) await this.add(picked);
    } catch (e) {
      store.setError(stripIpcErrorPrefix(errorMessage(e)));
    }
  }

  async clone(): Promise<void> {
    if (this.cloning) return;
    const { address, parent, name } = this;
    const off = window.groveBench.onCloneProgress((progress) => { if (this.cloning) this.cloning.progress = progress; });
    this.cloning = { address, parent, name, progress: null, stopping: false };
    await this.make('clone', { address, parent, name }, () => window.groveBench.cloneProject({ address, parent, name }));
    this.cloning = null;
    off();
  }

  async stopClone(): Promise<void> {
    if (!this.cloning) return;
    this.cloning.stopping = true;
    await window.groveBench.stopClone();
  }

  async create(): Promise<void> {
    const { parent, name } = this;
    await this.make('new', { address: '', parent, name }, () => window.groveBench.createProject({ parent, name }));
  }

  private async make(way: Way, opts: CloneProjectOpts, run: () => Promise<ClonedProject | null>): Promise<void> {
    if (this.failed?.way === way) this.failed = null;
    const { nameEdited } = this;
    try {
      const made = await run();
      if (!made) return;
      const waited = this.view === way;
      if (waited) this.close();
      this.added = made;
      if (waited) await this.add(made);
      else await this.addQuietly(made);
    } catch (e) {
      this.failed = { ...opts, nameEdited, way, why: stripIpcErrorPrefix(errorMessage(e)) };
      // The form may have been emptied since.
      if (this.view === way) this.tryAgain();
    }
  }

  /** One that was elsewhere before may have memory and follow-ups to bring
   *  over, which it then asks. It is added either way. */
  private async add({ path, kind }: ClonedProject): Promise<void> {
    store.clearError();
    this.list(path, kind);
    await movedProjectStore.check(path).catch(() => {});
  }

  /** The same for a clone that ran with the dialog closed: its toast has the
   *  offer, as a dialog would take the keyboard from what the user does now. */
  private async addQuietly({ path, kind }: ClonedProject): Promise<void> {
    this.list(path, kind);
    const moved = await window.groveBench.leftBehind(path).catch(() => null);
    if (moved && this.added?.path === path) this.added = { ...this.added, moved };
  }

  /** It may be back where a project's folder was missing, or removed while it
   *  was: main has kept threads of it then, which weren't listed. */
  private list(path: string, kind: ClonedProject['kind']) {
    const unlisted = !store.repos.includes(path) || store.isMissingProject(path);
    store.addRepo(path, { folder: kind === 'folder' });
    store.setMissingProject(path, false);
    if (!unlisted) return;
    restoreAddedProject(path).catch((e: unknown) => {
      console.error(`Failed to list the threads of ${path}:`, e);
      store.setError(`The threads in ${store.repoDisplayName(path)} couldn't be loaded. They are kept. Restart Grove Bench to try again.`);
    });
  }
}

export const addProjectStore = new AddProjectStore();
