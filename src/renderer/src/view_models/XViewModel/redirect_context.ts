/**
 * Builds the redacted `RedirectContext` attached to URLChangedError.
 *
 * X sometimes redirects the embedded browser somewhere other than the route
 * Cyd asked for. When that happens we report a structured classification of
 * where the browser landed instead of the raw URL, which can contain account
 * identifiers. Everything in this module is built to be safe to ship in an
 * error report: no handles, no query strings, no page copy.
 */
import { URLChangedError } from "../automation_failures";
import type { RedirectContext } from "../automation_failures";

export type RouteClass =
  | "home"
  | "login"
  | "security"
  | "premium"
  | "onboarding"
  | "account-access"
  | "notifications"
  | "messages"
  | "search"
  | "explore"
  | "bookmarks"
  | "settings"
  | "profile"
  | "root"
  | "blank"
  | "unknown";

// Path segments that are static parts of X's own routes, never a handle.
const STATIC_SEGMENTS = new Set([
  "i",
  "home",
  "login",
  "flow",
  "jf",
  "onboarding",
  "web",
  "account",
  "access",
  "security",
  "verify",
  "verification",
  "premium",
  "premium_sign_up",
  "notifications",
  "messages",
  "search",
  "explore",
  "bookmarks",
  "settings",
  "compose",
  "hashtags",
  "intent",
  "i2",
  "communities",
  "hashtag",
  // Profile sub-routes. A handle could itself be the word "following", but in
  // the position after a handle it is a sub-route keyword, not an identity.
  "reposts",
  "following",
  "followers",
  "with_replies",
  "likes",
  "media",
  "highlights",
  "articles",
]);

const HANDLE_PATTERN = /^[a-z0-9_]{1,15}$/i;

function isHandleLike(segment: string): boolean {
  return (
    HANDLE_PATTERN.test(segment) && !STATIC_SEGMENTS.has(segment.toLowerCase())
  );
}

function parseURL(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function pathSegments(url: string): string[] {
  const parsed = parseURL(url);
  if (!parsed) {
    return [];
  }
  return parsed.pathname.split("/").filter((segment) => segment.length > 0);
}

/**
 * Classify an X URL into a coarse route class. Operates on the pathname only;
 * query strings and fragments are ignored. Returns "blank" for unparseable or
 * about:blank-like URLs and "unknown" when nothing matches.
 */
export function classifyRoute(url: string): RouteClass {
  const trimmed = (url || "").trim();
  if (trimmed === "" || trimmed === "about:blank") {
    return "blank";
  }
  const parsed = parseURL(trimmed);
  if (!parsed) {
    return "blank";
  }
  if (parsed.protocol === "about:" || parsed.protocol === "data:") {
    return "blank";
  }

  const segments = pathSegments(trimmed).map((segment) =>
    segment.toLowerCase(),
  );

  if (segments.length === 0) {
    return "root";
  }

  const [first, second] = segments;

  if (first === "home") {
    return "home";
  }
  if (first === "login") {
    return "login";
  }
  if (first === "i" && second === "flow") {
    // X's login flow lives under /i/flow/login
    return "login";
  }
  if (first.includes("premium") || (second ?? "").includes("premium")) {
    return "premium";
  }
  if (first === "i" && second === "jf") {
    return "onboarding";
  }
  if (segments.some((segment) => segment.includes("onboarding"))) {
    return "onboarding";
  }
  if (
    segments.some(
      (segment) =>
        segment === "security" ||
        segment === "verify" ||
        segment === "verification",
    )
  ) {
    return "security";
  }
  if (first === "account" && (second === "access" || second === undefined)) {
    return "account-access";
  }
  if (first === "notifications") {
    return "notifications";
  }
  if (first === "messages") {
    return "messages";
  }
  if (first === "search") {
    return "search";
  }
  if (first === "explore") {
    return "explore";
  }
  if (first === "bookmarks") {
    return "bookmarks";
  }
  if (first === "i" && second === "bookmarks") {
    return "bookmarks";
  }
  if (first === "settings") {
    return "settings";
  }

  // Profile: /<handle> with an optional known sub-route like /following
  if (isHandleLike(segments[0])) {
    if (
      segments.length <= 2 &&
      segments.slice(1).every((segment) => STATIC_SEGMENTS.has(segment))
    ) {
      return "profile";
    }
  }

  return "unknown";
}

/**
 * Redact a URL to its pathname with handle-like segments replaced by
 * "<handle>". No origin, query string, or fragment is kept. Returns a stable
 * placeholder for URLs that cannot be parsed.
 */
export function redactRoutePath(url: string): string {
  const parsed = parseURL(url || "");
  if (!parsed) {
    return "<unparseable>";
  }
  if (parsed.protocol === "about:" || parsed.protocol === "data:") {
    return `${parsed.protocol}//<redacted>`;
  }
  const segments = pathSegments(url);
  if (segments.length === 0) {
    return "/";
  }
  const redacted = segments.map((segment) =>
    isHandleLike(segment) ? "<handle>" : segment.toLowerCase(),
  );
  return `/${redacted.join("/")}`;
}

export interface BuildRedirectContextArgs {
  state: string;
  expectedURL: string;
  actualURL: string;
  hasVisibleSecurityPrompt: boolean;
  loginCompleted: boolean;
  viewerFetched: boolean;
}

/**
 * Build the redirectContext object for an error report. Guaranteed to contain
 * no handles, query strings, or page copy.
 */
export function buildRedirectContext(
  args: BuildRedirectContextArgs,
): RedirectContext {
  return {
    state: args.state,
    expectedRoute: redactRoutePath(args.expectedURL),
    actualRouteClass: classifyRoute(args.actualURL),
    hasVisibleSecurityPrompt: args.hasVisibleSecurityPrompt,
    loginCompleted: args.loginCompleted,
    viewerFetched: args.viewerFetched,
  };
}

/**
 * Extract the redirectContext carried by an error iff it is a URLChangedError
 * that was built with one. Returns undefined otherwise, so reports for other
 * failures are unchanged.
 */
export function redirectContextOf(e: unknown): RedirectContext | undefined {
  if (e instanceof URLChangedError) {
    return e.redirectContext;
  }
  return undefined;
}

/**
 * Merge redirectContext (when present) into an error report's report data.
 * A no-op for any other error.
 */
export function withRedirectContext<T extends Record<string, unknown>>(
  data: T,
  e: unknown,
): T & { redirectContext?: RedirectContext } {
  const redirectContext = redirectContextOf(e);
  if (!redirectContext) {
    return data;
  }
  return { ...data, redirectContext };
}

// Substrings that suggest the page is a security or verification interstitial.
// Detection only - these are never reported, only used to set a boolean.
const SECURITY_PROMPT_MARKERS = [
  "unusual activity",
  "suspicious activity",
  "verify your identity",
  "verify your account",
  "verify it's you",
  "security check",
  "security verification",
  "confirm it's you",
  "confirm your identity",
  "account locked",
  "unauthorized access",
];

/**
 * Does this page text (title + body, already extracted) look like a security
 * or verification interstitial? Case-insensitive substring match.
 */
export function looksLikeSecurityPrompt(pageText: string): boolean {
  const text = pageText.toLowerCase();
  return SECURITY_PROMPT_MARKERS.some((marker) => text.includes(marker));
}

// Returns the page's title + first chunk of body text. Runs inside the
// webview; the result stays in memory and is never reported.
const SECURITY_PROMPT_TEXT_PROBE = `(() => (document.title + " " + (document.body ? document.body.innerText.slice(0, 5000) : "")))()`;

/**
 * Best-effort, read-only probe for a visible security/verification prompt.
 * Never clicks or dismisses anything, never returns page text. Returns false
 * on any failure.
 */
export async function detectVisibleSecurityPrompt(
  execute: (code: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    const result = await execute(SECURITY_PROMPT_TEXT_PROBE);
    return typeof result === "string" && looksLikeSecurityPrompt(result);
  } catch {
    return false;
  }
}
