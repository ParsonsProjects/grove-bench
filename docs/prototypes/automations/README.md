# Automations and Skills prototype

Scheduled skills renamed **Automations**, with triggers other than time (GitHub issue label, PR review requested, Linear, follow-ups), a place of their own, and a Skills drawer that shows names until you open one. Goes with `docs/inbox-plan.md` and `../inbox-board`. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. The bar at the top switches between the Automations screen and the Skills drawer, Automations as a main view or a drawer, one open row or several, and Night or Paper. The URL hash keeps the choice, e.g. `index.html#automations-drawer-many-paper`.

## What it shows

- **A home for automations:** a third choice beside List and Board in the sidebar, and a title bar count (running or waiting, held or failing) that opens it from anywhere. Today schedules sit behind a clock on a project header or the Skills drawer's second tab.
- **One line per row:** name, trigger, account, what it is doing now, an on/off switch and Run now. Opening a row shows the skill, branch, mode, limits and recent runs.
- **Plan usage per account** above the list. An account past its limit holds only its own automations.
- **A form that reads as a sentence:** When, Do, Where, Limits. Picking a trigger suggests a skill, branch and mode.
- **Skills as names:** a badge when automations use one, and Run. Description, folder, who can use it, Automate… and Edit are inside. A skill only one account can see says so, with Share.

## Decisions it raises

The notes under the frame list them: view or drawer, one open row or several, whether Skills stay per thread, and keeping `skillSchedules` as the saved name.
