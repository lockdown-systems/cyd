/**
 * Shared diagnostics helpers for error reports.
 *
 * Cyd reports errors from both processes: the main process throws errors
 * across the IPC boundary (serialized to a string), and the renderer attaches
 * whatever context it has to an error report. This module is the one place
 * that knows how structured diagnostics survive that trip. It has no
 * dependencies so it can be imported from either process.
 *
 * The rules everywhere here:
 * - Diagnostics are keys, codes and counts — never user content. URLs are
 *   scrubbed of credentials and query values, bodies contribute their keys
 *   only, and strings are capped and stripped of control characters.
 * - Diagnostics must never break the flow they describe: every helper is
 *   total and falls back to a safe value instead of throwing.
 */

/** An error carrying structured diagnostics for the next report. */
export class DiagnosticError extends Error {
  diagnostics: Record<string, unknown>;

  constructor(message: string, diagnostics: Record<string, unknown>) {
    super(message);
    this.name = "DiagnosticError";
    this.diagnostics = diagnostics;
    Object.setPrototypeOf(this, DiagnosticError.prototype);
  }
}

export interface PackagedException {
  message: string;
  name?: string;
  stack?: string;
  diagnostics?: Record<string, unknown>;
}

const MAX_DIAGNOSTIC_STRING = 300;
const MAX_KEYS = 25;
const MAX_KEY_LENGTH = 80;

/** Cap and strip control characters from an untrusted string. */
export function sanitizeDiagnosticString(
  value: string,
  maxLength: number = MAX_DIAGNOSTIC_STRING,
): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, maxLength);
}

/**
 * The top-level keys of a parsed JSON value, sanitized. Keys only, never
 * values: this is how a report can say "X changed its envelope" without
 * carrying any account content.
 */
export function safeKeys(value: unknown, maxKeys: number = MAX_KEYS): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  return Object.keys(value as Record<string, unknown>)
    .slice(0, maxKeys)
    .map((key) => sanitizeDiagnosticString(key, MAX_KEY_LENGTH));
}

/**
 * A URL fit for a report. Credentials in the userinfo segment are dropped,
 * the fragment is redacted, and query values are redacted — or the whole
 * query is dropped when `dropQuery` is set. Works on unparseable input too,
 * so callers can use it for the exact string that failed to parse.
 */
export function scrubUrlForReport(
  raw: string,
  options: { dropQuery?: boolean } = {},
): string {
  const input = String(raw ?? "");
  // Strip userinfo (scheme://user:pass@host) before anything else.
  let scrubbed = input.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");
  if (options.dropQuery) {
    const q = scrubbed.indexOf("?");
    if (q !== -1) {
      scrubbed = scrubbed.slice(0, q);
    }
  } else {
    // Redact query values: keep the parameter names, drop the values
    // entirely, including values that contain spaces.
    scrubbed = scrubbed.replace(/([?&][^=&#\s]*)=[^&#]*/g, "$1=<redacted>");
  }
  // Drop the fragment entirely; it routinely carries tokens.
  const hashIndex = scrubbed.indexOf("#");
  if (hashIndex !== -1) {
    scrubbed = `${scrubbed.slice(0, hashIndex)}#<redacted>`;
  }
  return sanitizeDiagnosticString(scrubbed);
}

function diagnosticsOf(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof DiagnosticError) {
    return error.diagnostics;
  }
  if (
    error !== null &&
    typeof error === "object" &&
    "diagnostics" in error &&
    typeof (error as { diagnostics?: unknown }).diagnostics === "object" &&
    (error as { diagnostics?: unknown }).diagnostics !== null
  ) {
    return (error as { diagnostics: Record<string, unknown> }).diagnostics;
  }
  return undefined;
}

/**
 * Serialize an error for the IPC boundary. The renderer reconstructs it with
 * parsePackagedException. `extra` is merged over any diagnostics the error
 * carries itself.
 */
export function serializeDiagnosticError(
  error: unknown,
  extra?: Record<string, unknown>,
): string {
  const err =
    error instanceof Error
      ? error
      : new Error(String(error ?? "Unknown error"));
  const diagnostics: Record<string, unknown> = {
    ...(diagnosticsOf(err) ?? {}),
    ...(extra ?? {}),
  };
  const payload: PackagedException = {
    message: err.message,
    name: err.name,
    stack: err.stack,
  };
  if (Object.keys(diagnostics).length > 0) {
    payload.diagnostics = diagnostics;
  }
  return JSON.stringify(payload);
}

/**
 * Reconstruct a packaged exception produced by serializeDiagnosticError.
 * Returns null when the message is not a packaged exception (e.g. a plain
 * Error from elsewhere), so callers can fall back to the raw message.
 */
// Electron delivers handler rejections to the renderer as
// `Error invoking remote method '<channel>': <original message>`. Strip
// that wrapper (and a redundant `Error: ` prefix some channels add) so the
// packaged payload underneath becomes parseable.
const stripIpcWrapper = (message: string): string => {
  let s = message.trim();
  const ipc = /^Error invoking remote method '[^']*':\s*/.exec(s);
  if (ipc) {
    s = s.slice(ipc[0].length);
  }
  if (s.startsWith("Error: ")) {
    s = s.slice("Error: ".length);
  }
  return s;
};

export function parsePackagedException(
  message: string,
): PackagedException | null {
  if (typeof message !== "string") {
    return null;
  }
  const candidate = stripIpcWrapper(message);
  // The packaged payload starts at the first '{'; anything before it is
  // transport noise.
  const start = candidate.indexOf("{");
  if (start === -1) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidate.slice(start)) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      typeof (parsed as { message?: unknown }).message !== "string"
    ) {
      return null;
    }
    const parsedObj = parsed as PackagedException;
    const result: PackagedException = { message: parsedObj.message };
    if (typeof parsedObj.name === "string") {
      result.name = parsedObj.name;
    }
    if (typeof parsedObj.stack === "string") {
      result.stack = parsedObj.stack;
    }
    if (
      parsedObj.diagnostics !== null &&
      typeof parsedObj.diagnostics === "object" &&
      !Array.isArray(parsedObj.diagnostics)
    ) {
      result.diagnostics = parsedObj.diagnostics as Record<string, unknown>;
    }
    return result;
  } catch {
    return null;
  }
}
