# Board with Automations prototype

The Board and Automations in one place: List and Board stay the only main views, and Automations become a tab inside the Board. Merges `../inbox-board` (direction C) and `../automations`, and goes with `docs/inbox-plan.md`. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. The bar at the top switches the tab, the plan state (both accounts under their limits, Work over its limit, queue paused) and Night or Paper. The URL hash keeps the choice, e.g. `index.html#autos-work-paper`.

## What it shows

- **Board | Automations** tabs in the Board's header; the sidebar keeps List | Board.
- **A queue bar on both tabs:** plan usage per account (an account past its limit holds only its own automations), working slots, threads to review, Pause.
- **Links both ways:** a queued or started card says which automation it came from; an automation lists its cards under "On the board".
- **A quiet title bar:** a red mark appears only when an automation can't run.

## Decisions it raises

The notes under the frame list them: how people who only use List find Automations, the Board leaving alpha, per-account limits, and Run now going past the limits.
