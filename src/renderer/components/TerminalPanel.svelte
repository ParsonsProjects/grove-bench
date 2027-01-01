<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { matchesKey, parseTabShortcut, parseThreadShortcut } from '$lib/keyboard-shortcuts.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { Terminal } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import { WebLinksAddon } from '@xterm/addon-web-links';
  import { terminalStore } from '../stores/terminal.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { collectTailLines, formatTerminalContext, DEFAULT_TAIL_LINES } from '$lib/terminal-context.js';
  import { openLink } from '$lib/preview-links.js';
  import { terminalColors, prefersLight, onColorSchemeChange } from '$lib/terminal-theme.js';
  import { FONTS } from '../../shared/brand.js';
  import { TERMINAL_SHELL_LABELS } from '../../shared/types.js';
  import { PanelHeader } from '$lib/components/ui/panel-header/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';

  let { sessionId }: { sessionId: string } = $props();

  let containerEl: HTMLDivElement;
  let terminal: Terminal | null = null;
  let fitAddon: FitAddon | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let restartButton = $state<HTMLElement | null>(null);
  const uid = $props.id();
  // Recolour the terminal when the Theme setting or Windows switches theme.
  let colors = $state.raw(terminalColors(prefersLight()));
  const stopSchemeListener = onColorSchemeChange((light) => {
    colors = terminalColors(light);
    if (terminal) {
      terminal.options.theme = colors.theme;
      terminal.options.minimumContrastRatio = colors.minimumContrastRatio;
    }
  });

  let isAlive = $derived(terminalStore.isAlive(sessionId));
  /** Starting, or waiting for a new thread's worktree first. */
  let isStarting = $derived(terminalStore.isStarting(sessionId));
  let startError = $derived(terminalStore.startError(sessionId));
  let missingShell = $derived(terminalStore.missingShell(sessionId));

  /** Which keys the terminal (xterm) takes. The shell has them all, its Ctrl
   *  keys too, but for the way out (F6), the keys for the panels (Alt+1 to
   *  Alt+7) and the threads (Ctrl+1 to Ctrl+9), and copy and paste as
   *  Windows Terminal does them. False leaves the key alone, so Grove's
   *  window listeners or the browser get it. */
  function handleKey(e: KeyboardEvent): boolean {
    if (e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey) return false;
    if (parseTabShortcut(e) || parseThreadShortcut(e)) return false;
    if (!e.ctrlKey || e.altKey || e.metaKey) return true;
    // With Shift too, as terminals elsewhere have it.
    if (matchesKey(e, 'c') && terminal?.hasSelection()) {
      if (e.type === 'keydown') {
        e.preventDefault();
        navigator.clipboard.writeText(terminal.getSelection()).catch(() => { /* nothing to say it with */ });
        // So the next one interrupts.
        terminal.clearSelection();
      }
      return false;
    }
    // The browser pastes, and xterm takes it from there: once, bracketed
    // when the shell asked for that.
    if (matchesKey(e, 'v')) return false;
    return true;
  }

  /** A link a program printed under text of its own (OSC 8), waiting for you
   *  to see where it goes. */
  let askedLink = $state.raw<{ url: string; ctrlKey: boolean; metaKey: boolean } | null>(null);

  function askLink(event: MouseEvent, uri: string) {
    const url = URL.parse(uri);
    if (url?.protocol !== 'http:' && url?.protocol !== 'https:') return;
    // href: lookalike letters in a host name show as xn--.
    askedLink = { url: url.href, ctrlKey: event.ctrlKey, metaKey: event.metaKey };
  }

  function answerLink(open: boolean) {
    if (open && askedLink) openLink(askedLink.url, askedLink);
    askedLink = null;
    terminal?.focus();
  }

  /** Output from before is being drawn. */
  let replaying = false;

  function createTerminal() {
    if (!containerEl) return;

    const buildNumber = window.groveBench.windowsBuild();
    terminal = new Terminal({
      // Without it, making the panel taller loses lines: Windows' console
      // draws its screen again, and xterm pulls lines back from its history.
      ...(buildNumber ? { windowsPty: { backend: 'conpty' as const, buildNumber } } : {}),
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      // The app's own face, bundled (styles/fonts.ts). The window is drawn
      // in it before any terminal opens, so xterm measures the loaded font.
      fontFamily: FONTS.mono,
      ...colors,
      allowProposedApi: true,
      scrollback: 10000,
      // xterm's own handler opens a window, which Grove Bench blocks.
      linkHandler: { activate: askLink },
    });

    fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);

    const webLinksAddon = new WebLinksAddon((event, uri) => {
      openLink(uri, event);
    });
    terminal.loadAddon(webLinksAddon);

    terminal.attachCustomKeyEventHandler(handleKey);
    terminal.open(containerEl);
    // F6, or Alt+4 pressed again, comes here (lib/regions.ts).
    terminal.textarea?.setAttribute('data-region-focus', '');
    terminal.textarea?.setAttribute('aria-describedby', `${uid}-keys`);

    // Fit after open (need a frame for dimensions to settle)
    requestAnimationFrame(() => {
      fitAddon?.fit();
    });

    // Forward keystrokes to PTY
    terminal.onData((data) => {
      // The answers to questions the output asked, which were given then.
      if (replaying) return;
      terminalStore.write(sessionId, data);
    });

    // Watch for container resizes
    resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (fitAddon && terminal) {
          fitAddon.fit();
          terminalStore.resize(sessionId, terminal.cols, terminal.rows);
        }
      });
    });
    resizeObserver.observe(containerEl);

    // Register data handler to write PTY output to xterm
    terminalStore.onData(sessionId, (data, replay) => {
      if (replay) {
        // In order with what is waiting to be drawn, which it has too.
        terminal?.write('', () => { replaying = true; });
        terminal?.write(`\x1bc${data}`, () => { replaying = false; });
        return;
      }
      terminal?.write(data);
    });

    // Register exit handler
    terminalStore.onExit(sessionId, (exitCode, signal) => {
      terminal?.write(`\r\n\x1b[90m[Process exited with code ${exitCode}${signal ? `, signal ${signal}` : ''}]\x1b[0m\r\n`);
    });
  }

  async function ensurePty() {
    const wasAlive = terminalStore.isAlive(sessionId);
    const ok = await terminalStore.ensureAlive(sessionId);
    // What it printed before this view opened (the thread's agent ended, say).
    if (ok) terminalStore.replay(sessionId);
    if (ok && !wasAlive && terminal) {
      // Freshly spawned (or first seen): send the current dimensions
      terminalStore.resize(sessionId, terminal.cols, terminal.rows);
    }
  }

  async function handleRestart() {
    // Not clear(), which keeps what the old program left on: a hidden cursor,
    // mouse reports, its full screen.
    terminal?.reset();
    const restarted = terminalStore.restart(sessionId);
    // Try again goes as it starts.
    void keepFocus(() => restartButton);
    const ok = await restarted;
    if (ok && terminal) {
      terminalStore.resize(sessionId, terminal.cols, terminal.rows);
    }
  }

  async function handleKill() {
    await terminalStore.kill(sessionId);
    void keepFocus(() => restartButton);
  }

  function handleClear() {
    terminal?.clear();
    terminalStore.clear(sessionId);
  }

  /** Attach the terminal selection (or the tail of the scrollback) to the
   *  prompt as fenced context, and jump to the Activity tab to send it. */
  function handleAttachToPrompt() {
    if (!terminal) return;
    const selection = terminal.getSelection();
    const selected = selection.trim().length > 0;
    const raw = selected ? selection : collectTailLines(terminal.buffer.active, DEFAULT_TAIL_LINES).join('\n');
    const context = formatTerminalContext(raw, { selected });
    if (!context) return;
    // The prompt editor is not mounted while the Terminal tab is showing, so
    // go through the draft as well as the live insert request.
    messageStore.appendToPrompt(sessionId, context);
    messageStore.showThread(sessionId);
  }

  onMount(async () => {
    terminalStore.subscribe(sessionId);
    createTerminal();
    await ensurePty();
  });

  onDestroy(() => {
    stopSchemeListener();
    resizeObserver?.disconnect();
    resizeObserver = null;
    terminal?.dispose();
    terminal = null;
    fitAddon = null;
    terminalStore.unsubscribe(sessionId);
  });
</script>

<div class="flex flex-col h-full">
  <!-- Terminal toolbar -->
  <PanelHeader>
    <span class="text-micro text-muted-foreground flex items-center gap-1.5">
      {#if isAlive}
        <Pulse size="xs" motion="none" />
        Running
      {:else if isStarting}
        <Pulse size="xs" />
        Starting…
      {:else if startError !== null}
        <Pulse tone="error" size="xs" motion="none" />
        Couldn't start
      {:else}
        <Pulse tone="muted" size="xs" motion="none" />
        Stopped
      {/if}
    </span>
    <span id="{uid}-keys" class="truncate text-micro text-muted-foreground" title="Tab and Esc go to the shell. F6 or Shift+F6 leaves the terminal, and Alt+1 to Alt+7 and Ctrl+1 to Ctrl+9 work as usual"><Kbd variant="key">F6</Kbd> leaves the terminal</span>
    {#snippet actions()}
      <Button
        size="2xs"
        variant="subtle"
        onclick={handleAttachToPrompt}
        title="Attach the selected text (or the last {DEFAULT_TAIL_LINES} lines of output) to the next message"
      >
        To prompt
      </Button>
      {#if isAlive}
        <Button size="2xs" variant="outline-destructive" onclick={handleKill} title="Kill terminal process">
          Kill
        </Button>
      {/if}
      <Button bind:ref={restartButton} size="2xs" variant="subtle" onclick={handleRestart} busy={isStarting} title="Restart terminal">
        Restart
      </Button>
      <Button size="2xs" variant="subtle" onclick={handleClear} title="Clear terminal output">
        Clear
      </Button>
    {/snippet}
  </PanelHeader>

  {#if startError !== null && !isAlive && !isStarting}
    <Notice tone="danger" class="items-center shrink-0 border-b border-b-border">
      {#snippet actions()}
        <Button size="2xs" variant="subtle" onclick={handleRestart}>Try again</Button>
      {/snippet}
      <p>Couldn't start the terminal: {startError}</p>
    </Notice>
  {/if}

  {#if missingShell && isAlive}
    <Notice tone="warning" class="items-center shrink-0 border-b border-b-border">
      {#snippet actions()}
        <Button size="2xs" variant="subtle" onclick={() => { terminalStore.dismissMissingShell(sessionId); terminal?.focus(); }}>Dismiss</Button>
      {/snippet}
      <p>{TERMINAL_SHELL_LABELS[missingShell]} isn't available on this PC, so this is Command Prompt. Pick another in Settings, under Terminal shell.</p>
    </Notice>
  {/if}

  {#if askedLink}
    <Confirm
      class="max-h-1/2 shrink-0 overflow-y-auto border-b border-border px-3 py-2 wrap-anywhere"
      message={`This link goes to ${askedLink.url}`}
      confirm="Open"
      variant="subtle-primary"
      onkeydown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); answerLink(false); } }}
      oncancel={() => answerLink(false)}
      onconfirm={() => answerLink(true)}
    />
  {/if}

  <!-- xterm.js container -->
  <div
    class="flex-1 overflow-hidden"
    bind:this={containerEl}
    style="background: {colors.theme.background};"
  ></div>
</div>
