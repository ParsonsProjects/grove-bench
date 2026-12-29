# Inbox board prototype (direction C)

The board as an inbox: a card opens a panel beside the board instead of leaving it, cards carry their one-click answer, and a queue bar shows whether new work can start. Goes with `docs/inbox-plan.md`. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser (one self-contained file, font inlined). The bar at the top switches the queue's state (Running, Held by plan, Held by review, Paused), the sidebar, the window size (1440 or 1920) and Night or Paper. The URL hash keeps the choice, e.g. `index.html#plan-shown-1440-paper`.

Cards, their buttons and the keys (`J`/`K`, `H`/`L`, `Esc`, and `A`, `D`, `C`, `F`, `M`, `P`, `S`, `Q` on the selected card) work on sample data. **Simulate: a thread finishes** frees a working slot; with the queue Running, the next trusted item starts.

## What it changes from today's board

- A card opens a side panel; today it closes the board (`board.svelte.ts` `openThread`).
- Actions on cards: Allow or Deny, answer a question, Continue at a limit, Fix checks, Create PR, Merge, Start now.
- Up next merges Follow-ups with the queue. Done folds to a strip.
- A queue bar: plan windows against their limits, working slots, threads to review, Pause.

## Decisions it raises

The notes under the frame list them: whether the board hides the sidebar, whether the panel pushes or covers, what the working cap and the review limit count, and that Allow from a card is Allow once.
