import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";

import fs from "fs";
import os from "os";
import path from "path";

const handleMock = vi.fn();
const fromIdMock = vi.fn();

vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: unknown) => handleMock(name, handler),
  },
  webContents: {
    fromId: (id: number) => fromIdMock(id),
  },
  shell: {
    openPath: vi.fn(),
  },
}));

vi.mock("electron-log/main", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { defineIPCArchive } from "./archive";
import { parsePackagedException } from "./shared/diagnostics";

type SavePageHandler = (
  event: unknown,
  webContentsID: number,
  outputPath: string,
  basename: string,
) => Promise<boolean>;

const getSavePageHandler = (): SavePageHandler => {
  defineIPCArchive();
  const call = handleMock.mock.calls.find(
    ([name]) => name === "archive:savePage",
  );
  if (!call) {
    throw new Error("archive:savePage handler was not registered");
  }
  return call[1] as SavePageHandler;
};

const makeWC = (overrides: Record<string, unknown> = {}) => ({
  savePage: vi.fn().mockResolvedValue(undefined),
  isCrashed: () => false,
  isFocused: () => true,
  isDestroyed: () => false,
  getTitle: () => "Example status on X",
  getOwnerBrowserWindow: () => ({
    isVisible: () => false,
    isFocused: () => false,
    isMinimized: () => true,
  }),
  ...overrides,
});

describe("archive:savePage", () => {
  let tmpDir: string;

  beforeEach(() => {
    handleMock.mockClear();
    fromIdMock.mockReset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyd-savepage-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("throws a packaged error with stage=resolve-webcontents when the webContents is gone", async () => {
    fromIdMock.mockReturnValue(undefined);
    const handler = getSavePageHandler();

    const error = await handler(null, 999, tmpDir, "tweet_1").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    const parsed = parsePackagedException((error as Error).message);
    expect(parsed).not.toBeNull();
    expect(parsed?.diagnostics).toMatchObject({
      stage: "resolve-webcontents",
      webContentsFound: false,
      basename: "tweet_1",
    });
  });

  test("reports stage=capture with window visibility when the capture fails", async () => {
    const wc = makeWC({
      savePage: vi
        .fn()
        .mockRejectedValue(
          new Error("Current display surface not available for capture"),
        ),
    });
    fromIdMock.mockReturnValue(wc);
    const handler = getSavePageHandler();

    const error = await handler(null, 7, tmpDir, "tweet_1").catch(
      (e: unknown) => e,
    );

    const parsed = parsePackagedException((error as Error).message);
    expect(parsed).not.toBeNull();
    expect(parsed?.message).toContain(
      "Current display surface not available for capture",
    );
    expect(parsed?.diagnostics).toMatchObject({
      stage: "capture",
      basename: "tweet_1",
      webContentsFound: true,
      windowVisible: false,
      windowFocused: false,
      windowMinimized: true,
      crashed: false,
      pageTitle: "Example status on X",
    });
  });

  test("reports stage=read-mhtml when the capture produced no file", async () => {
    const wc = makeWC(); // savePage resolves but writes nothing
    fromIdMock.mockReturnValue(wc);
    const handler = getSavePageHandler();

    const error = await handler(null, 7, tmpDir, "tweet_1").catch(
      (e: unknown) => e,
    );

    const parsed = parsePackagedException((error as Error).message);
    expect(parsed?.diagnostics?.stage).toBe("read-mhtml");
  });

  test("returns true and writes the html file on success", async () => {
    const mhtml = [
      "MIME-Version: 1.0",
      'Content-Type: multipart/related; type="text/html"; boundary=boundary123',
      "",
      "--boundary123",
      "Content-Type: text/html",
      "Content-Transfer-Encoding: 8bit",
      "Content-Location: https://x.com/test",
      "",
      "<html><body><h1>archived</h1></body></html>",
      "--boundary123--",
      "",
    ].join("\r\n");
    const wc = makeWC({
      savePage: vi.fn().mockImplementation((filename: string) => {
        fs.writeFileSync(filename, mhtml);
        return Promise.resolve();
      }),
    });
    fromIdMock.mockReturnValue(wc);
    const handler = getSavePageHandler();

    const result = await handler(null, 7, tmpDir, "tweet_1");

    expect(result).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, "tweet_1.html"))).toBe(true);
    expect(
      fs.readFileSync(path.join(tmpDir, "tweet_1.html"), "utf-8"),
    ).toContain("archived");
    // The intermediate MHTML is cleaned up
    expect(fs.existsSync(path.join(tmpDir, "tweet_1.mhtml"))).toBe(false);
  });
});
