import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import XView from "./XView.vue";
import { mockElectronAPI, createMockAccount } from "../../test_util";
import type { Account } from "../../../../shared_types";
import { State } from "../../view_models/XViewModel";
import i18n from "../../i18n";

// Mock child components
vi.mock("../PlatformView.vue", () => ({
  default: {
    name: "PlatformView",
    template: `
      <div class="platform-view">
        <div class="account-header" @click="$emit('onRefreshClicked')"></div>
        <div class="webview-component" ref="webviewComponent"></div>
        <slot name="progress-extra"></slot>
        <slot name="wizard-content-extra"></slot>
      </div>
    `,
    props: [
      "account",
      "config",
      "model",
      "currentState",
      "progress",
      "currentJobs",
      "isPaused",
      "clickingEnabled",
      "userAuthenticated",
      "userPremium",
      "accountHeaderProps",
      "speechBubbleProps",
      "automationNoticeProps",
      "webviewProps",
      "displayContentProps",
      "wizardPageProps",
    ],
    emits: [
      "onRefreshClicked",
      "onRemoveClicked",
      "setState",
      "updateAccount",
      "startJobs",
      "startJobsJustSave",
      "finishedRunAgainClicked",
      "updateUserPremium",
      "archiveOnlyClicked",
      "onPause",
      "onResume",
      "onCancel",
      "onReportBug",
      "onClickingEnabled",
      "onClickingDisabled",
      "setDebugAutopauseEndOfStep",
    ],
  },
}));

vi.mock("./components/XProgressComponent.vue", () => ({
  default: {
    name: "XProgressComponent",
    template: "<div>XProgressComponent</div>",
    props: ["progress", "rateLimitInfo", "accountID"],
  },
}));

// Mock composables
const mockSetupAuthListeners = vi.fn();
const mockSetupPlatformEventHandlers = vi.fn();
const mockCreateAutomationHandlers = vi.fn(() => ({}));
const mockCleanup = vi.fn();
const mockSetupProviders = vi.fn();
const mockInitializePlatformView = vi.fn();
const mockUpdateAccount = vi.fn();
const mockUpdateUserAuthenticated = vi.fn();
const mockUpdateUserPremium = vi.fn();
const mockSetState = vi.fn();
const mockStartStateLoop = vi.fn();

vi.mock("../../composables/usePlatformView", () => ({
  usePlatformView: vi.fn(() => ({
    config: {
      components: { wizardPages: {}, jobStatus: {} },
      features: { hasU2FSupport: true, hasArchiveOnly: true },
      urls: { u2fDocs: "https://docs.example.com/u2f" },
    },
    currentState: { value: State.WizardStart },
    progress: { value: null },
    currentJobs: { value: [] },
    isPaused: { value: false },
    canStateLoopRun: { value: true },
    clickingEnabled: { value: false },
    userAuthenticated: { value: false },
    userPremium: { value: false },
    accountHeaderProps: { value: {} },
    speechBubbleProps: { value: {} },
    automationNoticeProps: { value: {} },
    webviewProps: { value: {} },
    updateAccount: mockUpdateAccount,
    updateUserAuthenticated: mockUpdateUserAuthenticated,
    updateUserPremium: mockUpdateUserPremium,
    setState: mockSetState,
    startStateLoop: mockStartStateLoop,
    setupAuthListeners: mockSetupAuthListeners,
    setupPlatformEventHandlers: mockSetupPlatformEventHandlers,
    createAutomationHandlers: mockCreateAutomationHandlers,
    cleanup: mockCleanup,
    setupProviders: mockSetupProviders,
    initializePlatformView: mockInitializePlatformView,
  })),
}));

// Mock util functions
vi.mock("../../util", () => ({
  setAccountRunning: vi.fn(),
  showQuestionOpenModePremiumFeature: vi.fn().mockResolvedValue(true),
  setPremiumTasks: vi.fn(),
  getJobsType: vi.fn().mockReturnValue("archive"),
  formatError: vi.fn((e) => e.message),
}));

vi.mock("../../util_x", () => ({
  xRequiresPremium: vi.fn().mockResolvedValue(false),
  xPostProgress: vi.fn(),
}));

vi.mock("../../config/platforms", () => ({
  getPlatformConfig: vi.fn(() => ({
    components: {
      wizardPages: {},
      jobStatus: { name: "XJobStatus", template: "<div>Job Status</div>" },
    },
    features: {
      hasU2FSupport: true,
      hasArchiveOnly: true,
    },
    urls: {
      u2fDocs: "https://docs.example.com/u2f",
    },
  })),
}));

// Mock XViewModel
vi.mock("../../view_models/XViewModel", async () => {
  const actual = await vi.importActual("../../view_models/XViewModel");

  class MockXViewModel {
    state = State.WizardStart;
    account: Account | null = null;
    webview = null;
    rateLimitInfo = null;
    debugAutopauseEndOfStep = false;
    cancelWaitForURL = false;
    pause = vi.fn();
    resume = vi.fn();
    error = vi.fn();
    cleanup = vi.fn();
    defineJobs = vi.fn();
    saveState = vi.fn(() => ({
      state: State.WizardStart,
      progress: null,
      jobs: [],
    }));
    restoreState = vi.fn();
    showErrorModal = vi.fn();

    constructor(account: Account, _emitter: unknown) {
      this.account = account;
    }
  }

  return {
    ...(actual as object),
    XViewModel: MockXViewModel,
  };
});

describe("XView", () => {
  let wrapper: VueWrapper;
  let mockAccount: Account;
  let mockApiClient: { value: { postProgress: ReturnType<typeof vi.fn> } };
  let mockDeviceInfo: {
    value: { deviceId: string; platform: string } | null;
  };

  const mountView = () =>
    mount(XView, {
      props: { account: mockAccount },
      global: {
        plugins: [i18n],
        provide: {
          apiClient: mockApiClient,
          deviceInfo: mockDeviceInfo,
        },
      },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockElectronAPI();

    window.electron.X = {
      getConfig: vi.fn().mockResolvedValue("false"),
      getMediaPath: vi.fn().mockResolvedValue("/mock/media/path"),
    } as unknown as typeof window.electron.X;

    mockAccount = createMockAccount({ type: "X" }) as Account;

    mockApiClient = {
      value: {
        postProgress: vi.fn(),
      },
    };

    mockDeviceInfo = {
      value: {
        deviceId: "test-device",
        platform: "darwin",
      },
    };
  });

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount();
    }
  });

  describe("initialization", () => {
    it("loads the media path on mount", async () => {
      wrapper = mountView();

      await nextTick();

      expect(window.electron.X.getMediaPath).toHaveBeenCalledWith(
        mockAccount.id,
      );
    });

    it("sets up auth listeners on mount", async () => {
      wrapper = mountView();

      await nextTick();

      expect(mockSetupAuthListeners).toHaveBeenCalled();
    });
  });

  describe("event forwarding", () => {
    it("forwards onRefreshClicked", async () => {
      wrapper = mountView();

      await wrapper
        .findComponent({ name: "PlatformView" })
        .vm.$emit("onRefreshClicked");

      expect(wrapper.emitted("onRefreshClicked")).toBeTruthy();
    });

    it("forwards onRemoveClicked", async () => {
      wrapper = mountView();

      await wrapper
        .findComponent({ name: "PlatformView" })
        .vm.$emit("onRemoveClicked");

      expect(wrapper.emitted("onRemoveClicked")).toBeTruthy();
    });

    it("forwards setState with the requested state", async () => {
      wrapper = mountView();

      await wrapper
        .findComponent({ name: "PlatformView" })
        .vm.$emit("setState", State.WizardDashboard);

      expect(mockSetState).toHaveBeenCalledWith(State.WizardDashboard);
    });

    it("forwards updateAccount", async () => {
      wrapper = mountView();

      await wrapper
        .findComponent({ name: "PlatformView" })
        .vm.$emit("updateAccount");

      expect(mockUpdateAccount).toHaveBeenCalled();
    });

    it("forwards onPause to the model", async () => {
      wrapper = mountView();

      const platformView = wrapper.findComponent({ name: "PlatformView" });
      const modelInstance = (
        wrapper.vm as unknown as { model: { pause: ReturnType<typeof vi.fn> } }
      ).model;

      await platformView.vm.$emit("onPause");

      expect(modelInstance.pause).toHaveBeenCalled();
    });

    it("forwards onResume to the model", async () => {
      wrapper = mountView();

      const platformView = wrapper.findComponent({ name: "PlatformView" });
      const modelInstance = wrapper.vm as unknown as {
        resume: ReturnType<typeof vi.fn>;
      } as unknown as { model: { resume: ReturnType<typeof vi.fn> } };

      await platformView.vm.$emit("onResume");

      expect(modelInstance.model.resume).toHaveBeenCalled();
    });
  });

  describe("wizard page failure props", () => {
    it("defaults both rate-limit failure flags to false", () => {
      wrapper = mountView();

      const platformView = wrapper.findComponent({ name: "PlatformView" });
      expect(
        platformView.props("wizardPageProps")
          .failureStateIndexTweets_FailedToRetryAfterRateLimit,
      ).toBe(false);
      expect(
        platformView.props("wizardPageProps")
          .failureStateIndexLikes_FailedToRetryAfterRateLimit,
      ).toBe(false);
    });
  });

  describe("progress slot", () => {
    it("does not render XProgressComponent when there is no progress", () => {
      wrapper = mountView();

      expect(
        wrapper.findComponent({ name: "XProgressComponent" }).exists(),
      ).toBe(false);
    });
  });

  describe("cleanup", () => {
    it("cleans up platform state and marks the account not running on unmount", async () => {
      const setAccountRunningModule = await import("../../util");

      wrapper = mountView();

      wrapper.unmount();
      await nextTick();

      expect(mockCleanup).toHaveBeenCalled();
      expect(setAccountRunningModule.setAccountRunning).toHaveBeenCalledWith(
        mockAccount.id,
        false,
      );
    });
  });
});
