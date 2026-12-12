import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { XViewModel } from "../view_model";
import {
  captureTimelineFingerprint,
  blockingReason,
  EMPTY_FINGERPRINT,
  type TimelineFingerprint,
} from "./page_state";
import {
  timelineFailureReport,
  indexContentProcessIteration,
  resetUnrecognizedTimelineGuard,
} from "./helpers_shared";
import { AutomationErrorType } from "../../../automation_errors";
import {
  mockElectronAPI,
  resetElectronAPIMocks,
  createMockXAccount,
} from "../../../test_util";
import { createMockXViewModel, createMockJob } from "../test_util";

const fingerprint = (
  overrides: Partial<TimelineFingerprint> = {},
): TimelineFingerprint => ({
  ...EMPTY_FINGERPRINT,
  url: "https://x.com/testuser",
  ...overrides,
});

describe("blockingReason", () => {
  it("reports nothing for a page with posts on it, even with marker text", () => {
    // Marker strings can appear inside a post someone wrote; posts on screen
    // always win over marker suspicion.
    expect(
      blockingReason(
        fingerprint({ articles: 3, markers: ["something_went_wrong"] }),
      ),
    ).toBeNull();
  });

  it("reports nothing for the empty-state page", () => {
    expect(blockingReason(fingerprint({ emptyState: true }))).toBeNull();
  });

  it("reports the login wall", () => {
    expect(blockingReason(fingerprint({ markers: ["login_wall"] }))).toBe(
      "login_wall",
    );
  });

  it("reports something-went-wrong pages", () => {
    expect(
      blockingReason(fingerprint({ markers: ["something_went_wrong"] })),
    ).toBe("something_went_wrong");
  });

  it("reports a rate-limit interstitial", () => {
    expect(blockingReason(fingerprint({ markers: ["rate_limit"] }))).toBe(
      "rate_limit",
    );
  });

  it("reports consent walls", () => {
    expect(blockingReason(fingerprint({ markers: ["consent"] }))).toBe(
      "consent",
    );
  });

  it("reports suspended accounts", () => {
    expect(
      blockingReason(fingerprint({ markers: ["account_suspended"] })),
    ).toBe("account_suspended");
  });

  it("reports nothing for an unmarked page", () => {
    expect(blockingReason(fingerprint())).toBeNull();
  });
});

describe("captureTimelineFingerprint", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });
  });

  afterEach(() => {
    expect(mockElectron).toBeDefined();
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  it("returns an empty fingerprint when the webview cannot be evaluated", async () => {
    // The default mock webview resolves executeJavaScript with undefined
    const fp = await captureTimelineFingerprint(vm);
    expect(fp.markers).toEqual([]);
    expect(fp.articles).toBe(0);
    expect(fp.emptyState).toBe(false);
  });

  it("passes through what the page reported", async () => {
    vi.spyOn(vm, "safeExecuteJavaScript").mockResolvedValue({
      success: true,
      value: {
        url: "https://x.com/i/bookmarks",
        articles: 0,
        sectionArticles: 0,
        cellInnerDivs: 0,
        emptyState: false,
        markers: ["login_wall"],
      },
    });

    const fp = await captureTimelineFingerprint(vm);
    expect(fp.url).toBe("https://x.com/i/bookmarks");
    expect(fp.markers).toEqual(["login_wall"]);
    expect(blockingReason(fp)).toBe("login_wall");
  });
});

describe("timelineFailureReport", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });
    vm.jobs = [createMockJob("indexTweets")];
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  it("reports no_recognized_timeline_responses when nothing was captured", async () => {
    mockElectron.X.indexTimelineStats.mockResolvedValue({
      recognizedResponses: 0,
      tweetEntries: 0,
      tweetsSaved: 0,
      capturedResponses: 14,
      seenOperations: ["UserByScreenName", "ExploreSidebar"],
    });

    const report = await timelineFailureReport(vm, {
      url: "https://x.com/testuser",
      expectedOperations: ["UserOriginalsTimeline"],
      fingerprint: fingerprint(),
    });

    expect(report.reason).toBe("no_recognized_timeline_responses");
    expect(report.expected.operations).toEqual(["UserOriginalsTimeline"]);
    expect(report.capturedResponses).toBe(14);
    expect(report.seenOperations).toEqual([
      "UserByScreenName",
      "ExploreSidebar",
    ]);
    expect(report.url).toBe("https://x.com/testuser");
  });

  it("reports no_saveable_tweet_entries when posts arrived but nothing saved", async () => {
    mockElectron.X.indexTimelineStats.mockResolvedValue({
      recognizedResponses: 2,
      tweetEntries: 40,
      tweetsSaved: 0,
      capturedResponses: 2,
      seenOperations: ["UserOriginalsTimeline"],
    });

    const report = await timelineFailureReport(vm, {
      url: "https://x.com/testuser",
      expectedOperations: ["UserOriginalsTimeline"],
      fingerprint: fingerprint(),
    });

    expect(report.reason).toBe("no_saveable_tweet_entries");
  });

  it("reports blocked:<marker> when the page is a wall", async () => {
    mockElectron.X.indexTimelineStats.mockResolvedValue({
      recognizedResponses: 0,
      tweetEntries: 0,
      tweetsSaved: 0,
      capturedResponses: 0,
      seenOperations: [],
    });

    const report = await timelineFailureReport(vm, {
      url: "https://x.com/testuser",
      expectedOperations: ["UserOriginalsTimeline"],
      fingerprint: fingerprint({ markers: ["login_wall"] }),
    });

    expect(report.reason).toBe("blocked:login_wall");
  });
});

describe("indexContentProcessIteration unrecognized guard", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  const iterationConfig = {
    failureStateKey: "test_failure",
    parseErrorType: AutomationErrorType.x_runJob_indexTweets_ParseTweetsError,
    verifyErrorType:
      AutomationErrorType.x_runJob_indexTweets_VerifyThereIsNoMoreError,
    progressKey: "isIndexTweetsFinished",
    unreadableErrorType:
      AutomationErrorType.x_runJob_indexTweets_TimelineUnreadable,
    blockedErrorType: AutomationErrorType.x_runJob_indexTweets_TimelineBlocked,
    expectedOperations: ["UserOriginalsTimeline"],
    routeUrl: "https://x.com/testuser",
  };

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });
    vm.jobs = [createMockJob("indexTweets")];
    resetUnrecognizedTimelineGuard(vm);

    mockElectron.X.resetRateLimitInfo.mockResolvedValue(undefined);
    mockElectron.X.isRateLimited.mockResolvedValue({
      isRateLimited: false,
      rateLimitReset: 0,
    });
    mockElectron.X.indexIsThereMore.mockResolvedValue(true);
    mockElectron.X.indexParseTweets.mockResolvedValue({ tweetsIndexed: 0 });
    vi.spyOn(vm, "scrollToBottom").mockResolvedValue(true);
    vi.spyOn(vm, "error").mockResolvedValue(undefined);
    // Stats never advance: X is serving a page Cyd cannot read
    mockElectron.X.indexTimelineStats.mockResolvedValue({
      recognizedResponses: 0,
      tweetEntries: 0,
      tweetsSaved: 0,
      capturedResponses: 0,
      seenOperations: [],
    });
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  it("gives up after repeated iterations with no recognizable responses", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await indexContentProcessIteration(vm, 0, iterationConfig));
    }

    expect(results[0].shouldContinue).toBe(true);
    expect(results[1].shouldContinue).toBe(true);
    expect(results[2].shouldContinue).toBe(true);
    expect(results[3]).toEqual({ shouldContinue: false, errorTriggered: true });
    expect(vm.error).toHaveBeenCalledTimes(1);
    expect(vm.error).toHaveBeenCalledWith(
      AutomationErrorType.x_runJob_indexTweets_TimelineUnreadable,
      expect.objectContaining({
        reason: "no_recognized_timeline_responses",
        url: "https://x.com/testuser",
      }),
      expect.any(Object),
    );
  });

  it("reports the blocked error type when the page is a wall", async () => {
    // The webview shows X's "Something went wrong" page
    vi.spyOn(vm, "safeExecuteJavaScript").mockResolvedValue({
      success: true,
      value: {
        url: "https://x.com/testuser",
        articles: 0,
        sectionArticles: 0,
        cellInnerDivs: 0,
        emptyState: false,
        markers: ["something_went_wrong"],
      },
    });

    for (let i = 0; i < 4; i++) {
      await indexContentProcessIteration(vm, 0, iterationConfig);
    }

    expect(vm.error).toHaveBeenCalledWith(
      AutomationErrorType.x_runJob_indexTweets_TimelineBlocked,
      expect.objectContaining({ reason: "blocked:something_went_wrong" }),
      expect.any(Object),
    );
  });

  it("keeps going while new entries keep arriving", async () => {
    let entries = 0;
    mockElectron.X.indexTimelineStats.mockImplementation(async () => {
      entries += 20;
      return {
        recognizedResponses: entries / 20,
        tweetEntries: entries,
        tweetsSaved: entries,
        capturedResponses: entries / 20,
        seenOperations: ["UserOriginalsTimeline"],
      };
    });

    for (let i = 0; i < 6; i++) {
      const result = await indexContentProcessIteration(vm, 0, iterationConfig);
      expect(result.shouldContinue).toBe(true);
    }
    expect(vm.error).not.toHaveBeenCalled();
  });
});
