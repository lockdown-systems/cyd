import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";
import AlertStayAwake from "./AlertStayAwake.vue";
import * as util from "../../util";
import { mockElectronAPI } from "../../test_util";
import i18n from "../../i18n";

describe("AlertStayAwake", () => {
  it("renders as an alert with a learn-more link", () => {
    const wrapper = mount(AlertStayAwake, {
      global: {
        plugins: [i18n],
      },
    });

    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.find("a").text()).toBe("Learn more.");
  });

  it("calls openPreventSleepURL when learn more link is clicked", async () => {
    mockElectronAPI();
    const openPreventSleepURLSpy = vi.spyOn(util, "openPreventSleepURL");

    const wrapper = mount(AlertStayAwake, {
      global: {
        plugins: [i18n],
      },
    });
    const link = wrapper.find("a");

    // Use createEvent for jsdom compatibility
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    link.element.dispatchEvent(clickEvent);
    await wrapper.vm.$nextTick();

    expect(openPreventSleepURLSpy).toHaveBeenCalledOnce();
  });
});
