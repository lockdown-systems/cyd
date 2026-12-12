import type { XViewModel } from "../view_model";
import { TimeoutError, URLChangedError } from "../../BaseViewModel";
import { AutomationErrorType } from "../../../automation_errors";
import {
  diagnosticsField,
  formatError,
  formatErrorDetails,
} from "../../../util";
import { withRedirectContext } from "../redirect_context";
import {
  captureTimelineFingerprint,
  blockingReason,
  type TimelineFingerprint,
} from "./page_state";
import {
  indexTweetsHandleRateLimit,
  indexTweetsCheckForSomethingWrong,
  indexTweetsVerifyThereIsNoMore,
} from "./helpers_tweets";

// Shared helpers for indexing content

/**
 * What the parser made of the responses X returned for a timeline.
 *
 * - `saved`: tweets arrived and were saved.
 * - `empty`: X answered with a timeline that carries no tweets. The account
 *   really is empty, and the run should finish quietly.
 * - `unreadable`: X never answered with a timeline Cyd recognizes, or the
 *   tweets in it were in a shape Cyd could not read. Indistinguishable from
 *   success to the user, so it has to be reported.
 */
export type IndexContentOutcome = "saved" | "empty" | "unreadable";

/**
 * Everything the error report should know about a timeline Cyd could not
 * read. Built from the page and from the parser's own counters; carries no
 * page text, only counts, booleans and the ids of known blocking markers.
 */
export interface TimelineFailureReport {
  url: string;
  /**
   * blocked:<marker>   the page is a wall Cyd cannot get past
   * no_recognized_timeline_responses   nothing X served parsed as a timeline
   * no_saveable_tweet_entries          posts arrived but none could be saved
   */
  reason: string;
  expected: {
    operations: string[];
    shape: string;
  };
  recognizedResponses: number;
  tweetEntries: number;
  tweetsSaved: number;
  capturedResponses: number;
  seenOperations: string[];
  fingerprint: TimelineFingerprint;
}

const EXPECTED_SHAPE =
  "GraphQL response for a timeline operation, with a TimelineAddEntries instruction whose entries carry TimelineTweet post entries";

export async function timelineFailureReport(
  vm: XViewModel,
  options: {
    url: string;
    expectedOperations: string[];
    fingerprint?: TimelineFingerprint;
  },
): Promise<TimelineFailureReport> {
  const stats = await window.electron.X.indexTimelineStats(vm.account.id);
  const fingerprint =
    options.fingerprint ?? (await captureTimelineFingerprint(vm));
  const blocked = blockingReason(fingerprint);
  const reason = blocked
    ? `blocked:${blocked}`
    : stats.recognizedResponses > 0 &&
        stats.tweetsSaved === 0 &&
        stats.tweetEntries > 0
      ? "no_saveable_tweet_entries"
      : "no_recognized_timeline_responses";

  return {
    url: options.url,
    reason,
    expected: {
      operations: options.expectedOperations,
      shape: EXPECTED_SHAPE,
    },
    recognizedResponses: stats.recognizedResponses,
    tweetEntries: stats.tweetEntries,
    tweetsSaved: stats.tweetsSaved,
    capturedResponses: stats.capturedResponses ?? 0,
    seenOperations: stats.seenOperations ?? [],
    fingerprint,
  };
}

/**
 * Report a timeline Cyd could not read. When the fingerprint says the page is
 * a blocking page (a sign-in wall, a "Something went wrong" page, …) that
 * error type is used instead of the plain unreadable one, because the two
 * need different things from whoever reads the report.
 */
export async function reportTimelineFailure(
  vm: XViewModel,
  errorTypes: {
    unreadable: AutomationErrorType;
    blocked: AutomationErrorType;
  },
  options: {
    url: string;
    expectedOperations: string[];
    fingerprint?: TimelineFingerprint;
  },
): Promise<TimelineFailureReport> {
  const report = await timelineFailureReport(vm, options);
  const blocked = blockingReason(report.fingerprint);
  await vm.error(blocked ? errorTypes.blocked : errorTypes.unreadable, report, {
    currentURL: vm.webview?.getURL(),
  });
  return report;
}

export async function indexContentCheckOutcome(
  vm: XViewModel,
): Promise<IndexContentOutcome> {
  const stats = await window.electron.X.indexTimelineStats(vm.account.id);
  vm.log("indexContentCheckOutcome", stats);

  if (stats.recognizedResponses == 0) {
    return "unreadable";
  }
  if (stats.tweetEntries == 0) {
    return "empty";
  }
  if (stats.tweetsSaved == 0) {
    return "unreadable";
  }
  return "saved";
}

export interface IndexContentLoadResult {
  // Content appeared on the page
  loaded: boolean;
  // An automation error was raised, so the job is over
  errorTriggered: boolean;
  // A rate limit was waited out, so the route is worth another try
  rateLimited: boolean;
}

/**
 * Wait for content to appear on the timeline that is already loaded.
 * @param vm - XViewModel instance
 * @param selector - Selector to wait for
 * @param errorTypeURLChanged - Error type for URL changed
 * @param errorTypeOther - Error type for other errors
 */
export async function indexContentWaitForInitialLoad(
  vm: XViewModel,
  selector: string,
  errorTypeURLChanged: AutomationErrorType,
  errorTypeOther: AutomationErrorType,
): Promise<IndexContentLoadResult> {
  try {
    await vm.waitForSelector(selector);
    return { loaded: true, errorTriggered: false, rateLimited: false };
  } catch (e) {
    vm.log("indexContentWaitForInitialLoad", [`selector never appeared`, e]);
    if (e instanceof TimeoutError) {
      // Were we rate limited?
      vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
      if (vm.rateLimitInfo.isRateLimited) {
        await vm.waitForRateLimit();
        return { loaded: false, errorTriggered: false, rateLimited: true };
      }

      // Nothing rendered. Whether that means the account is empty or that
      // something is wrong is for the caller to decide, from what X returned.
      await vm.waitForLoadingToFinish();
      return { loaded: false, errorTriggered: false, rateLimited: false };
    } else if (e instanceof URLChangedError) {
      const newURL = vm.webview?.getURL();
      await vm.error(
        errorTypeURLChanged,
        withRedirectContext(
          {
            newURL: newURL,
            error: formatError(e as Error),
          },
          e,
        ),
        {
          currentURL: vm.webview?.getURL(),
        },
      );
      return { loaded: false, errorTriggered: true, rateLimited: false };
    } else {
      await vm.error(
        errorTypeOther,
        {
          error: formatError(e as Error),
        },
        {
          currentURL: vm.webview?.getURL(),
        },
      );
      return { loaded: false, errorTriggered: true, rateLimited: false };
    }
  }
}

/**
 * Handle rate limit during scrolling
 * @param vm - XViewModel instance
 * @param failureStateKey - Key in FailureState enum
 * @returns {shouldContinue, shouldBreak}
 */
export async function indexContentProcessRateLimit(
  vm: XViewModel,
  failureStateKey: string,
): Promise<{ shouldContinue: boolean; shouldBreak: boolean }> {
  vm.log("indexContentProcessRateLimit", ["rate limited", vm.progress]);

  await vm.sleep(500);
  await vm.scrollToBottom();
  await vm.waitForRateLimit();

  if (!(await indexTweetsHandleRateLimit(vm))) {
    await window.electron.X.setConfig(vm.account.id, failureStateKey, "true");
    return { shouldContinue: false, shouldBreak: true };
  }

  await vm.sleep(500);
  vm.log("indexContentProcessRateLimit", ["finished waiting for rate limit"]);
  return { shouldContinue: true, shouldBreak: false };
}

/**
 * Parse content from the current page
 * @param vm - XViewModel instance
 * @param jobIndex - Current job index
 * @param errorType - Error type to use if parsing fails
 * @returns {success, errorTriggered}
 */
export async function indexContentParsePage(
  vm: XViewModel,
  jobIndex: number,
  errorType: AutomationErrorType,
): Promise<{ success: boolean; errorTriggered: boolean }> {
  try {
    vm.progress = await window.electron.X.indexParseTweets(vm.account.id);
    vm.log("indexContentParsePage", ["parsed content", vm.progress]);
  } catch (e) {
    const latestResponseData = await window.electron.X.getLatestResponseData(
      vm.account.id,
    );
    const details = formatErrorDetails(e);
    const errorText = [details.message, details.stack]
      .filter(Boolean)
      .join("\n\n");
    await vm.error(
      errorType,
      {
        error: errorText || formatError(e as Error),
        ...diagnosticsField(details),
      },
      {
        latestResponseData: latestResponseData,
        currentURL: vm.webview?.getURL(),
      },
      false,
      e,
    );
    return { success: false, errorTriggered: true };
  }
  vm.jobs[jobIndex].progressJSON = JSON.stringify(vm.progress);
  await window.electron.X.updateJob(
    vm.account.id,
    JSON.stringify(vm.jobs[jobIndex]),
  );
  return { success: true, errorTriggered: false };
}

/**
 * Check if content indexing is complete
 * @param vm - XViewModel instance
 * @param jobIndex - Current job index
 * @param moreToScroll - Whether there's more to scroll
 * @param progressKey - Key to update in progress
 * @param failureStateKey - Key in FailureState enum
 * @param errorTypeVerify - Error type for verification errors
 * @returns {isComplete, errorTriggered, shouldContinue}
 */
export async function indexContentCheckCompletion(
  vm: XViewModel,
  jobIndex: number,
  moreToScroll: boolean,
  progressKey: string,
  failureStateKey: string,
  errorTypeVerify: AutomationErrorType,
): Promise<{
  isComplete: boolean;
  errorTriggered: boolean;
  shouldContinue: boolean;
}> {
  if (await window.electron.X.indexIsThereMore(vm.account.id)) {
    // More content to index
    if (!moreToScroll) {
      await vm.sleep(500);
      await vm.scrollUp(2000);
    }
    return { isComplete: false, errorTriggered: false, shouldContinue: true };
  }

  // Verify we're actually done
  let verifyResult = true;
  try {
    verifyResult = await indexTweetsVerifyThereIsNoMore(vm);
  } catch (e) {
    const latestResponseData = await window.electron.X.getLatestResponseData(
      vm.account.id,
    );
    await vm.error(
      errorTypeVerify,
      {
        error: formatError(e as Error),
      },
      {
        latestResponseData: latestResponseData,
        currentURL: vm.webview?.getURL(),
      },
    );
    return { isComplete: false, errorTriggered: true, shouldContinue: false };
  }

  if (verifyResult) {
    // Truly done
    (vm.progress as Record<string, unknown>)[progressKey] = true;
    await vm.syncProgress();
    await window.electron.X.setConfig(vm.account.id, failureStateKey, "false");
    return { isComplete: true, errorTriggered: false, shouldContinue: false };
  }

  // Not done yet, update and continue
  vm.jobs[jobIndex].progressJSON = JSON.stringify(vm.progress);
  await window.electron.X.updateJob(
    vm.account.id,
    JSON.stringify(vm.jobs[jobIndex]),
  );
  return { isComplete: false, errorTriggered: false, shouldContinue: true };
}

/**
 * How many consecutive post-parse checks may pass with no new entries and no
 * new saved tweets before the loop concludes X is not going to give up
 * anything more. Without this, a timeline X serves that Cyd cannot read
 * scrolls forever: the posts are on screen, no response ever matches, and
 * the "end of the timeline" signal never arrives. Three is enough to absorb
 * a sparse page or two; a timeline that never yields anything new will not
 * change its mind on the fourth try either.
 */
const UNRECOGNIZED_ITERATION_LIMIT = 3;

interface UnrecognizedStreak {
  streak: number;
  entries: number;
  saved: number;
}

// Per-vm streak state, so separate accounts and test instances never share it.
const unrecognizedStreaks = new WeakMap<XViewModel, UnrecognizedStreak>();

export function resetUnrecognizedTimelineGuard(vm: XViewModel): void {
  unrecognizedStreaks.delete(vm);
}

// True once the page has stopped yielding anything new across enough checks
// that scrolling further cannot help.
async function timelineStoppedYielding(vm: XViewModel): Promise<boolean> {
  const stats = await window.electron.X.indexTimelineStats(vm.account.id);
  const progress = stats.tweetEntries + stats.tweetsSaved;
  const streak = unrecognizedStreaks.get(vm);
  if (!streak || progress > streak.entries + streak.saved) {
    unrecognizedStreaks.set(vm, {
      streak: 0,
      entries: stats.tweetEntries,
      saved: stats.tweetsSaved,
    });
    return false;
  }
  streak.streak += 1;
  return streak.streak >= UNRECOGNIZED_ITERATION_LIMIT;
}

/**
 * Process a single iteration of the content indexing loop
 * @param vm - XViewModel instance
 * @param jobIndex - Current job index
 * @param config - Configuration object with keys for progress, errors, etc.
 * @returns {shouldContinue, errorTriggered}
 */
export async function indexContentProcessIteration(
  vm: XViewModel,
  jobIndex: number,
  config: {
    failureStateKey: string;
    parseErrorType: AutomationErrorType;
    verifyErrorType: AutomationErrorType;
    progressKey: string;
    // What to report when the timeline yields nothing recognizable
    unreadableErrorType: AutomationErrorType;
    blockedErrorType: AutomationErrorType;
    expectedOperations: string[];
    routeUrl: string;
  },
): Promise<{ shouldContinue: boolean; errorTriggered: boolean }> {
  await vm.waitForPause();

  // Scroll to bottom
  await window.electron.X.resetRateLimitInfo(vm.account.id);
  let moreToScroll = await vm.scrollToBottom();

  // Check for rate limit
  vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
  if (vm.rateLimitInfo.isRateLimited) {
    const rateResult = await indexContentProcessRateLimit(
      vm,
      config.failureStateKey,
    );
    if (!rateResult.shouldContinue) {
      return { shouldContinue: false, errorTriggered: false };
    }
    moreToScroll = true;
    return { shouldContinue: true, errorTriggered: false };
  }

  // Parse content
  const parseResult = await indexContentParsePage(
    vm,
    jobIndex,
    config.parseErrorType,
  );
  if (!parseResult.success) {
    return { shouldContinue: false, errorTriggered: true };
  }

  // X also reports rate limits inside responses that look successful, which
  // the parser notices rather than the status code. Back off for those too.
  vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
  if (vm.rateLimitInfo.isRateLimited) {
    const rateResult = await indexContentProcessRateLimit(
      vm,
      config.failureStateKey,
    );
    if (!rateResult.shouldContinue) {
      return { shouldContinue: false, errorTriggered: false };
    }
    return { shouldContinue: true, errorTriggered: false };
  }

  // The timeline has yielded nothing new in several checks in a row. X is
  // serving a page the parser cannot read, and scrolling more will not fix
  // it. Say so, with enough detail to tell a changed X from a blocked one.
  if (await timelineStoppedYielding(vm)) {
    vm.log("indexContentProcessIteration", [
      "timeline stopped yielding anything recognizable, giving up",
    ]);
    await reportTimelineFailure(
      vm,
      {
        unreadable: config.unreadableErrorType,
        blocked: config.blockedErrorType,
      },
      {
        url: config.routeUrl,
        expectedOperations: config.expectedOperations,
      },
    );
    return { shouldContinue: false, errorTriggered: true };
  }

  // Check if we're done
  const completionResult = await indexContentCheckCompletion(
    vm,
    jobIndex,
    moreToScroll,
    config.progressKey,
    config.failureStateKey,
    config.verifyErrorType,
  );
  if (!completionResult.shouldContinue) {
    return {
      shouldContinue: false,
      errorTriggered: completionResult.errorTriggered,
    };
  }

  // Check for "Something went wrong" message
  await indexTweetsCheckForSomethingWrong(vm);

  return { shouldContinue: true, errorTriggered: false };
}
