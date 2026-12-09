import { describe, it, expect } from "vitest";
import { getPlatformConfig, platformRegistry } from "./index";
import { BlueskyPlatformConfig } from "./BlueskyPlatformConfig";
import { PlatformStates } from "../../types/PlatformStates";

describe("BlueskyPlatformConfig", () => {
  it("is registered alongside the other platforms", () => {
    expect(Object.keys(platformRegistry)).toContain("Bluesky");
    expect(getPlatformConfig("Bluesky")).toBe(BlueskyPlatformConfig);
  });

  it("must never use a webview — Bluesky talks to the AT Protocol directly", () => {
    // Architectural invariant: automating a browser for Bluesky would change
    // the whole login/session model. Pin the flag, not the whole features blob.
    expect(BlueskyPlatformConfig.features.usesWebview).toBe(false);
  });

  it("has no login page, because connecting an account happens in-app", () => {
    expect(
      BlueskyPlatformConfig.components.wizardPages[PlatformStates.Login],
    ).toBeUndefined();
  });

  it("registers the dashboard and connect pages", () => {
    expect(
      BlueskyPlatformConfig.components.wizardPages[
        PlatformStates.BlueskyWizardDashboardDisplay
      ],
    ).toBeDefined();
    expect(
      BlueskyPlatformConfig.components.wizardPages[
        PlatformStates.BlueskyWizardConnectDisplay
      ],
    ).toBeDefined();
  });
});
