import { describe, it, expect, beforeEach, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { reactive, nextTick } from "vue";
import XDisplayTweet from "./XDisplayTweet.vue";
import { mockElectronAPI } from "../../../test_util";
import { RunJobsState } from "../../../view_models/XViewModel";
import type { XTweetItem } from "../../../../../shared_types";
import i18n from "../../../i18n";

const makeTweet = (overrides: Partial<XTweetItem> = {}): XTweetItem =>
  ({
    id: "123",
    t: "Hello world",
    l: 42,
    r: 7,
    d: new Date(Date.UTC(2026, 0, 15, 12, 0, 0)).toISOString(),
    i: [],
    v: [],
    ...overrides,
  }) as XTweetItem;

const makeModel = (runJobsState: RunJobsState = RunJobsState.DeleteTweets) =>
  reactive({
    currentTweetItem: null as XTweetItem | null,
    runJobsState,
    account: {
      xAccount: { username: "tester" },
    },
  });

const mountDisplay = (
  model: ReturnType<typeof makeModel>,
  mediaPath = "/media",
) =>
  mount(XDisplayTweet, {
    props: {
      model: model as never,
      mediaPath,
    },
    global: {
      plugins: [i18n],
    },
  });

const setTweet = async (
  model: ReturnType<typeof makeModel>,
  tweet: XTweetItem,
) => {
  model.currentTweetItem = tweet;
  await nextTick();
  // Let the watcher's async image loading finish
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

describe("XDisplayTweet", () => {
  beforeEach(() => {
    mockElectronAPI();
    window.electron.getImageDataURIFromFile = vi.fn(
      async (path: string) => `data:image/png;base64,${btoa(path)}`,
    );
  });

  it("renders nothing but the container when there is no current tweet", () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    expect(wrapper.find(".parent").exists()).toBe(true);
    expect(wrapper.find(".tweet").exists()).toBe(false);
  });

  it("renders the author, text, and counts in delete mode", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(model, makeTweet({ t: "hello cyd", l: 42, r: 7 }));

    expect(wrapper.text()).toContain("@tester");
    expect(wrapper.text()).toContain("hello cyd");
    expect(wrapper.text()).toContain("42");
    expect(wrapper.text()).toContain("7");
  });

  it("calls getImageDataURIFromFile for each image on the tweet", async () => {
    const model = makeModel();
    mountDisplay(model, "/tweets/media");

    await setTweet(model, makeTweet({ i: ["a.jpg", "b.jpg"] }));

    expect(window.electron.getImageDataURIFromFile).toHaveBeenCalledWith(
      "/tweets/media/a.jpg",
    );
    expect(window.electron.getImageDataURIFromFile).toHaveBeenCalledWith(
      "/tweets/media/b.jpg",
    );
  });

  it("lays out a single image full width", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(model, makeTweet({ i: ["one.jpg"] }));

    const cell = wrapper.find(".images-container > div");
    expect(cell.classes()).toContain("col-12");
  });

  it("lays out two images half width each", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(model, makeTweet({ i: ["one.jpg", "two.jpg"] }));

    const cells = wrapper.findAll(".images-container > div");
    expect(cells).toHaveLength(2);
    cells.forEach((cell) => expect(cell.classes()).toContain("col-6"));
  });

  it("lays out three images two per row", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(
      model,
      makeTweet({ i: ["one.jpg", "two.jpg", "three.jpg"] }),
    );

    const cells = wrapper.findAll(".images-container > div");
    expect(cells).toHaveLength(3);
    cells.forEach((cell) => {
      expect(cell.classes()).toContain("col-6");
      expect(cell.classes()).toContain("col-md-6");
    });
  });

  it("lays out five images three per row on desktop", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(
      model,
      makeTweet({ i: ["1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg"] }),
    );

    const cells = wrapper.findAll(".images-container > div");
    expect(cells).toHaveLength(5);
    cells.forEach((cell) => {
      expect(cell.classes()).toContain("col-6");
      expect(cell.classes()).toContain("col-md-4");
    });
  });

  it("shows a video placeholder instead of images when the tweet has a video", async () => {
    const model = makeModel();
    const wrapper = mountDisplay(model);

    await setTweet(model, makeTweet({ v: ["clip.mp4"] }));

    expect(wrapper.find(".video-placeholder").exists()).toBe(true);
    expect(wrapper.find(".images-container").exists()).toBe(false);
  });
});
