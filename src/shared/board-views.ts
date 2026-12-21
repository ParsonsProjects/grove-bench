/**
 * The Board's own saved views (docs/sidebar-views-plan.md, phase 4): which
 * open threads it shows, split into lanes by a field, in what order. Built
 * on the sidebar views' filters and fields, and kept apart from the
 * sidebar's views. The columns stay the stages; a view picks the lanes.
 */

import type { BoardLanes, BoardSort } from './types.js';
import { VIEW_FIELDS, type ViewField, type ViewFilter, type ViewIcon } from './sidebar-views.js';

/** The fields lanes can go by: all but Status, which the columns already
 *  show (Working, Needs you, ...). */
export const BOARD_LANE_FIELDS = VIEW_FIELDS.filter((f): f is Exclude<ViewField, 'status'> => f !== 'status');
export type BoardLaneField = (typeof BOARD_LANE_FIELDS)[number];

export interface BoardView {
  id: string;
  name: string;
  icon: ViewIcon;
  filters: ViewFilter[];
  /** Whether a thread must pass every rule or just one. */
  match: 'all' | 'any';
  /** A lane per value of this field, or one lane for all. */
  lanes: BoardLaneField | null;
  /** The order of the thread cards in each column. */
  sort: BoardSort;
}

export interface BoardViewsState {
  views: BoardView[];
  activeId: string;
}

export const DEFAULT_BOARD_VIEW_ID = 'board-all';

/** The starter view standing for each of the Board's old Lanes choices. */
const STARTER_FOR_LANES: Record<BoardLanes, string> = {
  none: DEFAULT_BOARD_VIEW_ID,
  project: 'board-projects',
  group: 'board-groups',
};

/** The views the Board starts with: its old Lanes choices (None, Project,
 *  Group), each with the old Sort. Each call returns new objects. */
export function starterBoardViews(sort: BoardSort = 'unread-first'): BoardView[] {
  const view = (v: Pick<BoardView, 'id' | 'name' | 'icon' | 'lanes'>): BoardView => ({ filters: [], match: 'all', sort, ...v });
  return [
    view({ id: STARTER_FOR_LANES.none, name: 'All', icon: 'list', lanes: null }),
    view({ id: STARTER_FOR_LANES.project, name: 'By project', icon: 'folder', lanes: 'project' }),
    view({ id: STARTER_FOR_LANES.group, name: 'By group', icon: 'layers', lanes: 'group' }),
  ];
}

/** The starter view in use for a layout saved before Board views. */
export function starterBoardViewId(lanes: BoardLanes): string {
  return STARTER_FOR_LANES[lanes];
}
