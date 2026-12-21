# Sidebar views prototypes

Three directions for grouping, sorting and filtering the sidebar's threads, with saved views, compared with today's sidebar. Static HTML only: no app code changes.

**Open it:** `index.html` in any browser. It's one self-contained file (font and screenshots inlined). The bar at the top switches between designs, Night and Paper, and the sidebar's width (320px, the default, or 248px). The URL hash keeps your choice, e.g. `index.html#b-paper-narrow`.

Every design runs the same 15 sample threads across four projects, two groups and four agents, and the grouping, ordering, filters and saved views all work. Changes last until the page reloads; "Reset views" puts the starter views back. "Current" is a screenshot of the real sidebar from the demo harness (`demo.html`). Colours and type are copied from `globals.css` and `brand.ts`.

## What today's sidebar makes hard

- Three fixed sections (Threads, Groups, Projects), so one thread can be listed three times. In the screenshot, "claude/fix-oauth-re…" is.
- Sort is Name or Age only. Grouping is fixed: project, then branch.
- No grouping by status, agent, pull request or date.
- The status chips filter for this run only. A setup you like can't be kept.

## The three directions

| | A · Display menu | B · View tabs | C · Views list |
|---|---|---|---|
| Views live in | A picker at the top (name, count, menu) | Tabs, each with a count | A short list at the top, like folders |
| Filters | Behind a Filter button with a count | Always on show as chips | One summary line; full builder in the editor |
| Group and order | A Display popover | A sentence with dropdowns: "Group Project then Status · order Last active ↓" | The editor |
| Editing | In place; "Changed" with Save, Save as new, Revert | In place; a dot on the tab, Save and Revert | An Edit view panel beside the sidebar; the list updates live |
| Status chips | Kept, as a quick filter on top of any view (not saved) | Gone; a "Needs me" view does it | Gone; each view shows its own needs-you count |
| Weak spot | You see a filter count, not the filters | Tabs wrap after four or five views | Views list costs height; more clicks for quick changes |

## Shared by all three

- **Group by** (with an optional second level): Status, Project, Group, Branch, Last active, Created, Agent, Pull request, Review, To do, Kind, Works in. Branch is group-only.
- **Filter** by the same fields, each rule "is" or "is not" one or more values, matched by all or any.
- **Order by** Last active, Created, Name, Status or Project, either way.
- **Rows show** toggles: project, group, agent, PR, age, changes, what it is doing. The field a view is grouped by drops off its rows.
- **Starter views** replace today's sections: Open (today's Threads list), Projects, Groups, Needs me, Pull requests. The Groups section becomes a view grouped by Group.
- **Works in** is the one field where a thread is listed under more than one heading (its own project and each linked one).

## What the real build would need

- PR state, review and checks come from `pr.svelte.ts`, which only polls open threads, on purpose (`App.svelte`, `startGlobalPolling`: "a pile of old worktrees shouldn't each spawn a gh poll per sweep"). A "Pull request" view over closed threads would show old or no PR data unless that changes.
- Saved views need a home in `app-state.json` next to `getSessionSort` / `setSessionSort`, which they would replace.
- The Board has its own lanes and sort (`BoardLayout`). Undecided: whether views drive the Board too.
- Keyboard: today's list moves through rows. Group headers would need to be reachable and foldable from the keyboard.

## My take

A is the safest base: it keeps the sidebar's current shape and the status chips people already use, and adds the least height. Its weak spot (filters out of sight) is fixed by borrowing B's filter chips under the view picker. C's per-view needs-you count would fit in A's view menu.

B is the better pick if you expect to flip between views many times an hour, since every view is one click away. It gets crowded fast at 248px.

I'd not build C as is. The editor panel is good for building a view, but too heavy for quick changes.

These directions borrow from Linear's display options and saved views, from memory. I couldn't open Linear's or Claude Code's docs from the session that made this, so nothing here is checked against them.

## Open questions

- Which group-by fields make the cut? All twelve, or start with Status, Project, Group, Last active and None?
- Is a second level worth it, or does it make the sidebar too deep?
- Should views drive the Board's lanes as well?
- Should the status chips stay (A) or go (B, C)?
