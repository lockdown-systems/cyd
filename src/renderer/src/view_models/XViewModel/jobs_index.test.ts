import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as IndexJobs from "./jobs_index";
import type { XViewModel } from "./view_model";
import {
  InternetDownError,
  TimeoutError,
  URLChangedError,
} from "../BaseViewModel";
import { AutomationErrorType } from "../../automation_errors";
import { translate } from "../../i18n/translator";
import type { XArchiveStartResponse } from "../../../../shared_types";
import {
  mockElectronAPI,
  resetElectronAPIMocks,
  createMockXAccount,
} from "../../test_util";
import { createMockXViewModel, createMockJob } from "./test_util";

describe("jobs_index.ts", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });

    // Setup default mock implementations
    vi.spyOn(vm, "loadBlank").mockResolvedValue(undefined);
    vi.spyOn(vm, "loadURLWithRateLimit").mockResolvedValue(true);
    vi.spyOn(vm, "waitForSelector").mockResolvedValue(undefined);
    vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
    vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);
    vi.spyOn(vm, "countSelectorsWithinElementLastFound").mockResolvedValue(0);
    vi.spyOn(vm, "scriptClickElementWithinElementLast").mockResolvedValue(true);
    vi.spyOn(vm, "scriptClickElement").mockResolvedValue(true);
    vi.spyOn(vm, "sleep").mockResolvedValue(undefined);
    vi.spyOn(vm, "scrollUp").mockResolvedValue(undefined);
    vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);
    vi.spyOn(vm, "waitForPause").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForLoadingToFinish").mockResolvedValue(undefined);
    vi.spyOn(vm, "syncProgress").mockResolvedValue(undefined);
    vi.spyOn(vm, "finishJob").mockResolvedValue(undefined);
    vi.spyOn(vm, "error").mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  describe("runJobIndexTweets", () => {
    beforeEach(() => {
      // Initialize jobs array for tests that modify jobs[jobIndex]
      vm.jobs = [
        createMockJob("indexTweets"),
        createMockJob("indexLikes"),
        createMockJob("indexBookmarks"),
        createMockJob("archiveTweets"),
      ];
    });

    it("should set correct UI state", async () => {
      // Mock empty content to exit immediately
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(vm.showBrowser).toBe(true);
      expect(vm.showAutomationNotice).toBe(true);
      expect(vm.instructions).toContain("I'm saving your tweets");
    });

    it("should start indexing", async () => {
      // Mock empty content to exit immediately
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(mockElectron.X.indexStart).toHaveBeenCalledWith(1);
    });

    it("should handle empty tweets list", async () => {
      // Nothing renders on an empty profile timeline, and X shows no
      // empty-state marker there either. What says the account is empty is
      // that X answered with a timeline carrying no posts.
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("section article"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 1,
        tweetEntries: 0,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.progress.isIndexTweetsFinished).toBe(true);
      expect(vm.progress.tweetsIndexed).toBe(0);
      expect(vm.syncProgress).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle timeout waiting for tweets to appear", async () => {
      // Mock content exists but waitForSelector times out
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("article"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(vm.progress.isIndexTweetsFinished).toBe(true);
      expect(vm.waitForLoadingToFinish).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle URLChangedError when waiting for tweets", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new URLChangedError(
          "https://x.com/test/with_replies",
          "https://x.com/new",
        ),
      );

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should handle generic error when waiting for tweets", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new Error("Generic error"),
      );

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should handle rate limits during scrolling", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound")
        .mockResolvedValueOnce(1) // Initial check
        .mockResolvedValueOnce(5) // First iteration - before rate limit check
        .mockResolvedValueOnce(10); // After rate limit handled - more loaded
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValueOnce({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      mockElectron.X.indexParseTweets.mockResolvedValueOnce({
        ...vm.progress,
        tweetsIndexed: 5,
        isIndexTweetsFinished: false,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore.mockResolvedValue(undefined);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.isIndexTweetsFinished).toBe(true);
    });

    it("should handle ParseTweetsError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockRejectedValue(
        new Error("Parse error"),
      );
      mockElectron.X.getLatestResponseData.mockResolvedValue("response data");

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should handle VerifyThereIsNoMoreError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        tweetsIndexed: 5,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue(new Error("Verify error"));
      mockElectron.X.getLatestResponseData.mockResolvedValue("response data");

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should set failure state when handleRateLimit fails", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      // indexTweetsHandleRateLimit will fail because countSelectorsFound stays same and no retry button
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(5); // Same count
      vi.spyOn(vm, "countSelectorsWithinElementLastFound").mockResolvedValue(0); // No button

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "indexTweets_FailedToRetryAfterRateLimit",
        "true",
      );
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should clear failure state on successful completion", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        tweetsIndexed: 5,
        isIndexTweetsFinished: false,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore.mockResolvedValue(undefined);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "indexTweets_FailedToRetryAfterRateLimit",
        "false",
      );
      expect(vm.progress.isIndexTweetsFinished).toBe(true);
    });

    it("should scroll up when at bottom but not finished", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom")
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false); // No more to scroll

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        tweetsIndexed: 5,
        isIndexTweetsFinished: false,
      });

      mockElectron.X.indexIsThereMore
        .mockResolvedValueOnce(true) // There's more
        .mockResolvedValueOnce(false); // No more after scroll up
      mockElectron.X.resetThereIsMore.mockResolvedValue(undefined);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(vm.scrollUp).toHaveBeenCalledWith(2000);
      expect(vm.progress.isIndexTweetsFinished).toBe(true);
    });

    it("should stop monitoring and finish job after completion", async () => {
      // Mock empty content to complete immediately
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexTweets(vm, 0);

      expect(mockElectron.X.indexStop).toHaveBeenCalledWith(1);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });
  });

  describe("X's current routes", () => {
    beforeEach(() => {
      vm.jobs = [
        createMockJob("indexTweets"),
        createMockJob("indexLikes"),
        createMockJob("indexBookmarks"),
        createMockJob("archiveTweets"),
      ];
    });

    it("saves posts from the profile timeline, replies, and reposts", async () => {
      // X split UserTweetsAndReplies in three on 2026-09-14: /with_replies
      // holds replies only, and reposts moved to /reposts.
      await IndexJobs.runJobIndexTweets(vm, 0);

      const urls = vi
        .mocked(vm.loadURLWithRateLimit)
        .mock.calls.map((call) => call[0]);
      expect(urls).toEqual([
        "https://x.com/testuser",
        "https://x.com/testuser/with_replies",
        "https://x.com/testuser/reposts",
      ]);
    });

    it("saves likes from X's /i/ namespace, tolerating its redirects", async () => {
      await IndexJobs.runJobIndexLikes(vm, 0);

      const [url, expectedURLs] = vi.mocked(vm.loadURLWithRateLimit).mock
        .calls[0];
      expect(url).toBe("https://x.com/testuser/likes");
      expect(expectedURLs).toContain("https://x.com/i/history/likes");
      expect(expectedURLs).toContain("https://x.com/i/history");
    });

    it("saves bookmarks, tolerating the redirect into X's history page", async () => {
      await IndexJobs.runJobIndexBookmarks(vm, 0);

      const [url, expectedURLs] = vi.mocked(vm.loadURLWithRateLimit).mock
        .calls[0];
      expect(url).toBe("https://x.com/i/bookmarks");
      expect(expectedURLs).toContain("https://x.com/i/history");
    });
  });

  describe("telling an empty account from a broken one", () => {
    beforeEach(() => {
      vm.jobs = [
        createMockJob("indexTweets"),
        createMockJob("indexLikes"),
        createMockJob("indexBookmarks"),
        createMockJob("archiveTweets"),
      ];
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });
    });

    it("retries, then reports a timeline that never renders content", async () => {
      // The outage this replaces: the job completed, saved nothing, and said
      // nothing. Automated error reports are the only outage-detection
      // channel, so finishing cleanly here makes the failure invisible.
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("section article"),
      );
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 0,
        tweetEntries: 0,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexTweets(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_indexTweets_TimelineUnreadable,
        expect.objectContaining({ url: "https://x.com/testuser" }),
        expect.any(Object),
      );
      // It tried more than once before concluding
      expect(vi.mocked(vm.loadURLWithRateLimit).mock.calls.length).toBe(3);
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("reports posts that arrive in a shape Cyd cannot read", async () => {
      // Posts came back, and not one of them could be saved. That is a
      // response-shape change, not an empty account.
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 1,
        tweetEntries: 20,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_indexLikes_TimelineUnreadable,
        expect.any(Object),
        expect.any(Object),
      );
    });

    it("stops reporting once X answers with a timeline", async () => {
      mockElectron.X.indexTimelineStats
        .mockResolvedValueOnce({
          recognizedResponses: 0,
          tweetEntries: 0,
          tweetsSaved: 0,
        })
        .mockResolvedValue({
          recognizedResponses: 1,
          tweetEntries: 20,
          tweetsSaved: 20,
        });

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("waits out rate limits without spending its retries", async () => {
      // Waiting and resuming is what a rate limit asks for. Counting each wait
      // as a failed attempt would report an outage for a run that is working.
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("article"),
      );
      mockElectron.X.isRateLimited
        .mockResolvedValueOnce({ isRateLimited: true, rateLimitReset: 1 })
        .mockResolvedValueOnce({ isRateLimited: true, rateLimitReset: 2 })
        .mockResolvedValueOnce({ isRateLimited: true, rateLimitReset: 3 })
        .mockResolvedValue({ isRateLimited: false, rateLimitReset: 0 });
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 1,
        tweetEntries: 0,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      expect(result).toBe(true);
      expect(vm.waitForRateLimit).toHaveBeenCalledTimes(3);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("gives up on a timeline that is rate limited every time", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("article"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: 1,
      });

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      // Stopping without an automation error: a rate limit is a known
      // condition, recorded as one rather than reported as an outage.
      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "indexLikes_FailedToRetryAfterRateLimit",
        "true",
      );
    });

    it("finishes quietly when the page says the timeline is empty", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.progress.isIndexBookmarksFinished).toBe(true);
      expect(vm.progress.bookmarksIndexed).toBe(0);
    });
  });

  describe("runJobArchiveTweets", () => {
    const mockArchiveData: XArchiveStartResponse = {
      outputPath: "/output/path",
      items: [
        {
          tweetID: "1",
          url: "https://x.com/test/status/1",
          basename: "tweet_1",
          username: "testuser",
        },
        {
          tweetID: "2",
          url: "https://x.com/test/status/2",
          basename: "tweet_2",
          username: "testuser",
        },
      ],
    };

    it("should get tweets to archive from electron API", async () => {
      await IndexJobs.runJobArchiveTweets(vm, 0);

      expect(mockElectron.X.archiveTweetsStart).toHaveBeenCalledWith(1);
    });

    it("should loop through all tweets to archive", async () => {
      mockElectron.X.archiveTweetsStart.mockResolvedValue(mockArchiveData);
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);

      await IndexJobs.runJobArchiveTweets(vm, 0);

      // Should load URL for each tweet
      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/test/status/1",
      );
      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/test/status/2",
      );
    });

    it("should finish job after completion", async () => {
      await IndexJobs.runJobArchiveTweets(vm, 3);

      expect(vm.finishJob).toHaveBeenCalledWith(3);
    });

    it("continues archiving remaining tweets when one savePage fails", async () => {
      mockElectron.X.archiveTweetsStart.mockResolvedValue(mockArchiveData);
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      // The first tweet's capture fails; the second must still be archived.
      // A single page failure no longer aborts the whole archive job.
      mockElectron.archive.savePage
        .mockRejectedValueOnce(new Error("capture failed"))
        .mockResolvedValueOnce(true);

      await IndexJobs.runJobArchiveTweets(vm, 0);

      expect(mockElectron.archive.savePage).toHaveBeenCalledTimes(2);
      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/test/status/2",
      );
      expect(vm.error).toHaveBeenCalledTimes(1);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    const setupArchiveOutage = (failOnceAtURL: string) => {
      mockElectron.X.archiveTweetsStart.mockResolvedValue(mockArchiveData);
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vi.mocked(vm.loadURLWithRateLimit).mockRestore();

      let currentURL = "https://x.com/home";
      let shouldFail = true;
      vi.spyOn(vm.webview!, "getURL").mockImplementation(() => currentURL);
      vi.spyOn(vm, "loadURL").mockImplementation(async (url: string) => {
        if (shouldFail && url === failOnceAtURL) {
          shouldFail = false;
          throw new InternetDownError();
        }
        currentURL = url;
      });

      let releasePause: (() => void) | null = null;
      vi.spyOn(vm, "waitForPause").mockImplementation(async () => {
        if (!vm.isPaused) return;
        await new Promise<void>((resolve) => {
          releasePause = resolve;
        });
      });
      const origResume = vm.resume.bind(vm);
      vi.spyOn(vm, "resume").mockImplementation(() => {
        origResume();
        releasePause?.();
        releasePause = null;
      });
      return () =>
        vi.waitFor(() => {
          expect(releasePause).not.toBeNull();
        });
    };

    it("pauses on internet outage without archiving error pages and retries the tweet on resume", async () => {
      const emitSpy = vi.spyOn(vm.emitter!, "emit");
      const waitUntilPaused = setupArchiveOutage("https://x.com/test/status/1");
      const jobPromise = IndexJobs.runJobArchiveTweets(vm, 0);
      await waitUntilPaused();

      expect(vm.isPaused).toBe(true);
      expect(vm.instructions).toBe(
        translate("viewModels.x.helpers.internetDown"),
      );
      expect(mockElectron.archive.savePage).not.toHaveBeenCalled();
      expect(mockElectron.X.archiveTweet).not.toHaveBeenCalled();
      expect(vm.error).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
      expect(vm.finishJob).not.toHaveBeenCalled();

      vm.resume();
      await jobPromise;

      expect(vm.isPaused).toBe(false);
      expect(vm.instructions).toBe(
        translate("viewModels.x.jobs.index.archiveTweets"),
      );
      expect(mockElectron.archive.savePage.mock.calls).toEqual([
        [1, "/output/path", "tweet_1"],
        [1, "/output/path", "tweet_2"],
      ]);
      expect(mockElectron.X.archiveTweet.mock.calls).toEqual([
        [1, "1"],
        [1, "2"],
      ]);
      expect(vm.progress.tweetsArchived).toBe(2);
      expect(vm.error).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("pauses and retries instead of finishing prematurely when internet drops on the final tweet", async () => {
      const waitUntilPaused = setupArchiveOutage("https://x.com/test/status/2");
      const jobPromise = IndexJobs.runJobArchiveTweets(vm, 0);
      await waitUntilPaused();

      expect(vm.isPaused).toBe(true);
      expect(mockElectron.archive.savePage.mock.calls).toEqual([
        [1, "/output/path", "tweet_1"],
      ]);
      expect(mockElectron.X.archiveTweet.mock.calls).toEqual([[1, "1"]]);
      expect(vm.finishJob).not.toHaveBeenCalled();

      vm.resume();
      await jobPromise;

      expect(vm.instructions).toBe(
        translate("viewModels.x.jobs.index.archiveTweets"),
      );
      expect(mockElectron.archive.savePage.mock.calls).toEqual([
        [1, "/output/path", "tweet_1"],
        [1, "/output/path", "tweet_2"],
      ]);
      expect(mockElectron.X.archiveTweet.mock.calls).toEqual([
        [1, "1"],
        [1, "2"],
      ]);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });
  });

  describe("runJobIndexLikes", () => {
    beforeEach(() => {
      // Initialize jobs array for tests that modify jobs[jobIndex]
      vm.jobs = [
        createMockJob("indexTweets"),
        createMockJob("indexLikes"),
        createMockJob("indexBookmarks"),
        createMockJob("archiveTweets"),
      ];
    });

    it("should set correct UI state", async () => {
      // Mock empty state to exit immediately
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexLikes(vm, 0);

      expect(vm.instructions).toContain("I'm saving your likes");
    });

    it("should handle empty likes (emptyState selector)", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexLikes(vm, 0);

      expect(vm.progress.isIndexLikesFinished).toBe(true);
      expect(vm.progress.likesIndexed).toBe(0);
    });

    it("should handle timeout when waiting for likes", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("article"),
      );

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 1,
        tweetEntries: 0,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.progress.isIndexLikesFinished).toBe(true);
      expect(vm.waitForLoadingToFinish).toHaveBeenCalled();
    });

    it("should handle URLChangedError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new URLChangedError("https://x.com/test/likes", "https://x.com/new"),
      );

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should handle generic errors", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new Error("Generic error"),
      );

      const result = await IndexJobs.runJobIndexLikes(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should handle rate limits and retry", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound")
        .mockResolvedValueOnce(1) // Initial check
        .mockResolvedValueOnce(5) // First iteration - before rate limit check
        .mockResolvedValueOnce(10); // After rate limit handled - more loaded
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValueOnce({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      mockElectron.X.indexParseTweets.mockResolvedValueOnce({
        ...vm.progress,
        likesIndexed: 5,
        isIndexLikesFinished: false,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore.mockResolvedValue(undefined);

      await IndexJobs.runJobIndexLikes(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.isIndexLikesFinished).toBe(true);
    });
  });

  describe("runJobIndexBookmarks", () => {
    beforeEach(() => {
      // Initialize jobs array for tests that modify jobs[jobIndex]
      vm.jobs = [
        createMockJob("indexTweets"),
        createMockJob("indexLikes"),
        createMockJob("indexBookmarks"),
        createMockJob("archiveTweets"),
      ];
    });

    it("should set correct UI state", async () => {
      // Mock empty state to exit immediately
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(vm.instructions).toContain("I'm saving your bookmarks");
    });

    it("should handle empty bookmarks (emptyState selector)", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);

      await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(vm.progress.isIndexBookmarksFinished).toBe(true);
      expect(vm.progress.bookmarksIndexed).toBe(0);
    });

    it("should handle timeout when waiting for bookmarks", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("article"),
      );

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });
      mockElectron.X.indexTimelineStats.mockResolvedValue({
        recognizedResponses: 1,
        tweetEntries: 0,
        tweetsSaved: 0,
      });

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(true);
      expect(vm.error).not.toHaveBeenCalled();
      expect(vm.progress.isIndexBookmarksFinished).toBe(true);
      expect(vm.waitForLoadingToFinish).toHaveBeenCalled();
    });

    it("should handle URLChangedError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new URLChangedError("https://x.com/i/bookmarks", "https://x.com/new"),
      );

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
      expect(mockElectron.X.indexStop).toHaveBeenCalled();
    });

    it("should handle generic errors", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new Error("Generic error"),
      );

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should handle ParseTweetsError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockRejectedValue(
        new Error("Parse error"),
      );
      mockElectron.X.getLatestResponseData.mockResolvedValue("response data");

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should handle VerifyThereIsNoMoreError", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        bookmarksIndexed: 5,
        isIndexBookmarksFinished: false,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue(new Error("Verify error"));
      mockElectron.X.getLatestResponseData.mockResolvedValue("response data");

      const result = await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should set failure state when handleRateLimit fails", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound")
        .mockResolvedValueOnce(1) // Initial check
        .mockResolvedValueOnce(5) // Same count - will trigger failure
        .mockResolvedValueOnce(5); // Still same
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);
      vi.spyOn(vm, "countSelectorsWithinElementLastFound").mockResolvedValue(0); // No retry button

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        bookmarksIndexed: 5,
      });

      await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "indexBookmarks_FailedToRetryAfterRateLimit",
        "true",
      );
    });

    it("should clear failure state on successful completion", async () => {
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      mockElectron.X.indexParseTweets.mockResolvedValue({
        ...vm.progress,
        bookmarksIndexed: 5,
        isIndexBookmarksFinished: false,
      });

      mockElectron.X.indexIsThereMore.mockResolvedValue(false);
      mockElectron.X.resetThereIsMore.mockResolvedValue(undefined);

      await IndexJobs.runJobIndexBookmarks(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "indexBookmarks_FailedToRetryAfterRateLimit",
        "false",
      );
    });
  });
});
