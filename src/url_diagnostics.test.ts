import { describe, it, expect, vi } from "vitest";

const logMock = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("electron-log/main", () => ({ default: logMock }));

import { parseUrlWithDiagnostics } from "./url_diagnostics";
import {
  parsePackagedException,
  serializeDiagnosticError,
} from "./shared/diagnostics";

// A URL that fails to parse but still has an extractable scheme and host:
// port 99999 is out of range, so `new URL` throws.
const BAD_URL_WITH_HOST = "https://x.com:99999/SECRETAUTHTOKEN";

describe("parseUrlWithDiagnostics", () => {
  it("returns the parsed URL on success", () => {
    const url = parseUrlWithDiagnostics(
      "cyd://connect/TOKEN?code=SECRETAUTHTOKEN",
      "test:ok",
    );
    expect(url.hostname).toBe("connect");
  });

  it("throws a DiagnosticError whose diagnostics carry callsite, host and parse error only", () => {
    let caught: unknown;
    try {
      parseUrlWithDiagnostics(BAD_URL_WITH_HOST, "main.openCydURL");
    } catch (error) {
      caught = error;
    }
    const error = caught as {
      message: string;
      diagnostics: Record<string, unknown>;
    };
    expect(error.diagnostics.callsite).toBe("main.openCydURL");
    expect(error.diagnostics.urlHost).toBe("https://x.com:99999");
    expect(typeof error.diagnostics.parseError).toBe("string");
    expect("rawUrl" in error.diagnostics).toBe(false);
    // Neither the shareable diagnostics nor the message carry the token.
    expect(JSON.stringify(error.diagnostics)).not.toContain("SECRETAUTHTOKEN");
    expect(error.message).not.toContain("SECRETAUTHTOKEN");
  });

  it("carries the full raw URL only in the sensitive payload", () => {
    let caught: unknown;
    try {
      parseUrlWithDiagnostics(BAD_URL_WITH_HOST, "importXArchive:like.url");
    } catch (error) {
      caught = error;
    }
    const error = caught as {
      message: string;
      sensitive?: Record<string, unknown>;
    };
    expect(error.sensitive).toEqual({ rawUrl: BAD_URL_WITH_HOST });
    expect(error.message).toContain("host: https://x.com:99999");
  });

  it("reports host null when no scheme can be extracted", () => {
    let caught: unknown;
    try {
      parseUrlWithDiagnostics("SECRETAUTHTOKEN", "test:site");
    } catch (error) {
      caught = error;
    }
    const error = caught as { diagnostics: Record<string, unknown> };
    expect(error.diagnostics.urlHost).toBeNull();
    expect(error.sensitive).toEqual({ rawUrl: "SECRETAUTHTOKEN" });
  });

  it("survives the IPC boundary with the sensitive payload intact", () => {
    let caught: unknown;
    try {
      parseUrlWithDiagnostics(BAD_URL_WITH_HOST, "main.openCydURL");
    } catch (error) {
      caught = error;
    }
    const packaged = parsePackagedException(serializeDiagnosticError(caught));
    expect(packaged?.sensitive).toEqual({ rawUrl: BAD_URL_WITH_HOST });
    expect(packaged?.diagnostics).toEqual({
      callsite: "main.openCydURL",
      urlHost: "https://x.com:99999",
      parseError: expect.any(String),
    });
  });

  it("logs the callsite and host but never the raw URL", () => {
    logMock.error.mockClear();
    try {
      parseUrlWithDiagnostics(BAD_URL_WITH_HOST, "test:site");
    } catch {
      // expected
    }
    expect(logMock.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(logMock.error.mock.calls);
    expect(logged).not.toContain("SECRETAUTHTOKEN");
    expect(logged).toContain("test:site");
    expect(logged).toContain("https://x.com:99999");
  });
});
