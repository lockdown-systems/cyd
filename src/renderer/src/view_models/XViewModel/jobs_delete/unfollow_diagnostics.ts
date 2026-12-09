import type { XViewModel } from "../view_model";

/**
 * Step of the unfollow flow that failed. X's confirmation flow is:
 * hover the Following button → click it → confirm in the sheet.
 */
export type UnfollowStep =
  "mouseover" | "click-unfollow" | "wait-for-confirm" | "click-confirm";

export interface UnfollowStepDiagnostics {
  step: UnfollowStep;
  selector: string;
  /** Whether the selector matched anything at the moment of failure.
   *  null when the check itself failed (e.g. webview gone). */
  elementFound: boolean | null;
  // An X interstitial (subscription/premium upsell) may be what is blocking
  // the confirmation sheet. Best-effort: detected from visible dialog-like
  // elements' text, never from raw user content.
  interstitialVisible: boolean;
  interstitialKind: "subscription" | "unknown" | null;
  interstitialProbeError?: boolean;
}

// Selectors for the dialog-like containers X shows over the page: the
// "confirmation sheet" and any upsell dialogs. Heuristic, not guaranteed.
const INTERSTITIAL_SELECTORS = [
  '[role="dialog"]',
  '[data-testid="sheetDialog"]',
  '[data-testid="confirmationSheet"]',
].join(", ");

/**
 * Best-effort look at whether an interstitial is covering the page right
 * now, and whether its text looks like a subscription upsell. Never throws:
 * diagnostics must not break the flow they observe.
 */
export async function detectInterstitial(
  vm: XViewModel,
): Promise<
  Pick<
    UnfollowStepDiagnostics,
    "interstitialVisible" | "interstitialKind" | "interstitialProbeError"
  >
> {
  const webview = vm.getWebview?.();
  if (!webview) {
    return { interstitialVisible: false, interstitialKind: null };
  }
  try {
    const result = await webview.executeJavaScript(`
      (() => {
        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none") {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const dialogs = Array.from(document.querySelectorAll(${JSON.stringify(
          INTERSTITIAL_SELECTORS,
        )})).filter(isVisible);
        if (dialogs.length === 0) {
          return { interstitialVisible: false, interstitialKind: null };
        }
        const text = dialogs
          .map((el) => el.textContent || "")
          .join(" ")
          .toLowerCase()
          .slice(0, 2000);
        const looksSubscription = /subscribe|subscription|premium|upgrade|paid/.test(text);
        return {
          interstitialVisible: true,
          interstitialKind: looksSubscription ? "subscription" : "unknown",
        };
      })();
    `);
    if (
      result &&
      typeof result === "object" &&
      typeof result.interstitialVisible === "boolean"
    ) {
      return {
        interstitialVisible: result.interstitialVisible,
        interstitialKind:
          result.interstitialKind === "subscription" ||
          result.interstitialKind === "unknown"
            ? result.interstitialKind
            : null,
      };
    }
    return { interstitialVisible: false, interstitialKind: null };
  } catch {
    return {
      interstitialVisible: false,
      interstitialKind: null,
      interstitialProbeError: true,
    };
  }
}

/**
 * Build the diagnostics payload for a failed step: what we tried, at what
 * selector, whether the element still exists, and whether an interstitial was
 * covering the page at the time.
 */
export async function unfollowStepDiagnostics(
  vm: XViewModel,
  step: UnfollowStep,
  selector: string,
): Promise<UnfollowStepDiagnostics> {
  // Whether the selector still matched anything at the moment of failure;
  // null when the check itself failed (e.g. webview gone).
  let found: boolean | null;
  try {
    found = (await vm.countSelectorsFound(selector)) > 0;
  } catch {
    found = null;
  }
  const interstitial = await detectInterstitial(vm);
  return {
    step,
    selector,
    elementFound: found,
    ...interstitial,
  };
}
