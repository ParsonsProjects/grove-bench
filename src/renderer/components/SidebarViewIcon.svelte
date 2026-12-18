<script lang="ts">
  /** A view's icon, by the name it is saved under (VIEW_ICONS). */
  import type { ViewIcon } from '../../shared/sidebar-views.js';
  import InboxIcon from '@lucide/svelte/icons/inbox';
  import FolderIcon from '@lucide/svelte/icons/folder';
  import LayersIcon from '@lucide/svelte/icons/layers';
  import BellIcon from '@lucide/svelte/icons/bell';
  import GitPullRequestIcon from '@lucide/svelte/icons/git-pull-request';
  import StarIcon from '@lucide/svelte/icons/star';
  import ListIcon from '@lucide/svelte/icons/list';
  import ClockIcon from '@lucide/svelte/icons/clock';
  import FlagIcon from '@lucide/svelte/icons/flag';
  import BotIcon from '@lucide/svelte/icons/bot';

  let { icon, class: className = 'size-3.5' }: { icon: ViewIcon; class?: string } = $props();

  const ICONS = {
    inbox: InboxIcon,
    folder: FolderIcon,
    layers: LayersIcon,
    bell: BellIcon,
    'git-pull-request': GitPullRequestIcon,
    star: StarIcon,
    list: ListIcon,
    clock: ClockIcon,
    flag: FlagIcon,
    bot: BotIcon,
  } satisfies Record<ViewIcon, unknown>;

  let Icon = $derived(ICONS[icon] ?? StarIcon);
</script>

<Icon class={className} aria-hidden="true" />
