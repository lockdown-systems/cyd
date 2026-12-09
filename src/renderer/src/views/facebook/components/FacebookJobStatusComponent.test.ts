import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import FacebookJobStatusComponent from "./FacebookJobStatusComponent.vue";
import StatusComponent from "../../shared_components/StatusComponent.vue";
import type { FacebookJob } from "../../../view_models/FacebookViewModel/types";
import en from "../../../i18n/locales/en.json";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: { en },
});

function createMockJob(
  jobType: string,
  overrides?: Partial<FacebookJob>,
): FacebookJob {
  return {
    id: 1,
    jobType: jobType as FacebookJob["jobType"],
    status: "pending",
    startedAt: null,
    finishedAt: null,
    progressJSON: "",
    error: null,
    ...overrides,
  };
}

vi.mock("../../shared_components/StatusComponent.vue", () => ({
  default: {
    name: "StatusComponent",
    props: ["jobs", "getJobTypeText", "isPaused", "clickingEnabled"],
    emits: [
      "onPause",
      "onResume",
      "onCancel",
      "onReportBug",
      "onClickingEnabled",
      "onClickingDisabled",
    ],
    template: '<div class="mock-status-component"></div>',
  },
}));

const mountStatus = (props: {
  jobs: FacebookJob[];
  isPaused: boolean;
  clickingEnabled: boolean;
}) =>
  mount(FacebookJobStatusComponent, {
    global: { plugins: [i18n] },
    props,
  });

describe("FacebookJobStatusComponent", () => {
  it("renders StatusComponent with the given jobs and state", () => {
    const jobs = [createMockJob("deleteWallPosts"), createMockJob("login")];

    const wrapper = mountStatus({
      jobs,
      isPaused: true,
      clickingEnabled: false,
    });

    const status = wrapper.findComponent(StatusComponent);
    expect(status.exists()).toBe(true);
    expect(status.props("jobs")).toEqual(jobs);
    expect(status.props("isPaused")).toBe(true);
    expect(status.props("clickingEnabled")).toBe(false);
  });

  it("translates known job types via the i18n jobs.* keys", () => {
    const wrapper = mountStatus({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });

    const getJobTypeText = wrapper
      .findComponent(StatusComponent)
      .props("getJobTypeText") as (jobType: string) => string;

    expect(getJobTypeText("deleteWallPosts")).toBe("Removing wall posts");
    expect(getJobTypeText("login")).toBe("Logging in");
  });

  it("falls back to the raw job type for unknown types", () => {
    const wrapper = mountStatus({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });

    const getJobTypeText = wrapper
      .findComponent(StatusComponent)
      .props("getJobTypeText") as (jobType: string) => string;

    expect(getJobTypeText("someFutureFacebookJob")).toBe(
      "someFutureFacebookJob",
    );
  });

  it.each([
    "onPause",
    "onResume",
    "onCancel",
    "onReportBug",
    "onClickingEnabled",
    "onClickingDisabled",
  ])("forwards the %s event from StatusComponent", async (event) => {
    const wrapper = mountStatus({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });

    await wrapper.findComponent(StatusComponent).vm.$emit(event);

    expect(wrapper.emitted(event)).toHaveLength(1);
  });
});
