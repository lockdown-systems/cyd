import fs from "fs";
import log from "electron-log/main";

/**
 * Deletes an unzipped X archive directory.
 * Awaits the deletion so callers can rely on the directory being gone when
 * this returns. Errors are logged, not thrown — failing to clean up a temp
 * directory should never break the import flow.
 */
export async function deleteUnzippedXArchive(
  archivePath: string,
): Promise<void> {
  try {
    await fs.promises.rm(archivePath, { recursive: true, force: true });
  } catch (err) {
    log.error(
      `deleteUnzippedXArchive: Error occured while deleting unzipped folder: ${err}`,
    );
  }
}
