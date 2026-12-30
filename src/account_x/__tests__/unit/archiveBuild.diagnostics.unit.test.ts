import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import fs from "fs";
import path from "path";
import { ZipArchive } from "archiver";
import extractZip from "extract-zip";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";

import { archiveBuild } from "../../controller/archive/archiveBuild";
import * as ArchiveModule from "../../archive";
import * as Util from "../../../util";
import * as IntegrityModule from "../../../database/integrity";
import { DiagnosticError } from "../../../shared/diagnostics";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";
import { seedTweet } from "../fixtures/tweetFactory";

async function createTestArchiveZip(targetDir: string): Promise<string> {
  await fs.promises.mkdir(targetDir, { recursive: true });
  const zipPath = path.join(targetDir, "x-archive.zip");
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const zip = new ZipArchive({ zlib: { level: 9 } });
    output.on("close", resolve);
    output.on("error", reject);
    zip.on("error", reject);
    zip.pipe(output);
    zip.append("<html><body>Archive</body></html>", { name: "index.html" });
    zip.append("console.log('archive');", { name: "assets/app.js" });
    zip.finalize().catch(reject);
  });
  return zipPath;
}

describe("archiveBuild failure diagnostics and EMFILE recovery", () => {
  let controllerContext: XControllerTestContext | null = null;

  beforeEach(() => {
    controllerContext = createXControllerTestContext();
  });

  afterEach(async () => {
    await controllerContext?.cleanup();
    controllerContext = null;
    vi.restoreAllMocks();
  });

  test("saveArchive failures keep their stage, retry EMFILE, and gain the integrity result", async () => {
    const controller = controllerContext!.controller;
    const saveSpy = vi.spyOn(ArchiveModule, "saveArchive").mockRejectedValue(
      new DiagnosticError("write failed", {
        stage: "write",
        code: "EMFILE",
        target: "archive.js",
      }),
    );
    const integritySpy = vi.spyOn(IntegrityModule, "checkIntegrity");
    const delays: number[] = [];

    const error = await archiveBuild(controller, {
      retry: {
        maxRetries: 2,
        baseDelayMs: 50,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    }).catch((e: unknown) => e);

    expect(saveSpy).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([50, 100]);
    expect(error).toBeInstanceOf(DiagnosticError);
    expect((error as DiagnosticError).diagnostics).toMatchObject({
      stage: "write",
      code: "EMFILE",
      emfileRetries: 2,
      integrity: "ok",
    });
    expect(integritySpy).toHaveBeenCalledWith(expect.anything(), {
      full: true,
    });
  });

  test("non-EMFILE extract failures stop immediately without retry and attach count diagnostics", async () => {
    const controller = controllerContext!.controller;
    const accountDataPath = Util.getAccountDataPath(
      "X",
      controller.account!.username,
    );
    const extractArchive = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("bad zip"), { code: "EBADF" }),
      );
    vi.spyOn(Util, "getResourcesPath").mockReturnValue(
      path.join(accountDataPath, "resources-missing"),
    );

    const error = await archiveBuild(controller, {
      extractArchive,
      retry: { sleep: async () => {} },
    }).catch((e: unknown) => e);

    expect(extractArchive).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(DiagnosticError);
    const diagnostics = (error as DiagnosticError).diagnostics;
    expect(diagnostics).toMatchObject({
      stage: "extract",
      code: "EBADF",
      integrity: "ok",
    });
    expect(diagnostics).toHaveProperty("osOpenFdCount");
    expect(diagnostics).toHaveProperty("resourceBreakdown");
    expect(diagnostics).not.toHaveProperty("openPaths");
    expect(JSON.stringify(diagnostics)).not.toContain(accountDataPath);
  });

  test("recovers from transient EMFILE during extract and writes a usable static archive", async () => {
    const controller = controllerContext!.controller;
    const accountDataPath = Util.getAccountDataPath(
      "X",
      controller.account!.username,
    );
    seedTweet(controller, { tweetID: "e2e-recovered-tweet" });

    const resourcesPath = path.join(accountDataPath, "resources-retry-fixture");
    await createTestArchiveZip(resourcesPath);
    vi.spyOn(Util, "getResourcesPath").mockReturnValue(resourcesPath);

    const delays: number[] = [];
    let extractAttempts = 0;
    await archiveBuild(controller, {
      retry: {
        maxRetries: 4,
        baseDelayMs: 100,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
      extractArchive: async (zipPath, targetDir) => {
        extractAttempts += 1;
        if (extractAttempts <= 2) {
          throw Object.assign(
            new Error(`EMFILE: too many open files, open '${zipPath}'`),
            { code: "EMFILE", syscall: "open" },
          );
        }
        await extractZip(zipPath, { dir: path.resolve(targetDir) });
      },
    });

    expect(extractAttempts).toBe(3);
    expect(delays).toEqual([100, 200]);
    expect(
      fs.readFileSync(path.join(accountDataPath, "index.html"), "utf-8"),
    ).toBe("<html><body>Archive</body></html>");
    expect(
      fs.readFileSync(path.join(accountDataPath, "assets", "app.js"), "utf-8"),
    ).toBe("console.log('archive');");

    const archiveJs = fs.readFileSync(
      path.join(accountDataPath, "assets", "archive.js"),
      "utf-8",
    );
    expect(archiveJs.startsWith("window.archiveData=")).toBe(true);
    const parsed = JSON.parse(
      archiveJs.replace("window.archiveData=", "").replace(/;$/, ""),
    );
    expect(parsed.tweets.map((t: { tweetID: string }) => t.tweetID)).toContain(
      "e2e-recovered-tweet",
    );
  });

  test("recovers from transient EMFILE during saveArchive and produces the full archive", async () => {
    const controller = controllerContext!.controller;
    const accountDataPath = Util.getAccountDataPath(
      "X",
      controller.account!.username,
    );
    seedTweet(controller, { tweetID: "e2e-save-retry-tweet" });

    const resourcesPath = path.join(accountDataPath, "resources-save-retry");
    await createTestArchiveZip(resourcesPath);
    vi.spyOn(Util, "getResourcesPath").mockReturnValue(resourcesPath);

    const origSaveArchive = ArchiveModule.saveArchive;
    let saveAttempts = 0;
    vi.spyOn(ArchiveModule, "saveArchive").mockImplementation(
      async (db, appVersion, username, filename) => {
        saveAttempts += 1;
        if (saveAttempts === 1) {
          throw new DiagnosticError("EMFILE: too many open files", {
            stage: "write",
            code: "EMFILE",
            target: "archive.js",
          });
        }
        return origSaveArchive(db, appVersion, username, filename);
      },
    );

    const delays: number[] = [];
    await archiveBuild(controller, {
      retry: {
        maxRetries: 3,
        baseDelayMs: 25,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    });

    expect(saveAttempts).toBe(2);
    expect(delays).toEqual([25]);
    const archiveJs = fs.readFileSync(
      path.join(accountDataPath, "assets", "archive.js"),
      "utf-8",
    );
    expect(archiveJs).toContain("e2e-save-retry-tweet");
    expect(fs.existsSync(path.join(accountDataPath, "index.html"))).toBe(true);
  });

  test("persistent EMFILE during extract exhausts retries and reports counts without leaked paths", async () => {
    const controller = controllerContext!.controller;
    const accountDataPath = Util.getAccountDataPath(
      "X",
      controller.account!.username,
    );
    vi.spyOn(Util, "getResourcesPath").mockReturnValue(
      path.join(accountDataPath, "resources-emfile-fail"),
    );

    const extractArchive = vi
      .fn()
      .mockRejectedValue(
        Object.assign(
          new Error("EMFILE: too many open files, open 'x-archive.zip'"),
          { code: "EMFILE", syscall: "open" },
        ),
      );

    const error = await archiveBuild(controller, {
      retry: { maxRetries: 2, baseDelayMs: 10, sleep: async () => {} },
      extractArchive,
    }).catch((e: unknown) => e);

    expect(extractArchive).toHaveBeenCalledTimes(3);
    expect(error).toBeInstanceOf(DiagnosticError);
    const diagError = error as DiagnosticError;
    expect(diagError.diagnostics).toMatchObject({
      stage: "extract",
      code: "EMFILE",
      emfileRetries: 2,
      integrity: "ok",
    });
    expect(diagError.diagnostics).toHaveProperty("activeResources");
    expect(diagError.diagnostics).toHaveProperty("fileLikeResources");
    expect(diagError.diagnostics).toHaveProperty("osOpenFdCount");
    expect(diagError.diagnostics).toHaveProperty("resourceBreakdown");
    expect(diagError.diagnostics).not.toHaveProperty("openPaths");
    expect(JSON.stringify(diagError.diagnostics)).not.toContain(
      accountDataPath,
    );
  });
});
