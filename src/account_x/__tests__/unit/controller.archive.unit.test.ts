import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import fs from "fs";
import path from "path";
import { describe, test, expect, beforeEach, afterEach } from "vitest";

import * as Util from "../../../util";
import { archiveTweetsOutputPath } from "../../controller/archive/archiveTweetsOutputPath";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";

// The rest of archive coverage lives in
// integration/controller.archive.integration.test.ts, which exercises the
// same code paths end to end against a real filesystem and database.
describe("XAccountController - Archive", () => {
  let controllerContext: XControllerTestContext | null = null;

  beforeEach(() => {
    controllerContext = createXControllerTestContext();
  });

  afterEach(async () => {
    await controllerContext?.cleanup();
    controllerContext = null;
  });

  test("archiveTweetsOutputPath creates the archive directory when missing", async () => {
    const controller = controllerContext!.controller;
    const accountDataPath = Util.getAccountDataPath(
      "X",
      controller.account!.username,
    );
    const archiveDir = path.join(accountDataPath, "Archived Tweets");
    fs.rmSync(archiveDir, { recursive: true, force: true });

    const outputPath = await archiveTweetsOutputPath(controller);

    expect(outputPath).toBe(archiveDir);
    expect(fs.existsSync(archiveDir)).toBe(true);
  });
});
