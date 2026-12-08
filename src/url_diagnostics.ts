import log from "electron-log/main";

import { DiagnosticError, scrubUrlForReport } from "./shared/diagnostics";

/**
 * Parse a URL that came from outside (app protocol, imported archive,
 * remote data). On failure, throw a DiagnosticError carrying the scrubbed
 * raw string and the callsite, and log it: whoever handles the error gets
 * structured diagnostics, and even if nobody does, the main-process log has
 * enough to find the offending record.
 *
 * `callsite` should be a stable, human-readable identifier (e.g.
 * "importXArchive:like.expandedUrl"), not a file name or line number.
 */
export function parseUrlWithDiagnostics(raw: string, callsite: string): URL {
  try {
    return new URL(raw);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "Unknown error");
    const diagnostics = {
      callsite,
      rawUrl: scrubUrlForReport(String(raw ?? "")),
      parseError: message,
    };
    log.error(`Invalid URL at ${callsite}: ${diagnostics.rawUrl}`, diagnostics);
    throw new DiagnosticError(
      `Invalid URL at ${callsite}: ${message} (url: ${diagnostics.rawUrl})`,
      diagnostics,
    );
  }
}
