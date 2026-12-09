import { describe, it, expect } from "vitest";
import { formatError, formatErrorDetails } from "./util";
import {
  DiagnosticError,
  serializeDiagnosticError,
} from "../../shared/diagnostics";

describe("formatErrorDetails", () => {
  it("returns the sensitive payload from a packaged IPC exception", () => {
    const packaged = serializeDiagnosticError(
      new DiagnosticError(
        "Invalid URL",
        { callsite: "main.openCydURL", urlHost: "cyd://connect" },
        { rawUrl: "cyd://connect/SECRETAUTHTOKEN" },
      ),
    );
    const details = formatErrorDetails(
      new Error(`Error invoking remote method 'X:foo': ${packaged}`),
    );
    expect(details.diagnostics).toEqual({
      callsite: "main.openCydURL",
      urlHost: "cyd://connect",
    });
    expect(details.sensitive).toEqual({
      rawUrl: "cyd://connect/SECRETAUTHTOKEN",
    });
  });

  it("falls back to the raw message for non-packaged errors", () => {
    const details = formatErrorDetails(new Error("plain failure"));
    expect(details.message).toBe("plain failure");
    expect(details.sensitive).toBeUndefined();
  });
});

describe("formatError", () => {
  it("appends diagnostics but never the sensitive payload", () => {
    const packaged = serializeDiagnosticError(
      new DiagnosticError(
        "write failed",
        { stage: "write-html" },
        {
          targetPath: "/Users/alice/Cyd/archive.js",
        },
      ),
    );
    const text = formatError(
      new Error(`Error invoking remote method 'X:archiveBuild': ${packaged}`),
    );
    expect(text).toContain("write failed");
    expect(text).toContain("write-html");
    expect(text).not.toContain("/Users/alice");
  });
});
