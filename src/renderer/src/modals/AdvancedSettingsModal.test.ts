import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, VueWrapper } from "@vue/test-utils";
import AdvancedSettingsModal from "./AdvancedSettingsModal.vue";

// Mock Bootstrap Modal
vi.mock("bootstrap/js/dist/modal", () => ({
  default: class MockModal {
    show = vi.fn();
    hide = vi.fn();
    dispose = vi.fn();
  },
}));

// Mock electron API
const mockShowOpenDialog = vi.fn();
const mockSetConfig = vi.fn();
const mockGetConfig = vi.fn();
const mockShowQuestion = vi.fn();
const mockDeleteSettingsAndRestart = vi.fn();

describe("AdvancedSettingsModal", () => {
  let wrapper: VueWrapper;

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup electron API
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = {
      showOpenDialog: mockShowOpenDialog,
      database: {
        setConfig: mockSetConfig,
        getConfig: mockGetConfig,
      },
      showQuestion: mockShowQuestion,
      deleteSettingsAndRestart: mockDeleteSettingsAndRestart,
    };

    // Default mock responses
    mockGetConfig.mockResolvedValue("/default/data/path");
    mockShowOpenDialog.mockResolvedValue(null);
    mockShowQuestion.mockResolvedValue(false);
  });

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount();
    }
  });

  it("should load data path from config on mount", async () => {
    mockGetConfig.mockResolvedValue("/custom/data/path");

    wrapper = mount(AdvancedSettingsModal);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(mockGetConfig).toHaveBeenCalledWith("dataPath");
    expect(
      (wrapper.find('input[type="text"]').element as HTMLInputElement).value,
    ).toBe("/custom/data/path");
  });

  it("should display default path when config is null", async () => {
    mockGetConfig.mockResolvedValue(null);

    wrapper = mount(AdvancedSettingsModal);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(
      (wrapper.find('input[type="text"]').element as HTMLInputElement).value,
    ).toBe("");
  });

  it("should call showOpenDialog when Browse button clicked", async () => {
    wrapper = mount(AdvancedSettingsModal);

    const browseButton = wrapper.find(".btn.btn-secondary");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    browseButton.element.dispatchEvent(clickEvent);
    await wrapper.vm.$nextTick();

    expect(mockShowOpenDialog).toHaveBeenCalledWith(true, false, undefined);
  });

  it("should update data path when new path selected", async () => {
    mockShowOpenDialog.mockResolvedValue("/new/data/path");

    wrapper = mount(AdvancedSettingsModal);

    // Wait for initial mount
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    const browseButton = wrapper.find(".btn.btn-secondary");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    browseButton.element.dispatchEvent(clickEvent);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(mockSetConfig).toHaveBeenCalledWith("dataPath", "/new/data/path");
    expect(
      (wrapper.find('input[type="text"]').element as HTMLInputElement).value,
    ).toBe("/new/data/path");
  });

  it("should not update data path when browse is cancelled", async () => {
    mockShowOpenDialog.mockResolvedValue(null);

    wrapper = mount(AdvancedSettingsModal);

    // Wait for initial mount
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    const initialValue = (
      wrapper.find('input[type="text"]').element as HTMLInputElement
    ).value;

    const browseButton = wrapper.find(".btn.btn-secondary");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    browseButton.element.dispatchEvent(clickEvent);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(mockSetConfig).not.toHaveBeenCalled();
    expect(
      (wrapper.find('input[type="text"]').element as HTMLInputElement).value,
    ).toBe(initialValue);
  });

  it("should show confirmation dialog when Reset Cyd clicked", async () => {
    wrapper = mount(AdvancedSettingsModal);

    const resetButton = wrapper.find(".btn-outline-danger");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    resetButton.element.dispatchEvent(clickEvent);
    await wrapper.vm.$nextTick();

    expect(mockShowQuestion).toHaveBeenCalledWith(
      "Are you sure you want to delete all settings and restart the app?",
      "Yes, delete it all!",
      "Cancel",
    );
  });

  it("should call deleteSettingsAndRestart when confirmed", async () => {
    mockShowQuestion.mockResolvedValue(true);

    wrapper = mount(AdvancedSettingsModal);

    const resetButton = wrapper.find(".btn-outline-danger");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    resetButton.element.dispatchEvent(clickEvent);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(mockDeleteSettingsAndRestart).toHaveBeenCalled();
  });

  it("should not call deleteSettingsAndRestart when cancelled", async () => {
    mockShowQuestion.mockResolvedValue(false);

    wrapper = mount(AdvancedSettingsModal);

    const resetButton = wrapper.find(".btn-outline-danger");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    resetButton.element.dispatchEvent(clickEvent);

    // Wait for async operations
    await new Promise((resolve) => setTimeout(resolve, 50));
    await wrapper.vm.$nextTick();

    expect(mockDeleteSettingsAndRestart).not.toHaveBeenCalled();
  });

  it("should emit hide event when close button clicked", async () => {
    wrapper = mount(AdvancedSettingsModal);

    const closeButton = wrapper.find(".btn-close");
    const clickEvent = document.createEvent("MouseEvents");
    clickEvent.initEvent("click", true, true);
    closeButton.element.dispatchEvent(clickEvent);
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted("hide")).toBeTruthy();
    expect(wrapper.emitted("hide")?.length).toBe(1);
  });

  it("does not emit hide after unmount (bootstrap listener is removed)", async () => {
    wrapper = mount(AdvancedSettingsModal);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const modalElement = wrapper.find(".modal").element;
    wrapper.unmount();

    // Simulate Bootstrap firing hidden.bs.modal after the component is gone
    const event = document.createEvent("Event");
    event.initEvent("hidden.bs.modal", true, false);
    modalElement.dispatchEvent(event);

    expect(wrapper.emitted("hide")).toBeUndefined();
  });
});
