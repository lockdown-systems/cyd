import { describe, it, expect } from "vitest";
import { URLChangedError } from "../automation_failures";
import {
  buildRedirectContext,
  classifyRoute,
  detectVisibleSecurityPrompt,
  looksLikeSecurityPrompt,
  redactRoutePath,
  redirectContextOf,
  withRedirectContext,
  type RouteClass,
} from "./redirect_context";

describe("classifyRoute", () => {
  const cases: [string, RouteClass][] = [
    ["https://x.com/home", "home"],
    ["https://x.com/login", "login"],
    ["https://x.com/i/flow/login", "login"],
    ["https://x.com/i/flow/login?mx=2", "login"],
    ["https://x.com/i/premium_sign_up", "premium"],
    ["https://x.com/premium", "premium"],
    ["https://x.com/i/jf/onboarding/web", "onboarding"],
    ["https://x.com/account/access", "account-access"],
    ["https://x.com/account/security", "security"],
    ["https://x.com/notifications", "notifications"],
    ["https://x.com/messages", "messages"],
    ["https://x.com/search?q=foo", "search"],
    ["https://x.com/explore", "explore"],
    ["https://x.com/bookmarks", "bookmarks"],
    ["https://x.com/i/bookmarks", "bookmarks"],
    ["https://x.com/settings/account", "settings"],
    ["https://x.com/someuser", "profile"],
    ["https://x.com/some_user_2", "profile"],
    ["https://x.com/someuser/following", "profile"],
    ["https://x.com/someuser/followers", "profile"],
    ["https://x.com/someuser/reposts", "profile"],
    ["https://x.com/someuser/with_replies", "profile"],
    ["https://x.com/someuser/likes", "profile"],
    ["https://x.com/", "root"],
    ["about:blank", "blank"],
    ["https://x.com/i/some_random_route", "unknown"],
  ];

  it.each(cases)("classifies %s as %s", (url, expected) => {
    expect(classifyRoute(url)).toBe(expected);
  });

  it("ignores query strings and fragments", () => {
    expect(classifyRoute("https://x.com/home?redirect=/account/access#x")).toBe(
      "home",
    );
  });

  it("is case-insensitive", () => {
    expect(classifyRoute("https://x.com/HOME")).toBe("home");
  });

  it("returns blank for unparseable URLs", () => {
    expect(classifyRoute("not a url")).toBe("blank");
    expect(classifyRoute("")).toBe("blank");
  });
});

describe("redactRoutePath", () => {
  it("strips origin, query string, and fragment", () => {
    expect(redactRoutePath("https://x.com/home?next=/account/access#x")).toBe(
      "/home",
    );
  });

  it("redacts a handle in a profile route", () => {
    expect(redactRoutePath("https://x.com/secretuser/following")).toBe(
      "/<handle>/following",
    );
  });

  it("redacts a bare profile handle", () => {
    expect(redactRoutePath("https://x.com/secretuser")).toBe("/<handle>");
  });

  it("keeps static route segments", () => {
    expect(redactRoutePath("https://x.com/i/jf/onboarding/web")).toBe(
      "/i/jf/onboarding/web",
    );
    expect(redactRoutePath("https://x.com/account/access")).toBe(
      "/account/access",
    );
  });

  it("returns / for the origin root", () => {
    expect(redactRoutePath("https://x.com/")).toBe("/");
  });

  it("does not put the handle into query-derived output", () => {
    const redacted = redactRoutePath(
      "https://x.com/home?screen_name=secretuser&redirect=/secretuser",
    );
    expect(redacted).not.toContain("secretuser");
  });
});

describe("buildRedirectContext", () => {
  const base = {
    state: "Login",
    expectedURL: "https://x.com/login?mx=2",
    actualURL: "https://x.com/i/premium_sign_up",
    hasVisibleSecurityPrompt: true,
    loginCompleted: false,
    viewerFetched: false,
  };

  it("builds a classified, redacted context", () => {
    expect(buildRedirectContext(base)).toEqual({
      state: "Login",
      expectedRoute: "/login",
      actualRouteClass: "premium",
      hasVisibleSecurityPrompt: true,
      loginCompleted: false,
      viewerFetched: false,
    });
  });

  it("never leaks handles or query strings, even for profile routes", () => {
    const ctx = buildRedirectContext({
      ...base,
      expectedURL: "https://x.com/secretuser/following?foo=secret",
      actualURL: "https://x.com/anothersecret",
    });
    const serialized = JSON.stringify(ctx);
    expect(serialized).not.toContain("secretuser");
    expect(serialized).not.toContain("anothersecret");
    expect(serialized).not.toContain("foo=secret");
    expect(ctx.expectedRoute).toBe("/<handle>/following");
    expect(ctx.actualRouteClass).toBe("profile");
  });
});

describe("looksLikeSecurityPrompt", () => {
  it("matches security interstitial copy", () => {
    expect(
      looksLikeSecurityPrompt(
        "We noticed unusual activity on your account. Verify your identity to continue.",
      ),
    ).toBe(true);
    expect(looksLikeSecurityPrompt("Confirm it's you to continue")).toBe(true);
  });

  it("does not match ordinary pages", () => {
    expect(looksLikeSecurityPrompt("Home / Notifications / Explore")).toBe(
      false,
    );
    expect(looksLikeSecurityPrompt("")).toBe(false);
  });
});

describe("detectVisibleSecurityPrompt", () => {
  it("returns true when the page text matches a marker", async () => {
    const detect = await detectVisibleSecurityPrompt(async () =>
      Promise.resolve("Account security check: verify your identity"),
    );
    expect(detect).toBe(true);
  });

  it("returns false for an ordinary page", async () => {
    const detect = await detectVisibleSecurityPrompt(async () =>
      Promise.resolve("Home / Explore / Notifications"),
    );
    expect(detect).toBe(false);
  });

  it("returns false when the probe throws", async () => {
    const detect = await detectVisibleSecurityPrompt(async () => {
      throw new Error("webview gone");
    });
    expect(detect).toBe(false);
  });

  it("returns false when the webview returns a non-string", async () => {
    const detect = await detectVisibleSecurityPrompt(async () =>
      Promise.resolve(undefined),
    );
    expect(detect).toBe(false);
  });
});

describe("withRedirectContext", () => {
  const redirectContext = {
    state: "RunJobs",
    expectedRoute: "/home",
    actualRouteClass: "premium",
    hasVisibleSecurityPrompt: false,
    loginCompleted: true,
    viewerFetched: true,
  };

  it("merges the context of a URLChangedError into the report data", () => {
    const err = new URLChangedError(
      "https://x.com/home",
      "https://x.com/i/premium_sign_up",
      [],
      redirectContext,
    );
    expect(withRedirectContext({ error: "boom" }, err)).toEqual({
      error: "boom",
      redirectContext,
    });
  });

  it("returns the data unchanged for non-URLChangedError errors", () => {
    const data = { error: "boom" };
    expect(withRedirectContext(data, new Error("boom"))).toBe(data);
    expect(withRedirectContext(data, "boom")).toBe(data);
  });

  it("returns the data unchanged for a URLChangedError without context", () => {
    const data = { error: "boom" };
    expect(
      withRedirectContext(
        data,
        new URLChangedError("https://x.com/a", "https://x.com/b"),
      ),
    ).toEqual({ error: "boom" });
    expect(
      withRedirectContext(
        data,
        new URLChangedError("https://x.com/a", "https://x.com/b"),
      ),
    ).not.toHaveProperty("redirectContext");
  });
});

describe("redirectContextOf", () => {
  it("extracts the context from a URLChangedError", () => {
    const redirectContext = {
      state: "Login",
      expectedRoute: "/login",
      actualRouteClass: "login",
      hasVisibleSecurityPrompt: false,
      loginCompleted: false,
      viewerFetched: false,
    };
    const err = new URLChangedError(
      "https://x.com/login",
      "https://x.com/i/flow/login",
      [],
      redirectContext,
    );
    expect(redirectContextOf(err)).toBe(redirectContext);
  });

  it("returns undefined for other errors", () => {
    expect(redirectContextOf(new Error("nope"))).toBeUndefined();
    expect(redirectContextOf(undefined)).toBeUndefined();
  });
});
