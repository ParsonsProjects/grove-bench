/** Electron's wrapper round an error thrown by an `ipcMain.handle` handler:
 *  `Error invoking remote method 'git:push': Error: <message>`. */
const IPC_PREFIX = /^(?:Error: )?Error invoking remote method '[^']*':\s*(?:\w*Error:\s*)?/;

/** Strip Electron's "Error invoking remote method" wrapper from a message. */
export function stripIpcErrorPrefix(message: string): string {
  return message.replace(IPC_PREFIX, '').trim();
}

/** What to show for anything thrown or rejected with: its message, without
 *  Electron's wrapper, else `fallback`, else the value itself as text (an
 *  Error with no message reads as its name). */
export function errorMessage(e: unknown, fallback?: string): string {
  const message = (e as { message?: unknown } | null)?.message;
  const raw = message ? String(message) : fallback ?? String(e);
  if (!raw.includes('invoking remote method')) return raw;
  return stripIpcErrorPrefix(raw) || (fallback ?? 'no reason given');
}
