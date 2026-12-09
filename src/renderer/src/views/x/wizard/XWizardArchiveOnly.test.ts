import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import XWizardArchiveOnly from "./XWizardArchiveOnly.vue";
import i18n from "../../../i18n";

vi.mock("../../../util", () => ({
  getBreadcrumbIcon: vi.fn(() => "icon"),
}));

// Note: the real BaseWizardPage is used on purpose. Stubbing it with a
// default-slot-only <div> renders the page's #content slot never, which
// made every interaction assertion below pass vacuously.

describe("XWizardArchiveOnly", () => {
  let wrapper: VueWrapper;

  beforeEach(() => {
    vi.clearAllMocks();
    wrapper = mount(XWizardArchiveOnly, {
      global: {
        plugins: [i18n],
      },
    });
  });

  it("renders the archive-only explainer content", () => {
    expect(wrapper.text()).toContain("Import X Archive");
  });

  it("emits set-state with WizardDashboard when Back is clicked", async () => {
    const backButton = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Back to Dashboard"));
    expect(backButton, "Back button should render").toBeTruthy();

    (backButton!.element as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("set-state")).toEqual([["WizardDashboard"]]);
  });

  it("emits set-state with WizardImporting when Continue is clicked", async () => {
    const continueButton = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Continue to Import X Archive"));
    expect(continueButton, "Continue button should render").toBeTruthy();

    (continueButton!.element as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("set-state")).toEqual([["WizardImporting"]]);
  });
});
