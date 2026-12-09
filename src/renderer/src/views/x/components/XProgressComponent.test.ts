import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import XProgressComponent from "./XProgressComponent.vue";
import type { XProgress } from "../../../../../shared_types";
import i18n from "../../../i18n";

const baseProgress = {
  tweetsIndexed: 10,
  retweetsIndexed: 2,
  likesIndexed: 30,
  bookmarksIndexed: 5,
  unknownIndexed: 0,
  tweetsArchived: 0,
  totalTweetsToArchive: 0,
  newTweetsArchived: 0,
  tweetsDeleted: 0,
  totalTweetsToDelete: 0,
  retweetsDeleted: 0,
  totalRetweetsToDelete: 0,
  likesDeleted: 0,
  totalLikesToDelete: 0,
  bookmarksDeleted: 0,
  totalBookmarksToDelete: 0,
  accountsUnfollowed: 0,
  migrateTweetsCount: 0,
  migrateSkippedTweetsErrors: {} as Record<string, string>,
  totalTweetsToMigrate: 0,
  migrateDeletePostsCount: 0,
  totalMigratedPostsToDelete: 0,
  errorsOccured: 0,
  isIndexTweetsFinished: false,
  isIndexLikesFinished: false,
  isIndexBookmarksFinished: false,
  isArchiveTweetsFinished: false,
  isUnfollowEveryoneFinished: false,
};

const makeProgress = (overrides: Partial<XProgress>): XProgress =>
  ({ ...baseProgress, ...overrides }) as unknown as XProgress;

const mountProgress = (props: {
  progress: XProgress | null;
  rateLimitInfo: {
    isRateLimited: boolean;
    rateLimitReset?: number;
  } | null;
  accountID?: number;
}) =>
  mount(XProgressComponent, {
    props: { accountID: 1, ...props },
    global: {
      plugins: [i18n],
    },
  });

describe("XProgressComponent", () => {
  describe("rendering", () => {
    it("renders nothing when progress is null", () => {
      const wrapper = mountProgress({ progress: null, rateLimitInfo: null });
      expect(wrapper.find(".progress-wrapper").exists()).toBe(false);
    });

    it("renders the login job", () => {
      const wrapper = mountProgress({
        progress: makeProgress({ currentJob: "login" }),
        rateLimitInfo: null,
      });
      expect(wrapper.text()).toContain("Log");
    });

    it("renders archive progress as a percentage", () => {
      const wrapper = mountProgress({
        progress: makeProgress({
          currentJob: "archiveTweets",
          tweetsArchived: 50,
          totalTweetsToArchive: 200,
        }),
        rateLimitInfo: null,
      });

      const bar = wrapper.find(".progress-bar");
      expect(bar.attributes("aria-valuenow")).toBe("25");
      expect(bar.text()).toContain("25%");
    });

    it("renders delete-tweets progress as a percentage", () => {
      const wrapper = mountProgress({
        progress: makeProgress({
          currentJob: "deleteTweets",
          tweetsDeleted: 150,
          totalTweetsToDelete: 200,
        }),
        rateLimitInfo: null,
      });

      const bar = wrapper.find(".progress-bar");
      expect(bar.attributes("aria-valuenow")).toBe("75");
      expect(bar.text()).toContain("75%");
    });

    it("counts skipped (errored) migrations towards the migrate progress bar", () => {
      const wrapper = mountProgress({
        progress: makeProgress({
          currentJob: "migrateBluesky",
          migrateTweetsCount: 3,
          totalTweetsToMigrate: 10,
          migrateSkippedTweetsErrors: { a: "boom", b: "boom" },
        }),
        rateLimitInfo: null,
      });

      const bar = wrapper.find(".progress-bar");
      // (3 migrated + 2 skipped) / 10 = 50%
      expect(bar.attributes("aria-valuenow")).toBe("50");
      expect(bar.text()).toContain("50%");
    });
  });

  describe("rate limit countdown", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("does not render the countdown when not rate limited", () => {
      const wrapper = mountProgress({
        progress: makeProgress({ currentJob: "deleteTweets" }),
        rateLimitInfo: { isRateLimited: false },
      });

      expect(wrapper.find(".rate-limit").exists()).toBe(false);
    });

    it("counts down the seconds until the rate limit resets", async () => {
      const reset = Math.floor(Date.now() / 1000) + 125; // 2m5s from now
      const wrapper = mountProgress({
        progress: makeProgress({ currentJob: "deleteTweets" }),
        rateLimitInfo: { isRateLimited: true, rateLimitReset: reset },
      });

      await vi.advanceTimersByTimeAsync(1000);
      await nextTick();

      expect(wrapper.text()).toContain("You have hit a rate limit!");
      expect(wrapper.text()).toMatch(/2 minutes, \d+ seconds/);
    });

    it("never displays a negative countdown", async () => {
      const reset = Math.floor(Date.now() / 1000) - 30; // already in the past
      const wrapper = mountProgress({
        progress: makeProgress({ currentJob: "deleteTweets" }),
        rateLimitInfo: { isRateLimited: true, rateLimitReset: reset },
      });

      await vi.advanceTimersByTimeAsync(1000);
      await nextTick();

      expect(wrapper.text()).toContain("0 seconds");
      expect(wrapper.text()).not.toContain("-1 seconds");
    });

    it("clears its interval on unmount", async () => {
      const clearIntervalSpy = vi.spyOn(global, "clearInterval");
      const wrapper = mountProgress({
        progress: makeProgress({ currentJob: "deleteTweets" }),
        rateLimitInfo: {
          isRateLimited: true,
          rateLimitReset: Math.floor(Date.now() / 1000) + 100,
        },
      });

      wrapper.unmount();

      expect(clearIntervalSpy).toHaveBeenCalled();
      clearIntervalSpy.mockRestore();
    });
  });
});
