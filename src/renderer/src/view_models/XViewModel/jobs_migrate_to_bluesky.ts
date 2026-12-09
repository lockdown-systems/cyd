import type { XViewModel } from "./view_model";
import { XMigrateTweetCounts, type XTweetItem } from "../../../../shared_types";
import { RunJobsState } from "./types";
import * as Helpers from "./helpers";
import * as RateLimitOps from "./rate_limit";

// Upper bound on consecutive rate-limit retries per tweet before we
// give up on that tweet instead of looping forever.
const MAX_RATE_LIMIT_RETRIES = 10;

// Run a per-tweet operation (migrate to Bluesky, or delete an
// already-migrated post) with a bounded rate-limit retry: a 429 waits and
// retries, but after MAX_RATE_LIMIT_RETRIES consecutive rate limits the
// tweet is skipped and recorded in progress.migrateSkippedTweetsErrors
// instead of looping forever.
async function runWithBoundedRateLimitRetry(
  vm: XViewModel,
  tweets: XTweetItem[],
  op: (tweet: XTweetItem) => Promise<boolean | string>,
  onSuccess: (tweet: XTweetItem) => void,
  onSkip: (tweet: XTweetItem, reason: string) => void,
  opLabel: string,
): Promise<void> {
  for (const tweet of tweets) {
    let finished = false;
    let rateLimitRetries = 0;
    // Loop until we're finished (retry on rate limit, but never forever)
    while (!finished) {
      vm.currentTweetItem = tweet;
      const resp = await op(tweet);

      // There was an error
      if (typeof resp === "string") {
        // Were we rate limited?
        vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
        if (vm.rateLimitInfo.isRateLimited) {
          rateLimitRetries += 1;
          if (rateLimitRetries > MAX_RATE_LIMIT_RETRIES) {
            console.error("Rate limit retries exhausted for tweet", tweet.id);
            onSkip(tweet, "rate limit retries exhausted");
            finished = true;
            continue;
          }
          await RateLimitOps.waitForRateLimit(vm);
          await window.electron.X.resetRateLimitInfo(vm.account.id);
        } else {
          // There was some other error
          onSkip(tweet, resp);
          console.error(`Failed to ${opLabel}`, tweet.id, resp, tweet);
          finished = true;
        }
      } else {
        // Success
        onSuccess(tweet);
        finished = true;
      }

      vm.emitter?.emit(`x-update-database-stats-${vm.account.id}`);

      await vm.waitForPause();
    }
  }
}

export async function runJobMigrateBluesky(
  vm: XViewModel,
  jobIndex: number,
): Promise<boolean> {
  vm.showBrowser = false;
  vm.instructions = vm.t("viewModels.x.jobs.migrate.migrating");
  vm.showAutomationNotice = true;

  vm.runJobsState = RunJobsState.MigrateBluesky;
  await window.electron.X.resetRateLimitInfo(vm.account.id);

  // Get the tweet counts
  const tweetCounts: XMigrateTweetCounts =
    await window.electron.X.blueskyGetTweetCounts(vm.account.id);

  // Start the progress
  await Helpers.syncProgress(vm);
  vm.progress.totalTweetsToMigrate = tweetCounts.toMigrateTweets.length;
  vm.progress.migrateTweetsCount = 0;
  vm.progress.migrateSkippedTweetsCount = 0;
  vm.progress.migrateSkippedTweetsErrors = {};

  vm.currentTweetItem = null;

  // Loop through tweets and migrate them
  await runWithBoundedRateLimitRetry(
    vm,
    tweetCounts.toMigrateTweets,
    (tweet) => window.electron.X.blueskyMigrateTweet(vm.account.id, tweet.id),
    () => {
      vm.progress.migrateTweetsCount++;
    },
    (tweet, reason) => {
      vm.progress.migrateSkippedTweetsCount++;
      vm.progress.migrateSkippedTweetsErrors[tweet.id] = reason;
    },
    "migrate tweet",
  );

  vm.emitter?.emit(`x-update-database-stats-${vm.account.id}`);

  // Submit progress to the API
  vm.emitter?.emit(`x-submit-progress-${vm.account.id}`);

  await Helpers.finishJob(vm, jobIndex);
  return true;
}

export async function runJobMigrateBlueskyDelete(
  vm: XViewModel,
  jobIndex: number,
): Promise<boolean> {
  vm.showBrowser = false;
  vm.instructions = vm.t("viewModels.x.jobs.migrate.deleting");
  vm.showAutomationNotice = true;

  vm.runJobsState = RunJobsState.MigrateBlueskyDelete;

  // Get the tweet counts
  const tweetCounts: XMigrateTweetCounts =
    await window.electron.X.blueskyGetTweetCounts(vm.account.id);

  // Start the progress
  await Helpers.syncProgress(vm);
  vm.progress.totalMigratedPostsToDelete =
    tweetCounts.alreadyMigratedTweets.length;
  vm.progress.migrateDeletePostsCount = 0;
  vm.progress.migrateDeleteSkippedPostsCount = 0;
  vm.progress.migrateSkippedTweetsErrors = {};

  vm.currentTweetItem = null;

  // Loop through migrated posts and delete them
  await runWithBoundedRateLimitRetry(
    vm,
    tweetCounts.alreadyMigratedTweets,
    (tweet) =>
      window.electron.X.blueskyDeleteMigratedTweet(vm.account.id, tweet.id),
    () => {
      vm.progress.migrateDeletePostsCount++;
    },
    (tweet, reason) => {
      vm.progress.migrateDeleteSkippedPostsCount++;
      vm.progress.migrateSkippedTweetsErrors[tweet.id] = reason;
    },
    "delete migrated tweet",
  );

  // Submit progress to the API
  vm.emitter?.emit(`x-submit-progress-${vm.account.id}`);

  await Helpers.finishJob(vm, jobIndex);
  return true;
}
