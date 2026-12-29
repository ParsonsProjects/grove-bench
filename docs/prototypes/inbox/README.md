# Needs me prototype

The inbox, rebuilt on main's sidebar views (#348, `docs/sidebar-views-plan.md`). It follows two earlier versions in this folder's history: an inbox with its own list column, then the same as the landing screen. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. The bar at the top sets the plan state (both accounts under their limits, Work over its limit, paused) and Night or Paper. It also counts every click and key, so you can see how many each item takes.

## The idea

- The sidebar's **Needs me** view is the list. Its filter gains **Error**, so a thread that gave up is listed.
- No new thread mode. A thread opened from Needs me uses today's **Focus** view (your prompts, the agent's text, questions and unanswered prompts), scrolled to what it's waiting for. Detailed and Summary stay beside the Thread tab.
- `A` is yes, `D` is no, `1`–`3` pick an answer, `R` replies, `Z` undoes. In Needs me, the next thread opens after each answer. In any other view you stay on the thread, as today.
- An issue waiting for your OK isn't a thread yet, so it's a follow-up, listed under **Waiting to start**. Views list threads only today, so that heading is new.
- The gate lives in the status bar: plan usage per account, threads automations are running against the cap, the queue, and Pause.
- The logo or Ctrl+G goes back to Needs me.

## Rules it assumes

- The cap counts only threads that automations start. Threads you start don't count.
- A thread you answer goes straight back to work. New work (a new issue, Try again) waits for the cap and the plan limits.
- An issue from someone outside the project waits for you, and its text is shown as data.
