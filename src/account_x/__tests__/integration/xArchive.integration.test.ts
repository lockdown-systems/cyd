import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import fs from "fs";
import os from "os";
import path from "path";
import { ZipArchive } from "archiver";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exec } from "../../../database";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";
import { importXArchive } from "../../controller/x_archive/importXArchive";
import { verifyXArchive } from "../../controller/x_archive/verifyXArchive";
import { unzipXArchive } from "../../controller/x_archive/unzipXArchive";
import { deleteUnzippedXArchive } from "../../controller/x_archive/deleteUnzippedXArchive";
import { saveXArchiveMedia } from "../../controller/x_archive/saveXArchiveMedia";
import { saveArchive } from "../../archive";
import type { XAPILegacyTweetMedia } from "../../types";

const accountJS = (username: string) =>
  `window.YTD.account.part0 = ${JSON.stringify([
    { account: { username, id: "123" } },
  ])}`;

const tweetsJS = (tweets: unknown[]) =>
  `window.YTD.tweets.part0 = ${JSON.stringify(tweets)}`;

// Mirrors a real export: an outer folder containing data/ plus other files
// (like README.txt). Passing a folder whose only entry is data/ hits a
// separate unwrapping edge case in the importer.
const makeArchive = (
  root: string,
  username: string,
  tweets: unknown[] | null,
): string => {
  const archiveRoot = path.join(root, "x-archive-export");
  fs.mkdirSync(path.join(archiveRoot, "data", "tweets_media"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(archiveRoot, "README.txt"), "not the archive");
  fs.writeFileSync(
    path.join(archiveRoot, "data", "account.js"),
    accountJS(username),
  );
  if (tweets !== null) {
    fs.writeFileSync(
      path.join(archiveRoot, "data", "tweets.js"),
      tweetsJS(tweets),
    );
  }
  return archiveRoot;
};

const makeTweet = (id: string, overrides: Record<string, unknown> = {}) => ({
  tweet: {
    id_str: id,
    id,
    full_text: `tweet number ${id}`,
    created_at: "Wed Oct 10 20:19:24 +0000 2018",
    favorite_count: 5,
    retweet_count: 2,
    favorited: false,
    retweeted: false,
    retweeted_status_id_str: null,
    in_reply_to_status_id_str: null,
    in_reply_to_user_id_str: null,
    lang: "en",
    entities: { urls: [] },
    extended_entities: undefined,
    ...overrides,
  },
});

describe("x_archive integration", () => {
  let controllerContext: XControllerTestContext | null = null;
  let archiveRoot: string;

  beforeEach(() => {
    controllerContext = createXControllerTestContext();
    archiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cyd-archive-test-"));
  });

  afterEach(async () => {
    await controllerContext?.cleanup();
    controllerContext = null;
    fs.rmSync(archiveRoot, { recursive: true, force: true });
  });

  const controller = () => controllerContext!.controller;
  const username = () => controller().account!.username;

  describe("importXArchive", () => {
    it("imports tweets, URLs, and media from an archive on disk", async () => {
      const tweet = makeTweet("100", {
        entities: {
          urls: [
            {
              url: "https://t.co/abc",
              display_url: "example.com",
              expanded_url: "https://example.com/page",
              indices: [10, 33],
            },
          ],
        },
        extended_entities: {
          media: [
            {
              id_str: "media-1",
              type: "photo",
              media_url_https: "https://pbs.twimg.com/media/pic.jpg",
              url: "https://t.co/pic",
              indices: [0, 26],
            },
          ],
        },
      });
      const archive = makeArchive(archiveRoot, username(), [tweet]);
      // The media file must exist in the archive's tweets_media directory
      fs.writeFileSync(
        path.join(archive, "data", "tweets_media", "100-pic.jpg"),
        "fake-image-bytes",
      );

      const result = await importXArchive(controller(), archive, "tweets");

      expect(result.status).toBe("success");
      expect(result.importCount).toBe(1);

      const rows = exec(
        controller().db!,
        "SELECT tweetID, text FROM tweet WHERE tweetID = ?",
        ["100"],
        "all",
      ) as { tweetID: string; text: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0].text).toBe("tweet number 100");

      const urls = exec(
        controller().db!,
        "SELECT expandedURL FROM tweet_url WHERE tweetID = ?",
        ["100"],
        "all",
      ) as { expandedURL: string }[];
      expect(urls.map((u) => u.expandedURL)).toEqual([
        "https://example.com/page",
      ]);

      const mediaRows = exec(
        controller().db!,
        "SELECT mediaID, mediaType FROM tweet_media WHERE tweetID = ?",
        ["100"],
        "all",
      ) as { mediaID: string; mediaType: string }[];
      expect(mediaRows).toHaveLength(1);
      expect(mediaRows[0].mediaID).toBe("media-1");

      // The media file should have been copied into the account's media folder
      const mediaPath = await controller().getMediaPath();
      expect(fs.existsSync(path.join(mediaPath, "media-1.jpg"))).toBe(true);
    });

    it("returns an error when the archive has no tweet files", async () => {
      const archive = makeArchive(archiveRoot, username(), null);

      const result = await importXArchive(controller(), archive, "tweets");

      expect(result.status).toBe("error");
      expect(result.errorMessage).toContain("No tweets files found");
    });

    it("returns an error when account.js cannot be parsed", async () => {
      const archive = makeArchive(archiveRoot, username(), []);
      fs.writeFileSync(
        path.join(archive, "data", "account.js"),
        "not valid json at all",
      );

      const result = await importXArchive(controller(), archive, "tweets");

      expect(result.status).toBe("error");
    });
  });

  describe("verifyXArchive", () => {
    it("accepts a valid archive for this account", async () => {
      const archive = makeArchive(archiveRoot, username(), []);

      const result = await verifyXArchive(controller(), archive);

      expect(result).toBeNull();
    });

    it("rejects an archive belonging to a different account", async () => {
      const archive = makeArchive(archiveRoot, "someone-else", []);

      const result = await verifyXArchive(controller(), archive);

      expect(result).toContain("someone-else");
    });

    it("rejects an archive with no account.js", async () => {
      const emptyArchive = path.join(archiveRoot, "empty-archive");
      fs.mkdirSync(path.join(emptyArchive, "data"), { recursive: true });
      fs.writeFileSync(path.join(emptyArchive, "README.txt"), "x");

      const result = await verifyXArchive(controller(), emptyArchive);

      expect(result).toContain("account.js");
    });

    it("rejects an account.js containing multiple accounts", async () => {
      const archive = makeArchive(archiveRoot, username(), []);
      fs.writeFileSync(
        path.join(archive, "data", "account.js"),
        `window.YTD.account.part0 = ${JSON.stringify([
          { account: { username: username() } },
          { account: { username: "another" } },
        ])}`,
      );

      const result = await verifyXArchive(controller(), archive);

      expect(result).toContain("more than one account");
    });
  });

  describe("unzipXArchive + deleteUnzippedXArchive", () => {
    it("unzips an archive into the account tmp directory and cleans it up", async () => {
      // Build a zip with the expected archive layout
      const zipPath = path.join(archiveRoot, "archive.zip");
      await new Promise<void>((resolve, reject) => {
        const output = fs.createWriteStream(zipPath);
        const zip = new ZipArchive({ zlib: { level: 9 } });
        output.on("close", () => resolve());
        output.on("error", reject);
        zip.on("error", reject);

        zip.pipe(output);
        zip.append(accountJS(username()), {
          name: "data/account.js",
        });
        zip.append("window.YTD.tweets.part0 = []", { name: "data/tweets.js" });
        zip.finalize().catch(reject);
      });

      const unzippedPath = await unzipXArchive(controller(), zipPath);

      expect(unzippedPath).not.toBeNull();
      expect(
        fs.existsSync(path.join(unzippedPath!, "data", "account.js")),
      ).toBe(true);
      expect(fs.existsSync(path.join(unzippedPath!, "data", "tweets.js"))).toBe(
        true,
      );

      await deleteUnzippedXArchive(unzippedPath!);
      // deleteUnzippedXArchive uses fs.rm with a callback; give it a tick
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(fs.existsSync(unzippedPath!)).toBe(false);
    });
  });

  describe("saveXArchiveMedia", () => {
    const makeMedia = (
      overrides: Partial<XAPILegacyTweetMedia> = {},
    ): XAPILegacyTweetMedia => ({
      display_url: "pic",
      expanded_url: "https://pbs.twimg.com/media/pic.jpg",
      id_str: "media-1",
      indices: [0, 26],
      media_key: "",
      media_url_https: "https://pbs.twimg.com/media/pic.jpg",
      type: "photo",
      url: "https://t.co/pic",
      additional_media_info: {},
      ext_media_availability: {},
      sizes: {},
      original_info: {},
      ...overrides,
    });

    it("copies photo media from the archive into the account's media directory", async () => {
      const archive = makeArchive(archiveRoot, username(), []);
      fs.writeFileSync(
        path.join(archive, "data", "tweets_media", "100-pic.jpg"),
        "fake-image-bytes",
      );

      const filename = await saveXArchiveMedia(
        controller(),
        "100",
        makeMedia(),
        archive,
      );

      expect(filename).toBe("media-1.jpg");
      const mediaPath = await controller().getMediaPath();
      expect(
        fs.readFileSync(path.join(mediaPath, "media-1.jpg"), "utf-8"),
      ).toBe("fake-image-bytes");
    });

    it("saves the highest-bitrate MP4 variant for video media", async () => {
      const archive = makeArchive(archiveRoot, username(), []);
      fs.writeFileSync(
        path.join(archive, "data", "tweets_media", "100-video.mp4"),
        "fake-video-bytes",
      );

      const filename = await saveXArchiveMedia(
        controller(),
        "100",
        makeMedia({
          type: "video",
          media_url_https: "https://pbs.twimg.com/media/thumb.jpg",
          video_info: {
            aspect_ratio: [16, 9],
            duration_millis: 1000,
            variants: [
              {
                content_type: "video/mp4",
                bitrate: 832000,
                url: "https://video.twimg.com/ext_tw_video/1/pu/vid/320x480/low.mp4?tag=12",
              },
              {
                content_type: "video/mp4",
                bitrate: 2176000,
                url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/video.mp4?tag=12",
              },
              {
                content_type: "application/dash+xml",
                url: "https://video.twimg.com/1.mpd",
              },
            ],
          },
        }),
        archive,
      );

      expect(filename).toBe("media-1.mp4");
      const mediaPath = await controller().getMediaPath();
      expect(
        fs.readFileSync(path.join(mediaPath, "media-1.mp4"), "utf-8"),
      ).toBe("fake-video-bytes");
    });

    it("returns null and copies nothing when the media file is missing from the archive", async () => {
      const archive = makeArchive(archiveRoot, username(), []);

      const filename = await saveXArchiveMedia(
        controller(),
        "100",
        makeMedia(),
        archive,
      );

      expect(filename).toBeNull();
      const mediaPath = await controller().getMediaPath();
      expect(fs.existsSync(path.join(mediaPath, "media-1.jpg"))).toBe(false);
    });
  });

  describe("saveArchive", () => {
    // saveArchive streams the archive to disk, so wait until the closing
    // marker is flushed before reading it back.
    const waitForArchive = (filename: string) =>
      vi.waitFor(() => {
        const content = fs.readFileSync(filename, "utf-8");
        expect(content.startsWith("window.archiveData=")).toBe(true);
        expect(content.endsWith("};")).toBe(true);
      });

    const parseArchive = (filename: string) =>
      JSON.parse(
        fs
          .readFileSync(filename, "utf-8")
          .slice("window.archiveData=".length, -1),
      );

    const tweetIDs = (tweets: { tweetID: string }[]) =>
      tweets.map((tweet) => tweet.tweetID);

    it("writes a browser-loadable archive that splits tweets, retweets, and likes", async () => {
      const archive = makeArchive(archiveRoot, username(), [
        makeTweet("100"),
        makeTweet("101", {
          full_text: "RT @someone-else: hello world",
          retweeted_status_id_str: "99",
        }),
        makeTweet("102", { favorited: true }),
      ]);
      const result = await importXArchive(controller(), archive, "tweets");
      expect(result.status).toBe("success");

      const filename = path.join(archiveRoot, "cyd-archive.js");
      saveArchive(controller().db!, "1.2.5-dev", username(), filename);
      await waitForArchive(filename);

      const parsed = parseArchive(filename);

      expect(parsed.appVersion).toBe("1.2.5-dev");
      expect(parsed.username).toBe(username());
      expect(typeof parsed.createdAt).toBe("string");
      // The owner's own non-retweet, non-liked tweets
      expect(tweetIDs(parsed.tweets)).toEqual(["100"]);
      // Text-based retweet detection
      expect(tweetIDs(parsed.retweets)).toEqual(["101"]);
      // Liked tweets are archived separately from the owner's tweets
      expect(tweetIDs(parsed.likes)).toEqual(["102"]);
      expect(Array.isArray(parsed.bookmarks)).toBe(true);
      expect(Array.isArray(parsed.conversations)).toBe(true);
      expect(Array.isArray(parsed.messages)).toBe(true);
      expect(parsed.users).toBeInstanceOf(Object);
    });
  });
});
