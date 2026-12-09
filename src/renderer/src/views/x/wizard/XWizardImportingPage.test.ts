import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import XWizardImportingPage from "./XWizardImportingPage.vue";
import { XViewModel, State } from "../../../view_models/XViewModel";
import type { XAccount } from "../../../../../shared_types";
import { createMockAccount, mockElectronAPI } from "../../../test_util";
import i18n from "../../../i18n";
import mitt from "mitt";

vi.mock("../../../util", () => ({
  getBreadcrumbIcon: vi.fn(() => "icon"),
}));

// NOTE: the real BaseWizardPage is used on purpose. The previous version of
// this suite stubbed it with a default-slot-only <div>, which rendered no
// content at all — every interaction below was guarded by `if (el)` and
// passed without asserting anything.

describe("XWizardImportingPage", () => {
  let wrapper: VueWrapper;
  const createMockModel = (
    accountOverrides: { xAccount?: Partial<XAccount> } = {},
  ): Partial<XViewModel> =>
    ({
      account: createMockAccount({
        xAccount: {
          archiveOnly: false,
          ...accountOverrides.xAccount,
        } as XAccount,
      }),
      reloadAccount: vi.fn().mockResolvedValue(undefined),
    }) as unknown as Partial<XViewModel>;

  const mountPage = async (mockModel: Partial<XViewModel>) => {
    const w = mount(XWizardImportingPage, {
      props: {
        model: mockModel as XViewModel,
      },
      global: {
        plugins: [i18n],
        config: {
          globalProperties: {
            emitter: mitt(),
          },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return w;
  };

  const clickButton = async (w: VueWrapper, text: string) => {
    const button = w.findAll("button").find((btn) => btn.text().includes(text));
    expect(button, `button "${text}" should render`).toBeTruthy();
    (button!.element as HTMLButtonElement).click();
    await w.vm.$nextTick();
    // Let the async import pipeline settle
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  beforeEach(() => {
    mockElectronAPI();
    vi.clearAllMocks();
    const electron = window.electron as unknown as {
      getPlatform: ReturnType<typeof vi.fn>;
      showOpenDialog: ReturnType<typeof vi.fn>;
      getAccountDataPath: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    electron.getPlatform.mockResolvedValue("darwin");
    electron.showOpenDialog = vi.fn();
    electron.getAccountDataPath = vi.fn().mockResolvedValue("/tmp/unzipped");
    Object.assign(electron.X, {
      unzipXArchive: vi.fn().mockResolvedValue("/tmp/unzipped"),
      verifyXArchive: vi.fn().mockResolvedValue(null),
      importXArchive: vi.fn().mockResolvedValue({
        status: "success",
        importCount: 10,
        skipCount: 0,
        errorMessage: "",
        updatedArchivePath: undefined,
      }),
      archiveBuild: vi.fn().mockResolvedValue(undefined),
      deleteUnzippedXArchive: vi.fn().mockResolvedValue(undefined),
      setConfig: vi.fn().mockResolvedValue(undefined),
    });
  });

  it("keeps Start Import disabled until an archive path is chosen", async () => {
    wrapper = await mountPage(createMockModel());

    const start = wrapper
      .findAll("button")
      .find((btn) => btn.text().includes("Start Import"));
    expect(start).toBeTruthy();
    expect((start!.element as HTMLButtonElement).disabled).toBe(true);
  });

  it("emits setState WizardImportStart on Back (non archive-only account)", async () => {
    wrapper = await mountPage(createMockModel());

    await clickButton(wrapper, "Back to Import X Archive");

    expect(wrapper.emitted("setState")).toEqual([[State.WizardImportStart]]);
  });

  it("emits setState WizardArchiveOnly on Back for archive-only accounts", async () => {
    wrapper = await mountPage(
      createMockModel({ xAccount: { archiveOnly: true } }),
    );

    await clickButton(wrapper, "Back to Import X Archive");

    expect(wrapper.emitted("setState")).toEqual([[State.WizardArchiveOnly]]);
  });

  it("runs the full zip import pipeline and records the finish timestamp", async () => {
    const electron = window.electron as unknown as {
      showOpenDialog: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    electron.showOpenDialog.mockResolvedValue("/downloads/archive.zip");

    wrapper = await mountPage(createMockModel());
    await clickButton(wrapper, "Browse for Archive");
    await clickButton(wrapper, "Start Import");
    // Let the whole import pipeline run
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(electron.X.unzipXArchive).toHaveBeenCalledWith(
      expect.any(Number),
      "/downloads/archive.zip",
    );
    expect(electron.X.verifyXArchive).toHaveBeenCalledWith(
      expect.any(Number),
      "/tmp/unzipped",
    );
    expect(electron.X.importXArchive).toHaveBeenCalledTimes(2);
    expect(electron.X.archiveBuild).toHaveBeenCalled();
    // A zip import must clean up the extracted folder
    expect(electron.X.deleteUnzippedXArchive).toHaveBeenCalledWith(
      expect.any(Number),
      "/tmp/unzipped",
    );
    expect(electron.X.setConfig).toHaveBeenCalledWith(
      expect.any(Number),
      "lastFinishedJob_importArchive",
      expect.any(String),
    );
    expect(wrapper.text()).toContain("Import finished successfully");
  });

  it("does not delete a user-provided folder when the build fails", async () => {
    const electron = window.electron as unknown as {
      showOpenDialog: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    // Simulate choosing a folder (no .zip extension)
    electron.showOpenDialog.mockResolvedValue("/Users/me/my-archive");
    electron.X.archiveBuild.mockRejectedValue(new Error("build exploded"));

    wrapper = await mountPage(createMockModel());
    await clickButton(wrapper, "Browse for Archive");
    await clickButton(wrapper, "Start Import");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(wrapper.text()).toContain("Import failed");
    // The user's own folder must never be deleted
    expect(electron.X.deleteUnzippedXArchive).not.toHaveBeenCalled();
  });

  it("deletes the extracted folder when the build fails for a zip import", async () => {
    const electron = window.electron as unknown as {
      showOpenDialog: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    electron.showOpenDialog.mockResolvedValue("/downloads/archive.zip");
    electron.X.archiveBuild.mockRejectedValue(new Error("build exploded"));

    wrapper = await mountPage(createMockModel());
    await clickButton(wrapper, "Browse for Archive");
    await clickButton(wrapper, "Start Import");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(wrapper.text()).toContain("Import failed");
    expect(electron.X.deleteUnzippedXArchive).toHaveBeenCalledWith(
      expect.any(Number),
      "/tmp/unzipped",
    );
  });

  it("shows the error and cleans up a zip extraction when verification fails", async () => {
    const electron = window.electron as unknown as {
      showOpenDialog: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    electron.showOpenDialog.mockResolvedValue("/downloads/archive.zip");
    electron.X.verifyXArchive.mockResolvedValue("not a valid X archive");

    wrapper = await mountPage(createMockModel());
    await clickButton(wrapper, "Browse for Archive");
    await clickButton(wrapper, "Start Import");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(wrapper.text()).toContain("Import failed");
    expect(wrapper.text()).toContain("not a valid X archive");
    expect(electron.X.deleteUnzippedXArchive).toHaveBeenCalledWith(
      expect.any(Number),
      "/tmp/unzipped",
    );
    expect(electron.X.importXArchive).not.toHaveBeenCalled();
  });

  it("shows an error instead of hanging when the tweet import throws", async () => {
    const electron = window.electron as unknown as {
      showOpenDialog: ReturnType<typeof vi.fn>;
      X: Record<string, ReturnType<typeof vi.fn>>;
    };
    electron.showOpenDialog.mockResolvedValue("/downloads/archive.zip");
    electron.X.importXArchive.mockRejectedValue(new Error("disk full"));

    wrapper = await mountPage(createMockModel());
    await clickButton(wrapper, "Browse for Archive");
    await clickButton(wrapper, "Start Import");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(wrapper.text()).toContain("Import failed");
    expect(wrapper.text()).toContain("disk full");
  });
});
