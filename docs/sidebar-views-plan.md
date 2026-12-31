# Sidebar views: Plan

> **Status: phases 1 to 4 done** (engine, saving, the sidebar UI, keyboard and narrow-width pass, help pages, Board views). Not yet tried in the packaged Windows app. Design A from the prototype (`docs/prototypes/sidebar-views/`), with B's filter chips. Decided with the user: all 12 group-by fields, a second grouping level, and separate views for the Board, later.

## What it is

Today the sidebar has three fixed sections: **Threads** (open threads), **Groups** and **Projects** (project, then branch). Sort is Name or Age. The status chips filter for this run only. One thread can be listed three times.

After this, the sidebar shows **one list**, set by the **view** you pick. A view is a saved set of:

- **Filters**: rules like "Status is Needs you, Unread" or "Agent is not Gemini CLI", matched by all or any.
- **Group by**, and an optional **Then by**: up to two levels of headings.
- **Order by** and direction.
- **Rows show**: which details a row's second line carries.

Five starter views stand in for today's sections. You can change them, add your own, rename and delete them.

## Where you see it

From the top of the sidebar down:

1. Search and List / Board, as today.
2. **View row**: the view's icon, name and count, then **Filter** (with a count of rules) and **Display**. Clicking the name opens the view menu: every view with its count, **New view**, **Rename**, **Delete**, **Reset starter views**, and **Add a project**.
3. **Changed** line, only when the open view has unsaved changes: **Save**, **Save as new**, **Revert**.
4. **Filter chips**, only when the view has filters: one chip per rule ("Status is Needs you ×"). Click a chip to open Filter; ✕ drops the rule (an unsaved change, like any other).
5. **Status chips**, as today: Needs you, Working, Unread, Idle, To do. They stay a quick filter on top of any view, for this run only, and are never saved with it. Their counts are within the view, except To do: it lists every flagged thread, closed ones too, whatever the view's filters (under its headings, in its order), as it did before views.
6. The list. **New thread** (and the draft row) stays first, above any headings.

## Fields

All read data the renderer already has. "Bucket" is how a group heading is made.

| Field | Buckets | Source |
|---|---|---|
| Status | Needs you, Working, Unread, Idle, Error, Closed | `triageForSprite(sessionSpriteState(...))`, plus `error` and closed, which have no chip today |
| Project | each project | `repoPath` |
| Group | each group, No group | `groupStore.groupOf` |
| Branch | each branch (group by only) | `branch` |
| Last active | Today, Yesterday, Past 7 days, Past 30 days, Older | `lastActiveAt ?? createdAt` |
| Created | same | `createdAt` |
| Agent | each agent, each extra Claude account | `agentType`, names from the agents store |
| Pull request | No PR, Draft, Open, Merged, Closed | `prStore` (primary PR) |
| Review | Changes requested, Review required, Approved, No review | `PrInfo.reviewDecision` |
| To do | To do, Not flagged | `todoStore` |
| Kind | Worktree, Direct, Plain folder | `direct`, `noGit` |
| Works in | each project, the thread's own and each linked one | `repoPath` + `linkedRepos` |

- **Works in** is the only field with more than one value per thread, so a thread can sit under two headings. Row keys must include the heading (`{#each}` keys like `${groupKey}:${sessionId}`).
- **PR data is only fresh for open threads.** `App.svelte` leaves closed threads out of PR polling on purpose. A closed thread's PR fields show what was last fetched this run, or No PR. The Filter popover says so under the PR and Review fields.
- **Branch** under a project keeps today's rule: a branch heading only shows when two or more threads share it. Otherwise headings for single threads would double the Projects view's height.
- Date buckets move at midnight. Recompute on the same tick that updates the rows' ages.

## Headings keep their actions

A heading is more than a label when the field has actions today:

- **Project** headings keep the colour square, attention counts, **+** (new thread), the clock (scheduled skills) and the bin (remove project). When a view is grouped by Project, every project is listed, even with no threads, so its **+** is reachable. That is the Projects starter view's "show empty groups".
- **Group** headings keep **+** (new thread in the group), the right-click menu (Close all 3 threads, Rename, Ungroup) and the Ungroup button.
- Other headings: name, count and attention counts only.

**Add a project** moves to the view menu, and to a last row in any view grouped by Project.

## Starter views

| View | Filters | Group, then | Order | Stands in for |
|---|---|---|---|---|
| Open | Status is not Closed | none | Last active ↓ | Threads |
| Projects | none | Project, then Branch; empty groups shown | Last active ↓ | Projects |
| Groups | Group is not No group | Group | Last active ↓ | Groups |
| Needs me | Status is Needs you, Unread | Status | Last active ↓ | (new) |
| Pull requests | Pull request is Draft, Open | Review | Last active ↓ | (new) |

Pull requests that ask you for a review but have no thread aren't threads, so no view lists them. They have their own section under the views, **Waiting for my review** (`stores/reviewRequests.svelte.ts`, `components/ReviewRequests.svelte`), whose **Review** opens the draft on the PR's branch. Once that thread exists, the PR is listed as the thread.

**Open** is the default. On the first launch after the update, today's Name / Age sort (`sessionSort`) becomes the order of Open, Projects and Groups, and today's folded projects (`collapsedRepos`) become the Projects view's folds.

## Saving

- A view's definition is saved in `app-state.json` (`sidebarViews`). Unsaved changes live for this run only: a restart opens the saved view.
- **Folds are not part of a view.** Folding a heading doesn't mark the view Changed. Folds are kept per view (`sidebarViewFolds`). Headings start open; a project you had folded or opened before carries over into the Projects view (from `collapsedRepos`). Projects you never touched used to start folded and now start open.
- There is always at least one view. **Reset starter views** puts the five back without touching your own.
- A filter value that no longer exists (a removed project, an ended group, a removed agent) stays in the rule, shown as "(removed)", and matches nothing. It is never dropped silently.

## Types

In `src/shared/sidebar-views.ts`: `SidebarView`, `ViewFilter`, `SidebarViewsState` (`views`, `activeId`), `SidebarViewFolds`, and `starterViews()`.

There is no schema version bump. Both keys are optional in `app-state.json`, and until the renderer first saves them, loading builds them from the old keys: the starter views take today's `sessionSort`, and the Projects view's folds take `collapsedRepos`. Nothing is written on load, so going back to an older build loses nothing.

The Zod schema (`src/main/sidebar-views-schema.ts`) is lenient: a bad rule drops that rule, a bad setting falls back on its own, and only a view without an id is dropped. A save from the renderer with no usable view is ignored.

## Where the code goes

| Part | File |
|---|---|
| Types, starter views | `src/shared/sidebar-views.ts` (new) |
| Engine: fields, match, bucket, order. Pure, no stores | `src/renderer/lib/thread-views.ts` (new), with tests |
| Saved state, migration, IPC | `src/main/app-state.ts`, `src/shared/types.ts` (channels, `GroveBenchApi`), `src/main/preload.ts`, `src/main/ipc.ts` |
| Views store: active view, unsaved changes, save, revert, folds | `src/renderer/stores/sidebarViews.svelte.ts` (new) |
| View row and menu, Changed line and chips | `src/renderer/components/ViewBar.svelte` (shared with the Board) |
| Filter popover | `ViewFilters.svelte` (shared with the Board) |
| Display popover | `SidebarViewDisplay.svelte` (new) |
| One list with headings | `Sidebar.svelte`: the three sections become one list. `SidebarGroups.svelte`'s header actions move into a group heading. `SidebarSection.svelte` may go |
| Mocks | `src/renderer/__mocks__/setup.ts`, `src/renderer/demo-mock.ts` |
| Help | `docs/help/sidebar.md` (rewrite Projects, Groups, Thread List, Filters) |

UI from the kit (`Button` 2xs/xs, `Badge`, `Segmented`, `SectionLabel`), popovers built like `StatusBarPopover` (the kit's `menuPanel` style and `lib/keep-in-viewport.ts`), but opening down from the view row, status colours from the `status-*` tokens. The popovers load on first use (`lazyComponent`).

`store.openConversations` and `sessionSort` are also used by the Board, the grove map and the landing's picker. They keep today's sort for now. The Board orders its own cards (its view's sort), but the rail and the landing's picker still follow `sessionSort`, so it stays in `app-state.json`: the sidebar view in use sets it where its order has a match (Name, Last active).

## Phases

1. **Engine and saving.** Types, `thread-views.ts` with unit tests (every field, both levels, Works in, empty groups, all/any, removed values), app-state schema and migration, IPC. No UI change.
2. **The sidebar.** One list from the active view, the view row and menu, Filter, Display, chips, Changed / Save / Save as new / Revert, headings with their actions. Starter views. Update `Sidebar.svelte.test.ts` and the demo.
3. **Polish.** The collapsed rail (unchanged: still every open thread), narrow width (chips as dot and count, as today), keyboard focus through headings and rows, help pages.
4. **Board views.** The Board gets its own list of saved views on the same engine: filters, and group by as lanes. Its current lanes (none, project, group) and sort become its starter views. Separate from the sidebar's views.

   Done as: `src/shared/board-views.ts` (`BoardView`: filters, match, `lanes` by any field but Status, `sort`, icon; starters All, By project, By group), saved as `boardViews` in `app-state.json` (`loadBoardViews` starts from the old `boardLayout`: its sort on every starter, its lanes picking the view in use). The views store, the view bar and the Filter popover are shared (`stores/views.svelte.ts`, `ViewBar.svelte`, `ViewFilters.svelte`); the Board has its own Display (`BoardViewDisplay.svelte`). Decided with the user: the Board shows open threads only (no Closed in its Status filter), and follow-ups, which only have a project, show under no filter or Project filters only, else the column says they are hidden.

Each phase passes `npm run typecheck`, `npm run lint`, `npm run knip` and `npm test`.

## Risks

- **You see one list at a time.** Today Threads and Projects are on screen together. After this, the Open view and the Projects view are one click apart, not stacked. That's the biggest change in how the sidebar feels. If it's a problem, a later step could pin the Open view's threads above any other view (a "pinned" toggle per view). Not in this plan.
- **Sidebar.svelte is 2,300 lines.** Phase 2 touches its centre. Keep the engine out of it (phase 1) so the component only renders what the engine returns.
- **Saved settings.** `sessionSort` and `collapsedRepos` must keep loading until the migration has run. Tests cover a state file from before the update.

## Open questions

- Should the Open view be pinned above other views (see Risks), or is one list enough?
- Should unsaved changes survive a restart? This plan says no.
- Icons: pick from a fixed set, or none for your own views?
