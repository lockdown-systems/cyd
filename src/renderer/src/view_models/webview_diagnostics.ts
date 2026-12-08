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
      message: string;
      sourceId: string;
      line: number;
      httpStatus?: number;
    };

export interface FailedScriptDiagnostic {
  name: string;
  origin: FailedScriptOrigin;
  scriptUrl?: string;
  httpStatus?: number;
}

export interface WebviewDiagnosticsSnapshot {
  entries: WebviewDiagnostic[];
  failedScript: FailedScriptDiagnostic | null;
}

/** Keep in step with the cap on the in-memory log buffer in BaseViewModel. */
export const MAX_DIAGNOSTIC_ENTRIES = 20;

/**
 * Classify where a script URL is served from: `x` for x.com/twitter.com,
 * `cdn` for X's CDN (*.twimg.com), `app` for app-internal assets (file URLs,
 * or a localhost dev server), and `unknown` for anything else.
 */
export function classifyScriptOrigin(url: string): FailedScriptOrigin {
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
export function failedScriptFromUrl(url: string): string | null {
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
 * Captures webview lifecycle failures so an error report can say *why* a
 * page failed, not just that it did. X serves an error page with
 * `?failedScript=<name>` when a required script fails to load; the webview
 * events captured here are how we learn which script and why.
 *
 * Every listener is wrapped so a diagnostic failure can never reach the
 * automation flow.
 */
export class WebviewDiagnostics {
  private entries: WebviewDiagnostic[] = [];
  private failedScriptName: string | null = null;
  private webview: WebviewTag | null = null;
  private listeners: Array<{
    name: string;
    handler: (event: never) => void;
  }> = [];

  /** Attach to a webview. Re-attaching detaches from the previous one. */
  attach(webview: WebviewTag): void {
    this.detach();
    this.webview = webview;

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
        message,
        sourceId: String(event.sourceId ?? ""),
        line: Number(event.line ?? 0),
      };
      const status = /status of (\d{3})/.exec(message);
      if (status) {
        (entry as { httpStatus?: number }).httpStatus = Number(status[1]);
      }
      this.push(entry);
    }) as (event: never) => void);

    this.listen("render-process-gone", ((event: {
      details?: { reason?: string; exitCode?: number };
    }) => {
      this.push({
        kind: "render-process-gone",
        timestamp: new Date().toISOString(),
        reason: String(event.details?.reason ?? "unknown"),
        exitCode: Number(event.details?.exitCode ?? -1),
      });
    }) as (event: never) => void);

    this.listen("did-navigate", ((event: { url?: string }) => {
      this.noteUrl(event.url);
    }) as (event: never) => void);

    this.listen("did-navigate-in-page", ((event: { url?: string }) => {
      this.noteUrl(event.url);
    }) as (event: never) => void);

    this.listen("did-fail-load", ((event: {
      errorCode: number;
      errorDescription: string;
      validatedURL: string;
      isMainFrame: boolean;
    }) => {
      this.push({
        kind: "load-failed",
        timestamp: new Date().toISOString(),
        url: String(event.validatedURL ?? ""),
        errorCode: Number(event.errorCode ?? 0),
        errorDescription: String(event.errorDescription ?? ""),
        isMainFrame: Boolean(event.isMainFrame),
      });
      this.noteUrl(event.validatedURL);
    }) as (event: never) => void);
  }

  /** Detach from the webview, if any. Entries are kept. */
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

  /** Forget everything captured so far. */
  clear(): void {
    this.entries = [];
    this.failedScriptName = null;
  }

  snapshot(): WebviewDiagnosticsSnapshot {
    return {
      entries: [...this.entries],
      failedScript: this.resolveFailedScript(),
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

  private noteUrl(url: unknown): void {
    if (typeof url !== "string") return;
    const name = failedScriptFromUrl(url);
    if (name) {
      this.failedScriptName = name;
    }
  }

  /**
   * Resolve what we know about the script X blamed. The `failedScript`
   * parameter usually carries only a bundle name ("vendor"), so the origin
   * comes from matching the name against console errors we captured, or from
   * the parameter itself when it is a full URL.
   */
  private resolveFailedScript(): FailedScriptDiagnostic | null {
    const name = this.failedScriptName;
    if (!name) return null;

    // Some error pages put the full script URL in the parameter.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) {
      return { name, origin: classifyScriptOrigin(name), scriptUrl: name };
    }

    const wanted = name.toLowerCase();
    const match = this.entries.find(
      (entry) =>
        entry.kind === "console-error" &&
        entry.sourceId !== "" &&
        scriptBasename(entry.sourceId).includes(wanted),
    );
    if (match && match.kind === "console-error") {
      const resolved: FailedScriptDiagnostic = {
        name,
        origin: classifyScriptOrigin(match.sourceId),
        scriptUrl: match.sourceId,
      };
      if (match.httpStatus !== undefined) {
        resolved.httpStatus = match.httpStatus;
      }
      return resolved;
    }

    return { name, origin: "unknown" };
  }
}
