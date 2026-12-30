import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as RateLimit from "./rate_limit";
import type { XViewModel } from "./view_model";
import { XViewModel as XViewModelClass } from "./view_model";
import { InternetDownError, URLChangedError } from "../BaseViewModel";
import { AutomationErrorType } from "../../automation_errors";
import { translate } from "../../i18n/translator";
import type { Account } from "../../../../shared_types";
import { emptyXRateLimitInfo } from "../../../../shared_types";

interface MockElectronX {
  resetRateLimitInfo: ReturnType<typeof vi.fn>;
  isRateLimited: ReturnType<typeof vi.fn>;
}

describe("rate_limit.ts", () => {
  let mockVM: Partial<XViewModel>;
  let mockElectronX: MockElectronX;
  let currentURL: string;

  beforeEach(() => {
    // Track current URL to simulate browser behavior
    currentURL = "https://x.com/home";

    // Create mock Electron API
    mockElectronX = {
      resetRateLimitInfo: vi.fn().mockResolvedValue(undefined),
      isRateLimited: vi.fn().mockResolvedValue(emptyXRateLimitInfo()),
    };

    // Setup window.electron mock
    (global as unknown as { window: { electron: unknown } }).window = {
      electron: {
        X: mockElectronX,
      },
    };

    // Create mock view model
    mockVM = {
      account: {
        id: 1,
      } as Partial<Account> as Account,
      rateLimitInfo: emptyXRateLimitInfo(),
      webview: {
        getURL: vi.fn().mockImplementation(() => currentURL),
        executeJavaScript: vi.fn().mockResolvedValue(""),
      } as unknown as Partial<XViewModel["webview"]> as XViewModel["webview"],
      cancelWaitForURL: false,
      state: "RunJobs",
      loginCompleted: false,
      viewerFetched: false,
      isPaused: false,
      instructions: "",
      t: translate,
      pause: vi.fn().mockImplementation(() => {
        mockVM.isPaused = true;
      }),
      log: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
      error: vi.fn().mockResolvedValue(undefined),
      waitForPause: vi.fn().mockResolvedValue(undefined),
      loadURL: vi.fn().mockImplementation(async (url: string) => {
        // Simulate loading the URL
        currentURL = url;
      }),
      emitter: {
        emit: vi.fn(),
      } as Partial<XViewModel["emitter"]> as XViewModel["emitter"],
      waitForRateLimit: vi.fn(),
    };

    // Use the real redirect-context construction so the thrown error carries
    // the same context it would in production.
    (mockVM as Record<string, unknown>).buildURLChangedError = (
      XViewModelClass.prototype as unknown as {
        buildURLChangedError: (
          expectedURL: string,
          actualURL: string,
        ) => Promise<URLChangedError>;
      }
    ).buildURLChangedError.bind(mockVM);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("loadURLWithRateLimit URL-change check", () => {
    it("reports and stops when the webview URL cannot be parsed", async () => {
      // A detached/mid-navigation webview hands back an empty URL string,
      // which `new URL` rejects.
      currentURL = "";
      mockVM.loadURL = vi.fn().mockResolvedValue(undefined);

      const loaded = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/settings",
      );

      expect(loaded).toBe(false);
      expect(mockVM.error).toHaveBeenCalledTimes(1);
      const [errorType, errorReportData, sensitiveContextData] = vi.mocked(
        mockVM.error!,
      ).mock.calls[0];
      expect(errorType).toBe(AutomationErrorType.x_loadURLError);
      // Shareable report data carries the hosts only...
      expect(errorReportData.requestedURLHost).toBe("https://x.com");
      expect(errorReportData.currentURLHost).toBeNull();
      expect(JSON.stringify(errorReportData)).not.toContain("settings");
      // ...the full strings ride the sensitive bucket.
      expect(sensitiveContextData.requestedURL).toBe("https://x.com/settings");
      expect(sensitiveContextData.currentURL).toBe("");
    });

    it("does not report a URL change when both URLs parse", async () => {
      currentURL = "https://x.com/home";

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/home",
      );

      expect(mockVM.error).not.toHaveBeenCalled();
    });
  });

  describe("waitForRateLimit", () => {
    it("should calculate wait time from rateLimitReset", async () => {
      const futureTime = Math.floor(Date.now() / 1000) + 300; // 5 minutes in the future
      mockVM.rateLimitInfo = {
        ...emptyXRateLimitInfo(),
        isRateLimited: true,
        rateLimitReset: futureTime,
      };

      await RateLimit.waitForRateLimit(mockVM as XViewModel);

      // Should sleep for approximately 300 seconds (300,000 ms)
      expect(mockVM.sleep).toHaveBeenCalledWith(expect.any(Number));
      const sleepCall = vi.mocked(mockVM.sleep!).mock.calls[0][0];
      expect(sleepCall).toBeGreaterThan(295000); // Allow some tolerance
      expect(sleepCall).toBeLessThan(305000);
    });

    it("should sleep for 0 if rateLimitReset is in the past", async () => {
      const pastTime = Math.floor(Date.now() / 1000) - 100;
      mockVM.rateLimitInfo = {
        ...emptyXRateLimitInfo(),
        isRateLimited: true,
        rateLimitReset: pastTime,
      };

      await RateLimit.waitForRateLimit(mockVM as XViewModel);

      // Should sleep for negative or 0 time
      const sleepCall = vi.mocked(mockVM.sleep!).mock.calls[0][0];
      expect(sleepCall).toBeLessThanOrEqual(0);
    });

    it("should reset rate limit info after waiting", async () => {
      mockVM.rateLimitInfo = {
        ...emptyXRateLimitInfo(),
        isRateLimited: true,
        rateLimitReset: Math.floor(Date.now() / 1000) + 10,
      };

      await RateLimit.waitForRateLimit(mockVM as XViewModel);

      expect(mockElectronX.resetRateLimitInfo).toHaveBeenCalledWith(1);
      expect(mockVM.rateLimitInfo).toEqual(emptyXRateLimitInfo());
    });

    it("should wait for pause after sleep", async () => {
      mockVM.rateLimitInfo = {
        ...emptyXRateLimitInfo(),
        isRateLimited: true,
        rateLimitReset: Math.floor(Date.now() / 1000) + 10,
      };

      await RateLimit.waitForRateLimit(mockVM as XViewModel);

      expect(mockVM.waitForPause).toHaveBeenCalled();
    });

    it("should log rate limit info", async () => {
      const rateLimitInfo = {
        ...emptyXRateLimitInfo(),
        isRateLimited: true,
        rateLimitReset: Math.floor(Date.now() / 1000) + 10,
      };
      mockVM.rateLimitInfo = rateLimitInfo;

      await RateLimit.waitForRateLimit(mockVM as XViewModel);

      expect(mockVM.log).toHaveBeenCalledWith(
        "waitForRateLimit",
        rateLimitInfo,
      );
      expect(mockVM.log).toHaveBeenCalledWith(
        "waitForRateLimit",
        "finished waiting for rate limit",
      );
      expect(mockVM.log).toHaveBeenCalledWith(
        "waitForRateLimit",
        "finished waiting for pause",
      );
    });
  });

  describe("loadURLWithRateLimit", () => {
    it("should reset rate limit info before loading", async () => {
      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(mockElectronX.resetRateLimitInfo).toHaveBeenCalledWith(1);
    });

    it("should load URL successfully", async () => {
      const loaded = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(loaded).toBe(true);
      expect(mockVM.loadURL).toHaveBeenCalledWith("https://x.com/test");
    });

    it("should check if rate limited after loading", async () => {
      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(mockElectronX.isRateLimited).toHaveBeenCalledWith(1);
    });

    it("pauses with reconnect instructions and returns false on InternetDownError without emitting cancel or filing an error report", async () => {
      const internetError = new InternetDownError();
      vi.mocked(mockVM.loadURL!).mockRejectedValueOnce(internetError);

      const loaded = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(loaded).toBe(false);
      expect(mockVM.isPaused).toBe(true);
      expect(mockVM.instructions).toBe(
        translate("viewModels.x.helpers.internetDown"),
      );
      expect(mockVM.instructions).toContain("Resume");
      expect(mockVM.emitter?.emit).not.toHaveBeenCalled();
      expect(mockVM.error).not.toHaveBeenCalled();
    });

    it("should handle other load errors", async () => {
      const genericError = new Error("Load failed");
      vi.mocked(mockVM.loadURL!).mockRejectedValueOnce(genericError);

      const loaded = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(loaded).toBe(false);
      expect(mockVM.isPaused).toBe(false);
      expect(mockVM.instructions).toBe("");
      expect(mockVM.error).toHaveBeenCalledWith(
        AutomationErrorType.x_loadURLError,
        expect.objectContaining({
          url: "https://x.com/test",
          error: expect.stringContaining("Load failed"),
        }),
        expect.objectContaining({
          currentURL: "https://x.com/home",
        }),
      );
    });

    it("attaches certificate diagnostics to x_loadURLError when available", async () => {
      const certError = new Error(
        "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_CERT_AUTHORITY_INVALID (-202) loading 'https://x.com/test'",
      );
      vi.mocked(mockVM.loadURL!).mockRejectedValueOnce(certError);

      const diagnostic = {
        at: new Date().toISOString(),
        host: "x.com",
        verificationPath: "mitm-mismatch-chromium",
        verificationResult: "CERT_AUTHORITY_INVALID",
        errorCode: -202,
        isIssuedByKnownRoot: false,
        chain: "proxy-or-enterprise",
        issuerName: "Corp Proxy CA",
        subjectName: "x.com",
        validFrom: "2024-01-01T00:00:00.000Z",
        validTo: "2027-01-01T00:00:00.000Z",
        proxyConfigured: true,
      };
      const getRecentCertDiagnostics = vi.fn().mockResolvedValue([diagnostic]);
      (
        global as unknown as {
          window: { electron: Record<string, unknown> };
        }
      ).window.electron.getRecentCertDiagnostics = getRecentCertDiagnostics;

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(getRecentCertDiagnostics).toHaveBeenCalledWith("x.com");
      expect(mockVM.error).toHaveBeenCalledWith(
        AutomationErrorType.x_loadURLError,
        expect.objectContaining({
          url: "https://x.com/test",
          netErrorCode: "ERR_CERT_AUTHORITY_INVALID",
          netErrorNumber: -202,
          certDiagnostics: diagnostic,
        }),
        expect.objectContaining({
          currentURL: "https://x.com/home",
        }),
      );
    });

    it("still reports x_loadURLError when certificate diagnostics are unavailable", async () => {
      const certError = new Error(
        "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_CERT_AUTHORITY_INVALID (-202) loading 'https://x.com/test'",
      );
      vi.mocked(mockVM.loadURL!).mockRejectedValueOnce(certError);
      // The default test electron mock has no cert diagnostics bridge

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(mockVM.error).toHaveBeenCalledWith(
        AutomationErrorType.x_loadURLError,
        expect.objectContaining({
          url: "https://x.com/test",
          netErrorCode: "ERR_CERT_AUTHORITY_INVALID",
          netErrorNumber: -202,
        }),
        expect.objectContaining({
          currentURL: "https://x.com/home",
        }),
      );
      const errorCall = vi.mocked(mockVM.error!).mock.calls[0];
      expect(errorCall[1]).not.toHaveProperty("certDiagnostics");
    });

    it("should allow URL changes that match expectedURLs (string)", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/i/flow/login",
      );

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login",
        ["https://x.com/i/flow/login"],
      );

      // Should not throw error
      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "expected, URL change to https://x.com/i/flow/login",
      );
    });

    it("should allow URL changes that match expectedURLs (regex)", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/i/flow/login?mx=2",
      );

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login",
        [/^https:\/\/x\.com\/i\/flow/],
      );

      // Should not throw error
      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        expect.stringContaining("expected, URL change"),
      );
    });

    it("should throw URLChangedError for unexpected URL changes", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/unexpected",
      );

      await expect(
        RateLimit.loadURLWithRateLimit(
          mockVM as XViewModel,
          "https://x.com/login",
          ["https://x.com/home"],
        ),
      ).rejects.toThrow(URLChangedError);

      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "UNEXPECTED, URL change to https://x.com/unexpected",
      );
    });

    it("should ignore unexpected URL changes if cancelled", async () => {
      mockVM.cancelWaitForURL = true;
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/unexpected",
      );

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login",
        ["https://x.com/home"],
      );

      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "UNEXPECTED, URL change to https://x.com/unexpected, but ignoring because canceled",
      );
    });

    it("should ignore query string changes in URL", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/login?mx=2",
      );

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login",
      );

      // Should not throw error because only query string changed
      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "finished loading URL",
      );
    });

    it("should allow redirects when redirectOk is true", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/different-page",
      );

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login",
        [],
        true, // redirectOk
      );

      // Should not check for URL changes
      expect(mockVM.log).not.toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "checking if URL changed",
      );
    });

    it("should retry after rate limit", async () => {
      // First attempt: rate limited
      mockElectronX.isRateLimited
        .mockResolvedValueOnce({
          ...emptyXRateLimitInfo(),
          isRateLimited: true,
          rateLimitReset: Math.floor(Date.now() / 1000) + 10,
        })
        // Second attempt: not rate limited
        .mockResolvedValueOnce(emptyXRateLimitInfo());

      // Mock waitForRateLimit to just update the rateLimitInfo
      vi.mocked(mockVM.waitForRateLimit!).mockImplementation(async () => {
        mockVM.rateLimitInfo = emptyXRateLimitInfo();
      });

      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      // Should call loadURL twice
      expect(mockVM.loadURL).toHaveBeenCalledTimes(2);
      expect(mockVM.waitForRateLimit).toHaveBeenCalledTimes(1);
    });

    it("attaches a redacted redirectContext to the thrown error", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/i/premium_sign_up",
      );
      mockVM.state = "RunJobs";
      mockVM.loginCompleted = true;
      mockVM.viewerFetched = true;

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/home",
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(URLChangedError);
      expect((error as URLChangedError).redirectContext).toEqual({
        state: "RunJobs",
        expectedRoute: "/home",
        actualRouteClass: "premium",
        hasVisibleSecurityPrompt: false,
        loginCompleted: true,
        viewerFetched: true,
      });
    });

    it("redacts handle-like segments in the expected route", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/notifications",
      );

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/secretuser/following",
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(URLChangedError);
      const context = (error as URLChangedError).redirectContext;
      expect(context?.expectedRoute).toBe("/<handle>/following");
      expect(JSON.stringify(context)).not.toContain("secretuser");
    });

    it("strips query strings from the expected route", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue("https://x.com/home");

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/login?redirect=/secretuser&foo=bar",
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(URLChangedError);
      const context = (error as URLChangedError).redirectContext;
      expect(context?.expectedRoute).toBe("/login");
      expect(JSON.stringify(context)).not.toContain("secretuser");
    });

    it("flags a visible security prompt on the actual page", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/account/access",
      );
      vi.mocked(mockVM.webview!.executeJavaScript).mockResolvedValue(
        "Unusual activity detected. Verify your identity to continue.",
      );

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/home",
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(URLChangedError);
      const context = (error as URLChangedError).redirectContext;
      expect(context?.actualRouteClass).toBe("account-access");
      expect(context?.hasVisibleSecurityPrompt).toBe(true);
    });

    it("treats a failing security-prompt probe as no prompt", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue(
        "https://x.com/account/access",
      );
      vi.mocked(mockVM.webview!.executeJavaScript).mockRejectedValue(
        new Error("webview gone"),
      );

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/home",
      ).catch((e: unknown) => e);

      expect(
        (error as URLChangedError).redirectContext?.hasVisibleSecurityPrompt,
      ).toBe(false);
    });

    it("classifies about:blank landings as blank", async () => {
      vi.mocked(mockVM.webview!.getURL).mockReturnValue("about:blank");

      const error = await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/home",
      ).catch((e: unknown) => e);

      expect((error as URLChangedError).redirectContext?.actualRouteClass).toBe(
        "blank",
      );
    });

    it("should log important steps", async () => {
      await RateLimit.loadURLWithRateLimit(
        mockVM as XViewModel,
        "https://x.com/test",
      );

      expect(mockVM.log).toHaveBeenCalledWith("loadURLWithRateLimit", [
        "https://x.com/test",
        [],
        false,
      ]);
      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "URL loaded successfully",
      );
      expect(mockVM.log).toHaveBeenCalledWith(
        "loadURLWithRateLimit",
        "finished loading URL",
      );
    });
  });
});
