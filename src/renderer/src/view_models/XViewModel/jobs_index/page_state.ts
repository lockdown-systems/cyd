/**
 * What X served instead of a timeline.
 *
 * When the timeline requests never arrive — or arrive as something Cyd
 * doesn't recognize — the old failure mode was a job that scrolled forever
 * or a bare "TimelineUnreadable" with no clue why. This fingerprints the
 * page: counts and booleans and the ids of known blocking markers, and
 * nothing else. No page text, no cookies, no tokens — nothing a user would
 * not expect in an error report.
 */
import type { XViewModel } from "../view_model";

export interface TimelineFingerprint {
  // URL the webview was on. Cyd reports already carry the URL; this keeps
  // the fingerprint self-contained for the cases where the report is read
  // without its context.
  url: string;
  // Posts visible as articles — the sign that content rendered but the
  // timeline requests still did not reach the parser.
  articles: number;
  sectionArticles: number;
  cellInnerDivs: number;
  emptyState: boolean;
  // Ids of the blocking markers this page matched, e.g. "login_wall".
  markers: string[];
}

export const EMPTY_FINGERPRINT: TimelineFingerprint = {
  url: "",
  articles: 0,
  sectionArticles: 0,
  cellInnerDivs: 0,
  emptyState: false,
  markers: [],
};

// Blocking markers, matched case-insensitively against the page's visible
// text with whitespace collapsed and apostrophes normalized. Every marker
// here describes a page whose whole purpose is to stop the reader — never a
// string that could appear inside a rendered timeline. The counts guard in
// blockingReason enforces that too.
const BLOCK_MARKERS: Record<string, string[]> = {
  // X's signed-out wall: "Log in or sign up for X", onboarding at
  // /i/jf/onboarding, and the "These posts are protected" variant.
  login_wall: [
    "log in or sign up",
    "log in to x",
    "sign in to x",
    "log in with username or email",
    "continue with phone",
    "continue with apple",
    "email or username",
    "these posts are protected",
    "continue to x",
  ],
  // X's "Something went wrong" error page, with its retry button.
  something_went_wrong: ["something went wrong"],
  // A rate-limit page served instead of the timeline. (A 429 on an
  // individual request is handled elsewhere; this is the page-level one.)
  rate_limit: [
    "rate limit",
    "rate-limited",
    "rate limited",
    "too many requests",
  ],
  // Consent walls. Common in the EU; X occasionally interposes one before
  // the app renders anything.
  consent: [
    "accept all cookies",
    "accept cookies",
    "we use cookies",
    "cookie policy",
  ],
  account_suspended: [
    "account is suspended",
    "account has been suspended",
    "account is locked",
    "account has been locked",
  ],
  account_not_found: [
    "this account doesn't exist",
    "this account does not exist",
    "this page doesn't exist",
  ],
};

const MAX_TEXT_SCAN = 30000;

// The JS evaluated inside the webview. Returns only counts, booleans, and
// marker ids — never page text.
const FINGERPRINT_JS = `
(() => {
  const text = (document.body?.innerText || "")
    .toLowerCase()
    .replace(/[\\u2018\\u2019]/g, "'")
    .replace(/\\s+/g, " ")
    .slice(0, ${MAX_TEXT_SCAN});
  const MARKERS = ${JSON.stringify(BLOCK_MARKERS)};
  const markers = [];
  for (const [id, needles] of Object.entries(MARKERS)) {
    if (needles.some((n) => text.includes(n))) markers.push(id);
  }
  return {
    url: location.href,
    articles: document.querySelectorAll('article[data-testid="tweet"]').length,
    sectionArticles: document.querySelectorAll("section article").length,
    cellInnerDivs: document.querySelectorAll('div[data-testid="cellInnerDiv"]').length,
    emptyState: !!document.querySelector('div[data-testid="emptyState"]'),
    markers,
  };
})()
`;

// Scan the page and summarize it. Falls back to an empty fingerprint when
// the webview cannot be evaluated — a missing fingerprint must never turn
// into a false "blocked" verdict, only a less informative report.
export async function captureTimelineFingerprint(
  vm: XViewModel,
): Promise<TimelineFingerprint> {
  try {
    const result = await vm.safeExecuteJavaScript<Partial<TimelineFingerprint>>(
      FINGERPRINT_JS,
      "captureTimelineFingerprint",
    );
    if (!result.success || !result.value) {
      return { ...EMPTY_FINGERPRINT, url: safeUrl(vm) };
    }
    const v = result.value;
    return {
      url: typeof v.url === "string" ? v.url : "",
      articles: Number(v.articles) || 0,
      sectionArticles: Number(v.sectionArticles) || 0,
      cellInnerDivs: Number(v.cellInnerDivs) || 0,
      emptyState: !!v.emptyState,
      markers: Array.isArray(v.markers)
        ? v.markers.filter((m): m is string => typeof m === "string")
        : [],
    };
  } catch {
    return { ...EMPTY_FINGERPRINT, url: safeUrl(vm) };
  }
}

function safeUrl(vm: XViewModel): string {
  try {
    return vm.webview?.getURL() ?? "";
  } catch {
    return "";
  }
}

/**
 * Which blocking page, if any, is this? A page with posts visible is never a
 * blocking page — marker strings can appear inside someone's post text, so
 * markers only count when nothing rendered and the empty state is absent.
 */
export function blockingReason(
  fingerprint: TimelineFingerprint,
): string | null {
  if (fingerprint.articles > 0 || fingerprint.sectionArticles > 0) {
    return null;
  }
  if (fingerprint.emptyState) {
    return null;
  }
  return fingerprint.markers[0] ?? null;
}
