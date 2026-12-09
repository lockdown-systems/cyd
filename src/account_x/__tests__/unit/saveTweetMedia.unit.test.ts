import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();
vi.mock("node-fetch", () => ({
  default: (...args: unknown[]) => mockFetch(...args),
}));

import { saveTweetMedia } from "../../controller/index/saveTweetMedia";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";

describe("saveTweetMedia", () => {
  let controllerContext: XControllerTestContext | null = null;

  beforeEach(() => {
    controllerContext = createXControllerTestContext();
    mockFetch.mockReset();
  });

  afterEach(async () => {
    await controllerContext?.cleanup();
    controllerContext = null;
  });

  it("downloads the media and writes it to the account media directory", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    mockFetch.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => bytes.buffer,
    });

    const controller = controllerContext!.controller;
    const result = await saveTweetMedia(
      controller,
      "https://pbs.twimg.com/media/example.jpg",
      "12345.jpg",
    );

    expect(mockFetch).toHaveBeenCalledWith(
      "https://pbs.twimg.com/media/example.jpg",
      {},
    );
    expect(result.endsWith(path.join("12345.jpg"))).toBe(true);
    expect(fs.existsSync(result)).toBe(true);
    expect(fs.readFileSync(result)).toEqual(Buffer.from(bytes));
  });

  it("returns an empty string when the server responds with an error", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404 });

    const controller = controllerContext!.controller;
    const result = await saveTweetMedia(
      controller,
      "https://pbs.twimg.com/media/missing.jpg",
      "missing.jpg",
    );

    expect(result).toBe("");
  });

  it("returns an empty string when the download fails", async () => {
    mockFetch.mockRejectedValue(new Error("network down"));

    const controller = controllerContext!.controller;
    const result = await saveTweetMedia(
      controller,
      "https://pbs.twimg.com/media/example.jpg",
      "fail.jpg",
    );

    expect(result).toBe("");
  });
});
