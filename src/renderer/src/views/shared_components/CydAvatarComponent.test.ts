import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount } from "@vue/test-utils";
import CydAvatarComponent from "./CydAvatarComponent.vue";
import i18n from "../../i18n";

const imageSrc = (wrapper: ReturnType<typeof mount>) =>
  wrapper.find("img").attributes("src") ?? "";

describe("CydAvatarComponent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("starts on the plain stance", () => {
    const wrapper = mount(CydAvatarComponent, {
      global: { plugins: [i18n] },
    });

    expect(imageSrc(wrapper)).toContain("cyd-plain");
    expect(wrapper.find("img").attributes("alt")).toBe("Cyd");
  });

  it("applies the default and custom height", () => {
    const defaultWrapper = mount(CydAvatarComponent, {
      global: { plugins: [i18n] },
    });
    expect(defaultWrapper.find("img").attributes("height")).toBe("200");

    const customWrapper = mount(CydAvatarComponent, {
      props: { height: 150 },
      global: { plugins: [i18n] },
    });
    expect(customWrapper.find("img").attributes("height")).toBe("150");
  });

  it("cycles to a different stance after the idle delay", async () => {
    // random() = 0.99 -> longest wait (~8s), stance index 4 ("shrug"),
    // blink roll 1 -> "looking" instead of blinking
    vi.spyOn(Math, "random").mockReturnValue(0.99);

    const wrapper = mount(CydAvatarComponent, {
      global: { plugins: [i18n] },
    });

    await vi.advanceTimersByTimeAsync(8000);

    expect(imageSrc(wrapper)).toContain("cyd-shrug");
  });

  it("shows the blink overlay and clears it after 500ms", async () => {
    // random() = 0 -> shortest wait (5s), stance stays "plain", blink roll 0 -> blink
    vi.spyOn(Math, "random").mockReturnValue(0);

    const wrapper = mount(CydAvatarComponent, {
      global: { plugins: [i18n] },
    });

    await vi.advanceTimersByTimeAsync(5000);
    expect(imageSrc(wrapper)).toContain("cyd-plain-blink");

    await vi.advanceTimersByTimeAsync(600);
    expect(imageSrc(wrapper)).not.toContain("-blink");
  });

  it("clears its timers when unmounted", () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

    const wrapper = mount(CydAvatarComponent, {
      global: { plugins: [i18n] },
    });
    wrapper.unmount();

    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});
