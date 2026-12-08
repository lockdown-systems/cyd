import type { WebviewTag } from "electron";

/**
 * Where a failing script is served from, when we can tell.
 *
 * X serves its own JavaScript from x.com and its CDN (*.twimg.com), while an
 * app-internal asset would be served from the app itself (a `file:` URL, or
 * the dev-server origin). Anything else is unclassified.
 */
export type FailedScriptOrigin = "x" | "cdn" | "app" | "unknown";

export type WebviewDiagnostic =
  | {
      kind: "load-failed";
      timestamp: string;
      url: string;
      errorCode: number;
      errorDescription: string;
      isMainFrame: boolean;
    }
  | {
      kind: "render-process-gone";
      timestamp: string;
      reason: string;
      exitCode: number;
    }
  | {
      kind: "console-error";
      timestamp: string;
      sourceId: string;
      line: number;
      httpStatus?: number;
      netError?: string;
    };

export interface FailedScriptDiagnostic {
  name: string;
  origin: FailedScriptOrigin;
  scriptUrl?: string;
  httpStatus?: number;
  netError?: string;
}

export interface WebviewDiagnosticsSnapshot {
  entries: WebviewDiagnostic[];
  failedScript: FailedScriptDiagnostic | null;
  /**
   * Where the page was in its load lifecycle when the snapshot was taken:
   * `unknown` before the first load starts, `loading` while a load is in
   * flight, `failed` when a load was reported as failed and nothing has
   * succeeded since, `ready` once `dom-ready`/`did-stop-loading` fired.
   */
  loadPhase: WebviewLoadPhase;
}

export type WebviewLoadPhase = "unknown" | "loading" | "failed" | "ready";

/** Keep in step with the cap on the in-memory log buffer in BaseViewModel. */
const MAX_DIAGNOSTIC_ENTRIES = 20;

/** Cap for any untrusted string copied into a report. */
const MAX_FIELD_LENGTH = 300;

/**
 * Console messages can be arbitrarily long and can contain page-authored,
 * user-specific text. We keep only what we need (parsed status codes) and
 * never store the raw text.
 */

/**
 * Strip credentials, query strings and fragments from a URL. Diagnostics must
 * never carry user-specific data; an origin and path are enough to identify a
 * failing script.
 */
function scrubUrl(url: string): string {
  let scrubbed: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      scrubbed = `file://${parsed.pathname}`;
    } else if (parsed.origin !== "null") {
      scrubbed = `${parsed.origin}${parsed.pathname}`;
    } else {
      scrubbed = parsed.protocol;
    }
  } catch {
    scrubbed = url;
  }
  return scrubbed.slice(0, MAX_FIELD_LENGTH);
}

/** Keep an untrusted string short and free of control characters. */
function sanitizeField(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, MAX_FIELD_LENGTH);
}

/**
 * Classify where a script URL is served from: `x` for x.com/twitter.com,
 * `cdn` for X's CDN (*.twimg.com), `app` for app-internal assets (file URLs,
 * or a localhost dev server), and `unknown` for anything else.
 */
function classifyScriptOrigin(url: string): FailedScriptOrigin {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "unknown";
  }
  if (parsed.protocol === "file:") {
    return "app";
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  ) {
    return "app";
  }
  if (
    host === "x.com" ||
    host.endsWith(".x.com") ||
    host === "twitter.com" ||
    host.endsWith(".twitter.com")
  ) {
    return "x";
  }
  if (host === "twimg.com" || host.endsWith(".twimg.com")) {
    return "cdn";
  }
  return "unknown";
}

/** Pull the `failedScript` query parameter out of an X error-page URL. */
function failedScriptFromUrl(url: string): string | null {
  try {
    const value = new URL(url).searchParams.get("failedScript");
    return value && value.trim() !== "" ? value : null;
  } catch {
    return null;
  }
}

function scriptBasename(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const last = pathname.split("/").filter(Boolean).pop();
    return (last ?? "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * `vendor` should match `vendor-3f2a9b.js` but not `notvendor.js` or
 * `vendorutils.js`: the match must end at a non-alphanumeric boundary.
 */
function scriptNameMatches(basename: string, name: string): boolean {
  const base = basename.toLowerCase();
  const wanted = name.toLowerCase();
  if (base === wanted) {
    return true;
  }
  if (!base.startsWith(wanted)) {
    return false;
  }
  return !/[a-z0-9]/i.test(base.charAt(wanted.length));
}

/**
 * Captures webview lifecycle failures so an error report can say *why* a
 * page failed, not just that it did. X serves an error page with
 * `?failedScript=<name>` when a required script fails to load; the webview
 * events captured here are how we learn which script and why.
 *
 * Raw console message text is deliberately never stored: only the parsed
 * HTTP status / net error code and the (scrubbed) source URL. Note also that
 * `did-fail-provisional-load` is a `webContents` (main-process) event the
 * `<webview>` tag does not expose in Electron 44, so document load failures
 * are captured via `did-fail-load`.
 *
 * Every listener is wrapped so a diagnostic failure can never reach the
 * automation flow.
 */
export class WebviewDiagnostics {
  private entries: WebviewDiagnostic[] = [];
  private failedScriptName: string | null = null;
  private loadPhase: WebviewLoadPhase = "unknown";
  private webview: WebviewTag | null = null;
  private listeners: Array<{
    name: string;
    handler: (event: never) => void;
  }> = [];

  /**
   * Attach to a webview. Re-attaching detaches from the previous one and
   * starts a fresh capture, so a new session never inherits stale entries.
   */
  attach(webview: WebviewTag): void {
    this.detach();
    this.webview = webview;
    this.entries = [];
    this.failedScriptName = null;
    this.loadPhase = "unknown";

    this.listen("did-start-loading", (() => {
      this.loadPhase = "loading";
    }) as (event: never) => void);

    // A failed main-frame load is not "ready" just because loading stopped.
    const markReady = (() => {
      if (this.loadPhase !== "failed") {
        this.loadPhase = "ready";
      }
    }) as (event: never) => void;
    this.listen("did-stop-loading", markReady);
    this.listen("dom-ready", (() => {
      this.loadPhase = "ready";
    }) as (event: never) => void);

    this.listen("console-message", ((event: {
      level?: number;
      message?: string;
      line?: number;
      sourceId?: string;
    }) => {
      // 0 = verbose, 1 = info, 2 = warning, 3 = error
      if ((event.level ?? 0) < 3) return;
      const message = String(event.message ?? "");
      const entry: WebviewDiagnostic = {
        kind: "console-error",
        timestamp: new Date().toISOString(),
        sourceId: scrubUrl(String(event.sourceId ?? "")),
        line: Number(event.line ?? 0),
      };
      const status = /status of (\d{3})/.exec(message);
      if (status) {
        entry.httpStatus = Number(status[1]);
      }
      const netError = /net::([A-Za-z0-9_]+)/.exec(message);
      if (netError) {
        entry.netError = `net::${netError[1]}`;
      }
      this.push(entry);
    }) as (event: never) => void);

    this.listen("render-process-gone", ((event: {
      details?: { reason?: string; exitCode?: number };
    }) => {
      this.push({
        kind: "render-process-gone",
        timestamp: new Date().toISOString(),
        reason: sanitizeField(String(event.details?.reason ?? "unknown")),
        exitCode: Number(event.details?.exitCode ?? -1),
      });
    }) as (event: never) => void);

    const noteNavigation = ((event: { url?: string }) => {
      this.noteNavigation(event.url);
    }) as (event: never) => void;
    this.listen("did-navigate", noteNavigation);
    this.listen("did-navigate-in-page", noteNavigation);

    this.listen("did-fail-load", ((event: {
      errorCode: number;
      errorDescription: string;
      validatedURL: string;
      isMainFrame: boolean;
    }) => {
      this.push({
        kind: "load-failed",
        timestamp: new Date().toISOString(),
        url: scrubUrl(String(event.validatedURL ?? "")),
        errorCode: Number(event.errorCode ?? 0),
        errorDescription: sanitizeField(String(event.errorDescription ?? "")),
        isMainFrame: Boolean(event.isMainFrame),
      });
      if (event.isMainFrame) {
        this.loadPhase = "failed";
      }
      this.noteNavigation(event.validatedURL);
    }) as (event: never) => void);
  }

  /**
   * Detach from the webview, if any. The captured entries and the last
   * known load phase are kept, so an error report written after the webview
   * is torn down still carries the failure story it recorded.
   */
  detach(): void {
    if (this.webview) {
      for (const { name, handler } of this.listeners) {
        this.webview.removeEventListener(
          name as keyof HTMLElementEventMap,
          handler as never,
        );
      }
    }
    this.webview = null;
    this.listeners = [];
  }

  snapshot(): WebviewDiagnosticsSnapshot {
    return {
      entries: [...this.entries],
      failedScript: this.resolveFailedScript(),
      loadPhase: this.loadPhase,
    };
  }

  private listen(name: string, handler: (event: never) => void): void {
    if (!this.webview) return;
    const wrapped = ((event: unknown) => {
      try {
        (handler as (event: unknown) => void)(event);
      } catch {
        // Diagnostics must never break the automation flow.
      }
    }) as (event: never) => void;
    this.webview.addEventListener(
      name as keyof HTMLElementEventMap,
      wrapped as never,
    );
    this.listeners.push({ name, handler: wrapped });
  }

  private push(entry: WebviewDiagnostic): void {
    this.entries.push(entry);
    if (this.entries.length > MAX_DIAGNOSTIC_ENTRIES) {
      this.entries.shift();
    }
  }

  private noteNavigation(url: unknown): void {
    if (typeof url !== "string") return;
    try {
      new URL(url);
    } catch {
      return;
    }
    // A navigation to a page that does not name a failing script means any
    // previously seen failedScript belongs to an earlier page.
    this.failedScriptName = failedScriptFromUrl(url);
  }

  /**
   * Resolve what we know about the script X blamed. The `failedScript`
   * parameter usually carries only a bundle name ("vendor"), so the origin
   * comes from matching the name against console errors we captured, or from
   * the parameter itself when it is a full URL.
   */
  private resolveFailedScript(): FailedScriptDiagnostic | null {
    const raw = this.failedScriptName;
    if (!raw) return null;

    // Some error pages put the full script URL in the parameter.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      return {
        name: scrubUrl(raw),
        origin: classifyScriptOrigin(raw),
        scriptUrl: scrubUrl(raw),
      };
    }

    const name = sanitizeField(raw);
    const wanted = name.toLowerCase();
    // The most recent matching console error is the most likely culprit.
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.kind !== "console-error" || entry.sourceId === "") {
        continue;
      }
      if (!scriptNameMatches(scriptBasename(entry.sourceId), wanted)) {
        continue;
      }
      const resolved: FailedScriptDiagnostic = {
        name,
        origin: classifyScriptOrigin(entry.sourceId),
        scriptUrl: entry.sourceId,
      };
      if (entry.httpStatus !== undefined) {
        resolved.httpStatus = entry.httpStatus;
      }
      if (entry.netError !== undefined) {
        resolved.netError = entry.netError;
      }
      return resolved;
    }

    return { name, origin: "unknown" };
  }
}
