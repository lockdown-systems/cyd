import type Database from "better-sqlite3";
import { sanitizeDiagnosticString } from "../shared/diagnostics";

/**
 * Run a quick integrity check on an account database. Returns "ok" when the
 * database is consistent, otherwise the first complaint SQLite has —
 * sanitized and capped, because integrity messages can embed schema text.
 *
 * Never throws: a database that cannot be checked reports why, so callers
 * can record the result instead of crashing on it.
 */
export function checkIntegrity(db: Database.Database): string {
  try {
    const rows = db.pragma("integrity_check") as Array<Record<string, string>>;
    const first = rows?.[0];
    const value = first ? Object.values(first)[0] : "unknown";
    return sanitizeDiagnosticString(String(value ?? "unknown"), 200);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "unknown");
    return `check failed: ${sanitizeDiagnosticString(message, 200)}`;
  }
}
