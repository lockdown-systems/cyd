import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import XWizardTombstone from "./XWizardTombstone.vue";
import { XViewModel, State } from "../../../view_models/XViewModel";
import type { XAccount } from "../../../../../shared_types";
import { createMockAccount, mockElectronAPI } from "../../../test_util";
import i18n from "../../../i18n";

vi.mock("../../../util", () => ({
  getBreadcrumbIcon: vi.fn(() => "icon"),
  setJobsType: vi.fn(),
}));

// The banner preview is canvas-based; it is covered by manual testing and
// would only add noise here.
vi.mock("../components/XTombstoneBannerComponent.vue", () => ({
  default: {
    name: "XTombstoneBannerComponent",
    template: "<div />",
    props: [
      "updateBanner",
      "updateBannerBackground",
      "updateBannerSocialIcons",
      "updateBannerShowText",
    ],
  },
}));

// The real BaseWizardPage is used on purpose: the previous suite stubbed it
// with a default-slot-only <div>, which rendered nothing and made every
// button assertion vacuous.

const savedAccount = {
  xAccount: {
    tombstoneUpdateBanner: true,
    tombstoneUpdateBannerBackground: "night",
    tombstoneUpdateBannerSocialIcons: "none",
    tombstoneUpdateBannerShowText: true,
    tombstoneUpdateBio: true,
    tombstoneUpdateBioText: "saved bio text",
    tombstoneUpdateBioCreditCyd: true,
    tombstoneLockAccount: true,
    bio: "current profile bio",
  } as unknown as XAccount["xAccount"],
};

describe("XWizardTombstone", () => {
  let wrapper: VueWrapper;

  const createMockModel = (
    accountOverrides: { xAccount?: Partial<XAccount> } = {},
  ): Partial<XViewModel> =>
    ({
      account: createMockAccount({
        xAccount: {
          ...savedAccount.xAccount,
          ...accountOverrides.xAccount,
        } as XAccount,
      }),
    }) as unknown as Partial<XViewModel>;

  const mountPage = async (mockModel: Partial<XViewModel>) => {
    const w = mount(XWizardTombstone, {
      props: {
        model: mockModel as XViewModel,
      },
      global: {
        plugins: [i18n],
      },
    });
    // Flush onMounted -> loadSettings
    await new Promise((resolve) => setTimeout(resolve, 0));
    await w.vm.$nextTick();
    return w;
  };

  const findButton = (w: VueWrapper, text: string) =>
    w.findAll("button").find((btn) => btn.text().includes(text));

  beforeEach(() => {
    mockElectronAPI();
    vi.clearAllMocks();
    window.electron.database.getAccount = vi
      .fn()
      .mockResolvedValue(createMockAccount(savedAccount));
  });

  it("emits setState with WizardDashboard when Back is clicked", async () => {
    wrapper = await mountPage(createMockModel());

    const back = findButton(wrapper, "Back");
    expect(back, "Back button should render").toBeTruthy();
    (back!.element as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("setState")).toEqual([[State.WizardDashboard]]);
  });

  it("loads the saved bio into the bio textarea on mount", async () => {
    wrapper = await mountPage(createMockModel());

    expect(window.electron.database.getAccount).toHaveBeenCalledWith(
      expect.any(Number),
    );
    const bio = wrapper.find<HTMLTextAreaElement>("#updateBioText");
    expect(bio.element.value).toBe("current profile bio");
  });

  it("saves settings, switches to the tombstone job type and advances to review on Continue", async () => {
    wrapper = await mountPage(createMockModel());

    // Turn off the banner so saveSettings never touches the canvas API
    await wrapper.find("#updateBanner").setValue(false);

    const next = findButton(wrapper, "Update My Bio");
    expect(next, "Continue button should render").toBeTruthy();
    (next!.element as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await wrapper.vm.$nextTick();

    const electron = window.electron as unknown as Record<
      string,
      ReturnType<typeof vi.fn>
    >;
    expect(electron.database.saveAccount).toHaveBeenCalled();
    const saved = JSON.parse(
      (electron.database.saveAccount as ReturnType<typeof vi.fn>).mock
        .calls[0][0] as string,
    );
    expect(saved.xAccount.tombstoneUpdateBanner).toBe(false);
    expect(saved.xAccount.tombstoneLockAccount).toBe(true);

    const { setJobsType } = await import("../../../util");
    expect(setJobsType).toHaveBeenCalledWith(expect.any(Number), "tombstone");
    expect(wrapper.emitted("setState")).toEqual([[State.WizardReview]]);
  });

  it("disables Continue when nothing is selected", async () => {
    wrapper = await mountPage(createMockModel());

    await wrapper.find("#updateBanner").setValue(false);
    await wrapper.find("#updateBio").setValue(false);
    await wrapper.find("#lockAccount").setValue(false);

    const next = findButton(wrapper, "Select a Checkbox Above to Continue");
    expect(next, "disabled Continue button should render").toBeTruthy();
    expect((next!.element as HTMLButtonElement).disabled).toBe(true);
  });
});
