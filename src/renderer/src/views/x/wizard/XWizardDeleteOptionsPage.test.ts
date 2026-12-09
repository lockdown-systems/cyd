import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import XWizardDeleteOptionsPage from "./XWizardDeleteOptionsPage.vue";
import { XViewModel, State } from "../../../view_models/XViewModel";
import type { XAccount } from "../../../../../shared_types";
import { createMockAccount, mockElectronAPI } from "../../../test_util";
import i18n from "../../../i18n";

vi.mock("../../../util", () => ({
  getBreadcrumbIcon: vi.fn(() => "icon"),
  openURL: vi.fn(),
  setJobsType: vi.fn(),
}));

const mockXHasSomeData = vi.fn().mockResolvedValue(true);
vi.mock("../../../util_x", () => ({
  xHasSomeData: (...args: unknown[]) => mockXHasSomeData(...args),
}));

// Heavy child component with its own data dependencies; not what this page is about
vi.mock("../components/XLastImportOrBuildComponent.vue", () => ({
  default: {
    name: "XLastImportOrBuildComponent",
    template: "<div />",
  },
}));

// NOTE: the real BaseWizardPage is used on purpose. Stubbing it with a
// default-slot-only <div> rendered nothing, which is how the previous
// version of this suite passed without testing anything.

describe("XWizardDeleteOptionsPage", () => {
  let wrapper: VueWrapper;

  const createMockModel = (
    accountOverrides: { xAccount?: Partial<XAccount> } = {},
  ): Partial<XViewModel> => ({
    account: createMockAccount({
      xAccount: {
        deleteTweets: false,
        deleteRetweets: false,
        deleteLikes: false,
        deleteBookmarks: false,
        unfollowEveryone: false,
        ...accountOverrides.xAccount,
      } as XAccount,
    }),
  });

  const mountPage = (mockModel: Partial<XViewModel>) =>
    mount(XWizardDeleteOptionsPage, {
      props: {
        model: mockModel as XViewModel,
        userAuthenticated: true,
        userPremium: true,
      },
      global: {
        plugins: [i18n],
      },
    });

  beforeEach(() => {
    mockElectronAPI();
    vi.clearAllMocks();
    mockXHasSomeData.mockResolvedValue(true);
  });

  it("enables the data-deletion checkboxes when the account has local data", async () => {
    wrapper = mountPage(createMockModel());
    await new Promise((resolve) => setTimeout(resolve, 50));

    // The mount-time data check is what makes deletion available; the
    // no-data direction is pinned by the disabled-checkboxes test below.
    expect(
      (wrapper.find("#deleteTweets").element as HTMLInputElement).disabled,
    ).toBe(false);
  });

  it("emits setState WizardDashboard when Back is clicked", async () => {
    wrapper = mountPage(createMockModel());

    const backButton = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Back"));
    expect(backButton, "Back button should render").toBeTruthy();

    (backButton!.element as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("setState")).toEqual([[State.WizardDashboard]]);
  });

  it("keeps Continue disabled until a delete option is selected", async () => {
    wrapper = mountPage(createMockModel());
    await new Promise((resolve) => setTimeout(resolve, 50));

    const continueButton = () =>
      wrapper.findAll("button").find((btn) => btn.text().includes("Continue"));

    expect(
      (continueButton()!.element as HTMLButtonElement).disabled,
      "Continue should start disabled",
    ).toBe(true);

    await wrapper.find("#deleteTweets").setValue(true);

    expect((continueButton()!.element as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("saves delete settings, marks jobsType as delete and advances to review on Continue", async () => {
    const mockModel = createMockModel();
    wrapper = mountPage(mockModel);
    await new Promise((resolve) => setTimeout(resolve, 50));

    await wrapper.find("#deleteTweets").setValue(true);

    const continueButton = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Continue"));
    expect(continueButton).toBeTruthy();
    (continueButton!.element as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await wrapper.vm.$nextTick();

    const electron = window.electron as unknown as {
      database: { saveAccount: ReturnType<typeof vi.fn> };
    };
    expect(electron.database.saveAccount).toHaveBeenCalled();
    const saved = JSON.parse(
      electron.database.saveAccount.mock.calls[0][0] as string,
    );
    expect(saved.xAccount.deleteMyData).toBe(true);
    expect(saved.xAccount.deleteTweets).toBe(true);

    const { setJobsType } = await import("../../../util");
    expect(setJobsType).toHaveBeenCalledWith(
      (mockModel.account as XAccount).id,
      "delete",
    );
    expect(wrapper.emitted("setState")).toContainEqual([State.WizardReview]);
  });

  it("disables the data-deletion checkboxes when there is no local data", async () => {
    mockXHasSomeData.mockResolvedValue(false);
    wrapper = mountPage(createMockModel());
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(
      (wrapper.find("#deleteTweets").element as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it("allows unfollow-everyone without local data (it is not a data deletion)", async () => {
    mockXHasSomeData.mockResolvedValue(false);
    wrapper = mountPage(createMockModel());
    await new Promise((resolve) => setTimeout(resolve, 50));

    const unfollow = wrapper.find("#unfollowEveryone");
    expect((unfollow.element as HTMLInputElement).disabled).toBe(false);

    await unfollow.setValue(true);

    const continueButton = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Continue"));
    expect((continueButton!.element as HTMLButtonElement).disabled).toBe(false);
  });
});
