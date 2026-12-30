import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as DeleteHelpers from "./index";
import type { XViewModel } from "../view_model";
import { AutomationErrorType } from "../../../automation_errors";
import {
  mockElectronAPI,
  resetElectronAPIMocks,
  createMockXAccount,
} from "../../../test_util";
import { createMockXViewModel, mockDeleteMutationResult } from "../test_util";

describe("helpers_shared.ts", () => {
  let vm: XViewModel;
  let mockElectron: ReturnType<typeof mockElectronAPI>;

  beforeEach(() => {
    mockElectron = mockElectronAPI();
    vm = createMockXViewModel({
      xAccount: createMockXAccount({ username: "testuser" }),
    });

    vi.spyOn(vm, "log").mockReturnValue(undefined);
    vi.spyOn(vm, "error").mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetElectronAPIMocks();
    vi.clearAllMocks();
  });

  describe("deleteContentGetCookie", () => {
    it("should return ct0 cookie when it exists", async () => {
      mockElectron.X.getCookie.mockResolvedValue("test-ct0-cookie");

      const result = await DeleteHelpers.deleteContentGetCookie(
        vm,
        AutomationErrorType.x_runJob_deleteTweets_Ct0CookieNotFound,
      );

      expect(result).toBe("test-ct0-cookie");
      expect(mockElectron.X.getCookie).toHaveBeenCalledWith(1, "x.com", "ct0");
      expect(vm.error).not.toHaveBeenCalled();
    });

    it("should return null and trigger error when cookie is not found", async () => {
      mockElectron.X.getCookie.mockResolvedValue(null);

      const result = await DeleteHelpers.deleteContentGetCookie(
        vm,
        AutomationErrorType.x_runJob_deleteTweets_Ct0CookieNotFound,
      );

      expect(result).toBeNull();
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_Ct0CookieNotFound,
        {},
      );
    });
  });

  describe("deleteContentRetryLoop", () => {
    it("should return success on first try with status 200", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValue(mockDeleteMutationResult(200));

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(mockDeleteFn).toHaveBeenCalledTimes(1);
    });

    it("should retry on non-200, non-429 status codes", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValueOnce(mockDeleteMutationResult(500))
        .mockResolvedValueOnce(mockDeleteMutationResult(500))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));
      vi.spyOn(vm, "sleep").mockResolvedValue(undefined);

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(mockDeleteFn).toHaveBeenCalledTimes(3);
      expect(vm.sleep).toHaveBeenCalledTimes(2);
      expect(vm.sleep).toHaveBeenCalledWith(1000);
    });

    it("should handle rate limit (429) and reset tries", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));
      vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(vm.waitForRateLimit).toHaveBeenCalled();
    });

    it("should not let 429s exhaust the retry budget (tries are reset after a rate limit)", async () => {
      // 429, 429, 429, then success. Without the `tries = 0` reset inside the
      // rate-limit branch, three 429s would exhaust the loop and return
      // success: false on the third call.
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(429))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));
      vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(mockDeleteFn).toHaveBeenCalledTimes(4);
    });

    it("should wait out a pending rate limit before sending the delete", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValue(mockDeleteMutationResult(200));
      vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);
      mockElectron.X.isRateLimited.mockResolvedValue({
        isRateLimited: true,
        rateLimitReset: Date.now() + 1000,
      });

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(vm.waitForRateLimit).toHaveBeenCalledTimes(1);
      expect(mockDeleteFn).toHaveBeenCalledTimes(1);
      expect(
        vi.mocked(vm.waitForRateLimit).mock.invocationCallOrder[0],
      ).toBeLessThan(mockDeleteFn.mock.invocationCallOrder[0]);
    });

    it("should not wait when no rate limit is pending", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValue(mockDeleteMutationResult(200));
      vi.spyOn(vm, "waitForRateLimit").mockResolvedValue(undefined);

      await DeleteHelpers.deleteContentRetryLoop(vm, mockDeleteFn);

      expect(mockElectron.X.isRateLimited).toHaveBeenCalledWith(1);
      expect(vm.waitForRateLimit).not.toHaveBeenCalled();
    });

    it("should return failure after 3 unsuccessful tries for transient 500 errors", async () => {
      const mockDeleteFn = vi
        .fn()
        .mockResolvedValue(mockDeleteMutationResult(500));
      vi.spyOn(vm, "sleep").mockResolvedValue(undefined);

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result).toMatchObject({ success: false, statusCode: 500 });
      expect(result.diagnostics).toEqual({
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
          requestHostPath: null,
          operation: null,
          operationId: null,
          httpStatus: 500,
          errorSummary: "HTTP 500",
        },
      });
      expect(mockDeleteFn).toHaveBeenCalledTimes(3);
      // Sleeps only between retries, not after the final failed attempt
      expect(vm.sleep).toHaveBeenCalledTimes(2);
    });

    it("should surface rate-limit headers and body shape from the final attempt", async () => {
      const mockDeleteFn = vi.fn().mockResolvedValue(
        mockDeleteMutationResult(503, {
          rateLimitRemaining: 3,
          rateLimitReset: 1893456000,
          bodyKeys: ["errors"],
          errorCodes: [131],
        }),
      );
      vi.spyOn(vm, "sleep").mockResolvedValue(undefined);

      const result = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        mockDeleteFn,
      );

      expect(result.diagnostics).toEqual({
        statusCode: 503,
        attempts: 3,
        rateLimitRemaining: 3,
        rateLimitReset: 1893456000,
        retryAfter: null,
        bodyKeys: ["errors"],
        errorCodes: [131],
        networkError: false,
        deleteFailure: {
          exceptionName: null,
          timedOut: false,
          aborted: false,
          responseReceived: true,
          requestHostPath: null,
          operation: null,
          operationId: null,
          httpStatus: 503,
          errorSummary: "HTTP 503 (codes: 131)",
        },
      });
    });

    it.each([
      {
        label: "HTTP 400",
        response: mockDeleteMutationResult(400),
        expectedStatus: 400,
        expectedHttpStatus: 400,
      },
      {
        label: "HTTP 401",
        response: mockDeleteMutationResult(401),
        expectedStatus: 401,
        expectedHttpStatus: 401,
      },
      {
        label: "HTTP 403",
        response: mockDeleteMutationResult(403),
        expectedStatus: 403,
        expectedHttpStatus: 403,
      },
      {
        label: "HTTP 404",
        response: mockDeleteMutationResult(404),
        expectedStatus: 404,
        expectedHttpStatus: 404,
      },
      {
        label: "HTTP 200 GraphQL error",
        response: mockDeleteMutationResult(200, {
          bodyKeys: ["errors", "data"],
          errorCodes: [37],
          hasGraphqlErrors: true,
        }),
        expectedStatus: 200,
        expectedHttpStatus: 200,
      },
      {
        label: "WebviewUnavailable",
        response: mockDeleteMutationResult(0, {
          networkError: false,
          deleteFailure: {
            exceptionName: "WebviewUnavailable",
            errorSummary: "WebviewUnavailable: Webview is not available",
          },
        }),
        expectedStatus: 0,
        expectedHttpStatus: null,
      },
    ])(
      "should stop retrying immediately on non-transient $label",
      async ({ response, expectedStatus, expectedHttpStatus }) => {
        const mockDeleteFn = vi.fn().mockResolvedValue(response);
        vi.spyOn(vm, "sleep").mockResolvedValue(undefined);

        const result = await DeleteHelpers.deleteContentRetryLoop(
          vm,
          mockDeleteFn,
        );

        expect(result.success).toBe(false);
        expect(result.statusCode).toBe(expectedStatus);
        expect(result.diagnostics.attempts).toBe(1);
        expect(result.diagnostics.deleteFailure.httpStatus).toBe(
          expectedHttpStatus,
        );
        expect(mockDeleteFn).toHaveBeenCalledTimes(1);
        expect(vm.sleep).not.toHaveBeenCalled();
      },
    );

    it("should retry transient timeouts (status 0 and HTTP 408) and preserve null httpStatus on status 0", async () => {
      vi.spyOn(vm, "sleep").mockResolvedValue(undefined);

      const timeoutFn = vi.fn().mockResolvedValue(
        mockDeleteMutationResult(0, {
          networkError: true,
          deleteFailure: {
            exceptionName: "TimeoutError",
            timedOut: true,
            aborted: true,
            errorSummary: "TimeoutError: signal timed out",
          },
        }),
      );
      const timeoutResult = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        timeoutFn,
      );
      expect(timeoutResult.success).toBe(false);
      expect(timeoutResult.statusCode).toBe(0);
      expect(timeoutResult.diagnostics.attempts).toBe(3);
      expect(timeoutResult.diagnostics.deleteFailure).toMatchObject({
        exceptionName: "TimeoutError",
        timedOut: true,
        aborted: true,
        responseReceived: false,
        httpStatus: null,
        errorSummary: "TimeoutError: signal timed out",
      });
      expect(timeoutFn).toHaveBeenCalledTimes(3);
      expect(vm.sleep).toHaveBeenCalledTimes(2);

      const retry408 = vi
        .fn()
        .mockResolvedValueOnce(mockDeleteMutationResult(408))
        .mockResolvedValueOnce(mockDeleteMutationResult(200));
      const recovered = await DeleteHelpers.deleteContentRetryLoop(
        vm,
        retry408,
      );
      expect(recovered.success).toBe(true);
      expect(recovered.diagnostics.attempts).toBe(2);
    });
  });

  describe("deleteContentUpdateDatabase", () => {
    it("should return true when update succeeds", async () => {
      const mockUpdateFn = vi.fn().mockResolvedValue(undefined);

      const result = await DeleteHelpers.deleteContentUpdateDatabase(
        vm,
        mockUpdateFn,
        AutomationErrorType.x_runJob_deleteTweets_FailedToUpdateDeleteTimestamp,
        { id: "123" },
        0,
      );

      expect(result).toBe(true);
      expect(mockUpdateFn).toHaveBeenCalled();
      expect(vm.error).not.toHaveBeenCalled();
    });

    it("should return false and trigger error when update fails", async () => {
      const mockUpdateFn = vi.fn().mockRejectedValue(new Error("DB error"));

      const result = await DeleteHelpers.deleteContentUpdateDatabase(
        vm,
        mockUpdateFn,
        AutomationErrorType.x_runJob_deleteTweets_FailedToUpdateDeleteTimestamp,
        { id: "123" },
        0,
      );

      expect(result).toBe(false);
      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_FailedToUpdateDeleteTimestamp,
        { error: expect.stringContaining("DB error") },
        { item: { id: "123" }, index: 0 },
        true,
      );
    });
  });

  describe("deleteContentHandleFailure", () => {
    it("should trigger error with structured deleteFailure and update error count", async () => {
      vi.spyOn(vm, "syncProgress").mockResolvedValue(undefined);
      vm.progress.errorsOccured = 0;

      const deleteFailure = {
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
      };

      await DeleteHelpers.deleteContentHandleFailure(
        vm,
        AutomationErrorType.x_runJob_deleteTweets_FailedToDelete,
        {
          statusCode: 0,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: true,
          deleteFailure,
        },
        { id: "123" },
        0,
      );

      expect(vm.error).toHaveBeenCalledWith(
        AutomationErrorType.x_runJob_deleteTweets_FailedToDelete,
        {
          statusCode: 0,
          attempts: 3,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
          bodyKeys: null,
          errorCodes: null,
          networkError: true,
          deleteFailure,
        },
        { item: { id: "123" }, index: 0 },
        true,
      );
      expect(vm.progress.errorsOccured).toBe(1);
      expect(vm.syncProgress).toHaveBeenCalled();
    });
  });
});
