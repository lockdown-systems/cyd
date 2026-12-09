import fs from "fs";
import path from "path";

import { ipcMain, webContents, shell } from "electron";
import log from "electron-log/main";

import { packageExceptionForReport, getAccountDataPath } from "./util";
import { Account, ArchiveInfo, emptyArchiveInfo } from "./shared_types";
import { normalizeError } from "./shared/diagnostics";
import { getAccount } from "./database";

import mhtml2html from "mhtml2html";
import { JSDOM } from "jsdom";

const getArchivePath = (account: Account): string | null => {
  if (account.type === "X" && account.xAccount && account.xAccount.username) {
    return getAccountDataPath("X", account.xAccount.username);
  }
  return null;
};

export const defineIPCArchive = () => {
  ipcMain.handle(
    "archive:isPageAlreadySaved",
    async (_, outputPath: string, basename: string): Promise<boolean> => {
      try {
        const htmlFilename = path.join(outputPath, `${basename}.html`);
        return fs.existsSync(htmlFilename);
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    },
  );

  ipcMain.handle(
    "archive:savePage",
    async (
      _,
      webContentsID: number,
      outputPath: string,
      basename: string,
    ): Promise<boolean> => {
      // Stages of the savePage handler, in order; the failure report says
      // which one gave out.
      type SavePageStage =
        | "resolve-webcontents"
        | "capture"
        | "read-mhtml"
        | "convert"
        | "write-html";
      let stage: SavePageStage = "resolve-webcontents";
      let wc: ReturnType<typeof webContents.fromId> | undefined;
      const safe = <T>(fn: () => T): T | null => {
        try {
          return fn();
        } catch {
          return null;
        }
      };
      // Best-effort context about the surface being captured; visibility and
      // focus are what "Current display surface not available for capture"
      // reports need. Never let gathering it break the handler.
      const surfaceDiagnostics = (): Record<string, unknown> => {
        if (!wc) {
          return { webContentsFound: false };
        }
        const out: Record<string, unknown> = {
          webContentsFound: true,
          crashed: safe(() => wc.isCrashed()),
          focused: safe(() => wc.isFocused()),
          destroyed: safe(() => wc.isDestroyed()),
          pageTitle: safe(() => wc.getTitle()),
        };
        try {
          const win = wc.getOwnerBrowserWindow();
          if (win) {
            out.windowVisible = win.isVisible();
            out.windowFocused = win.isFocused();
            out.windowMinimized = win.isMinimized();
          }
        } catch {
          // no window information available
        }
        return out;
      };
      const fail = (error: unknown): never => {
        const err = normalizeError(error) as NodeJS.ErrnoException;
        log.error(`archive:savePage failed at stage ${stage}:`, err);
        throw new Error(
          packageExceptionForReport(
            err,
            {
              stage,
              code: err.code ?? null,
              errno: typeof err.errno === "number" ? err.errno : null,
              syscall: typeof err.syscall === "string" ? err.syscall : null,
              basename: path.basename(basename ?? ""),
              ...surfaceDiagnostics(),
            },
            {
              // Full paths are diagnostics too, but private ones: they ride
              // the sensitive payload and only reach the report's
              // sensitiveContextData.
              outputPath: outputPath ?? null,
            },
          ),
        );
      };

      try {
        try {
          wc = webContents.fromId(webContentsID);
        } catch {
          wc = undefined;
        }
        if (!wc) {
          throw new Error(
            `archive:savePage: no webContents with id ${webContentsID}`,
          );
        }

        const mhtmlFilename = path.join(outputPath, `${basename}.mhtml`);
        const htmlFilename = path.join(outputPath, `${basename}.html`);

        // Save as MHTML
        stage = "capture";
        await wc.savePage(mhtmlFilename, "MHTML");

        // Convert to HTML
        stage = "read-mhtml";
        const mhtml = fs.readFileSync(mhtmlFilename, "utf-8");
        stage = "convert";
        const html = mhtml2html.convert(mhtml, {
          parseDOM: (html: string) => new JSDOM(html),
        });

        // Save the HTML
        stage = "write-html";
        fs.writeFileSync(htmlFilename, html.serialize(), "utf-8");

        // Delete the MHTML. A leftover intermediate is not worth failing the
        // archive over, so this stage only logs.
        try {
          fs.unlinkSync(mhtmlFilename);
        } catch (unlinkError) {
          log.warn("archive:savePage: could not delete MHTML", unlinkError);
        }

        return true;
      } catch (error) {
        throw fail(error);
      }
    },
  );

  ipcMain.handle(
    "archive:openFolder",
    async (_, accountID: number, folderName: string): Promise<void> => {
      const account = getAccount(accountID);
      if (!account) {
        log.warn("archive:openFolder", `Account not found: ${accountID}`);
        return;
      }

      const archivePath = getArchivePath(account);
      if (!archivePath) {
        log.warn("archive:openFolder", `error getting archive path`);
        return;
      }

      const folderPath = path.join(archivePath, folderName);
      await shell.openPath(folderPath);
    },
  );

  ipcMain.handle(
    "archive:getInfo",
    async (_, accountID: number): Promise<ArchiveInfo> => {
      const archiveInfo = emptyArchiveInfo();

      const account = getAccount(accountID);
      if (!account) {
        log.warn("archive:getInfo", `Account not found: ${accountID}`);
        return archiveInfo;
      }

      const archivePath = getArchivePath(account);
      if (!archivePath) {
        log.debug("archive:getInfo", `failed to get archive path`);
        return archiveInfo;
      }

      const indexHTMLFilename = path.join(archivePath, "index.html");

      archiveInfo.folderEmpty =
        !fs.existsSync(archivePath) || fs.readdirSync(archivePath).length === 0;
      archiveInfo.indexHTMLExists = fs.existsSync(indexHTMLFilename);
      return archiveInfo;
    },
  );
};
