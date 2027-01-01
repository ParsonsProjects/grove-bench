<script lang="ts">
  import { tick } from 'svelte';
  import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
  import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
  import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
  import XIcon from '@lucide/svelte/icons/x';
  import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
  import CodeXmlIcon from '@lucide/svelte/icons/code-xml';
  import UserIcon from '@lucide/svelte/icons/user';
  import BotIcon from '@lucide/svelte/icons/bot';
  import GlobeIcon from '@lucide/svelte/icons/globe';
  import LogOutIcon from '@lucide/svelte/icons/log-out';
  import SquareXIcon from '@lucide/svelte/icons/square-x';
  import KeyboardIcon from '@lucide/svelte/icons/keyboard';
  import { previewStore, type PreviewMode } from '../stores/preview.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import FindBar from './FindBar.svelte';
  import GroveEmptyState from './GroveEmptyState.svelte';
  import { conversationAgent } from '$lib/session-sprite-state.js';
  import { aboveNotices, isCovered, popupCovers, sameBounds, toBounds, tooltipCovers } from '$lib/preview-viewport.js';
  import { loadErrorHint } from '$lib/preview-text.js';
  import { ipcErrorText } from '$lib/mcp-errors.js';
  import { findIsFor, matchesKey, modalOpen } from '$lib/keyboard-shortcuts.js';
  import { keepFocus, notPressedSince } from '$lib/return-focus.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { keepPanelFocus } from '$lib/panel-focus.svelte.js';
  import { formatAge } from '../../shared/format-age.js';
  import { emulationBadges } from '../../shared/preview-emulation.js';
  import type { PreviewBounds, PreviewCommand } from '../../shared/types.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { normalizeTypedUrl } from '../../shared/preview-url.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';

  /** `active`: this conversation is open and its Preview tab is showing. */
  let { sessionId, active }: { sessionId: string; active: boolean } = $props();

  let mode = $derived(previewStore.getMode(sessionId));
  let user = $derived(previewStore.getUser(sessionId));
  let agent = $derived(previewStore.getAgent(sessionId));
  let page = $derived(mode === 'user' ? user : agent);
  let detected = $derived(previewStore.getDetected(sessionId));
  let agentUnseen = $derived(previewStore.hasUnseenAgentActivity(sessionId));
  let agentToolsOn = $derived(settingsStore.current.previewAgentTools ?? true);
  let asleep = $derived(store.sessions.find((s) => s.id === sessionId)?.status === 'sleeping');
  /** The conversation's agent on its bench above the empty pages' text. */
  let groveAgent = $derived(settingsStore.current.groveCharacters ? conversationAgent(sessionId) : null);

  let address = $state('');
  /** You are typing in the address bar, so it doesn't follow the page. */
  let addressEditing = $state(false);
  /** The address just opened, until the page is on one: the box shows it. */
  let goingTo = $state<string | null>(null);
  let addressEl: HTMLInputElement | undefined = $state();
  let panelEl: HTMLDivElement | undefined = $state();
  let enterEl = $state<HTMLElement | null>(null);
  let retryEl = $state<HTMLElement | null>(null);
  let usernameEl = $state<HTMLInputElement | null>(null);
  /** An address was opened with Enter, tried again or signed in to: the
   *  keyboard goes on into the page once it is on screen, unless you do
   *  something else first, or come back out of the page. */
  let enterWhenShown = false;
  let navError = $state('');
  /** Shown for a few seconds after Clear sign-ins. */
  let signedOut = $state(false);
  let clearing = $state(false);
  let hostEl: HTMLDivElement | undefined = $state();
  /** Picture of your page shown in its place while an overlay covers it. */
  let snapshot = $state<string | null>(null);
  /** As tall as the page was: shorter than its place while it makes room for a notice. */
  let snapshotHeight = $state(0);
  /** Whether nothing was pressed in Grove since your page was last hidden. */
  let untouched: (() => boolean) | null = null;
  /** What in Grove got the keyboard when it last left your page. */
  let leftAt: Element | null = null;
  let agentFrame = $state<string | null>(null);
  /** Re-render "3s ago" labels. */
  let now = $state(Date.now());

  let canOpenExternally = $derived(!!page?.url && /^https?:/i.test(page.url));

  // Keep the address bar on the page's URL unless the user is editing it.
  let pageUrl = $derived(page?.url ?? '');
  $effect(() => {
    const url = goingTo ?? pageUrl;
    if (!addressEditing) address = url === 'about:blank' ? '' : url;
  });
  $effect(() => {
    void mode;
    void pageUrl;
    goingTo = null;
  });

  $effect(() => {
    // Switching pages clears a stale error from the other one.
    void mode;
    navError = '';
  });

  $effect(() => previewStore.onFocusAddress(sessionId, () => {
    enterWhenShown = false;
    addressEl?.focus();
    addressEl?.select();
  }));

  // As the keyboard leaves your page it lands here: on the way back in.
  $effect(() => previewStore.onLeavePage(sessionId, () => {
    enterWhenShown = false;
    // A dialog that opened by itself keeps it.
    if (!panelEl?.contains(document.activeElement) && !modalOpen()) (enterEl ?? usernameEl ?? retryEl ?? addressEl)?.focus();
    leftAt = document.activeElement;
  }));

  keepPanelFocus(
    () => panelEl,
    () => [mode, page?.url, page?.error, page?.crashed, page?.canGoBack, page?.canGoForward],
    () => enterEl,
    () => addressEl,
  );

  // ─── Your page: keep the native view over the content area ───

  let login = $derived(user?.login ?? null);
  let userShowable = $derived(!!user?.url && !user.error && !user.crashed && !login);
  let showUserView = $derived(active && mode === 'user' && userShowable);

  $effect(() => {
    if (!showUserView || !hostEl) return;
    const host = hostEl;
    let disposed = false;
    let raf = 0;
    /** What the main process is showing: bounds, or null for hidden. */
    let shown: PreviewBounds | null = null;
    let lastBox: PreviewBounds | null = null;
    /** Where the page goes: its box, above any notice. */
    let bounds: PreviewBounds | null = null;
    let hiding = false;
    let covered = false;
    /** A notice left too little room for the page. */
    let crowded = false;
    let coverDirty = true;
    let lastCoverCheck = 0;

    // Menus and dialogs appear as DOM changes; re-check coverage after them.
    const observer = new MutationObserver(() => { coverDirty = true; });
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'data-state'],
    });

    const hide = () => {
      // A notice can hide the page while you type in it. What you typed on
      // went nowhere, so it only counts if the keyboard moved since.
      if (shown) untouched = crowded ? () => document.activeElement === leftAt : notPressedSince();
      window.groveBench.previewSetViewport(sessionId, null);
      shown = null;
    };

    const hideWithSnapshot = async () => {
      hiding = true;
      snapshotHeight = shown?.height ?? 0;
      const url = await window.groveBench.previewSnapshot(sessionId).catch(() => null);
      if (disposed) return;
      if (url) {
        // Decode first so the picture is ready the moment the page goes away.
        const img = new Image();
        img.src = url;
        await img.decode().catch(() => {});
        if (disposed) return;
        snapshot = url;
        await tick();
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        if (disposed) return;
      }
      hide();
      hiding = false;
    };

    const frame = (time: number) => {
      raf = requestAnimationFrame(frame);
      if (hiding) return;
      // With another app in front, it waits until you're back.
      if (enterWhenShown && shown && document.hasFocus()) {
        enterWhenShown = false;
        if (panelEl?.contains(document.activeElement)) enterPage();
      }
      const box = toBounds(host.getBoundingClientRect());
      const moved = !sameBounds(box, lastBox);
      lastBox = box;
      if (!box) bounds = null;
      else if (moved || (coverDirty && time - lastCoverCheck > 60)) {
        const room = aboveNotices(box, document);
        crowded = !room;
        bounds = room ?? box;
        covered = crowded || isCovered(bounds, host, (x, y) => document.elementFromPoint(x, y)) || popupCovers(bounds, document) || tooltipCovers(bounds, document);
        coverDirty = false;
        lastCoverCheck = time;
      }
      const want = bounds && !covered ? bounds : null;
      if (sameBounds(want, shown)) return;
      if (want) {
        window.groveBench.previewSetViewport(sessionId, want, !shown && !!untouched?.());
        shown = want;
        // Drop the stand-in picture once the page is back on top of it.
        setTimeout(() => { if (!disposed && shown) snapshot = null; }, 150);
      } else if (shown && covered) {
        void hideWithSnapshot();
      } else {
        hide();
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      hide();
      snapshot = null;
    };
  });

  // ─── The agent's page: poll for changed frames while it's on screen ───

  $effect(() => {
    if (!active || mode !== 'agent') return;
    previewStore.setWatchingAgent(sessionId, true);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let version = -1;
    const poll = async () => {
      if (stopped) return;
      try {
        const frame = await window.groveBench.previewAgentFrame(sessionId, version);
        if (frame && !stopped) {
          version = frame.version;
          agentFrame = frame.dataUrl;
        }
      } catch { /* page closed */ }
      if (!stopped) timer = setTimeout(() => void poll(), 400);
    };
    void poll();
    const clock = setInterval(() => { now = Date.now(); }, 5000);
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(clock);
      previewStore.setWatchingAgent(sessionId, false);
    };
  });

  $effect(() => {
    if (!agent?.url) agentFrame = null;
  });

  // ─── Actions ───


  async function go(target: PreviewMode, url: string) {
    navError = '';
    if (target === mode) {
      const full = normalizeTypedUrl(url);
      // As typed, not with an https:// put before it: it may name a file (main looks).
      goingTo = full?.startsWith('https:') && !/^https:/i.test(url.trim()) ? url.trim() : full ?? url.trim();
    }
    try {
      await previewStore.navigate(sessionId, target, url);
      return true;
    } catch (err) {
      goingTo = null;
      navError = ipcErrorText(err);
      return false;
    }
  }

  async function submitAddress(e: SubmitEvent) {
    e.preventDefault();
    if (!address.trim()) return;
    const target = mode;
    if (!(await go(target, address))) return;
    // The keyboard stays here until the page can take it: one that can't
    // load leaves you at its address. The agent's is view only.
    addressEditing = false;
    enterWhenShown = target === 'user' && document.activeElement === addressEl;
  }

  /** Esc: the page's own address again, still in the box, as browsers do. */
  async function undoAddress() {
    goingTo = null;
    addressEditing = false;
    await tick();
    addressEl?.select();
  }

  /** Put the keyboard in your page. It is a native view over this one, so
   *  Tab doesn't get there. */
  function enterPage() {
    window.groveBench.previewFocus(sessionId).catch(() => { /* page may be gone */ });
  }

  /** Go to page: its own tooltip may still hide the page, so then once it shows. */
  function goToPage() {
    window.groveBench.previewFocus(sessionId).then((there) => {
      if (there) return;
      enterWhenShown = true;
      untouched = null;
    }, () => { /* page may be gone */ });
  }

  // ─── Find (Ctrl+F) in your page ───

  let findOpen = $state(false);
  let findQuery = $state('');
  let findBar = $state<{ focus(): void }>();
  /** Where the keyboard goes back to: null for the page itself. */
  let findFrom: Element | null = null;

  function find(text: string | null, step?: 'next' | 'previous') {
    window.groveBench.previewFind(sessionId, text, step).catch(() => { /* page may be gone */ });
  }
  async function openFind(from: Element | null) {
    if (!findOpen) {
      findOpen = true;
      find(findQuery);
    }
    if (!from?.closest('[role="search"]')) findFrom = from;
    await tick();
    findBar?.focus();
  }
  function closeFind() {
    findOpen = false;
    find(null);
    if (findFrom) void keepFocus(() => findFrom, () => enterEl);
    else enterPage();
  }
  $effect(() => previewStore.onFind(sessionId, () => {
    enterWhenShown = false;
    void openFind(null);
  }));

  function setMode(next: PreviewMode) {
    previewStore.setMode(sessionId, next);
  }

  async function openAgentPageInYours() {
    if (!agent?.url) return;
    if (await go('user', agent.url)) setMode('user');
  }

  async function openForAgent(url: string) {
    if (await go('agent', url)) setMode('agent');
  }

  let signedOutTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(signedOutTimer));

  async function clearSignIns() {
    navError = '';
    signedOut = false;
    clearing = true;
    try {
      await window.groveBench.previewClearSignIns(sessionId);
      signedOut = true;
      clearTimeout(signedOutTimer);
      signedOutTimer = setTimeout(() => { signedOut = false; }, 5000);
    } catch (err) {
      navError = ipcErrorText(err);
    } finally {
      clearing = false;
    }
  }

  /** Close page: the empty tab comes back, with the addresses seen. */
  function closePage() {
    findOpen = false;
    navError = '';
    window.groveBench.previewClosePage(sessionId).catch((err: unknown) => { navError = ipcErrorText(err); });
  }

  function retry() {
    enterWhenShown = true;
    cmd('reload');
  }

  // ─── A site asks for a name and password ───

  let username = $state('');
  let password = $state('');
  let loginId = $derived(login?.id);
  $effect(() => {
    // Another question, or none: what was typed isn't for it.
    void loginId;
    password = '';
    // On from the address it was opened from. Elsewhere, typing goes on.
    if (loginId !== undefined && enterWhenShown && panelEl?.contains(document.activeElement)) usernameEl?.focus();
  });

  function answerLogin(signIn: { username: string; password: string } | null) {
    if (!login) return;
    enterWhenShown = true;
    window.groveBench.previewAnswerLogin(sessionId, login.id, signIn).catch((err: unknown) => { navError = ipcErrorText(err); });
  }

  function cmd(command: PreviewCommand) {
    // Stop leaves what you typed in the box; the others go elsewhere.
    if (command !== 'stop') goingTo = null;
    previewStore.command(sessionId, mode, command);
  }

  /** The browser keys the toolbar's tooltips name, as in the page itself
   *  (main's previewKeyAction). */
  function browserKey(e: KeyboardEvent, ctrl: boolean): PreviewCommand | null {
    if (e.key === 'F5' && !e.altKey) return ctrl || e.shiftKey ? 'hardReload' : 'reload';
    if (e.key === 'F12' && !ctrl && !e.altKey && !e.shiftKey) return 'devtools';
    if (e.altKey && !ctrl && !e.shiftKey && e.key === 'ArrowLeft') return 'back';
    if (e.altKey && !ctrl && !e.shiftKey && e.key === 'ArrowRight') return 'forward';
    return null;
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (!active || modalOpen()) return;
    if (showUserView && findIsFor(e, panelEl, messageStore.isThreadShown(sessionId))) {
      e.preventDefault();
      void openFind(document.activeElement);
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if ((ctrl && !e.altKey && !e.shiftKey && matchesKey(e, 'l')) || (e.altKey && !ctrl && matchesKey(e, 'd'))) {
      e.preventDefault();
      addressEl?.focus();
      addressEl?.select();
      return;
    }
    // Only with the keyboard in this panel: elsewhere they aren't the page's.
    if (!panelEl?.contains(document.activeElement)) return;
    const command = browserKey(e, ctrl);
    if (!command) return;
    e.preventDefault();
    if (page?.url && !e.repeat) cmd(command);
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} onpointerdown={() => { enterWhenShown = false; }} />

{#snippet seenAddresses(urls: string[])}
  <SectionLabel class="mb-2">Seen in this thread</SectionLabel>
  <div class="flex flex-col gap-1 items-stretch">
    {#each [...urls].reverse() as url (url)}
      <button onclick={() => go('user', url)} class="px-3 py-1 text-xs font-mono border border-border bg-card hover:border-primary/60 hover:text-foreground truncate">
        {url}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet userEmptyText()}
  <p class="text-xs mb-4">Open a local dev server, any web address, or an HTML file in this worktree.</p>
  {#if detected.length > 0}
    {@render seenAddresses(detected)}
  {:else}
    <p class="text-xs">Start a dev server, or ask the agent to, and its address will show up here.</p>
  {/if}
{/snippet}

{#snippet agentEmptyText()}
  {#if agentToolsOn && asleep}
    <p class="text-xs mb-4">The agent's page closes while the thread is asleep. It opens again when the agent next uses the browser.</p>
  {:else if agentToolsOn}
    <p class="text-xs mb-4">When the agent checks its work in the browser, its page shows here. Try asking: "start the dev server and check the page in the preview".</p>
  {:else}
    <p class="text-xs mb-4">The agent's browser tools are turned off in Settings → Agents (Grovekeepers), so the agent can't open pages here.</p>
  {/if}
  {#if detected.length > 0}
    <SectionLabel class="mb-2">Open for the agent</SectionLabel>
    <div class="flex flex-col gap-1 items-stretch">
      {#each [...detected].reverse() as url (url)}
        <button onclick={() => openForAgent(url)} class="px-3 py-1 text-xs font-mono border border-border bg-card hover:border-primary/60 hover:text-foreground truncate">
          {url}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

<div class="flex flex-col h-full min-h-0" bind:this={panelEl} data-preview-panel data-find={showUserView ? '' : undefined}>
  <!-- Toolbar. Not a PanelHeader (it holds the address field), so it
       matches one: same edge, fill, padding and height. -->
  <div class="flex items-center gap-1 px-3 py-1 min-h-8 border-b border-border bg-card/50 shrink-0">
    <Segmented.Root
      bind:value={() => mode, (v) => setMode(v as PreviewMode)}
      class="mr-1"
      aria-label="Which page to show"
    >
      <Segmented.Item value="user" title="Your page: browse and click around yourself">
        <UserIcon />
        Yours
      </Segmented.Item>
      <Segmented.Item value="agent" title="The agent's page: what it opened with its browser tools">
        <BotIcon />
        Agent's
        {#if agentUnseen && mode !== 'agent'}
          <span class="inline-block w-1.5 h-1.5 bg-primary" aria-label="New activity"></span>
        {/if}
      </Segmented.Item>
    </Segmented.Root>

    <Button size="icon-xs" variant="quiet" onclick={() => cmd('back')} disabled={!page?.canGoBack} title="Back (Alt+Left)" aria-label="Back">
      <ArrowLeftIcon />
    </Button>
    <Button size="icon-xs" variant="quiet" onclick={() => cmd('forward')} disabled={!page?.canGoForward} title="Forward (Alt+Right)" aria-label="Forward">
      <ArrowRightIcon />
    </Button>
    <!-- One button, so the keyboard stays on it as it turns into the other. -->
    <Button
      size="icon-xs"
      variant="quiet"
      onclick={() => cmd(page?.loading ? 'stop' : 'reload')}
      disabled={!page?.loading && !page?.url}
      title={page?.loading ? 'Stop loading' : 'Reload (F5)'}
      aria-label={page?.loading ? 'Stop loading' : 'Reload'}
    >
      {#if page?.loading}<XIcon />{:else}<RotateCwIcon />{/if}
    </Button>

    <form class="flex-1 min-w-0" onsubmit={submitAddress}>
      <input
        bind:this={addressEl}
        bind:value={address}
        onfocus={() => { addressEditing = true; }}
        oninput={() => { addressEditing = true; enterWhenShown = false; }}
        onblur={() => { addressEditing = false; enterWhenShown = false; }}
        data-region-focus={showUserView ? undefined : ''}
        onkeydown={(e) => { if (e.key === 'Escape') void undoAddress(); }}
        type="text"
        spellcheck="false"
        autocomplete="off"
        placeholder={mode === 'user' ? 'localhost:3000, a URL, or a file in this worktree (Ctrl+L)' : "Local URL for the agent's page, e.g. localhost:5173"}
        aria-label="Address"
        class="block w-full h-6 bg-background border border-border px-2 py-0.5 text-xs font-mono text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
      />
    </form>

    {#if showUserView}
      <Button bind:ref={enterEl} size="icon-xs" variant="quiet" onclick={goToPage} data-region-focus title="Put the keyboard in the page. F6 leaves it, and Ctrl+L goes to the address" aria-label="Go to page">
        <KeyboardIcon />
      </Button>
    {/if}
    {#if mode === 'agent' && agent?.url}
      <Button size="icon-xs" variant="subtle" onclick={openAgentPageInYours} title="Open in yours: load this address in your page, where you can click around" aria-label="Open in yours">
        <UserIcon />
      </Button>
    {/if}
    <Button size="icon-xs" variant="quiet" onclick={() => page?.url && window.groveBench.openExternal(page.url)} disabled={!canOpenExternally} title="Open in system browser" aria-label="Open in system browser">
      <ExternalLinkIcon />
    </Button>
    <Button size="icon-xs" variant="quiet" onclick={() => cmd('devtools')} disabled={!page?.url} title="Developer tools (F12)" aria-label="Developer tools">
      <CodeXmlIcon />
    </Button>
    <Button size="icon-xs" variant="quiet" onclick={clearSignIns} disabled={clearing} title="Clear sign-ins: sign out of every site in this project's Preview, in every thread" aria-label="Clear sign-ins">
      <LogOutIcon />
    </Button>
    {#if mode === 'user'}
      <Button size="icon-xs" variant="quiet" onclick={closePage} disabled={!user} title="Close page: free its memory and stop its sound. Sign-ins stay" aria-label="Close page">
        <SquareXIcon />
      </Button>
    {/if}
  </div>

  {#if navError}
    <Notice tone="danger" class="shrink-0 border-b border-b-border">
      <p>{navError}</p>
    </Notice>
  {:else if signedOut}
    <Notice tone="success" class="shrink-0 border-b border-b-border">
      <p>Signed out. Cookies and site data are cleared for every thread in this project.</p>
    </Notice>
  {/if}

  {#if findOpen && mode === 'user' && userShowable}
    <FindBar
      bind:this={findBar}
      bind:query={() => findQuery, (q: string) => { findQuery = q; find(q); }}
      label="Find in this page"
      found={previewStore.foundBySession[sessionId] ?? null}
      onstep={(by) => find(findQuery, by > 0 ? 'next' : 'previous')}
      onclose={closeFind}
    />
  {/if}

  <!-- Page area -->
  <div class="flex-1 min-h-0 relative">
    {#if mode === 'user'}
      <div bind:this={hostEl} class="absolute inset-0 overflow-hidden bg-background">
        {#if login}
          <div class="h-full flex p-6 overflow-auto">
            <form
              aria-label="Sign in to {login.site}"
              class="m-auto w-full max-w-sm flex flex-col gap-3 text-xs"
              onsubmit={(e) => { e.preventDefault(); answerLogin({ username, password }); }}
            >
              <div>
                <p class="text-sm text-foreground mb-1 break-words"><span class="font-mono">{login.site}</span> asks for a name and password</p>
                {#if login.realm}<p class="text-muted-foreground break-words">The site says: <span dir="auto">"{login.realm}"</span></p>{/if}
              </div>
              {#if login.failed}
                <Notice tone="danger"><p>That name and password didn't work.</p></Notice>
              {/if}
              {#if !login.encrypted}
                <Notice tone="warning"><p>This connection isn't encrypted. Others on the network could read the password.</p></Notice>
              {/if}
              <Input bind:ref={usernameEl} bind:value={username} aria-label="Name" placeholder="Name" autocomplete="off" spellcheck={false} />
              <Input bind:value={password} type="password" aria-label="Password" placeholder="Password" autocomplete="off" />
              <div class="flex justify-end gap-2">
                <Button size="xs" variant="subtle" onclick={() => answerLogin(null)}>Cancel</Button>
                <Button size="xs" type="submit">Sign in</Button>
              </div>
            </form>
          </div>
        {:else if !user?.url && user?.loading}
          <div class="h-full flex items-center justify-center text-xs text-muted-foreground">Loading…</div>
        {:else if !user?.url}
          <!-- m-auto rather than centring the flex box, so a long list still
               scrolls to its top. -->
          <div class="pixel-bg h-full flex p-6 overflow-auto">
            <div class="m-auto max-w-md text-center text-muted-foreground">
              {#if groveAgent}
                <GroveEmptyState variant="agent" agent={groveAgent} tab="preview">
                  <!-- Full width, so long addresses truncate as without the scene. -->
                  <div class="mt-5 self-stretch">
                    <p class="text-sm text-foreground mb-1">Preview your app</p>
                    {@render userEmptyText()}
                  </div>
                </GroveEmptyState>
              {:else}
                <GlobeIcon class="w-6 h-6 mx-auto mb-3 opacity-60" />
                <p class="text-sm text-foreground mb-1">Preview your app</p>
                {@render userEmptyText()}
              {/if}
            </div>
          </div>
        {:else if user.crashed}
          <div class="h-full flex items-center justify-center p-6 text-center">
            <div class="max-w-md">
              <p class="text-sm text-foreground mb-1">The page stopped working.</p>
              <p class="text-xs text-muted-foreground mb-3 break-all">{user.url}</p>
              <Button bind:ref={retryEl} size="xs" onclick={retry}>Reload</Button>
            </div>
          </div>
        {:else if user.error}
          {@const failed = URL.parse(user.error.url)?.origin}
          {@const others = detected.filter((url) => URL.parse(url)?.origin !== failed)}
          <div class="h-full flex p-6 text-center overflow-auto">
            <div class="m-auto max-w-md">
              <p class="text-sm text-foreground mb-1">Couldn't load the page</p>
              <p class="text-xs text-muted-foreground mb-1 break-all font-mono">{user.error.url}</p>
              <p class="text-xs text-muted-foreground mb-3">{loadErrorHint(user.error)}</p>
              <Button bind:ref={retryEl} size="xs" onclick={retry} disabled={user.loading}>
                {user.loading ? 'Loading…' : 'Try again'}
              </Button>
              {#if others.length > 0}
                <!-- A server started again often takes another port. -->
                <div class="mt-5 text-muted-foreground">{@render seenAddresses(others)}</div>
              {/if}
            </div>
          </div>
        {:else if user.loading}
          <!-- The page itself is a native view placed over this box. This
               shows until it draws, so only while it loads: a page that has
               loaded, hidden under a menu with no picture of it (snapshot),
               leaves the box plain rather than saying Loading. -->
          <div class="h-full flex items-center justify-center text-xs text-muted-foreground">Loading…</div>
        {/if}
        {#if snapshot}
          <img src={snapshot} alt="" class="absolute top-0 left-0 w-full" style:height="{snapshotHeight}px" draggable="false" />
        {/if}
      </div>
    {:else}
      <div class="absolute inset-0 flex flex-col bg-background">
        {#if !agent?.url}
          <div class="pixel-bg flex-1 flex p-6 overflow-auto">
            <div class="m-auto max-w-md text-center text-muted-foreground">
              {#if groveAgent}
                <GroveEmptyState variant="agent" agent={groveAgent} tab="preview">
                  <!-- Full width, so long addresses truncate as without the scene. -->
                  <div class="mt-5 self-stretch">
                    <p class="text-sm text-foreground mb-1">The agent's page</p>
                    {@render agentEmptyText()}
                  </div>
                </GroveEmptyState>
              {:else}
                <BotIcon class="w-6 h-6 mx-auto mb-3 opacity-60" />
                <p class="text-sm text-foreground mb-1">The agent's page</p>
                {@render agentEmptyText()}
              {/if}
            </div>
          </div>
        {:else}
          <div class="flex-1 min-h-0 flex items-center justify-center p-2 overflow-hidden">
            {#if agent.error}
              <div class="max-w-md text-center">
                <p class="text-sm text-foreground mb-1">The agent's page couldn't load</p>
                <p class="text-xs text-muted-foreground mb-1 break-all font-mono">{agent.error.url}</p>
                <p class="text-xs text-muted-foreground">{loadErrorHint(agent.error)}</p>
              </div>
            {:else if agentFrame}
              <img src={agentFrame} alt="The agent's page" class="max-w-full max-h-full object-contain border border-border" draggable="false" />
            {:else}
              <span class="text-xs text-muted-foreground">Loading…</span>
            {/if}
          </div>
          <div class="flex items-center gap-2 px-3 py-1 border-t border-border text-caption text-muted-foreground shrink-0">
            <BotIcon class="w-3 h-3 shrink-0" />
            {#if agent.size}<span class="tabular-nums shrink-0">{agent.size.width}×{agent.size.height}</span>{/if}
            <!-- Device settings the agent changed (preview_emulate), so a dark or slow page doesn't look like a bug. -->
            {#each emulationBadges(agent.emulation) as badge (badge.text)}
              <Badge tone="info" title={badge.title}>{badge.text}</Badge>
            {/each}
            {#if agent.lastAction}
              <span class="truncate min-w-0">· {agent.lastAction.text}</span>
              {#key now}<span class="shrink-0">{formatAge(agent.lastAction.at)}</span>{/key}
            {/if}
            <span class="ml-auto shrink-0">View only</span>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
