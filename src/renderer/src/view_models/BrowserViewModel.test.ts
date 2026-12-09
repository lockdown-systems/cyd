import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrowserViewModel } from "./BrowserViewModel";
import { TimeoutError, URLChangedError } from "./automation_failures";
import { AutomationErrorType } from "../automation_errors";
import { formatError } from "../util";
import {
  DiagnosticError,
  serializeDiagnosticError,
} from "../../../shared/diagnostics";
import {
  createMockAccount,
  createMockWebview,
  createMockEmitter,
  createEmittableWebview,
  lastErrorReport,
  mockElectronAPI,
} from "../test_util";

/**
 * Helper to create a mock BrowserViewModel instance with a webview already
 * handed to it, the way a platform view does at mount. It stands in for X or
 * Facebook.
 */
function createMockBrowserViewModel() {
  const vm = new BrowserViewModel(
    createMockAccount({ type: "X" }),
    createMockEmitter(),
  );

  // Set up the webview after construction (mimicking actual usage)
  vm.webview = createMockWebview();
  vm.webContentsID = 1;
  vm.isWebviewDestroyed = false;

  // Mock the log method to track calls
  vi.spyOn(vm, "log");

  return vm;
}

describe("BrowserViewModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockElectronAPI();
  });

  describe("clickElementByXPath", () => {
    it("returns true when element is clicked successfully", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(true);

      const result = await vm.clickElementByXPath("//button[@id='test']");

      expect(result).toBe(true);
      expect(mockWebview.executeJavaScript).toHaveBeenCalledWith(
        expect.stringContaining("//button[@id='test']"),
      );
    });

    it("returns false when element is not found", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(false);

      const result = await vm.clickElementByXPath("//nonexistent/xpath");

      expect(result).toBe(false);
    });

    it("returns false when webview is not available", async () => {
      const vm = createMockBrowserViewModel();
      vm.webview = null;

      const result = await vm.clickElementByXPath("//button[@id='test']");

      expect(result).toBe(false);
    });

    it("handles errors gracefully", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockRejectedValue(
        new Error("XPath error"),
      );

      const result = await vm.clickElementByXPath("//button[@id='test']");

      expect(result).toBe(false);
      expect(vm.log).toHaveBeenCalledWith(
        "clickElementByXPath",
        expect.stringContaining("Error clicking element"),
      );
    });

    it("executes correct XPath evaluation code", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(true);

      await vm.clickElementByXPath("//button[@class='submit']");

      const executeCall = vi.mocked(mockWebview.executeJavaScript).mock
        .calls[0][0];

      // Verify the code contains document.evaluate
      expect(executeCall).toContain("document.evaluate");
      // Verify it uses XPathResult.FIRST_ORDERED_NODE_TYPE
      expect(executeCall).toContain("XPathResult.FIRST_ORDERED_NODE_TYPE");
      // Verify it calls click on the element
      expect(executeCall).toContain(".click()");
      // Verify it includes the XPath
      expect(executeCall).toContain("//button[@class='submit']");
    });
  });

  describe("safeExecuteJavaScript", () => {
    it("returns success with value when JavaScript executes successfully", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue({
        foo: "bar",
      });

      const result = await vm.safeExecuteJavaScript<{ foo: string }>(
        "(() => ({ foo: 'bar' }))()",
        "testContext",
      );

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.value).toEqual({ foo: "bar" });
      }
    });

    it("returns success false when webview is not available", async () => {
      const vm = createMockBrowserViewModel();
      vm.webview = null;

      const result = await vm.safeExecuteJavaScript<boolean>(
        "(() => true)()",
        "testContext",
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Webview is not available");
      }
      expect(vm.log).toHaveBeenCalledWith(
        "testContext",
        "Webview is not available",
      );
    });

    it("returns success false when JavaScript execution throws", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockRejectedValue(
        new Error("JS execution failed"),
      );

      const result = await vm.safeExecuteJavaScript<boolean>(
        "(() => { throw new Error('test'); })()",
        "testContext",
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("JS execution failed");
      }
      expect(vm.log).toHaveBeenCalledWith(
        "testContext",
        expect.stringContaining("Error:"),
      );
    });

    it("does not log when no logContext is provided", async () => {
      const vm = createMockBrowserViewModel();
      vm.webview = null;

      await vm.safeExecuteJavaScript<boolean>("(() => true)()");

      // Should not have logged anything since no context was provided
      expect(vm.log).not.toHaveBeenCalled();
    });

    it("returns success false when webview is destroyed", async () => {
      const vm = createMockBrowserViewModel();
      vm.isWebviewDestroyed = true;

      const result = await vm.safeExecuteJavaScript<boolean>(
        "(() => true)()",
        "testContext",
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("Webview is not available");
      }
    });

    it("handles primitive return values correctly", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(42);

      const result = await vm.safeExecuteJavaScript<number>(
        "(() => 42)()",
        "testContext",
      );

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.value).toBe(42);
      }
    });

    it("handles array return values correctly", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue([1, 2, 3]);

      const result = await vm.safeExecuteJavaScript<number[]>(
        "(() => [1, 2, 3])()",
        "testContext",
      );

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.value).toEqual([1, 2, 3]);
      }
    });
  });

  describe("getWebview", () => {
    it("returns webview when not destroyed", () => {
      const vm = createMockBrowserViewModel();
      vm.isWebviewDestroyed = false;

      const webview = vm.getWebview();

      expect(webview).not.toBeNull();
    });

    it("returns null when webview is destroyed", () => {
      const vm = createMockBrowserViewModel();
      vm.isWebviewDestroyed = true;

      const webview = vm.getWebview();

      expect(webview).toBeNull();
    });

    it("returns null when webview is null", () => {
      const vm = createMockBrowserViewModel();
      vm.webview = null;

      const webview = vm.getWebview();

      expect(webview).toBeNull();
    });
  });

  describe("destroy", () => {
    it("marks webview as destroyed", () => {
      const vm = createMockBrowserViewModel();
      expect(vm.isWebviewDestroyed).toBe(false);

      vm.destroy();

      expect(vm.isWebviewDestroyed).toBe(true);
    });
  });

  describe("doesSelectorExist", () => {
    it("returns true when selector exists", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(true);

      const result = await vm.doesSelectorExist(".my-class");

      expect(result).toBe(true);
      expect(mockWebview.executeJavaScript).toHaveBeenCalledWith(
        expect.stringContaining(".my-class"),
      );
    });

    it("returns false when selector does not exist", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(false);

      const result = await vm.doesSelectorExist(".nonexistent");

      expect(result).toBe(false);
    });
  });

  describe("countSelectorsFound", () => {
    it("returns count of matching selectors", async () => {
      const vm = createMockBrowserViewModel();
      const mockWebview = vm.getWebview()!;

      vi.mocked(mockWebview.executeJavaScript).mockResolvedValue(5);

      const result = await vm.countSelectorsFound(".item");

      expect(result).toBe(5);
    });
  });

  describe("error reporting", () => {
    it("attaches the page URL and a screenshot when the person can see the browser", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = true;
      vi.mocked(vm.getWebview()!.getURL).mockReturnValue(
        "https://x.com/settings",
      );

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.screenshot).toBe("data:image/png;base64,test");
      expect(report.sensitiveContext.currentURL).toBe("https://x.com/settings");
    });

    it("still creates the report when capturePage throws", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = true;
      vi.mocked(vm.getWebview()!.getURL).mockReturnValue(
        "https://x.com/settings",
      );
      vi.mocked(vm.getWebview()!.capturePage).mockRejectedValue(
        new Error("Current display surface not available for capture"),
      );

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const [, , , , , screenshot, sensitiveContext] = vi.mocked(
        window.electron.database.createErrorReport,
      ).mock.calls[0];
      // No screenshot, but the report went out anyway...
      expect(screenshot).toBe("");
      const context = JSON.parse(sensitiveContext as string);
      expect(context.captureError).toContain(
        "Current display surface not available for capture",
      );
      expect(context.pageState).toMatchObject({
        showBrowser: true,
        webviewAttached: true,
      });
    });

    it("reports page surface state with the report", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = false;
      vi.mocked(vm.getWebview()!.getURL).mockReturnValue("https://x.com/home");

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const [, , , , , , sensitiveContext] = vi.mocked(
        window.electron.database.createErrorReport,
      ).mock.calls[0];
      const context = JSON.parse(sensitiveContext as string);
      expect(context.pageState).toMatchObject({
        visibilityState: expect.any(String),
        showBrowser: false,
        webviewAttached: true,
      });
    });

    it("attaches the page URL but no screenshot while the browser is hidden", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = false;
      vi.mocked(vm.getWebview()!.getURL).mockReturnValue(
        "https://x.com/settings",
      );

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.screenshot).toBe("");
      expect(report.sensitiveContext.currentURL).toBe("https://x.com/settings");
    });

    it("attaches the webContentsId and load phase to the error report", async () => {
      const { webview, emit } = createEmittableWebview();

      const vm = new BrowserViewModel(
        createMockAccount({ type: "X" }),
        createMockEmitter(),
      );
      const initPromise = vm.init(webview);
      await vi.waitFor(() => {
        expect(webview.addEventListener).toHaveBeenCalledWith(
          "dom-ready",
          expect.any(Function),
        );
      });
      emit("dom-ready", {});
      await initPromise;

      emit("did-start-loading", {});

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.sensitiveContext.webContentsId).toBe(1);
      expect(report.sensitiveContext.webviewDiagnostics.loadPhase).toBe(
        "loading",
      );
    });

    it("omits the webContentsId once the webview is gone, but still reports", async () => {
      const vm = createMockBrowserViewModel();
      vm.destroy();

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.sensitiveContext).not.toHaveProperty("webContentsId");
      expect(report.sensitiveContext).not.toHaveProperty("currentURL");
    });

    it("still produces a report when the webview throws while being inspected", async () => {
      const vm = createMockBrowserViewModel();
      const webview = vm.getWebview()!;
      vi.mocked(webview.getWebContentsId).mockImplementation(() => {
        throw new Error("Render frame was disposed");
      });
      vi.mocked(webview.getURL).mockImplementation(() => {
        throw new Error("Render frame was disposed");
      });

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      expect(window.electron.database.createErrorReport).toHaveBeenCalledTimes(
        1,
      );
      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      // The id cached at dom-ready is all a dying webview can still offer.
      expect(report.sensitiveContext.webContentsId).toBe(1);
      expect(report.sensitiveContext).not.toHaveProperty("currentURL");
      expect(report.sensitiveContext).toHaveProperty("webviewDiagnostics");
    });

    it("keeps the URL and drops only the screenshot when capturePage throws", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = true;
      vi.mocked(vm.getWebview()!.getURL).mockReturnValue(
        "https://x.com/settings",
      );
      vi.mocked(vm.getWebview()!.capturePage).mockImplementation(() => {
        throw new Error("Render frame was disposed");
      });

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.screenshot).toBe("");
      expect(report.sensitiveContext.currentURL).toBe("https://x.com/settings");
    });

    it("omits the webContentsId when the webview is gone and none was cached", async () => {
      const vm = createMockBrowserViewModel();
      vm.webContentsID = null;
      const webview = vm.getWebview()!;
      vi.mocked(webview.getWebContentsId).mockImplementation(() => {
        throw new Error("Render frame was disposed");
      });

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.sensitiveContext).not.toHaveProperty("webContentsId");
      expect(report.sensitiveContext).toHaveProperty("webviewDiagnostics");
    });

    it("attaches no page once the webview is gone", async () => {
      const vm = createMockBrowserViewModel();
      vm.showBrowser = true;
      vm.destroy();

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.screenshot).toBe("");
      expect(report.sensitiveContext).not.toHaveProperty("currentURL");
    });

    it("attaches webview diagnostics captured before the failure", async () => {
      const { webview, emit } = createEmittableWebview();

      const vm = new BrowserViewModel(
        createMockAccount({ type: "X" }),
        createMockEmitter(),
      );
      const initPromise = vm.init(webview);
      await vi.waitFor(() => {
        expect(webview.addEventListener).toHaveBeenCalledWith(
          "dom-ready",
          expect.any(Function),
        );
      });
      emit("dom-ready", {});
      await initPromise;

      emit("console-message", {
        level: 3,
        message:
          "Failed to load resource: the server responded with a status of 404 ()",
        line: 0,
        sourceId: "https://abs.twimg.com/vendor-9f31.js",
      });
      emit("did-navigate", {
        url: "https://x.com/i/flow/login?failedScript=vendor",
      });

      await vm.error(AutomationErrorType.x_unknownError, null, null, true);

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.sensitiveContext.webviewDiagnostics.failedScript).toEqual({
        name: "vendor",
        origin: "cdn",
        scriptUrl: "https://abs.twimg.com/vendor-9f31.js",
        httpStatus: 404,
      });
      expect(
        report.sensitiveContext.webviewDiagnostics.entries.some(
          (entry: { kind: string }) => entry.kind === "console-error",
        ),
      ).toBe(true);
    });

    it("merges the caught error's sensitive payload into sensitiveContextData only", async () => {
      const vm = createMockBrowserViewModel();
      const packaged = serializeDiagnosticError(
        new DiagnosticError("write failed", { stage: "write-html" }),
        undefined,
        { targetPath: "/Users/alice/Cyd/archive.js" },
      );
      const error = new Error(
        `Error invoking remote method 'archive:savePage': ${packaged}`,
      );

      await vm.error(
        AutomationErrorType.x_unknownError,
        { error: formatError(error) },
        null,
        true,
        error,
      );

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      // The full path reached the sensitive bucket...
      expect(report.sensitiveContext.targetPath).toBe(
        "/Users/alice/Cyd/archive.js",
      );
      // ...and never the report data, which is always submitted.
      expect(JSON.stringify(report.errorReport)).not.toContain("/Users/alice");
      // The shareable diagnostics still ride the report text.
      expect(JSON.stringify(report.errorReport)).toContain("write-html");
    });

    it("produces a normal report when the error carries no sensitive payload", async () => {
      const vm = createMockBrowserViewModel();

      await vm.error(
        AutomationErrorType.x_unknownError,
        { error: formatError(new Error("plain failure")) },
        null,
        true,
        new Error("plain failure"),
      );

      const report = lastErrorReport(
        vi.mocked(window.electron.database.createErrorReport),
      );
      expect(report.sensitiveContext).not.toHaveProperty("targetPath");
      expect(report.sensitiveContext).not.toHaveProperty("rawUrl");
      expect(report.errorReport.error).toContain("plain failure");
    });
  });

  describe("TimeoutError", () => {
    it("creates error with selector in message", () => {
      const error = new TimeoutError(".my-selector");

      expect(error.message).toContain(".my-selector");
      expect(error.name).toBe("TimeoutError");
    });
  });

  describe("URLChangedError", () => {
    it("creates error with URL info", () => {
      const error = new URLChangedError(
        "https://old.com",
        "https://new.com",
        [],
      );

      expect(error.message).toContain("https://old.com");
      expect(error.message).toContain("https://new.com");
      expect(error.name).toBe("URLChangedError");
    });

    it("includes valid URLs when provided", () => {
      const error = new URLChangedError("https://old.com", "https://new.com", [
        "https://valid1.com",
        "https://valid2.com",
      ]);

      expect(error.message).toContain("https://valid1.com");
      expect(error.message).toContain("https://valid2.com");
    });
  });
});

describe("BrowserViewModel loadURL settling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockElectronAPI();
  });

  // loadURL sleeps after a navigation on purpose: script run too soon after a
  // page load races the single-page app's own next navigation, which hangs
  // executeJavaScript and has crashed the browser process. The sleep was
  // called without await, so the pause never happened and loadURL returned
  // straight into that window.
  it("does not resolve until the post-navigation sleep has finished", async () => {
    const vm = createMockBrowserViewModel();
    const mockWebview = vm.getWebview()!;
    vi.mocked(mockWebview.loadURL).mockResolvedValue(undefined);
    vi.spyOn(vm, "waitForLoadingToFinish").mockResolvedValue(undefined);

    let releaseSleep: () => void = () => {};
    const sleepStarted = new Promise<void>((sleepIsRunning) => {
      vi.spyOn(vm, "sleep").mockImplementation(() => {
        sleepIsRunning();
        return new Promise<void>((resolve) => {
          releaseSleep = resolve;
        });
      });
    });

    let resolved = false;
    const loading = vm.loadURL("https://x.com/home").then(() => {
      resolved = true;
    });

    await sleepStarted;
    // A macrotask, not a microtask: without it the promise chain has not had a
    // chance to settle and the assertion passes whether or not the sleep is
    // awaited.
    await new Promise((flushed) => setTimeout(flushed, 0));
    expect(resolved).toBe(false);

    releaseSleep();
    await loading;
    expect(resolved).toBe(true);
  });
});
