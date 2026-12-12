// Re-export all functions from the modular structure

// Helper functions for tweet-specific operations
export {
  indexTweetsHandleRateLimit,
  indexTweetsCheckForSomethingWrong,
  indexTweetsVerifyThereIsNoMore,
} from "./helpers_tweets";

// Helper functions for archive operations
export { archiveSaveTweet } from "./helpers_archive";

// Shared helper functions for indexing content
export {
  indexContentCheckOutcome,
  indexContentWaitForInitialLoad,
  indexContentProcessRateLimit,
  indexContentParsePage,
  indexContentCheckCompletion,
  indexContentProcessIteration,
  timelineFailureReport,
  reportTimelineFailure,
  resetUnrecognizedTimelineGuard,
} from "./helpers_shared";

// Page-state fingerprinting for timeline failures
export {
  captureTimelineFingerprint,
  blockingReason,
  EMPTY_FINGERPRINT,
} from "./page_state";
export type { TimelineFingerprint } from "./page_state";

// Job functions - currently still in parent jobs_index.ts
// These will be split into separate files in future work
export {
  runJobIndexTweets,
  runJobIndexLikes,
  runJobIndexBookmarks,
  runJobArchiveTweets,
} from "../jobs_index";
