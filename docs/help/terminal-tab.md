# Terminal Tab

The Terminal tab (`Alt+4`, or the terminal button at the top of the thread) opens beside the thread and provides a full terminal emulator connected to your thread's worktree directory.

## Overview

Each thread has its own dedicated terminal (PTY). The terminal opens in the worktree directory for that thread, so you can run commands directly in the same environment the agent is working in.

Closing a thread or deleting it closes its terminal and ends everything started from it, such as a dev server, so the ports it was using are freed. Background commands the agent started are ended too. When you open the thread again, it gets a fresh terminal.

## Features

- **Full terminal emulation** — Supports colors, cursor movement, and interactive programs
- **10,000 line scrollback** — Scroll up to see previous command output, or press `Shift+PageUp` and `Shift+PageDown`
- **Clickable links** — URLs in terminal output are clickable. Some programs print a link under other text: click one and the terminal shows where it goes, then **Open** opens it
- **Copy/paste** — `Ctrl+C` copies what you selected with the mouse, and interrupts the running command when nothing is selected. `Ctrl+V` pastes. **To prompt** adds the selected text, or the last 200 lines, to your message

## Keys

The terminal gets nearly every key you press in it, `Tab`, `Esc` and the `Ctrl` keys included, so your shell works as it does anywhere else. That means `Ctrl+R`, `Ctrl+K`, `Ctrl+B`, `Ctrl+N`, `Ctrl+G` and `Ctrl+F`, and `Alt+M`, `Alt+E`, `Alt+T`, `Alt+Left` and `Alt+Right`, don't do what they do in the rest of Grove Bench. These still do:

| Shortcut | Action |
|----------|--------|
| `F6` / `Shift+F6` | Leave the terminal, for the next or the previous part of the window |
| `Alt+1` to `Alt+7` | Open another panel, or go back to the thread |
| `Ctrl+1` to `Ctrl+9` | Open one of the first nine threads in the list |
| `F1`, `Ctrl+,`, `Ctrl+Shift+A`, `Ctrl+Shift+T` | Help, Settings, the agent monitor, and reopening a thread |

To get into the terminal from the keyboard, press `Alt+4` to open it, then `Alt+4` again.

## Common Uses

- Run your application to test agent changes
- Execute git commands (commit, push, merge)
- Install dependencies
- Run tests or build scripts
- Debug issues the agent encountered
