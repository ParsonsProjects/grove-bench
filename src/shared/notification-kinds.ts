import type { GroveBenchSettings, OsNotificationRequest } from './types.js';

/** Whether Settings has a kind of notification on: main shows it on the
 *  desktop, and the window says it to a screen reader. */
export function kindEnabled(settings: GroveBenchSettings, kind: OsNotificationRequest['kind']): boolean {
  switch (kind) {
    case 'turn_complete':
    case 'schedule_failed': return settings.notifyOnTurnComplete;
    case 'permission_request': return settings.notifyOnPermission;
    case 'pr_alert': return settings.notifyOnPrAlert;
    case 'plan_usage': return settings.notifyOnPlanUsage;
  }
}
