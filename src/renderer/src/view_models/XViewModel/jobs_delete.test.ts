import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as DeleteJobs from "./jobs_delete";
import type { XViewModel } from "./view_model";
import { RunJobsState } from "./types";
import type { XDeleteTweetsStartResponse } from "../../../../shared_types";
import {
  mockElectronAPI,
  resetElectronAPIMocks,
  createMockXAccount,
} from "../../test_util";
import {
  createMockXViewModel,
  createMockTweetItem,
  mockDeleteMutationResult,
  stubWebviewFetch,
} from "./test_util";
import { AutomationErrorType } from "../../automation_errors";
import { TimeoutError } from "../BaseViewModel";

describe("jobs_delete.ts", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });

    // Setup default mock implementations
    vi.spyOn(vm, "loadBlank").mockResolvedValue(undefined);
    vi.spyOn(vm, "loadURLWithRateLimit").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForSelector").mockResolvedValue(undefined);
    vi.spyOn(vm, "sleep").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForPause").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForLoadingToFinish").mockResolvedValue(undefined);
    vi.spyOn(vm, "syncProgress").mockResolvedValue(undefined);
    vi.spyOn(vm, "finishJob").mockResolvedValue(undefined);
    vi.spyOn(vm, "error").mockResolvedValue(undefined);
    vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
      mockDeleteMutationResult(200),
    );
    vi.spyOn(vm, "log").mockReturnValue(undefined);
    vi.spyOn(vm, "scriptMouseoverElementFirst").mockResolvedValue(true);
    vi.spyOn(vm, "scriptMouseoverElementNth").mockResolvedValue(true);
    vi.spyOn(vm, "scriptClickElement").mockResolvedValue(true);
    vi.spyOn(vm, "scriptClickElementWithinElementFirst").mockResolvedValue(
      true,
    );
    vi.spyOn(vm, "scriptClickElementNth").mockResolvedValue(true);
    vi.spyOn(vm, "scriptClickElementFirst").mockResolvedValue(true);
    vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);
    vi.spyOn(vm, "waitForSelectorWithinSelector").mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  describe("runJobDeleteTweets", () => {
    const mockDeleteTweetsData: XDeleteTweetsStartResponse = {
      tweets: [
        createMockTweetItem({ id: "1", t: "Test tweet 1" }),
        createMockTweetItem({ id: "2", t: "Test tweet 2" }),
      ],
    };

    it("should set config to reload user stats", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "reloadUserStats",
        "true",
      );
    });

    it("should set correct UI state", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.runJobsState).toBe(RunJobsState.DeleteTweets);
      expect(vm.instructions).toContain("I'm deleting your tweets");
    });

    it("should return early if deleteTweetsStart fails", async () => {
      mockElectron.X.deleteTweetsStart.mockRejectedValue(
        new Error("Failed to start"),
      );

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_FailedToStart,
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("should initialize progress counters", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue(null);

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.progress.totalTweetsToDelete).toBe(2);
      expect(vm.progress.tweetsDeleted).toBe(0);
      expect(vm.progress.tweetsArchived).toBe(0);
      expect(vm.progress.newTweetsArchived).toBe(0);
    });

    it("should load the profile page", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/testuser",
      );
      expect(vm.showBrowser).toBe(false); // Should be hidden after loading
      expect(vm.showAutomationNotice).toBe(true);
    });

    it("should send DeleteTweet from the profile page", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledWith(
        "ct0-cookie",
        "https://x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
        "https://x.com/testuser",
        expect.stringContaining('"tweet_id":"1"'),
      );
    });

    it("should return early if ct0 cookie not found", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue(null);

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_Ct0CookieNotFound,
        {},
      );
      expect(vm.graphqlDelete).not.toHaveBeenCalled();
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("should delete all tweets successfully", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200),
      );

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(1, "1", "tweet");
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(1, "2", "tweet");
      expect(vm.progress.tweetsDeleted).toBe(2);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle rate limit during deletion", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete")
        .mockResolvedValueOnce(mockDeleteMutationResult(429)) // Rate limited
        .mockResolvedValueOnce(mockDeleteMutationResult(200)) // Success after retry
        .mockResolvedValueOnce(mockDeleteMutationResult(200)); // Second tweet

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.tweetsDeleted).toBe(2);
    });

    it("should handle failed deletion after retries", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete")
        .mockResolvedValueOnce(mockDeleteMutationResult(500)) // First attempt fails
        .mockResolvedValueOnce(mockDeleteMutationResult(500)) // Second attempt fails
        .mockResolvedValueOnce(mockDeleteMutationResult(500)) // Third attempt fails
        .mockResolvedValue(mockDeleteMutationResult(200)); // All subsequent calls succeed

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_FailedToDelete,
        {
          statusCode: 500,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: false,
          deleteFailure: {
            exceptionName: null,
            timedOut: false,
            aborted: false,
            responseReceived: true,
            requestHostPath:
              "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
            operation: "DeleteTweet",
            operationId: "nxpZCY2K-I6QoFHAHeojFQ",
            httpStatus: 500,
            errorSummary: "HTTP 500",
          },
        },
        { item: mockDeleteTweetsData.tweets[0], index: 0 },
        true,
      );
      expect(vm.progress.errorsOccured).toBeGreaterThan(0);
      expect(vm.progress.tweetsDeleted).toBe(1); // Only second tweet deleted
    });

    it("should retry transient timeouts, stop early on 401 and GraphQL errors, and file scrubbed deleteFailure diagnostics end-to-end", async () => {
      const tweets = [
        createMockTweetItem({ id: "1", t: "Timeout tweet" }),
        createMockTweetItem({ id: "2", t: "Unauthorized tweet" }),
        createMockTweetItem({ id: "3", t: "GraphQL error tweet" }),
      ];
      mockElectron.X.deleteTweetsStart.mockResolvedValue({ tweets });
      mockElectron.X.getCookie.mockResolvedValue("secret-ct0-token");
      vi.mocked(vm.graphqlDelete).mockRestore();

      const timeoutErr = new DOMException("signal timed out", "TimeoutError");
      const fetchSpy = vi
        .fn()
        .mockRejectedValueOnce(timeoutErr)
        .mockRejectedValueOnce(timeoutErr)
        .mockRejectedValueOnce(timeoutErr)
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              errors: [
                {
                  code: 32,
                  message:
                    "Auth failed for @alice (alice@example.com) Bearer SUPERSECRETTOKEN ct0=0123456789abcdef0123456789abcdef",
                },
              ],
            }),
            { status: 401 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              errors: [
                {
                  code: 37,
                  message: "Authorization: Denied by access control",
                },
              ],
              data: {},
            }),
            { status: 200 },
          ),
        );
      stubWebviewFetch(vm.webview!, fetchSpy);

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      // 3 attempts for timeout + 1 for 401 + 1 for HTTP 200 GraphQL error
      expect(fetchSpy).toHaveBeenCalledTimes(5);
      expect(vm.sleep).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).not.toHaveBeenCalled();
      expect(vm.progress.tweetsDeleted).toBe(0);
      expect(vm.progress.errorsOccured).toBe(3);

      expect(vm.error).toHaveBeenNthCalledWith(
        1,
        AutomationErrorType.x_runJob_deleteTweets_FailedToDelete,
        expect.objectContaining({
          statusCode: 0,
          attempts: 3,
          networkError: true,
          deleteFailure: {
            exceptionName: "TimeoutError",
            timedOut: true,
            aborted: true,
            responseReceived: false,
            requestHostPath:
              "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
            operation: "DeleteTweet",
            operationId: "nxpZCY2K-I6QoFHAHeojFQ",
            httpStatus: null,
            errorSummary: "TimeoutError: signal timed out",
          },
        }),
        { item: tweets[0], index: 0 },
        true,
      );

      const secondReport = vi.mocked(vm.error).mock.calls[1][1];
      expect(secondReport).toMatchObject({
        statusCode: 401,
        attempts: 1,
        networkError: false,
        deleteFailure: {
          responseReceived: true,
          httpStatus: 401,
          operation: "DeleteTweet",
        },
      });
      const serialized = JSON.stringify(secondReport);
      for (const secret of [
        "@alice",
        "alice@example.com",
        "SUPERSECRETTOKEN",
        "0123456789abcdef0123456789abcdef",
        "secret-ct0-token",
      ]) {
        expect(serialized).not.toContain(secret);
      }

      expect(vm.error).toHaveBeenNthCalledWith(
        3,
        AutomationErrorType.x_runJob_deleteTweets_FailedToDelete,
        expect.objectContaining({
          statusCode: 200,
          attempts: 1,
          errorCodes: [37],
          deleteFailure: expect.objectContaining({
            responseReceived: true,
            httpStatus: 200,
            operation: "DeleteTweet",
            errorSummary:
              "GraphQL error (codes: 37): Authorization: Denied by access control",
          }),
        }),
        { item: tweets[2], index: 2 },
        true,
      );
    });

    it("should handle database update failure", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200),
      );
      mockElectron.X.deleteTweet.mockRejectedValueOnce(new Error("DB error"));

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_FailedToUpdateDeleteTimestamp,
        expect.objectContaining({ error: expect.any(String) }),
        { item: mockDeleteTweetsData.tweets[0], index: 0 },
        true,
      );
      expect(vm.progress.tweetsDeleted).toBe(1); // Only second tweet counted
    });

    it("should wait for pause between deletions", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      expect(vm.waitForPause).toHaveBeenCalledTimes(2);
    });

    it("should set currentTweetItem during deletion", async () => {
      mockElectron.X.deleteTweetsStart.mockResolvedValue(mockDeleteTweetsData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteTweets(vm, 0);

      // The last tweet to be deleted is the most recently processed one
      expect(["1", "2"]).toContain(vm.currentTweetItem?.id);
    });
  });

  describe("runJobDeleteRetweets", () => {
    const mockDeleteRetweetsData: XDeleteTweetsStartResponse = {
      tweets: [
        createMockTweetItem({ id: "10", t: "Retweet 1" }),
        createMockTweetItem({ id: "20", t: "Retweet 2" }),
      ],
    };

    it("should set config to reload user stats", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "reloadUserStats",
        "true",
      );
    });

    it("should set correct UI state", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.runJobsState).toBe(RunJobsState.DeleteRetweets);
      expect(vm.instructions).toContain("I'm deleting your retweets");
    });

    it("should return early if deleteRetweetsStart fails", async () => {
      mockElectron.X.deleteRetweetsStart.mockRejectedValue(
        new Error("Failed to start"),
      );

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteRetweets_FailedToStart,
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("should initialize progress counters", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue(
        mockDeleteRetweetsData,
      );
      mockElectron.X.getCookie.mockResolvedValue(null);

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.progress.totalRetweetsToDelete).toBe(2);
      expect(vm.progress.retweetsDeleted).toBe(0);
    });

    it("should load the reposts page", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue(
        mockDeleteRetweetsData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/testuser/reposts",
      );
    });

    it("should send DeleteRetweet naming the post that was reposted", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue({
        tweets: [createMockTweetItem({ id: "10", rt: "reposted-10" })],
      });
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledWith(
        "ct0-cookie",
        "https://x.com/i/api/graphql/ZyZigVsNiFO6v1dEks1eWg/DeleteRetweet",
        "https://x.com/testuser/reposts",
        expect.stringContaining('"source_tweet_id":"reposted-10"'),
      );
    });

    it("should delete all retweets successfully", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue(
        mockDeleteRetweetsData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200),
      );

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(
        1,
        "10",
        "retweet",
      );
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(
        1,
        "20",
        "retweet",
      );
      expect(vm.progress.retweetsDeleted).toBe(2);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle rate limit during deletion", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue(
        mockDeleteRetweetsData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete")
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(200))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.retweetsDeleted).toBe(2);
    });

    it("should handle failed deletion after retries", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue(
        mockDeleteRetweetsData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(500),
      );

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteRetweets_FailedToDelete,
        {
          statusCode: 500,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: false,
          deleteFailure: {
            exceptionName: null,
            timedOut: false,
            aborted: false,
            responseReceived: true,
            requestHostPath:
              "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
            operation: "DeleteTweet",
            operationId: "nxpZCY2K-I6QoFHAHeojFQ",
            httpStatus: 500,
            errorSummary: "HTTP 500",
          },
        },
        expect.objectContaining({ item: expect.any(Object), index: 0 }),
        true,
      );
    });

    it("should report DeleteRetweet operation and not mark deleted when HTTP 200 returns GraphQL errors", async () => {
      mockElectron.X.deleteRetweetsStart.mockResolvedValue({
        tweets: [createMockTweetItem({ id: "10", rt: "reposted-10" })],
      });
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200, {
          bodyKeys: ["errors"],
          errorCodes: [144],
          hasGraphqlErrors: true,
        }),
      );

      await DeleteJobs.runJobDeleteRetweets(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledTimes(1);
      expect(mockElectron.X.deleteTweet).not.toHaveBeenCalled();
      expect(vm.progress.retweetsDeleted).toBe(0);
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteRetweets_FailedToDelete,
        expect.objectContaining({
          statusCode: 200,
          attempts: 1,
          errorCodes: [144],
          deleteFailure: expect.objectContaining({
            requestHostPath:
              "x.com/i/api/graphql/ZyZigVsNiFO6v1dEks1eWg/DeleteRetweet",
            operation: "DeleteRetweet",
            operationId: "ZyZigVsNiFO6v1dEks1eWg",
            httpStatus: 200,
          }),
        }),
        expect.objectContaining({ index: 0 }),
        true,
      );
    });
  });

  describe("runJobDeleteLikes", () => {
    const mockDeleteLikesData: XDeleteTweetsStartResponse = {
      tweets: [
        createMockTweetItem({ id: "100", t: "Liked tweet 1" }),
        createMockTweetItem({ id: "200", t: "Liked tweet 2" }),
      ],
    };

    it("should set config to reload user stats", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "reloadUserStats",
        "true",
      );
    });

    it("should set correct UI state", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.runJobsState).toBe(RunJobsState.DeleteLikes);
      expect(vm.instructions).toContain("I'm deleting your likes");
    });

    it("should return early if deleteLikesStart fails", async () => {
      mockElectron.X.deleteLikesStart.mockRejectedValue(
        new Error("Failed to start"),
      );

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteLikes_FailedToStart,
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("should initialize progress counters", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue(null);

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.progress.totalLikesToDelete).toBe(2);
      expect(vm.progress.likesDeleted).toBe(0);
    });

    it("should load the likes page", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/testuser/likes",
        ["https://x.com/i/history/likes", "https://x.com/i/history"],
      );
    });

    it("should send UnfavoriteTweet with X's own referrer", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledWith(
        "ct0-cookie",
        "https://x.com/i/api/graphql/ZYKSe-w7KEslx3JhSIk5LA/UnfavoriteTweet",
        "https://x.com/i/history/likes",
        expect.stringContaining('"tweet_id":"100"'),
      );
    });

    it("should delete all likes successfully", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200),
      );

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(1, "100", "like");
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(1, "200", "like");
      expect(vm.progress.likesDeleted).toBe(2);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle rate limit during deletion", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete")
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(200))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.likesDeleted).toBe(2);
    });

    it("should handle failed deletion after retries", async () => {
      mockElectron.X.deleteLikesStart.mockResolvedValue(mockDeleteLikesData);
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(500),
      );

      await DeleteJobs.runJobDeleteLikes(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteLikes_FailedToDelete,
        {
          statusCode: 500,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: false,
          deleteFailure: {
            exceptionName: null,
            timedOut: false,
            aborted: false,
            responseReceived: true,
            requestHostPath:
              "x.com/i/api/graphql/ZYKSe-w7KEslx3JhSIk5LA/UnfavoriteTweet",
            operation: "UnfavoriteTweet",
            operationId: "ZYKSe-w7KEslx3JhSIk5LA",
            httpStatus: 500,
            errorSummary: "HTTP 500",
          },
        },
        expect.objectContaining({ item: expect.any(Object) }),
        true,
      );
    });
  });

  describe("runJobDeleteBookmarks", () => {
    const mockDeleteBookmarksData: XDeleteTweetsStartResponse = {
      tweets: [
        createMockTweetItem({ id: "1000", t: "Bookmarked tweet 1" }),
        createMockTweetItem({ id: "2000", t: "Bookmarked tweet 2" }),
      ],
    };

    it("should set config to reload user stats", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "reloadUserStats",
        "true",
      );
    });

    it("should set correct UI state", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue({
        tweets: [],
      });

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.runJobsState).toBe(RunJobsState.DeleteBookmarks);
      expect(vm.instructions).toContain("I'm deleting your bookmarks");
    });

    it("should return early if deleteBookmarksStart fails", async () => {
      mockElectron.X.deleteBookmarksStart.mockRejectedValue(
        new Error("Failed to start"),
      );

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteBookmarks_FailedToStart,
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(vm.finishJob).not.toHaveBeenCalled();
    });

    it("should initialize progress counters", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue(null);

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.progress.totalBookmarksToDelete).toBe(2);
      expect(vm.progress.bookmarksDeleted).toBe(0);
    });

    it("should load the bookmarks page", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/i/bookmarks",
        ["https://x.com/i/history"],
      );
    });

    it("should send DeleteBookmark with X's own referrer", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledWith(
        "ct0-cookie",
        "https://x.com/i/api/graphql/Wlmlj2-xzyS1GN3a6cj-mQ/DeleteBookmark",
        "https://x.com/i/history",
        expect.stringContaining('"tweet_id":"1000"'),
      );
    });

    it("should delete all bookmarks successfully", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(200),
      );

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.graphqlDelete).toHaveBeenCalledTimes(2);
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(
        1,
        "1000",
        "bookmark",
      );
      expect(mockElectron.X.deleteTweet).toHaveBeenCalledWith(
        1,
        "2000",
        "bookmark",
      );
      expect(vm.progress.bookmarksDeleted).toBe(2);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should handle rate limit during deletion", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete")
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(200))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));

      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.waitForRateLimit).toHaveBeenCalled();
      expect(vm.progress.bookmarksDeleted).toBe(2);
    });

    it("should handle failed deletion after retries", async () => {
      mockElectron.X.deleteBookmarksStart.mockResolvedValue(
        mockDeleteBookmarksData,
      );
      mockElectron.X.getCookie.mockResolvedValue("ct0-cookie");
      vi.spyOn(vm, "graphqlDelete").mockResolvedValue(
        mockDeleteMutationResult(500),
      );

      await DeleteJobs.runJobDeleteBookmarks(vm, 0);

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteBookmarks_FailedToDelete,
        {
          statusCode: 500,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: false,
          deleteFailure: {
            exceptionName: null,
            timedOut: false,
            aborted: false,
            responseReceived: true,
            requestHostPath:
              "x.com/i/api/graphql/Wlmlj2-xzyS1GN3a6cj-mQ/DeleteBookmark",
            operation: "DeleteBookmark",
            operationId: "Wlmlj2-xzyS1GN3a6cj-mQ",
            httpStatus: 500,
            errorSummary: "HTTP 500",
          },
        },
        expect.objectContaining({ item: expect.any(Object) }),
        true,
      );
    });
  });

  describe("runJobUnfollowEveryone", () => {
    it("should set correct UI state", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(vm.showBrowser).toBe(true);
      expect(vm.showAutomationNotice).toBe(true);
      expect(vm.instructions).toContain("I'm unfollowing everyone");
    });

    it("should initialize progress counters", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(vm.progress.isUnfollowEveryoneFinished).toBeDefined();
      expect(vm.progress.accountsUnfollowed).toBe(0);
    });

    it("should complete when no following users exist", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      const result = await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(result).toBe(true);
      expect(vm.progress.isUnfollowEveryoneFinished).toBe(true);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should load the following page", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/testuser/following",
      );
    });

    it("should handle successful unfollow iteration", async () => {
      let callCount = 0;
      vi.spyOn(vm, "waitForSelector").mockImplementation(async () => {
        callCount++;
        // First load: button exists
        // After mouseover/click: confirm button exists
        // Second load: no more buttons (finished)
        if (callCount <= 2) {
          return undefined;
        }
        throw new TimeoutError("Timeout");
      });
      // The unfollowed account's button becomes a "-follow" button, so the
      // page has nothing left to unfollow and gets reloaded
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      const result = await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(result).toBe(true);
      expect(vm.progress.accountsUnfollowed).toBe(1);
      // X's own identifier for the Following button, rather than the button
      // inside the button inside the cell
      expect(vm.countSelectorsFound).toHaveBeenCalledWith(
        '[data-testid$="-unfollow"]',
      );
      expect(vm.scriptMouseoverElementFirst).toHaveBeenCalledWith(
        '[data-testid$="-unfollow"]',
      );
      expect(vm.scriptClickElementFirst).toHaveBeenCalledWith(
        '[data-testid$="-unfollow"]',
      );
      expect(vm.scriptClickElement).toHaveBeenCalledWith(
        'button[data-testid="confirmationSheetConfirm"]',
      );
    });

    it("should finish immediately when there is nothing to unfollow", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      const result = await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(result).toBe(true);
      expect(vm.finishJob).toHaveBeenCalledWith(0);
    });

    it("should reload page after unfollowing all visible accounts", async () => {
      let waitCalls = 0;
      vi.spyOn(vm, "waitForSelector").mockImplementation(async () => {
        waitCalls++;
        // First page: 2 accounts
        // Second page: no more accounts
        if (waitCalls <= 4) {
          return undefined;
        }
        throw new TimeoutError("Timeout");
      });
      // First load: 2 accounts, second load: 0 accounts
      vi.spyOn(vm, "countSelectorsFound")
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      // Should reload page after exhausting accounts: initial load + reload
      expect(vm.loadURLWithRateLimit).toHaveBeenCalledTimes(2);
    });

    it("should handle error after max retries", async () => {
      let waitCalls = 0;
      vi.spyOn(vm, "waitForSelector").mockImplementation(async () => {
        waitCalls++;
        // Button appears initially
        if (waitCalls <= 3) {
          return undefined;
        }
        // After 3 failed retries, no more buttons (finished)
        throw new TimeoutError("Timeout");
      });
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(1);
      // Mouseover fails, triggering error
      vi.spyOn(vm, "scriptMouseoverElementFirst").mockResolvedValue(false);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      const result = await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should emit progress submission event on completion", async () => {
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("Timeout"),
      );
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });
      const emitSpy = vi.spyOn(vm.emitter!, "emit");

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(emitSpy).toHaveBeenCalledWith("x-submit-progress-1");
    });

    it("should update config with total accounts unfollowed", async () => {
      let callCount = 0;
      vi.spyOn(vm, "waitForSelector").mockImplementation(async () => {
        callCount++;
        if (callCount <= 2) {
          return undefined;
        }
        throw new TimeoutError("Timeout");
      });
      vi.spyOn(vm, "countSelectorsFound").mockResolvedValue(0);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: false,
        rateLimitReset: 0,
      });

      await DeleteJobs.runJobUnfollowEveryone(vm, 0);

      expect(mockElectron.X.setConfig).toHaveBeenCalledWith(
        1,
        "totalAccountsUnfollowed",
        expect.any(String),
      );
    });
  });
});
