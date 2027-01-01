import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as IndexHelpers from "./index";
import type { XViewModel } from "../view_model";
import { InternetDownError, TimeoutError } from "../../BaseViewModel";
import { AutomationErrorType } from "../../../automation_errors";
import { translate } from "../../../i18n/translator";
import type { XTweetItemArchive } from "../../../../../shared_types";
import {
  mockElectronAPI,
  resetElectronAPIMocks,
  createMockXAccount,
} from "../../../test_util";
import { createMockXViewModel } from "../test_util";

describe("helpers_archive.ts", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });

    // Setup default mock implementations
    vi.spyOn(vm, "loadURLWithRateLimit").mockResolvedValue(true);
    vi.spyOn(vm, "waitForSelector").mockResolvedValue(undefined);
    vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(false);
    vi.spyOn(vm, "sleep").mockResolvedValue(undefined);
    vi.spyOn(vm, "error").mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  describe("archiveSaveTweet", () => {
    const mockTweetItem: XTweetItemArchive = {
      tweetID: "123",
      url: "https://x.com/test/status/123",
      basename: "tweet_123",
      username: "testuser",
    };

    it("should return true and skip if tweet is already archived", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(true);

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      expect(result).toBe(true);
      expect(mockElectron.archive.isPageAlreadySaved).toHaveBeenCalledWith(
        "/output/path",
        "tweet_123",
      );
      expect(mockElectron.X.archiveTweetCheckDate).toHaveBeenCalledWith(
        1,
        "123",
      );
      expect(vm.progress.tweetsArchived).toBe(1);
      // Already-archived pages must not count towards new archives
      expect(vm.progress.newTweetsArchived).toBe(0);
    });

    it("should load URL and save page for new tweet", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);

      await IndexHelpers.archiveSaveTweet(vm, "/output/path", mockTweetItem);

      expect(vm.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/test/status/123",
      );
      expect(vm.waitForSelector).toHaveBeenCalledWith(
        'article[tabindex="-1"]',
        "https://x.com/test/status/123",
        10000,
      );
      expect(mockElectron.archive.savePage).toHaveBeenCalledWith(
        1, // webContentsID
        "/output/path",
        "tweet_123",
      );
      expect(vm.progress.tweetsArchived).toBe(1);
      expect(vm.progress.newTweetsArchived).toBe(1);
    });

    it("should handle already deleted tweets", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vi.spyOn(vm, "doesSelectorExist").mockResolvedValue(true);

      await IndexHelpers.archiveSaveTweet(vm, "/output/path", mockTweetItem);

      expect(vm.doesSelectorExist).toHaveBeenCalledWith(
        'div[data-testid="primaryColumn"] div[data-testid="error-detail"]',
      );
      expect(mockElectron.archive.savePage).toHaveBeenCalled();
    });

    it("should handle timeout when waiting for selector", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vi.spyOn(vm, "waitForSelector").mockRejectedValue(
        new TimeoutError("test-selector"),
      );

      await IndexHelpers.archiveSaveTweet(vm, "/output/path", mockTweetItem);

      // Should still save the page even if selector times out
      expect(mockElectron.archive.savePage).toHaveBeenCalled();
    });

    it("should return false and log error when webContentsID is null", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vm.webContentsID = null;

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalled();
    });

    it("should update archiveTweet in database", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);

      await IndexHelpers.archiveSaveTweet(vm, "/output/path", mockTweetItem);

      expect(mockElectron.X.archiveTweet).toHaveBeenCalledWith(1, "123");
    });

    it("reports stage diagnostics when savePage rejects", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      // What the renderer actually sees: Electron wraps handler rejections in
      // `Error invoking remote method '<channel>': <original message>`
      const packaged = `Error invoking remote method 'archive:savePage': ${JSON.stringify(
        {
          message: "Current display surface not available for capture",
          name: "Error",
          stack: "Error: display surface\n    at savePage",
          diagnostics: {
            stage: "capture",
            code: null,
            errno: null,
            syscall: null,
            basename: "tweet_123",
            webContentsFound: true,
            windowVisible: false,
            windowFocused: false,
          },
        },
      )}`;
      mockElectron.archive.savePage.mockRejectedValueOnce(new Error(packaged));

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalledWith(
        "x_runJob_archiveTweets_FailedToArchive",
        expect.objectContaining({
          diagnostics: expect.objectContaining({
            stage: "capture",
            windowVisible: false,
          }),
        }),
        expect.objectContaining({ currentURL: expect.any(String) }),
        true,
        expect.any(Error),
      );
    });

    it("keeps the archive job alive: reports and returns false instead of throwing", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      mockElectron.archive.savePage.mockRejectedValueOnce(
        new Error("Error invoking remote method 'archive:savePage': oops"),
      );

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      // The runJobArchiveTweets loop logs a false return and moves on to
      // the next tweet; before this change a savePage rejection aborted
      // the whole job.
      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalledTimes(1);
      const call = vi.mocked(vm.error).mock.calls[0];
      // allowContinue: the report is filed, but the job keeps going.
      expect(call[3]).toBe(true);
      // The raw error rides along so BaseViewModel can merge its
      // sensitive payload (full paths) into sensitiveContextData.
      expect(call[4]).toBeInstanceOf(Error);
    });

    it("pauses and returns false without saving or marking archived on internet outage", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vi.mocked(vm.loadURLWithRateLimit).mockRestore();
      vi.spyOn(vm, "loadURL").mockRejectedValueOnce(new InternetDownError());
      const emitSpy = vi.spyOn(vm.emitter!, "emit");

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      expect(result).toBe(false);
      expect(vm.isPaused).toBe(true);
      expect(vm.instructions).toBe(
        translate("viewModels.x.helpers.internetDown"),
      );
      expect(mockElectron.archive.savePage).not.toHaveBeenCalled();
      expect(mockElectron.X.archiveTweet).not.toHaveBeenCalled();
      expect(vm.progress.tweetsArchived).toBe(0);
      expect(vm.progress.newTweetsArchived).toBe(0);
      expect(vm.error).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it("reports x_loadURLError without saving or marking archived on non-outage load failure", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      vi.mocked(vm.loadURLWithRateLimit).mockRestore();
      vi.spyOn(vm, "loadURL").mockRejectedValueOnce(
        new Error("ERR_CONNECTION_TIMED_OUT"),
      );

      const result = await IndexHelpers.archiveSaveTweet(
        vm,
        "/output/path",
        mockTweetItem,
      );

      expect(result).toBe(false);
      expect(vm.isPaused).toBe(false);
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_loadURLError,
        expect.objectContaining({ url: mockTweetItem.url }),
        expect.any(Object),
      );
      expect(mockElectron.archive.savePage).not.toHaveBeenCalled();
      expect(mockElectron.X.archiveTweet).not.toHaveBeenCalled();
    });

    it("should handle errors when updating database", async () => {
      mockElectron.archive.isPageAlreadySaved.mockResolvedValue(false);
      mockElectron.X.archiveTweet.mockRejectedValue(
        new Error("Database error"),
      );

      await IndexHelpers.archiveSaveTweet(vm, "/output/path", mockTweetItem);

      expect(vm.error).toHaveBeenCalled();
    });
  });
});
