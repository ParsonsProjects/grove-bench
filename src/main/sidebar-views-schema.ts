import { z } from 'zod';
import {
  DEFAULT_ROWS, FILTER_FIELDS, ROW_DETAILS, VIEW_FIELDS, VIEW_ICONS, VIEW_ORDERS,
  type RowDetail, type SidebarView, type SidebarViewFolds, type SidebarViewsState, type ViewFilter,
} from '../shared/sidebar-views.js';
import { BOARD_LANE_FIELDS, type BoardView, type BoardViewsState } from '../shared/board-views.js';
import { BOARD_SORTS } from '../shared/types.js';

/**
 * Checks for the sidebar's and the Board's views, as saved in app-state.json and as the
 * renderer sends them. Lenient by design: a bad rule drops that rule, a bad
 * setting falls back on its own, and only a view without an id is dropped,
 * so one bad value never loses a view someone made.
 */

/** Caps, so a runaway renderer can't bloat app-state.json. Far above use. */
const MAX_VIEWS = 50;
const MAX_FILTERS = 20;
const MAX_VALUES = 200;
const MAX_NAME = 80;

/** Keeps the well-formed items of a list and drops the rest. */
function keepGood<T>(item: z.ZodType<T>, max: number) {
  return z.array(z.unknown()).transform((raw): T[] =>
    raw.flatMap((r) => {
      const parsed = item.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    }).slice(0, max));
}

const filterSchema = z.object({
  field: z.enum(FILTER_FIELDS),
  op: z.enum(['is', 'not']),
  values: z.array(z.string()).transform((v) => [...new Set(v)].slice(0, MAX_VALUES)),
}) satisfies z.ZodType<ViewFilter, unknown>;

/** Each detail falls back on its own; unknown keys are dropped. */
const rowsSchema = z.record(z.string(), z.unknown()).transform((raw): Record<RowDetail, boolean> => {
  const rows = { ...DEFAULT_ROWS };
  for (const key of ROW_DETAILS) {
    const value = raw[key];
    if (typeof value === 'boolean') rows[key] = value;
  }
  return rows;
});

const viewSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(MAX_NAME).catch('Untitled view'),
  icon: z.enum(VIEW_ICONS).catch('star'),
  filters: keepGood(filterSchema, MAX_FILTERS).catch([]),
  match: z.enum(['all', 'any']).catch('all'),
  groupBy: z.enum(VIEW_FIELDS).nullable().catch(null),
  thenBy: z.enum(VIEW_FIELDS).nullable().catch(null),
  order: z.enum(VIEW_ORDERS).catch('lastActive'),
  dir: z.enum(['asc', 'desc']).catch('desc'),
  showEmptyGroups: z.boolean().catch(false),
  rows: rowsSchema.catch({ ...DEFAULT_ROWS }),
}) satisfies z.ZodType<SidebarView, unknown>;

const boardViewSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(MAX_NAME).catch('Untitled view'),
  icon: z.enum(VIEW_ICONS).catch('star'),
  filters: keepGood(filterSchema, MAX_FILTERS).catch([]),
  match: z.enum(['all', 'any']).catch('all'),
  lanes: z.enum(BOARD_LANE_FIELDS).nullable().catch(null),
  sort: z.enum(BOARD_SORTS).catch('unread-first'),
}) satisfies z.ZodType<BoardView, unknown>;

/** A list of saved views, or null when none is usable (the caller then
 *  starts from the starter views). Ids are unique; an active id that names
 *  no view falls back to the first. */
function viewsStateSchema<V extends { id: string }>(view: z.ZodType<V, unknown>) {
  return z.object({
    views: keepGood(view, MAX_VIEWS),
    activeId: z.string().catch(''),
  }).transform((raw): { views: V[]; activeId: string } | null => {
    const seen = new Set<string>();
    const views = raw.views.filter((v) => !seen.has(v.id) && !!seen.add(v.id));
    if (views.length === 0) return null;
    const activeId = seen.has(raw.activeId) ? raw.activeId : views[0].id;
    return { views, activeId };
  });
}

export const sidebarViewsStateSchema = viewsStateSchema(viewSchema) satisfies z.ZodType<SidebarViewsState | null, unknown>;
export const boardViewsStateSchema = viewsStateSchema(boardViewSchema) satisfies z.ZodType<BoardViewsState | null, unknown>;

/** Folded headings per view: keeps the boolean flags and drops the rest. */
export const sidebarViewFoldsSchema = z.record(z.string(), z.unknown()).transform((raw): SidebarViewFolds => {
  const folds: SidebarViewFolds = {};
  for (const [viewId, headings] of Object.entries(raw)) {
    if (typeof headings !== 'object' || headings === null) continue;
    const flags: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(headings)) {
      if (typeof value === 'boolean') flags[key] = value;
    }
    folds[viewId] = flags;
  }
  return folds;
});
