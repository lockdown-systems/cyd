import path from "path";
import fs from "fs";
import extractZip from "extract-zip";
import { app } from "electron";
import log from "electron-log/main";
import { getResourcesPath, getAccountDataPath } from "../../../util";
import { saveArchive } from "../../archive";
import {
  isEmfileError,
  logOpenFileDiagnostics,
  retryOnEmfile,
  withArchiveDiagnostics,
  type RetryOnEmfileOptions,
} from "../../../fs_diagnostics";
import { DiagnosticError, mergeDiagnostics } from "../../../shared/diagnostics";
import { checkIntegrity } from "../../../database/integrity";
import type { XAccountController } from "../../x_account_controller";

export interface ArchiveBuildOptions {
  retry?: Omit<RetryOnEmfileOptions, "onRetry">;
  extractArchive?: (zipPath: string, targetDir: string) => Promise<void>;
}

export async function archiveBuild(
  controller: XAccountController,
  options?: ArchiveBuildOptions,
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
  logOpenFileDiagnostics("XAccountController.archiveBuild: start");

  let stage: "prepare" | "build" | "extract" = "prepare";
  let targetDir = "";
  let emfileRetries = 0;
  const extract =
    options?.extractArchive ?? ((zipPath, dir) => extractZip(zipPath, { dir }));

  const retryFor = (
    currentStage: "build" | "extract",
  ): RetryOnEmfileOptions => ({
    ...options?.retry,
    onRetry: (_error, attempt, delayMs) => {
      emfileRetries += 1;
      log.warn(
        `XAccountController.archiveBuild: EMFILE during ${currentStage}, retrying (attempt ${attempt}, delay ${delayMs}ms)`,
      );
      logOpenFileDiagnostics(
        `XAccountController.archiveBuild: EMFILE retry (${currentStage} #${attempt})`,
        { level: "warn" },
      );
    },
  });

  try {
    targetDir = getAccountDataPath("X", controller.account.username);
    const assetsPath = path.join(targetDir, "assets");
    if (!fs.existsSync(assetsPath)) {
      fs.mkdirSync(assetsPath);
    }
    const archivePath = path.join(assetsPath, "archive.js");
    stage = "build";
    await retryOnEmfile(
      () =>
        saveArchive(
          controller.db!,
          app.getVersion(),
          controller.account!.username,
          archivePath,
        ),
      retryFor("build"),
    );

    // extract-zip extracts sequentially (one FD per entry), avoiding unzipper's FD fan-out.
    stage = "extract";
    const archiveZipPath = path.join(getResourcesPath(), "x-archive.zip");
    await retryOnEmfile(
      () => extract(archiveZipPath, path.resolve(targetDir)),
      retryFor("extract"),
    );
  } catch (error) {
    if (isEmfileError(error)) {
      logOpenFileDiagnostics(
        `XAccountController.archiveBuild: EMFILE failure (${stage})`,
        { level: "warn" },
      );
    }
    // Blow it up with full diagnostics attached: stage, file handle counts,
    // target filesystem, and a fresh full integrity_check — the expensive
    // scan is justified exactly here, where it is the evidence.
    const integrity = controller.db
      ? checkIntegrity(controller.db, { full: true })
      : "not-run";
    const extra: Record<string, unknown> = { integrity };
    if (emfileRetries > 0 || isEmfileError(error)) {
      extra.emfileRetries = emfileRetries;
    }
    if (error instanceof DiagnosticError) {
      mergeDiagnostics(error, extra);
      throw error;
    }
    throw withArchiveDiagnostics(error, stage, targetDir, extra);
  }
}
