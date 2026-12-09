import type Database from "better-sqlite3";
import { sanitizeDiagnosticString } from "../shared/diagnostics";

/**
 * Run an integrity check on an account database. `quick_check` (the
 * default) is the cheap variant SQLite recommends for routine use: it stops
 * at the first problem. The full `integrity_check` scans everything and is
 * meant for failure reports, where the expense is justified and the detail
 * is the point.
 *
 * Returns "ok" when the database is consistent, otherwise the first
 * complaint SQLite has — sanitized and capped, because integrity messages
 * can embed schema text.
 *
 * Never throws: a database that cannot be checked reports why, so callers
 * can record the result instead of crashing on it.
 */
export function checkIntegrity(
  db: Database.Database,
  options: { full?: boolean } = {},
): string {
  try {
    const pragma = options.full ? "integrity_check" : "quick_check";
    const rows = db.pragma(pragma) as Array<Record<string, string>>;
    const first = rows?.[0];
    const value = first ? Object.values(first)[0] : "unknown";
    return sanitizeDiagnosticString(String(value ?? "unknown"));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "unknown");
    return `check failed: ${sanitizeDiagnosticString(message)}`;
  }
}
