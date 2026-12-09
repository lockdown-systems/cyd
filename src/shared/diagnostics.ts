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
 * - Reports have two buckets with different privacy contracts:
 *   - `diagnostics` is the shareable bucket: keys, codes and counts — never
 *     user content. URLs contribute their scheme and host at most, bodies
 *     contribute their keys only, and strings are capped and stripped of
 *     control characters. This is the bucket formatError appends to report
 *     text, so nothing here can be kept out of a submitted report.
 *   - `sensitive` is the private bucket: full URLs and full paths ride here.
 *     It only ever reaches a report's sensitiveContextData, which is
 *     submitted only when the user checks "include sensitive data". Nothing
 *     in this bucket may flow into error text or logs.
 * - Diagnostics must never break the flow they describe: every helper is
 *   total and falls back to a safe value instead of throwing.
 */

/** An error carrying structured diagnostics for the next report. */
export class DiagnosticError extends Error {
  diagnostics: Record<string, unknown>;
  /**
   * The private bucket: full URLs and full paths. Survives the IPC
   * boundary like `diagnostics` does, but must only ever be merged into a
   * report's sensitiveContextData — never into error text, logs, or the
   * shareable diagnostics.
   */
  sensitive?: Record<string, unknown>;

  constructor(
    message: string,
    diagnostics: Record<string, unknown>,
    sensitive?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DiagnosticError";
    this.diagnostics = diagnostics;
    if (sensitive !== undefined) {
      this.sensitive = sensitive;
    }
    Object.setPrototypeOf(this, DiagnosticError.prototype);
  }
}

export interface PackagedException {
  message: string;
  name?: string;
  stack?: string;
  diagnostics?: Record<string, unknown>;
  sensitive?: Record<string, unknown>;
}

/**
 * Coerce anything thrown into an Error. Diagnostics code handles values
 * from IPC, webviews and DOM events, which are not always errors.
 */
export function normalizeError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(String(error ?? "Unknown error"));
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

const MAX_SENSITIVE_STRING = 2000;

/**
 * A string for the sensitive bucket: control characters stripped and a
 * generous cap, but the content is deliberately left intact — this is the
 * one bucket allowed to carry full URLs and paths.
 */
export function sanitizeSensitiveString(
  value: string,
  maxLength: number = MAX_SENSITIVE_STRING,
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
  // Strip userinfo before anything else — both the scheme://user:pass@host
  // form and the scheme-less user[:pass]@host form, which is how malformed
  // strings often carry credentials.
  let scrubbed = input.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(scrubbed)) {
    scrubbed = scrubbed.replace(/^[^/?#\s]*@/, "");
  }
  if (options.dropQuery) {
    const q = scrubbed.indexOf("?");
    if (q !== -1) {
      scrubbed = scrubbed.slice(0, q);
    }
  } else {
    // Redact query values: keep the parameter names, drop the values
    // entirely, including values that contain spaces.
    scrubbed = scrubbed.replace(/([?&][^=&#\s]*)=[^&#]*/g, "$1=<redacted>");
    // Redact parameters with no "=" at all (e.g. ?SECRETTOKEN): they are
    // values without names, and values never survive.
    scrubbed = scrubbed.replace(
      /([?&])[^\s?&=]+(?=[&#]|$)/g,
      "$1<redacted>",
    );
  }
  // Drop the fragment entirely; it routinely carries tokens.
  const hashIndex = scrubbed.indexOf("#");
  if (hashIndex !== -1) {
    scrubbed = `${scrubbed.slice(0, hashIndex)}#<redacted>`;
  }
  return sanitizeDiagnosticString(scrubbed);
}

/**
 * The shareable identity of a URL that may not parse: scheme and host, at
 * most. This is the only part of a failed URL that may enter the
 * diagnostics bucket; the full string belongs in the sensitive bucket.
 * Returns null when not even a scheme and host can be extracted.
 */
export function urlHostForReport(raw: string): string | null {
  const input = String(raw ?? "");
  try {
    const url = new URL(input);
    return sanitizeDiagnosticString(`${url.protocol}//${url.hostname}`);
  } catch {
    const match = /^([a-z][a-z0-9+.-]*:\/\/)(?:[^@/?#\s]+@)?([^/?#\s]+)/i.exec(
      input,
    );
    if (!match) {
      return null;
    }
    return sanitizeDiagnosticString(`${match[1]}${match[2]}`);
  }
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

function sensitiveOf(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof DiagnosticError) {
    return error.sensitive;
  }
  if (
    error !== null &&
    typeof error === "object" &&
    "sensitive" in error &&
    typeof (error as { sensitive?: unknown }).sensitive === "object" &&
    (error as { sensitive?: unknown }).sensitive !== null
  ) {
    return (error as { sensitive: Record<string, unknown> }).sensitive;
  }
  return undefined;
}

/**
 * Merge extra fields into a DiagnosticError's shareable diagnostics, in
 * place. For errors that were already wrapped deeper in the call stack
 * (e.g. by withArchiveDiagnostics) and now need one more fact attached by
 * the layer that knows it.
 */
export function mergeDiagnostics(
  error: unknown,
  extra: Record<string, unknown>,
): void {
  if (error instanceof DiagnosticError) {
    Object.assign(error.diagnostics, extra);
  }
}

/**
 * Serialize an error for the IPC boundary. The renderer reconstructs it with
 * parsePackagedException. `extra` is merged over any diagnostics the error
 * carries itself; `sensitive` likewise merges over the error's own private
 * payload, and travels in its own field so nothing downstream can mistake
 * it for shareable diagnostics.
 */
export function serializeDiagnosticError(
  error: unknown,
  extra?: Record<string, unknown>,
  sensitive?: Record<string, unknown>,
): string {
  const err = normalizeError(error);
  const diagnostics: Record<string, unknown> = {
    ...(diagnosticsOf(err) ?? {}),
    ...(extra ?? {}),
  };
  const sensitivePayload: Record<string, unknown> = {
    ...(sensitiveOf(err) ?? {}),
    ...(sensitive ?? {}),
  };
  const payload: PackagedException = {
    message: err.message,
    name: err.name,
    stack: err.stack,
  };
  if (Object.keys(diagnostics).length > 0) {
    payload.diagnostics = diagnostics;
  }
  if (Object.keys(sensitivePayload).length > 0) {
    payload.sensitive = sensitivePayload;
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
    if (
      parsedObj.sensitive !== null &&
      typeof parsedObj.sensitive === "object" &&
      !Array.isArray(parsedObj.sensitive)
    ) {
      result.sensitive = parsedObj.sensitive as Record<string, unknown>;
    }
    return result;
  } catch {
    return null;
  }
}
