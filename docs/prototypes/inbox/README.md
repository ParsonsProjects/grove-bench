# Inbox prototype

A simpler take on `../board-automations`, which still needed too many clicks. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. The bar at the top sets the plan state (both accounts under their limits, Work over its limit, paused) and Night or Paper. It also counts every click and key, so you can see how many each item takes.

## The idea

- One list of what needs you, with the top item already open.
- Every item has its actions in the same place: `A` is yes, `D` is no, `1`–`3` pick an answer, `R` replies, `Z` undoes. Once you act, the next item opens.
- Working, queued and done fold into lines under the list. A status block at the top shows plan usage per account, the automation cap and Pause.
- No Automations tab. An item's ⚡ chip shows the automation it came from and can pause it; setting automations up lives in Settings and in "Automate…" on a skill.
- The inbox is the landing screen, in place of "Pick a thread". The sidebar (with its List | Board switch), the Thread tab and the Board stay as they are today. The logo or Ctrl+G brings you back.

## Rules it assumes

- The cap counts only threads that automations start. Threads you start don't count.
- A thread you answer goes straight back to work. New work (a new issue, Try again) waits for the cap and the plan limits.
- An issue from someone outside the project waits for you, and its text is shown as data.
