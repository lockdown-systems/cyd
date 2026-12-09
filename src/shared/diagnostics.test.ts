import { describe, it, expect } from "vitest";
import {
  DiagnosticError,
  parsePackagedException,
  safeKeys,
  sanitizeDiagnosticString,
  scrubUrlForReport,
  serializeDiagnosticError,
} from "./diagnostics";

describe("serializeDiagnosticError / parsePackagedException", () => {
  it("round-trips message, name, stack and diagnostics", () => {
    const error = new DiagnosticError("archive blew up", {
      stage: "write-html",
      code: "EMFILE",
    });
    const packaged = serializeDiagnosticError(error);
    const parsed = parsePackagedException(packaged);
    expect(parsed).not.toBeNull();
    expect(parsed?.message).toBe("archive blew up");
    expect(parsed?.name).toBe("DiagnosticError");
    expect(parsed?.diagnostics).toEqual({
      stage: "write-html",
      code: "EMFILE",
    });
  });

  it("serializes plain errors without diagnostics", () => {
    const parsed = parsePackagedException(
      serializeDiagnosticError(new Error("nope")),
    );
    expect(parsed?.message).toBe("nope");
    expect(parsed?.diagnostics).toBeUndefined();
  });

  it("merges extra diagnostics over the error's own", () => {
    const error = new DiagnosticError("boom", { stage: "capture", kept: 1 });
    const parsed = parsePackagedException(
      serializeDiagnosticError(error, { stage: "write" }),
    );
    expect(parsed?.diagnostics).toEqual({ stage: "write", kept: 1 });
  });

  it("accepts an error-like object carrying diagnostics", () => {
    const error = Object.assign(new Error("boom"), {
      diagnostics: { stage: "convert" },
    });
    const parsed = parsePackagedException(serializeDiagnosticError(error));
    expect(parsed?.diagnostics).toEqual({ stage: "convert" });
  });

  it("wraps non-Error throwables", () => {
    expect(
      parsePackagedException(serializeDiagnosticError("nope"))?.message,
    ).toBe("nope");
  });

  it("parses the IPC-wrapped form Electron actually delivers to the renderer", () => {
    const inner = serializeDiagnosticError(
      new DiagnosticError("boom", { stage: "capture" }),
    );
    const wrapped = `Error invoking remote method 'archive:savePage': ${inner}`;
    const parsed = parsePackagedException(wrapped);
    expect(parsed?.message).toBe("boom");
    expect(parsed?.diagnostics).toEqual({ stage: "capture" });
  });

  it("strips a redundant Error: prefix inside the IPC wrapper", () => {
    const inner = serializeDiagnosticError(new Error("plain failure"));
    const parsed = parsePackagedException(
      `Error invoking remote method 'X:archiveBuild': Error: ${inner}`,
    );
    expect(parsed?.message).toBe("plain failure");
  });

  it("returns null for messages that are not packaged exceptions", () => {
    expect(parsePackagedException("plain failure")).toBeNull();
    expect(parsePackagedException("{not json")).toBeNull();
    expect(parsePackagedException('{"noMessage":true}')).toBeNull();
    expect(parsePackagedException('{"message": 42}')).toBeNull();
  });
});

describe("scrubUrlForReport", () => {
  it("strips credentials from the userinfo segment", () => {
    expect(scrubUrlForReport("https://user:secret@x.com/path")).toBe(
      "https://x.com/path",
    );
  });

  it("redacts query values but keeps parameter names", () => {
    expect(scrubUrlForReport("https://x.com/a?token=abc123&x=1")).toBe(
      "https://x.com/a?token=<redacted>&x=<redacted>",
    );
  });

  it("redacts query values that contain spaces", () => {
    expect(scrubUrlForReport("https://x.com/s?q=hello world&other=1")).toBe(
      "https://x.com/s?q=<redacted>&other=<redacted>",
    );
  });

  it("redacts the fragment", () => {
    expect(scrubUrlForReport("https://x.com/a?b=c#tokensecret")).toBe(
      "https://x.com/a?b=<redacted>#<redacted>",
    );
  });

  it("handles unparseable strings without throwing", () => {
    expect(scrubUrlForReport("not a url at all")).toBe("not a url at all");
  });
});

describe("safeKeys", () => {
  it("returns only keys of plain objects, never values", () => {
    expect(safeKeys({ a: 1, b: { c: 2 } })).toEqual(["a", "b"]);
    expect(safeKeys(null)).toEqual([]);
    expect(safeKeys([1, 2])).toEqual([]);
    expect(safeKeys("string")).toEqual([]);
  });

  it("caps the number of keys and strips control characters", () => {
    const many: Record<string, number> = {};
    for (let i = 0; i < 100; i++) {
      many[`key${i}`] = i;
    }
    expect(safeKeys(many)).toHaveLength(25);
    expect(safeKeys({ "bad\u0007key": 1 })).toEqual(["badkey"]);
  });
});

describe("sanitizeDiagnosticString", () => {
  it("caps length and strips control characters", () => {
    expect(sanitizeDiagnosticString("a".repeat(500))).toHaveLength(300);
    expect(sanitizeDiagnosticString("a\u0007b\u001fc")).toBe("abc");
  });
});
