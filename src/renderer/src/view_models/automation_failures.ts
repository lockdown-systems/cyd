/**
 * Failures raised while driving a platform through an embedded browser. They
 * are ordinary errors with no webview in them, so the jobs that catch them can
 * live anywhere.
 */

export class TimeoutError extends Error {
  constructor(selector: string) {
    super(`Timeout waiting for selector: ${selector}`);
    this.name = "TimeoutError";
  }
}

/**
 * Structured, redacted diagnostic context attached to a URLChangedError. It is
 * carried on the error itself so any reporting path can include it without
 * knowing the platform details. No account identifiers, query strings, or
 * page copy may appear here.
 */
export interface RedirectContext {
  /** The view-model state the run was in when the URL changed (e.g. "Login", "RunJobs"). */
  state: string;
  /** Where Cyd tried to go, redacted to a path with no query string and no handle-like segments. */
  expectedRoute: string;
  /** Coarse classification of where the platform actually landed the user (e.g. "security", "premium", "profile"). Never the raw URL. */
  actualRouteClass: string;
  /** Best-effort detection of a visible security/verification interstitial. Detection only; nothing was clicked. */
  hasVisibleSecurityPrompt: boolean;
  /** Whether the login flow had reached the post-login point when the redirect happened. */
  loginCompleted: boolean;
  /** Whether the viewer-user GraphQL call had completed at the time of the redirect. */
  viewerFetched: boolean;
}

export class URLChangedError extends Error {
  redirectContext?: RedirectContext;

  constructor(
    oldURL: string,
    newURL: string,
    validURLs: string[] = [],
    redirectContext?: RedirectContext,
  ) {
    let errorMessage = `URL changed from ${oldURL} to ${newURL}`;
    if (validURLs.length > 0) {
      errorMessage += ` (valid URLs: ${validURLs.join(", ")})`;
    }
    super(errorMessage);
    this.name = "URLChangedError";
    this.redirectContext = redirectContext;
  }
}

export class InternetDownError extends Error {
  constructor() {
    super(`Internet connection is down`);
    this.name = "InternetDownError";
  }
}
