import { describe, it, expect, vi } from "vitest";
import type { WebviewTag } from "electron";
import { WebviewDiagnostics } from "./webview_diagnostics";

/**
 * A webview tag stub that records the listeners attached to it, so tests can
 * emit webview events and observe what the diagnostics captured.
 */
function createWebviewStub() {
  const handlers = new Map<string, Array<(event: unknown) => void>>();

  const webview = {
    addEventListener: vi.fn((name: string, handler: (event: never) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(handler as (event: unknown) => void);
      handlers.set(name, list);
    }),
    removeEventListener: vi.fn(
      (name: string, handler: (event: never) => void) => {
        const list = handlers.get(name) ?? [];
        handlers.set(
          name,
          list.filter((h) => h !== handler),
        );
      },
    ),
    emit(name: string, event: unknown) {
      for (const handler of [...(handlers.get(name) ?? [])]) {
        handler(event);
      }
    },
  } as unknown as WebviewTag & {
    emit(name: string, event: unknown): void;
  };

  return webview;
}

describe("WebviewDiagnostics", () => {
  it("records a failed load with its error details", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });

    const snapshot = diagnostics.snapshot();
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.entries[0]).toMatchObject({
      kind: "load-failed",
      url: "https://x.com/",
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      isMainFrame: true,
    });
  });

  it("records error-level console messages with parsed HTTP status", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("console-message", {
      level: 3,
      message:
        "Failed to load resource: the server responded with a status of 404 ()",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor.abc123.js",
    });

    const entries = diagnostics.snapshot().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "console-error",
      sourceId: "https://abs.twimg.com/vendor.abc123.js",
      httpStatus: 404,
    });
  });

  it("ignores console messages below error level", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("console-message", {
      level: 2,
      message: "warning: something is deprecated",
      line: 12,
      sourceId: "https://x.com/app.js",
    });
    webview.emit("console-message", {
      level: 0,
      message: "verbose noise",
      line: 0,
      sourceId: "",
    });

    expect(diagnostics.snapshot().entries).toHaveLength(0);
  });

  it("records a console error without an http status when none is present", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_BLOCKED_BY_CLIENT",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor.abc123.js",
    });

    const entries = diagnostics.snapshot().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "console-error" });
    expect(entries[0]).not.toHaveProperty("httpStatus");
  });

  it("caps captured entries, keeping the newest", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    for (let i = 0; i < 25; i++) {
      webview.emit("console-message", {
        level: 3,
        message: `error number ${i}`,
        line: 0,
        sourceId: "",
      });
    }

    const entries = diagnostics.snapshot().entries;
    expect(entries).toHaveLength(20);
    expect(entries[0]).toMatchObject({ message: "error number 5" });
    expect(entries[19]).toMatchObject({ message: "error number 24" });
  });

  it("attributes the failing script named in X's error page URL to its console error", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("console-message", {
      level: 3,
      message:
        "Failed to load resource: the server responded with a status of 404 ()",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor-3f2a9b.js",
    });
    webview.emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "vendor",
      origin: "cdn",
      scriptUrl: "https://abs.twimg.com/vendor-3f2a9b.js",
      httpStatus: 404,
    });
  });

  it("correlates a failedScript that appears before the console error", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });
    webview.emit("console-message", {
      level: 3,
      message:
        "Failed to load resource: the server responded with a status of 403 ()",
      line: 0,
      sourceId: "https://x.com/scripts/vendor-3f2a9b.js",
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "vendor",
      origin: "x",
      scriptUrl: "https://x.com/scripts/vendor-3f2a9b.js",
      httpStatus: 403,
    });
  });

  it("reports unknown origin when no console error matches the failing script", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("did-navigate", {
      url: "https://x.com/?failedScript=vendor",
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "vendor",
      origin: "unknown",
    });
  });

  it("reports the origin of a failedScript value that is a full URL", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("did-navigate", {
      url: `https://x.com/?failedScript=${encodeURIComponent("https://abs.twimg.com/vendor.js")}`,
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "https://abs.twimg.com/vendor.js",
      origin: "cdn",
      scriptUrl: "https://abs.twimg.com/vendor.js",
    });
  });

  it("detects failedScript on in-page navigation and on failed loads", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("did-navigate-in-page", {
      url: "https://x.com/likes?failedScript=likes",
      isMainFrame: true,
    });
    expect(diagnostics.snapshot().failedScript?.name).toBe("likes");

    diagnostics.clear();
    webview.emit("did-fail-load", {
      errorCode: -3,
      errorDescription: "ERR_ABORTED",
      validatedURL: "https://x.com/?failedScript=bookmarks",
      isMainFrame: true,
    });
    expect(diagnostics.snapshot().failedScript?.name).toBe("bookmarks");
  });

  it("classifies an app-internal script as app origin", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("console-message", {
      level: 3,
      message: "Failed to load resource: file://net::ERR_FILE_NOT_FOUND",
      line: 0,
      sourceId: "file:///home/user/cyd/index.html",
    });
    webview.emit("did-navigate", {
      url: "https://x.com/?failedScript=file:///home/user/cyd/index.html",
    });

    expect(diagnostics.snapshot().failedScript?.origin).toBe("app");
  });

  it("survives malformed event payloads without throwing", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    expect(() => {
      webview.emit("console-message", { level: 3 });
      webview.emit("did-fail-load", {});
      webview.emit("render-process-gone", { details: null });
      webview.emit("did-navigate", { url: 42 });
    }).not.toThrow();
  });

  it("stops recording after detach", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);
    diagnostics.detach();

    webview.emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });

    expect(diagnostics.snapshot().entries).toHaveLength(0);
  });

  it("records when the render process is gone", () => {
    const webview = createWebviewStub();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    webview.emit("render-process-gone", {
      details: { reason: "crashed", exitCode: 133 },
    });

    expect(diagnostics.snapshot().entries[0]).toMatchObject({
      kind: "render-process-gone",
      reason: "crashed",
      exitCode: 133,
    });
  });
});
