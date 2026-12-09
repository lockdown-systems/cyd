import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import XJobStatusComponent from "./XJobStatusComponent.vue";
import StatusComponent from "../../shared_components/StatusComponent.vue";
import type { XJob } from "../../../../../shared_types";
import i18n from "../../../i18n";

const createMockJob = (
  jobType: string,
  status: "pending" | "running" | "finished" | "canceled",
): XJob => ({
  id: 1,
  jobType,
  status,
  startedAt: new Date(),
  finishedAt: status === "finished" ? new Date() : null,
  scheduledAt: new Date(),
  progressJSON: "{}",
  error: null,
});

const mountComponent = (props: {
  jobs: XJob[];
  isPaused: boolean;
  clickingEnabled: boolean;
}) =>
  mount(XJobStatusComponent, {
    props,
    global: {
      plugins: [i18n],
    },
  });

const getJobTypeText = (wrapper: ReturnType<typeof mountComponent>) =>
  wrapper.findComponent(StatusComponent).props("getJobTypeText") as (
    jobType: string,
  ) => string;

describe("XJobStatusComponent", () => {
  it("passes jobs, isPaused and clickingEnabled through to StatusComponent", () => {
    const jobs = [
      createMockJob("login", "finished"),
      createMockJob("indexTweets", "running"),
      createMockJob("deleteTweets", "pending"),
    ];
    const wrapper = mountComponent({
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

  it("translates known job types", () => {
    const wrapper = mountComponent({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });
    const translate = getJobTypeText(wrapper);

    expect(translate("login")).toBe("Logging in");
    expect(translate("indexTweets")).toBe("Saving tweets");
    expect(translate("deleteTweets")).toBe("Deleting tweets");
    expect(translate("migrateBluesky")).toBe("Migrating to Bluesky");
  });

  it("falls back to the raw job type for unknown types", () => {
    const wrapper = mountComponent({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });

    expect(getJobTypeText(wrapper)("someFutureJobType")).toBe(
      "someFutureJobType",
    );
  });

  it.each([
    "onPause",
    "onResume",
    "onCancel",
    "onReportBug",
    "onClickingEnabled",
    "onClickingDisabled",
  ])("forwards %s from StatusComponent", async (event) => {
    const wrapper = mountComponent({
      jobs: [],
      isPaused: false,
      clickingEnabled: true,
    });

    await wrapper.findComponent(StatusComponent).vm.$emit(event);

    expect(wrapper.emitted(event)).toHaveLength(1);
  });
});
