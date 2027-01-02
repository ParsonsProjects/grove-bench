<script lang="ts">
  import { linkQuestion, type AskedLink } from '$lib/link-address.js';
  import { keepFocus, moveFocus } from '$lib/return-focus.js';
  import { openLink } from '$lib/preview-links.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';

  /** A link whose words say another address, waiting for you to see where it
   *  goes. As the terminal asks. `within`: where to find it again, when it may
   *  have been drawn again since. */
  let { link, within, onanswer }: { link: AskedLink; within?: HTMLElement | null; onanswer: () => void } = $props();

  function answer(open: boolean) {
    const { address, anchor } = link;
    // A dialog has sent the keyboard to its first control by then.
    const giveBack = anchor.closest('[role="dialog"]') ? moveFocus : keepFocus;
    if (open) openLink(address, link);
    const href = anchor.getAttribute('href');
    const root = within;
    onanswer();
    void giveBack(() => anchor, () => [...root?.querySelectorAll('a') ?? []].findLast((a) => a.getAttribute('href') === href));
  }
</script>

<!-- In view wherever the link is in a long message. -->
<Confirm
  class="sticky bottom-0 z-10 border border-border bg-background px-3 py-2 wrap-anywhere"
  message={linkQuestion(link.address)}
  confirm="Open"
  variant="subtle-primary"
  onkeydown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answer(false); } }}
  oncancel={() => answer(false)}
  onconfirm={() => answer(true)}
/>
