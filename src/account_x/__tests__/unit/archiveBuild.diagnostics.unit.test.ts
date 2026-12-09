import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import path from "path";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import unzipper from "unzipper";

import { archiveBuild } from "../../controller/archive/archiveBuild";
import * as ArchiveModule from "../../archive";
import * as Util from "../../../util";
import * as IntegrityModule from "../../../database/integrity";
import { DiagnosticError } from "../../../shared/diagnostics";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";

describe("archiveBuild failure diagnostics", () => {
  let controllerContext: XControllerTestContext | null = null;

  beforeEach(() => {
    controllerContext = createXControllerTestContext();
  });

  afterEach(async () => {
    await controllerContext?.cleanup();
    controllerContext = null;
    vi.restoreAllMocks();
  });

  test("saveArchive failures keep their stage and gain the integrity result", async () => {
    const controller = controllerContext!.controller;

    vi.spyOn(ArchiveModule, "saveArchive").mockRejectedValue(
      new DiagnosticError("write failed", {
        stage: "write",
        code: "EMFILE",
        target: "archive.js",
      }),
    );
    const integritySpy = vi.spyOn(IntegrityModule, "checkIntegrity");

    const error = await archiveBuild(controller).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DiagnosticError);
    const diagnostics = (error as DiagnosticError).diagnostics;
    expect(diagnostics.stage).toBe("write");
    expect(diagnostics.code).toBe("EMFILE");
    // A fresh FULL integrity_check runs at failure time — the expensive
    // scan is the evidence the report is carrying.
    expect(integritySpy).toHaveBeenCalledWith(expect.anything(), {
      full: true,
    });
    expect(diagnostics.integrity).toBe("ok");
  });

  test("unexpected failures are wrapped with the failing stage and filesystem diagnostics", async () => {
    const controller = controllerContext!.controller;

    vi.spyOn(ArchiveModule, "saveArchive").mockResolvedValue(undefined);
    vi.spyOn(unzipper.Open, "file").mockRejectedValue(
      Object.assign(new Error("bad zip"), { code: "EBADF" }),
    );
    const resourcesPath = path.join(
      Util.getAccountDataPath("X", controller.account!.username),
      "resources-missing",
    );
    const getResourcesPathSpy = vi
      .spyOn(Util, "getResourcesPath")
      .mockReturnValue(resourcesPath);

    const error = await archiveBuild(controller).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DiagnosticError);
    const diagnostics = (error as DiagnosticError).diagnostics;
    expect(diagnostics.stage).toBe("extract");
    expect(diagnostics.code).toBe("EBADF");
    expect(diagnostics.integrity).toBe("ok");

    getResourcesPathSpy.mockRestore();
  });
});
