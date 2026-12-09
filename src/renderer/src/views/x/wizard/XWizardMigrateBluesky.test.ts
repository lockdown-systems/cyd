import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import XWizardMigrateBluesky from "./XWizardMigrateBluesky.vue";
import { XViewModel, State } from "../../../view_models/XViewModel";
import type { XAccount } from "../../../../../shared_types";
import { createMockAccount, mockElectronAPI } from "../../../test_util";
import i18n from "../../../i18n";

vi.mock("../../../util", () => ({
  getBreadcrumbIcon: vi.fn(() => "icon"),
  setJobsType: vi.fn(),
}));

const mockXHasSomeData = vi.fn().mockResolvedValue(true);
const mockXGetLastImportArchive = vi.fn().mockResolvedValue(null);
const mockXGetLastBuildDatabase = vi.fn().mockResolvedValue(null);
vi.mock("../../../util_x", () => ({
  xHasSomeData: (...args: unknown[]) => mockXHasSomeData(...args),
  xGetLastImportArchive: (...args: unknown[]) =>
    mockXGetLastImportArchive(...args),
  xGetLastBuildDatabase: (...args: unknown[]) =>
    mockXGetLastBuildDatabase(...args),
}));

vi.mock("../components/XLastImportOrBuildComponent.vue", () => ({
  default: {
    name: "XLastImportOrBuildComponent",
    template: "<div />",
  },
}));

vi.mock("../../shared_components/LoadingComponent.vue", () => ({
  default: {
    name: "LoadingComponent",
    template: "<div>Loading</div>",
  },
}));

vi.mock("vue-chartjs", () => ({
  Pie: {
    name: "Pie",
    template: "<div />",
    props: ["data", "options"],
  },
}));

// The real BaseWizardPage is used on purpose. The previous suite stubbed it
// with a default-slot-only <div>, which rendered no buttons at all and made
// every interaction assertion vacuous.

describe("XWizardMigrateBluesky", () => {
  const createMockModel = (
    accountOverrides: { xAccount?: Partial<XAccount> } = {},
  ): Partial<XViewModel> =>
    ({
      account: createMockAccount({
        xAccount: {
          ...accountOverrides.xAccount,
        } as XAccount,
      }),
    }) as unknown as Partial<XViewModel>;

  const mountPage = async (mockModel: Partial<XViewModel>) => {
    const w = mount(XWizardMigrateBluesky, {
      props: {
        model: mockModel as XViewModel,
        userAuthenticated: false,
        userPremium: false,
      },
      global: {
        plugins: [i18n],
        config: {
          globalProperties: {
            emitter: undefined,
          },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    return w;
  };

  const electron = () =>
    window.electron as unknown as Record<string, ReturnType<typeof vi.fn>> & {
      X: Record<string, ReturnType<typeof vi.fn>>;
    };

  beforeEach(() => {
    mockElectronAPI();
    vi.clearAllMocks();

    window.electron.X = {
      ...(window.electron as unknown as Record<string, unknown>).X,
      blueskyGetProfile: vi.fn().mockResolvedValue(null),
      blueskyGetTweetCounts: vi.fn().mockResolvedValue({
        totalTweetsCount: 100,
        totalRetweetsCount: 25,
        toMigrateTweets: [],
        cannotMigrateCount: 0,
        alreadyMigratedTweets: [],
      }),
      blueskyAuthorize: vi.fn().mockResolvedValue({ status: "oauth" }),
      blueskyDisconnect: vi.fn().mockResolvedValue(undefined),
      blueskyCallback: vi.fn().mockResolvedValue(true),
    } as never;

    mockXHasSomeData.mockResolvedValue(true);
  });

  it("emits setState WizardDashboard when Back is clicked", async () => {
    const wrapper = await mountPage(createMockModel());

    const back = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Back"));
    expect(back, "Back button should render").toBeTruthy();

    (back!.element as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("setState")?.[0]).toEqual([State.WizardDashboard]);
  });

  it("checks on mount whether there is local data to migrate", async () => {
    await mountPage(createMockModel());
    expect(mockXHasSomeData).toHaveBeenCalledWith(expect.any(Number));
  });

  it("loads the connected profile and tweet counts on mount", async () => {
    electron().X.blueskyGetProfile.mockResolvedValue({
      handle: "user.bsky.social",
      displayName: "Test User",
      avatar: "",
    });

    await mountPage(createMockModel());

    expect(electron().X.blueskyGetProfile).toHaveBeenCalledWith(
      expect.any(Number),
    );
    expect(electron().X.blueskyGetTweetCounts).toHaveBeenCalledWith(
      expect.any(Number),
    );
  });

  it("connects with the typed handle and strips a leading @", async () => {
    // On mount there is no stored session, so the page shows the connect form.
    electron().X.blueskyAuthorize.mockResolvedValue({ status: "reused" });

    const wrapper = await mountPage(createMockModel());

    const input = wrapper.find<HTMLInputElement>("#handle");
    await input.setValue("@user.bsky.social");
    await wrapper.find("form").trigger("submit");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(electron().X.blueskyAuthorize).toHaveBeenCalledWith(
      expect.any(Number),
      "user.bsky.social",
    );
  });

  it("shows an error and disconnects when the authorize call fails", async () => {
    electron().X.blueskyAuthorize.mockResolvedValue({
      status: "error",
      error: "invalid handle",
    });
    const showMessage = vi.fn().mockResolvedValue(undefined);
    (
      window as unknown as { electron: Record<string, unknown> }
    ).electron.showMessage = showMessage;

    const wrapper = await mountPage(createMockModel());

    const input = wrapper.find<HTMLInputElement>("#handle");
    await input.setValue("nope");
    await wrapper.find("form").trigger("submit");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(electron().X.blueskyDisconnect).toHaveBeenCalledWith(
      expect.any(Number),
    );
    expect(showMessage).toHaveBeenCalled();
    // Stays on the connect screen so the user can try again
    expect(wrapper.find("#handle").exists()).toBe(true);
  });

  it("disconnects and returns to the connect screen", async () => {
    electron().X.blueskyGetProfile.mockResolvedValue({
      handle: "user.bsky.social",
      displayName: "Test User",
      avatar: "",
    });

    const wrapper = await mountPage(createMockModel());
    expect(electron().X.blueskyGetProfile).toHaveBeenCalled();

    const disconnect = wrapper
      .findAll("button")
      .find((btn) => btn.text() === "Disconnect");
    expect(disconnect, "Disconnect button should render").toBeTruthy();
    (disconnect!.element as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(electron().X.blueskyDisconnect).toHaveBeenCalledWith(
      expect.any(Number),
    );
    expect(wrapper.find("#handle").exists()).toBe(true);
  });

  describe("reimport warning", () => {
    it("warns to reimport when the local database predates media support", async () => {
      // No import or build timestamp means the database predates media support
      mockXGetLastImportArchive.mockResolvedValue(null);
      mockXGetLastBuildDatabase.mockResolvedValue(null);

      const wrapper = await mountPage(createMockModel());

      const banner = wrapper.find(".alert-warning");
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain("reimport your local database");
    });

    it("does not warn when the database was built after media support", async () => {
      mockXGetLastImportArchive.mockResolvedValue(
        new Date("2025-06-01T00:00:00Z"),
      );
      mockXGetLastBuildDatabase.mockResolvedValue(
        new Date("2025-06-01T00:00:00Z"),
      );

      const wrapper = await mountPage(createMockModel());

      expect(wrapper.find(".alert-warning").exists()).toBe(false);
    });

    it("does not warn when only one of the import or build timestamps is old", async () => {
      mockXGetLastImportArchive.mockResolvedValue(
        new Date("2020-01-01T00:00:00Z"),
      );
      mockXGetLastBuildDatabase.mockResolvedValue(
        new Date("2025-06-01T00:00:00Z"),
      );

      const wrapper = await mountPage(createMockModel());

      expect(wrapper.find(".alert-warning").exists()).toBe(false);
    });
  });

  describe("deleting migrated posts", () => {
    const mountConnectedWithMigratedPosts = async () => {
      electron().X.blueskyGetProfile.mockResolvedValue({
        handle: "user.bsky.social",
        displayName: "Test User",
        avatar: "",
      });
      electron().X.blueskyGetTweetCounts.mockResolvedValue({
        totalTweetsCount: 100,
        totalRetweetsCount: 25,
        toMigrateTweets: [],
        cannotMigrateCount: 0,
        alreadyMigratedTweets: [{ id: "900", t: "already on Bluesky" }],
      });
      return mountPage(createMockModel());
    };

    const findDeleteButton = (wrapper: Awaited<ReturnType<typeof mountPage>>) =>
      wrapper
        .findAll("button")
        .find((btn) => btn.text().includes("Delete Migrated Tweets"));

    it("asks for confirmation before deleting migrated posts, and stays put if refused", async () => {
      const showQuestion = vi.fn().mockResolvedValue(false);
      (
        window.electron as unknown as { showQuestion: ReturnType<typeof vi.fn> }
      ).showQuestion = showQuestion;

      const wrapper = await mountConnectedWithMigratedPosts();

      const deleteButton = findDeleteButton(wrapper);
      expect(deleteButton, "Delete button should render").toBeTruthy();
      (deleteButton!.element as HTMLButtonElement).click();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(showQuestion).toHaveBeenCalledWith(
        expect.stringContaining("delete all migrated tweets"),
        expect.any(String),
        expect.any(String),
      );
      const { setJobsType } = await import("../../../util");
      expect(setJobsType).not.toHaveBeenCalled();
      expect(wrapper.emitted("setState")).toBeUndefined();
    });

    it("starts the delete-migrated job only after the user confirms", async () => {
      const showQuestion = vi.fn().mockResolvedValue(true);
      (
        window.electron as unknown as { showQuestion: ReturnType<typeof vi.fn> }
      ).showQuestion = showQuestion;

      const wrapper = await mountConnectedWithMigratedPosts();

      const deleteButton = findDeleteButton(wrapper);
      expect(deleteButton, "Delete button should render").toBeTruthy();
      (deleteButton!.element as HTMLButtonElement).click();
      await new Promise((resolve) => setTimeout(resolve, 50));

      const { setJobsType } = await import("../../../util");
      expect(setJobsType).toHaveBeenCalledWith(
        expect.any(Number),
        "migrateBlueskyDelete",
      );
      expect(wrapper.emitted("setState")?.[0]).toEqual([State.WizardReview]);
    });
  });
});
