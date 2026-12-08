import { describe, it, expect } from "vitest";
import {
  WebviewDiagnostics,
  type WebviewDiagnosticsSnapshot,
} from "./webview_diagnostics";
import { createEmittableWebview } from "../test_util";

function snapshotOf(
  diagnostics: WebviewDiagnostics,
): WebviewDiagnosticsSnapshot {
  return diagnostics.snapshot();
}

describe("WebviewDiagnostics", () => {
  it("records a failed load with its error details", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });

    const snapshot = snapshotOf(diagnostics);
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.entries[0]).toMatchObject({
      kind: "load-failed",
      url: "https://x.com/",
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      isMainFrame: true,
    });
  });

  it("records when the render process is gone", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("render-process-gone", {
      details: { reason: "crashed", exitCode: 133 },
    });

    expect(diagnostics.snapshot().entries[0]).toMatchObject({
      kind: "render-process-gone",
      reason: "crashed",
      exitCode: 133,
    });
  });

  it("records error-level console messages with parsed HTTP status, and no message text", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message:
        "Failed to load resource: the server responded with a status of 404 ()",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor-3f2a9b.js",
    });

    const entries = diagnostics.snapshot().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "console-error",
      sourceId: "https://abs.twimg.com/vendor-3f2a9b.js",
      httpStatus: 404,
    });
    // Console text is untrusted page content and is never stored.
    expect(entries[0]).not.toHaveProperty("message");
  });

  it("parses net:: errors from console messages into netError", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_BLOCKED_BY_CLIENT",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor.js",
    });

    const entries = diagnostics.snapshot().entries;
    expect(entries[0]).toMatchObject({
      netError: "net::ERR_BLOCKED_BY_CLIENT",
    });
  });

  it("ignores console messages below error level", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 2,
      message: "warning: something is deprecated",
      line: 12,
      sourceId: "https://x.com/app.js",
    });
    emit("console-message", {
      level: 0,
      message: "verbose noise",
      line: 0,
      sourceId: "",
    });

    expect(diagnostics.snapshot().entries).toHaveLength(0);
  });

  it("strips credentials, query strings and fragments from stored URLs", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_CONNECTION_RESET",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor.js?token=secret123#fragment",
    });
    emit("did-fail-load", {
      errorCode: -106,
      errorDescription: "ERR_INTERNET_DISCONNECTED",
      validatedURL: "https://x.com/login?secret=abc123&failedScript=vendor",
      isMainFrame: true,
    });

    const entries = diagnostics.snapshot().entries;
    expect(entries[0]).toMatchObject({
      sourceId: "https://abs.twimg.com/vendor.js",
    });
    expect(entries[1]).toMatchObject({
      url: "https://x.com/login",
    });
    expect(JSON.stringify(entries)).not.toContain("secret");
  });

  it("caps captured entries, keeping the newest", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    for (let i = 0; i < 25; i++) {
      emit("console-message", {
        level: 3,
        message: `Failed to load resource: net::ERR_TEST_${i}`,
        line: 0,
        sourceId: "",
      });
    }

    const entries = diagnostics.snapshot().entries;
    expect(entries).toHaveLength(20);
    expect(entries[0]).toMatchObject({ netError: "net::ERR_TEST_5" });
    expect(entries[19]).toMatchObject({ netError: "net::ERR_TEST_24" });
  });

  it("attributes the failing script named in X's error page URL to its console error", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message:
        "Failed to load resource: the server responded with a status of 404 ()",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor-3f2a9b.js",
    });
    emit("did-navigate", {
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
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });
    emit("console-message", {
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

  it("prefers the most recent matching console error when correlating", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_OLD",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor-old.js",
    });
    emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_NEW",
      line: 0,
      sourceId: "https://abs.twimg.com/vendor-new.js",
    });
    emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });

    expect(diagnostics.snapshot().failedScript).toMatchObject({
      scriptUrl: "https://abs.twimg.com/vendor-new.js",
      netError: "net::ERR_NEW",
    });
  });

  it("does not correlate a console error from a similarly named script", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("console-message", {
      level: 3,
      message: "Failed to load resource: net::ERR_X",
      line: 0,
      sourceId: "https://abs.twimg.com/notvendor.js",
    });
    emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "vendor",
      origin: "unknown",
    });
  });

  it("forgets the failing script once a navigation without one happens", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate", {
      url: "https://x.com/i/flow/login?failedScript=vendor",
    });
    expect(diagnostics.snapshot().failedScript?.name).toBe("vendor");

    emit("did-navigate", { url: "https://x.com/home" });
    expect(diagnostics.snapshot().failedScript).toBeNull();
  });

  it("reports unknown origin when no console error matches the failing script", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate", {
      url: "https://x.com/?failedScript=vendor",
    });

    expect(diagnostics.snapshot().failedScript).toEqual({
      name: "vendor",
      origin: "unknown",
    });
  });

  it("reports the origin of a failedScript value that is a full URL, without credentials", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate", {
      url: `https://x.com/?failedScript=${encodeURIComponent(
        "https://user:pass@abs.twimg.com/vendor.js?token=abc",
      )}`,
    });

    const failedScript = diagnostics.snapshot().failedScript;
    expect(failedScript?.origin).toBe("cdn");
    expect(failedScript?.scriptUrl).toBe("https://abs.twimg.com/vendor.js");
    expect(JSON.stringify(failedScript)).not.toContain("token");
    expect(JSON.stringify(failedScript)).not.toContain("pass");
  });

  it("detects failedScript on in-page navigation and on failed loads", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate-in-page", {
      url: "https://x.com/likes?failedScript=likes",
      isMainFrame: true,
    });
    expect(diagnostics.snapshot().failedScript?.name).toBe("likes");

    const fresh = new WebviewDiagnostics();
    const second = createEmittableWebview();
    fresh.attach(second.webview);
    second.emit("did-fail-load", {
      errorCode: -3,
      errorDescription: "ERR_ABORTED",
      validatedURL: "https://x.com/?failedScript=bookmarks",
      isMainFrame: true,
    });
    expect(fresh.snapshot().failedScript?.name).toBe("bookmarks");
  });

  it("classifies an app-internal script as app origin", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-navigate", {
      url: "https://x.com/?failedScript=file:///home/user/cyd/index.html",
    });

    expect(diagnostics.snapshot().failedScript?.origin).toBe("app");
  });

  it("survives malformed event payloads without throwing", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    expect(() => {
      emit("console-message", { level: 3 });
      emit("did-fail-load", {});
      emit("render-process-gone", { details: null });
      emit("did-navigate", { url: 42 });
    }).not.toThrow();
  });

  it("reports the load phase as unknown before any load begins", () => {
    const { webview } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    expect(diagnostics.snapshot().loadPhase).toBe("unknown");
  });

  it("reports loading between did-start-loading and did-stop-loading", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    expect(diagnostics.snapshot().loadPhase).toBe("loading");

    emit("did-stop-loading", {});
    expect(diagnostics.snapshot().loadPhase).toBe("ready");
  });

  it("reports ready once dom-ready fires", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    emit("dom-ready", {});
    expect(diagnostics.snapshot().loadPhase).toBe("ready");
  });

  it("reports loading again when a new load starts after one finished", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    emit("did-stop-loading", {});
    emit("did-start-loading", {});
    expect(diagnostics.snapshot().loadPhase).toBe("loading");
  });

  it("reports failed when the main frame fails to load, and stays failed through did-stop-loading", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });
    expect(diagnostics.snapshot().loadPhase).toBe("failed");

    emit("did-stop-loading", {});
    expect(diagnostics.snapshot().loadPhase).toBe("failed");
  });

  it("recovers to loading on the next navigation after a failure", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });
    emit("did-start-loading", {});
    expect(diagnostics.snapshot().loadPhase).toBe("loading");
  });

  it("ignores subresource load failures when reporting the load phase", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});
    emit("did-fail-load", {
      errorCode: -404,
      errorDescription: "ERR_FILE_NOT_FOUND",
      validatedURL: "https://x.com/app.js",
      isMainFrame: false,
    });
    expect(diagnostics.snapshot().loadPhase).toBe("loading");
  });

  it("resets the load phase when re-attached to a webview", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);

    emit("did-start-loading", {});

    const second = createEmittableWebview();
    diagnostics.attach(second.webview);
    expect(diagnostics.snapshot().loadPhase).toBe("unknown");
  });

  it("stops recording after detach", () => {
    const { webview, emit } = createEmittableWebview();
    const diagnostics = new WebviewDiagnostics();
    diagnostics.attach(webview);
    diagnostics.detach();

    emit("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://x.com/",
      isMainFrame: true,
    });

    expect(diagnostics.snapshot().entries).toHaveLength(0);
  });
});
