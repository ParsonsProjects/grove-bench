<script lang="ts">
  import type { DiffScope, GitStatusResult } from '../../shared/types.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { filesIn } from '../lib/changes-tabs.js';

  /** Changes' two tabs, with how many files each lists, across the top of
   *  the file sidebar. `where`: which project, for a linked one. */
  let { scope, status, where = '', onpick }: {
    scope: DiffScope;
    status: GitStatusResult;
    where?: string;
    onpick: (scope: DiffScope) => void;
  } = $props();

  let count = $derived((of: DiffScope) => {
    const files = filesIn(status, of);
    return files === undefined ? '' : ` · ${files}`;
  });
</script>

<!-- Not disabled while it switches, which would drop the keyboard. Spans the
     sidebar, each tab taking half. -->
<Segmented.Root bind:value={() => scope, (v) => { if (v !== scope) onpick(v as DiffScope); }} aria-label="Which changes" class="flex-1 min-w-0">
  <Segmented.Item
    value="branch"
    class="flex-1 justify-center"
    title="What this branch{where}'s commits changed since it left the base branch, like a pull request"
  >Committed{count('branch')}</Segmented.Item>
  <Segmented.Item
    value="working"
    class="flex-1 justify-center"
    title="Changes{where} not committed yet (staged, unstaged, untracked)"
  >Uncommitted{count('working')}</Segmented.Item>
</Segmented.Root>
