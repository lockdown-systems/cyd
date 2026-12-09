import { describe, it, expect } from "vitest";
import {
  TimeoutError,
  URLChangedError,
  InternetDownError,
  type RedirectContext,
} from "./automation_failures";

describe("TimeoutError", () => {
  it("names the selector that timed out", () => {
    const err = new TimeoutError("button[data-testid=confirm]");

    expect(err.name).toBe("TimeoutError");
    expect(err.message).toContain("button[data-testid=confirm]");
    expect(err).toBeInstanceOf(Error);
  });
});

describe("URLChangedError", () => {
  const context: RedirectContext = {
    state: "Login",
    expectedRoute: "/i/flow/login",
    actualRouteClass: "security",
    hasVisibleSecurityPrompt: true,
    loginCompleted: false,
    viewerFetched: false,
  };

  it("includes both URLs in the message", () => {
    const err = new URLChangedError("https://x.com/a", "https://x.com/b");

    expect(err.message).toContain("https://x.com/a");
    expect(err.message).toContain("https://x.com/b");
    expect(err.name).toBe("URLChangedError");
  });

  it("lists the valid URLs when provided", () => {
    const err = new URLChangedError("https://x.com/a", "https://x.com/b", [
      "https://x.com/c",
      "https://x.com/d",
    ]);

    expect(err.message).toContain("https://x.com/c");
    expect(err.message).toContain("https://x.com/d");
  });

  it("omits the valid-URLs clause when none are given", () => {
    const err = new URLChangedError("https://x.com/a", "https://x.com/b");

    expect(err.message).not.toContain("valid URLs");
  });

  it("carries the redirect context when provided", () => {
    const err = new URLChangedError(
      "https://x.com/a",
      "https://x.com/b",
      [],
      context,
    );

    expect(err.redirectContext).toBe(context);
  });

  it("leaves redirectContext undefined when not provided", () => {
    const err = new URLChangedError("https://x.com/a", "https://x.com/b");

    expect(err.redirectContext).toBeUndefined();
  });
});

describe("InternetDownError", () => {
  it("has a stable name and message", () => {
    const err = new InternetDownError();

    expect(err.name).toBe("InternetDownError");
    expect(err.message).toBe("Internet connection is down");
    expect(err).toBeInstanceOf(Error);
  });
});
