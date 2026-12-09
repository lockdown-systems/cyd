import log from "electron-log/main";

import {
  DiagnosticError,
  normalizeError,
  sanitizeSensitiveString,
  urlHostForReport,
} from "./shared/diagnostics";

/**
 * Parse a URL that came from outside (app protocol, imported archive,
 * remote data). On failure, throw a DiagnosticError whose diagnostics carry
 * only the URL's shareable identity — callsite, scheme+host, parse error —
 * and log the same. The full raw string rides the error's `sensitive`
 * payload, which only ever reaches a report's sensitiveContextData, so
 * whoever handles the error gets the complete string locally without it
 * leaking into submitted report text or logs.
 *
 * `callsite` should be a stable, human-readable identifier (e.g.
 * "importXArchive:like.expandedUrl"), not a file name or line number.
 */
export function parseUrlWithDiagnostics(raw: string, callsite: string): URL {
  try {
    return new URL(raw);
  } catch (error) {
    const message = normalizeError(error).message;
    const rawString = String(raw ?? "");
    const host = urlHostForReport(rawString);
    const diagnostics = {
      callsite,
      urlHost: host,
      parseError: message,
    };
    log.error(
      `Invalid URL at ${callsite} (host: ${host ?? "unknown"}): ${message}`,
    );
    throw new DiagnosticError(
      `Invalid URL at ${callsite}: ${message} (host: ${host ?? "unknown"})`,
      diagnostics,
      {
        rawUrl: sanitizeSensitiveString(rawString),
      },
    );
  }
}
