import path from "path";
import fs from "fs";
import unzipper from "unzipper";
import { app } from "electron";
import log from "electron-log/main";
import { getResourcesPath, getAccountDataPath } from "../../../util";
import { saveArchive } from "../../archive";
import { withArchiveDiagnostics } from "../../../fs_diagnostics";
import { DiagnosticError, mergeDiagnostics } from "../../../shared/diagnostics";
import { checkIntegrity } from "../../../database/integrity";
import type { XAccountController } from "../../x_account_controller";

export async function archiveBuild(
  controller: XAccountController,
): Promise<boolean | void> {
  if (!controller.account) {
    console.error("XAccountController.archiveBuild: account not found");
    return false;
  }

  if (!controller.db) {
    controller.initDB();
    if (!controller.db) {
      console.error(
        "XAccountController.archiveBuild: database not initialized",
      );
      return;
    }
  }

  log.info("XAccountController.archiveBuild: building archive");

  let stage = "prepare";
  let targetDir = "";
  try {
    // Build the archive
    targetDir = getAccountDataPath("X", controller.account.username);
    const assetsPath = path.join(targetDir, "assets");
    if (!fs.existsSync(assetsPath)) {
      fs.mkdirSync(assetsPath);
    }
    const archivePath = path.join(assetsPath, "archive.js");
    stage = "build";
    await saveArchive(
      controller.db!,
      app.getVersion(),
      controller.account.username,
      archivePath,
    );

    // Unzip x-archive.zip to the account data folder using unzipper
    stage = "extract";
    const archiveZipPath = path.join(getResourcesPath(), "x-archive.zip");
    const archiveZip = await unzipper.Open.file(archiveZipPath);
    await archiveZip.extract({
      path: targetDir,
    });
  } catch (error) {
    // Blow it up with full diagnostics attached: stage, file handle counts,
    // target filesystem, and a fresh full integrity_check — the expensive
    // scan is justified exactly here, where it is the evidence.
    const integrity = controller.db
      ? checkIntegrity(controller.db, { full: true })
      : "not-run";
    if (error instanceof DiagnosticError) {
      mergeDiagnostics(error, { integrity });
      throw error;
    }
    throw withArchiveDiagnostics(error, stage, targetDir, { integrity });
  }
}
