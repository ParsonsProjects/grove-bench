# Keyboard Shortcuts

## Help

| Shortcut | Action |
|----------|--------|
| `F1` | Open Help (the **?** in the title bar does the same) |

## Moving Around

| Shortcut | Action |
|----------|--------|
| `F6` / `Shift+F6` | Go to the next or previous part of the window: the thread list, the thread, the message box, the panel beside it, and any notice in the corner. It is also the way out of the terminal and of a Preview page |
| `Up` / `Down`, `Home` / `End` | Move through the thread list, a menu, a list of files or a list of results |
| `Enter` on a thread in the list | Open it and go to its message box |
| `F2` on a thread in the list | Rename it |
| `Delete` on a thread in the list | Close it, or delete a closed one (it asks first) |
| `Left` / `Right` on the edge of the sidebar or the side panel | Change its width |
| `Up` / `Down`, `Page Up` / `Page Down`, `Home` in the thread | Scroll it. `End` goes to the latest message and follows it |
| `Shift+F10` or the menu key | Open the menu of what you are on, such as a thread or a message |

Shortcuts wait while a dialog is open: close it with `Escape` first. `F1` still opens Help over it.

## Beside the Thread

| Shortcut | Action |
|----------|--------|
| `Alt+1` | Back to the message box: close what is open beside the thread |
| `Alt+2` | Open Changes |
| `Alt+3` | Open Changes by turn, to look at or go back to a checkpoint |
| `Alt+4` | Open Terminal |
| `Alt+5` | Open Preview |
| `Alt+6` | Open Branch, to switch or push the branch, and follow its pull request |
| `Alt+7` | Open Files, to see what came into the thread |

These leave you in the message box, so you can look and keep typing. Press the same one again to go into the panel.

## Search & Navigation

| Shortcut | Action |
|----------|--------|
| `Ctrl+F` | Search in the thread: `Up` / `Down` choose a match, `Enter` goes to it, `Escape` closes. In [Changes](changes-tab.md#finding-text) and on your [Preview](preview-tab.md#finding-text) page it finds text there: `Enter` and `Shift+Enter` go to the next and previous match |
| `Ctrl+K` | Open or close the [command palette](#command-palette): run nearly anything by name |
| `Ctrl+R` | Find a thread, a message or a page (such as **memory** or **settings git**). Picking one puts you in its message box; `Esc` takes you back to where you were. It lists up to 30 messages, at most 3 from a thread, from the latest threads first, and says when more may match |
| `Ctrl+1` to `Ctrl+9` | Open one of the first nine threads in the list, as it is now. Hold `Ctrl` to see their numbers |
| `Alt+Left` / `Alt+Right` | Back to the thread you had open before, and forward again. Closed threads are skipped |
| `Ctrl+G` | Back to **Pick a thread** (or the [grove map](settings.md#the-grove-general)), with no thread open. Clicking the tree logo at the left of the title bar does the same |
| `Ctrl+N` | New thread draft (in the project picked in the sidebar, or the open thread's) |
| `Ctrl+Shift+T` | Reopen the last thread you closed |
| `Ctrl+B` | Open or close bookmarks |
| `Ctrl+Shift+A` | Open or close the [agent monitor](agent-monitor.md): what every thread is running |
| `Ctrl+L` | Go to the address bar (Preview tab) |

In the finder, `Up` / `Down` and `Page Up` / `Page Down` move through the results. In the [grove map](settings.md#the-grove-general) and **Pick a thread**, `Tab` goes from one thread to the next and `Enter` opens it.

Inside a Preview page, browser keys work as usual (`F5`, `F12`, `Alt+Left`). See [Preview tab](preview-tab.md#keys-inside-the-page).

In the terminal, the shell keeps its own keys, such as `Ctrl+R`, `Ctrl+K`, `Alt+M` and `Alt+Left`. See [Terminal tab](terminal-tab.md).

## Command Palette

`Ctrl+K` lists what you can do right now: start a thread, open a panel, change the agent's mode or model, open a part of Settings, and more. Type a few letters of what you want, such as **term**, **mode plan** or **settings git**, then press `Enter`. To find a thread or a message, use `Ctrl+R` instead.

| Shortcut | Action |
|----------|--------|
| `Up` / `Down`, `Page Up` / `Page Down`, `Home` / `End` | Move through the commands |
| `Enter` | Run the one you are on |
| `Escape` or `Ctrl+K` | Close it, and go back to where you were |

- Before you type, the last five commands you ran from it come first.
- A command with keys of its own shows them at the right.
- **current** marks what is already on, such as the mode the thread is in.
- A command that deletes something is red.
- `Enter` runs a command that deletes or closes a thread, stops the agent or changes its mode only once you have typed part of its name or moved to it with the arrow keys.

## Changes and By Turn

These work while you are in the panel, outside its text boxes.

| Shortcut | Action |
|----------|--------|
| `N` / `P` | Next or previous part of the diff |
| `Up` / `Down`, `Home` / `End` | Move between lines in the diff, or between files in the list |
| `Shift+Up` / `Shift+Down` | Pick several lines |
| `Enter` | Comment on the line or lines you are on |
| `Ctrl+Enter` / `Escape` | Save or close the comment |
| `S` | Stage or unstage the file (Uncommitted) |
| `V` | Switch between unified and side by side |
| `X` | Mark the file viewed, and go to the next one |

`Ctrl+Enter` in the commit message box commits. In the text box of the dialog that **Review changes…** opens, it submits the review, which posts it to GitHub.

## Agent Controls

These work in a thread and in a new thread's draft.

| Shortcut | Action |
|----------|--------|
| `Alt+M` | Cycle agent mode (Claude Code: Ask / Plan / Edit / Auto / Read-safe; other agents: Ask / Edit / Read-safe) |
| `Alt+E` | Cycle effort level (Low / Medium / High / Extra / Max, as offered by the current model) |
| `Alt+T` | Toggle thinking (On / Off; fixed levels on Haiku 4.5; not shown on models that always think) |

## General

| Shortcut | Action |
|----------|--------|
| `Ctrl+,` | Open or close Settings |
| `Enter` | Send message |
| `Shift+Enter` | New line in prompt editor |
| `Alt+Enter` | In a new thread, start it [in the background](getting-started.md#start-in-the-background). While the agent works, [steer](prompt-editor.md#steering-alpha-claude-only) it, or queue if Enter steers |
| `Ctrl+Enter` | Send message, or start the new thread, from the larger editor (where `Enter` adds a line). In a comment box in the thread, save the comment (`Escape` cancels it) |
| `Tab` | Use the suggested next prompt (shown in the empty prompt editor) |
| `Ctrl+Shift+V` | Paste [long text](prompt-editor.md#file-attachments) into the message instead of attaching it as a file |
| `Alt+S` | Put the message in the prompt editor [aside](prompt-editor.md#put-a-message-aside), or bring the latest one back into the empty box |
| `Ctrl+C` in the message box of a thread, with nothing selected | Put the message [aside](prompt-editor.md#put-a-message-aside) and empty the box |
| `Up` / `Down` in the empty prompt editor | Bring back the [messages you sent](prompt-editor.md#earlier-messages) in this thread, and come forward again |
| `Escape` | Close a popup, picker or panel |
| `Up` / `Down`, then `Enter` or `Tab` | Pick a file or [thread](prompt-editor.md#threads-and-pull-requests) from the `@` list, a pull request from the `#` list or a command from the `/` list |
| `Ctrl+S` | Save the skill or the memory file you are editing |

## Window

| Shortcut | Action |
|----------|--------|
| `Ctrl+Plus` / `Ctrl+-` / `Ctrl+0` | Make everything in the window larger, smaller, or 100% again |
| `F11` | Full screen, and back |
| `Ctrl+M` | Minimize the window |
| `Ctrl+Shift+I` | Developer tools for Grove Bench itself. Inside a Preview page, they open for the page |
