import process from "process";
import os from "os";
import path from "path";
import fs from "fs";

import log from "electron-log/main";
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  webContents,
  nativeImage,
  autoUpdater,
  powerSaveBlocker,
  powerMonitor,
  FileFilter,
} from "electron";
import mime from "mime-types";
import electronSquirrelStartup from "electron-squirrel-startup";

import * as database from "./database";
import { parseUrlWithDiagnostics } from "./url_diagnostics";
import { getRecentCertDiagnostics } from "./cert_diagnostics";
import { defineIPCX } from "./account_x";
import { defineIPCFacebook } from "./account_facebook";
import {
  defineIPCBluesky,
  ensureBlueskyAccountStorage,
} from "./account_bluesky";
import { defineIPCArchive } from "./archive";
import { defineIPCCredentials, logCredentialProtection } from "./credentials";
import {
  BLUESKY_OAUTH_CALLBACK_PATH,
  blueskyOAuthCallbackEventName,
  blueskyOAuthCallbackScheme,
  migrateAllAccountBlueskyOAuthCredentials,
  resolveBlueskyOAuthFlow,
  sweepOrphanedBlueskyOAuth,
} from "./bluesky_oauth";
import {
  getUpdatesBaseURL,
  getAccountDataPath,
  getResourcesPath,
  getSettingsPath,
  getDataPath,
  packageExceptionForReport,
  isFeatureEnabled,
} from "./util";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;

interface Config {
  mode: string;
  apiURL: string;
  dashURL: string;
}

let isAppReady = false;

// Queue of cyd:// URLs to handle, in case the app is not ready
const cydURLQueue: string[] = [];

// Load the config
const configPath = path.join(getResourcesPath(), "config.json");
if (!fs.existsSync(configPath)) {
  dialog.showErrorBox("Cyd Error", "Cannot find config.json!");
  app.quit();
}
const config: Config = JSON.parse(fs.readFileSync(configPath, "utf8"));

// Attach the mode to the process environment
process.env.CYD_MODE = config.mode;

// Set the app name
if (config.mode == "prod") {
  // cyd with a lowercase c, for backwards compatibility
  app.setName("cyd");
} else {
  app.setName("Cyd Dev");
}

if (electronSquirrelStartup) {
  app.quit();
}

// Check if we're in dev mode
const cydDevMode = process.env.CYD_DEV === "1";

// Initialize the logger
log.initialize();
log.transports.file.level = config.mode == "prod" ? false : "debug"; // Disable file logging in prod mode
log.info("Cyd version:", app.getVersion());
log.info("User data folder is at:", app.getPath("userData"));

// The main window
let win: BrowserWindow | null = null;

// Handle a cyd URL (such as social.cyd.dev-api:/atproto-oauth-callback/ or
// social.cyd.api:/atproto-oauth-callback/)
const openCydURL = async (cydURL: string) => {
  if (!isAppReady) {
    log.debug("Adding cyd URL to queue:", cydURL);
    cydURLQueue.push(cydURL);
    return;
  }

  let url: URL;
  try {
    url = parseUrlWithDiagnostics(cydURL, "main.openCydURL");
  } catch (error) {
    // A malformed cyd:// URL must not take down the app or drop the callback
    log.error("Ignoring unparseable Cyd URL", error);
    return;
  }
  // The query string can carry an OAuth authorization code, which is an
  // account-control credential, so only the path is ever logged or shown.
  //
  // Dropping url.search is not enough on its own. Joining the parameters to
  // the path with "&" instead of "?" leaves no query string at all: the whole
  // tail, code included, parses as pathname. So the path is cut at the first
  // "&" too, and what is left is the route.
  const parametersInPath = url.pathname.indexOf("&");
  const routePath =
    parametersInPath === -1
      ? url.pathname
      : url.pathname.slice(0, parametersInPath);
  const urlWithoutParameters = `${url.protocol}${routePath}`;
  log.info(`Opening URL: ${urlWithoutParameters}`);

  // If there's no main window, open one
  if (BrowserWindow.getAllWindows().length === 0) {
    await createWindow();
  }

  // If pathname is "/open", this just means open Cyd
  if (url.pathname === "/open" || url.pathname === "/open/") {
    const cydOpenEventName = "cydOpen";
    if (win) {
      log.info(
        "Sending Cyd Open callback event to renderer:",
        cydOpenEventName,
      );
      win.webContents.send(cydOpenEventName, url.search);
    }
    return;
  }

  // A Bluesky authorization coming back from the browser. The flow identifier
  // travels inside the OAuth request, so the answer reaches whichever platform
  // started it, however many flows are in the air.
  if (url.pathname === BLUESKY_OAUTH_CALLBACK_PATH) {
    const flow = resolveBlueskyOAuthFlow(url.search);
    if (!flow) {
      // Cyd holds no authorization state matching this callback: it is stale,
      // already spent, or was not started here. Nothing is dispatched, and the
      // person is told rather than left watching an app that did nothing.
      log.warn("Ignoring a Bluesky OAuth callback Cyd did not start");
      dialog.showMessageBoxSync({
        title: "Cyd",
        message: "This Bluesky sign-in link has already been used or expired.",
        detail: "Start connecting again from the account you want to connect.",
        type: "info",
      });
      return;
    }

    const eventName = blueskyOAuthCallbackEventName(flow);
    if (win) {
      log.info("Sending Bluesky OAuth callback event to renderer:", eventName);
      win.webContents.send(eventName, url.search);
    }
    return;
  }

  // For all other paths, show an error. Reaching here with parameters buried
  // in the path means the route itself was fine and only the separator was
  // wrong, which is easy to do when assembling a callback by hand, so say
  // which character to fix rather than only that something failed.
  dialog.showMessageBoxSync({
    title: "Cyd",
    message: `Invalid Cyd URL: ${urlWithoutParameters}.`,
    detail:
      parametersInPath === -1
        ? undefined
        : 'The parameters must follow the path after a "?", not an "&".',
    type: "info",
  });
  return;
};

// Register the callback scheme (the reverse-domain form of the API host) that
// Cyd's published OAuth client metadata redirects to.
const protocolString = blueskyOAuthCallbackScheme();
if (!app.setAsDefaultProtocolClient(protocolString)) {
  // A run from the source tree has no desktop entry or bundle to register, so
  // the browser will refuse the authorization handoff and the callback will
  // appear to vanish. Say which scheme went unclaimed: `npm run finish-oauth`
  // delivers a callback by hand.
  log.warn(
    `Could not register ${protocolString}: as the default protocol client`,
  );
}

// In Linux and Windows, handle cyd URLs passed in via the CLI
const lastArg =
  process.argv.length >= 2 ? process.argv[process.argv.length - 1] : "";
if (
  (process.platform == "linux" || process.platform == "win32") &&
  lastArg.startsWith(protocolString + ":")
) {
  openCydURL(lastArg);
}

// In macOS, handle the cyd: URLs
app.on("open-url", (event, url) => {
  openCydURL(url);
});

async function initializeApp() {
  // Display message in dev mode
  if (config.mode == "dev") {
    dialog.showMessageBoxSync({
      title: `Cyd Dev ${app.getVersion()}`,
      message: `You're running Cyd ${app.getVersion()}.`,
      detail: "It uses the dev server and it might contain bugs.",
      type: "info",
    });
  }
  // Display message in local mode
  else if (config.mode == "local") {
    dialog.showMessageBoxSync({
      title: `Cyd Local ${app.getVersion()}`,
      message: `You're running Cyd ${app.getVersion()} in local mode.`,
      type: "info",
    });
  }
  // Display message in open mode
  else if (config.mode == "open") {
    dialog.showMessageBoxSync({
      title: `Cyd ${app.getVersion()}`,
      message: `You're running Cyd ${app.getVersion()} in open mode.`,
      detail:
        "This is intended for use by open source developers. If you're not contributing to Cyd, please support the project by paying for a Premium plan.",
      type: "info",
    });
  }

  // Set the log level
  if (config.mode != "prod" && cydDevMode) {
    log.transports.console.level = "debug";
  } else {
    log.transports.console.level = "info";
  }
  log.info(`Started with log level ${log.transports.console.level}`);

  // Make sure the database works and we don't have a better-sqlite3 error
  if (!database.isDatabaseInitialized()) {
    log.error("Database is not initialized or accessible.");
    dialog.showErrorBox(
      "Cyd Error",
      "The database is not initialized or accessible. The application will now exit.",
    );
    app.quit();
    return;
  }

  // Run database migrations
  try {
    database.runMainMigrations();
  } catch (error) {
    log.error("Failed to run migrations:", error);
    dialog.showErrorBox(
      "Cyd Error",
      "Failed to run database migrations. The application will now exit.",
    );
    app.quit();
    return;
  }

  // Dismiss any stale error reports
  database.dismissAllNewErrorReports();

  // Bluesky OAuth sessions used to live in per-account vaults. They are carried
  // into the shared store before anything asks who holds one, so an upgraded
  // install finds every session it already has.
  //
  // Sweeping follows: a session whose last holder went away during an
  // interrupted quit would otherwise stay alive at its PDS forever, and
  // sweeping before the migration would mistake a not-yet-moved session for an
  // unheld one.
  try {
    migrateAllAccountBlueskyOAuthCredentials();
  } catch (error) {
    log.error("Failed to migrate Bluesky OAuth credentials forward:", error);
  }
  sweepOrphanedBlueskyOAuth().catch((error) => {
    log.error("Failed to sweep orphaned Bluesky OAuth material:", error);
  });

  // If a device description has not been created yet, make one now
  const deviceDescription = database.getConfig("deviceDescription");
  if (!deviceDescription) {
    let description = "";
    switch (os.platform()) {
      case "darwin":
        description += "macOS: ";
        break;
      case "win32":
        description += "Windows: ";
        break;
      case "linux":
        description += "Linux: ";
        break;
      default:
        description += "Unknown OS: ";
    }
    description += os.hostname();
    database.setConfig("deviceDescription", description);
  }

  // Set up auto-updates for Windows and macOS
  if (os.platform() == "win32" || os.platform() == "darwin") {
    const cydAutoUpdaterErrorEventName = "cydAutoUpdaterError";
    const cydAutoUpdaterCheckingForUpdatesEventName =
      "cydAutoUpdaterCheckingForUpdates";
    const cydAutoUpdaterUpdateAvailableEventName =
      "cydAutoUpdaterUpdateAvailable";
    const cydAutoUpdaterUpdateNotAvailableEventName =
      "cydAutoUpdaterUpdateNotAvailable";
    const cydAutoUpdaterUpdateDownloadedEventName =
      "cydAutoUpdaterUpdateDownloaded";

    let feedURL = getUpdatesBaseURL(config.mode);
    let serverType: "default" | "json" = "default";
    if (process.platform === "darwin") {
      feedURL += "/RELEASES.json";
      serverType = "json";
    }

    autoUpdater.setFeedURL({
      url: feedURL,
      serverType,
    });

    autoUpdater.on("error", (err) => {
      log.error("updater error", err);
      if (win) {
        win.webContents.send(cydAutoUpdaterErrorEventName);
      }
    });

    autoUpdater.on("checking-for-update", () => {
      log.info("checking-for-update");
      if (win) {
        win.webContents.send(cydAutoUpdaterCheckingForUpdatesEventName);
      }
    });

    autoUpdater.on("update-available", () => {
      log.info("update-available; downloading...");
      if (win) {
        win.webContents.send(cydAutoUpdaterUpdateAvailableEventName);
      }
    });

    autoUpdater.on("update-not-available", () => {
      log.info("update-not-available");
      if (win) {
        win.webContents.send(cydAutoUpdaterUpdateNotAvailableEventName);
      }
    });

    autoUpdater.on("update-downloaded", () => {
      log.info("update-downloaded");
      if (win) {
        win.webContents.send(cydAutoUpdaterUpdateDownloadedEventName);
      }
    });
  }

  // Make sure the data path is created and the config setting is saved
  getDataPath();

  // Create the window
  await createWindow();
}

async function createWindow() {
  // Create the browser window
  const icon = nativeImage.createFromPath(
    path.join(getResourcesPath(), "icon.png"),
  );
  win = new BrowserWindow({
    width: 1000,
    height: 900,
    minWidth: 900,
    minHeight: 700,
    webPreferences: {
      webviewTag: true,
      preload: path.join(__dirname, "./preload.js"),
    },
    icon: icon,
  });

  // Mark the app as ready
  isAppReady = true;

  // Handle any cyd:// URLs that came in before the app was ready
  log.debug("Handling cyd:// URLs in queue:", cydURLQueue);
  for (const url of cydURLQueue) {
    openCydURL(url);
  }

  // Handle power monitor events
  powerMonitor.on("suspend", () => {
    log.info("System is suspending");
    try {
      win?.webContents.send("powerMonitor:suspend");
    } catch (error) {
      log.error("Failed to send powerMonitor:suspend to renderer:", error);
    }
  });

  powerMonitor.on("resume", () => {
    log.info("System has resumed");
    try {
      win?.webContents.send("powerMonitor:resume");
    } catch (error) {
      log.error("Failed to send powerMonitor:resume to renderer:", error);
    }
  });

  // IPC events

  // @ts-expect-error: typescript doesn't know about this global variable
  if (!global.ipcHandlersRegistered) {
    // Main IPC events

    ipcMain.handle("checkForUpdates", async () => {
      try {
        if (os.platform() == "darwin" || os.platform() == "win32") {
          autoUpdater.checkForUpdates();
        }
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("quitAndInstallUpdate", async () => {
      try {
        if (os.platform() == "darwin" || os.platform() == "win32") {
          autoUpdater.quitAndInstall();
        }
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("getVersion", async () => {
      try {
        return app.getVersion();
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("getMode", async () => {
      try {
        return config.mode;
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("getPlatform", async () => {
      try {
        return os.platform();
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("getAPIURL", async () => {
      try {
        return config.apiURL;
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("getDashURL", async () => {
      try {
        return config.dashURL;
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle(
      "isFeatureEnabled",
      async (_, feature: string): Promise<boolean> => {
        return isFeatureEnabled(feature);
      },
    );

    ipcMain.handle("shouldOpenDevtools", async (_) => {
      try {
        return cydDevMode;
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle(
      "showMessage",
      async (_, message: string, detail: string) => {
        try {
          const opts: Electron.MessageBoxSyncOptions = {
            title: "Cyd",
            message: message,
            type: "info",
          };
          if (detail) {
            opts.detail = detail;
          }
          dialog.showMessageBoxSync(opts);
        } catch (error) {
          throw new Error(packageExceptionForReport(error as Error));
        }
      },
    );

    ipcMain.handle("showError", async (_, message: string) => {
      try {
        dialog.showErrorBox("Cyd Error", message);
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle(
      "showQuestion",
      async (_, message: string, trueText: string, falseText: string) => {
        try {
          const result = dialog.showMessageBoxSync({
            title: "Cyd",
            message: message,
            type: "question",
            buttons: [falseText, trueText],
            defaultId: 0,
          });
          return result === 1;
        } catch (error) {
          throw new Error(packageExceptionForReport(error as Error));
        }
      },
    );

    ipcMain.handle(
      "showOpenDialog",
      async (
        _,
        selectFolders: boolean,
        selectFiles: boolean,
        fileFilters: FileFilter[] | undefined = undefined,
      ): Promise<string | null> => {
        const dataPath = database.getConfig("dataPath");

        const properties: (
          | "openFile"
          | "openDirectory"
          | "multiSelections"
          | "showHiddenFiles"
          | "createDirectory"
          | "promptToCreate"
          | "noResolveAliases"
          | "treatPackageAsDirectory"
          | "dontAddToRecent"
        )[] = [];
        if (selectFolders) {
          properties.push("openDirectory");
          properties.push("createDirectory");
          properties.push("promptToCreate");
        }
        if (selectFiles) {
          properties.push("openFile");
        }

        const options: Electron.OpenDialogSyncOptions = {
          properties: properties,
          filters: fileFilters,
        };
        if (dataPath) {
          options.defaultPath = dataPath;
        }

        try {
          if (!win) {
            throw new Error("Window not initialized");
          }
          const result = dialog.showOpenDialogSync(win, options);
          if (result && result.length > 0) {
            return result[0];
          }
          return null;
        } catch (error) {
          throw new Error(packageExceptionForReport(error as Error));
        }
      },
    );

    ipcMain.handle("openURL", async (_, url) => {
      try {
        shell.openExternal(url);
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle(
      "loadFileInWebview",
      async (_, webContentsId: number, filename: string) => {
        try {
          const wc = webContents.fromId(webContentsId);
          if (wc) {
            await wc.loadFile(filename);
          }
        } catch (error) {
          throw new Error(packageExceptionForReport(error as Error));
        }
      },
    );

    ipcMain.handle(
      "getAccountDataPath",
      async (
        _,
        accountID: number,
        filename: string,
      ): Promise<string | null> => {
        try {
          const account = database.getAccount(accountID);
          if (!account) {
            return null;
          }

          // A Bluesky local account's data lives under its Cyd UUID, because a
          // Bluesky handle can change at any time.
          let archivePath: string;
          if (account.type === "Bluesky") {
            archivePath = ensureBlueskyAccountStorage(account.uuid).accountPath;
          } else {
            const username = await database.getAccountUsername(account);
            if (!username) {
              return null;
            }
            archivePath = getAccountDataPath(account.type, username);
          }
          if (filename == "") {
            return archivePath;
          } else {
            return path.join(archivePath, filename);
          }
        } catch (error) {
          throw new Error(packageExceptionForReport(error as Error));
        }
      },
    );

    ipcMain.handle("deleteSettingsAndRestart", async (_) => {
      try {
        // Close the database
        database.closeMainDatabase();

        // Delete settings
        const settingsPath = getSettingsPath();
        fs.rmSync(settingsPath, { recursive: true, force: true });
        log.info("Deleted settings folder:", settingsPath);

        // Delete partitions
        const partitionsPath = path.join(app.getPath("userData"), "Partitions");
        fs.rmSync(partitionsPath, { recursive: true, force: true });
        log.info("Deleted partitions folder:", partitionsPath);

        // Restart app
        app.relaunch();
        app.exit(0);
      } catch (error) {
        throw new Error(packageExceptionForReport(error as Error));
      }
    });

    ipcMain.handle("startPowerSaveBlocker", async (_): Promise<number> => {
      const powerSaveBlockerID = powerSaveBlocker.start(
        "prevent-app-suspension",
      );
      log.debug("Started power save blocker with ID:", powerSaveBlockerID);
      return powerSaveBlockerID;
    });

    ipcMain.handle(
      "stopPowerSaveBlocker",
      async (_, powerSaveBlockerID: number) => {
        powerSaveBlocker.stop(powerSaveBlockerID);
        log.debug("Stopped power save blocker with ID:", powerSaveBlockerID);
      },
    );

    ipcMain.handle(
      "getImageDataURIFromFile",
      async (_, filename: string): Promise<string> => {
        try {
          const mimeType = mime.lookup(filename);
          const data = fs.readFileSync(filename);
          return `data:${mimeType};base64,${data.toString("base64")}`;
        } catch (error) {
          log.error("Failed to get image data URI:", error);
          return "";
        }
      },
    );

    // Certificate diagnostics (TLS failure investigation). Read-only, and
    // carries host and certificate metadata only — never URLs or page data.
    ipcMain.handle(
      "certDiagnostics:getRecent",
      (_, host?: string): ReturnType<typeof getRecentCertDiagnostics> =>
        getRecentCertDiagnostics(typeof host === "string" ? host : undefined),
    );

    // Other IPC events
    database.defineIPCDatabase();
    defineIPCX();
    defineIPCFacebook();
    defineIPCBluesky();
    defineIPCArchive();
    defineIPCCredentials();

    // Record which facility protects credentials at rest, so support logs can
    // tell an OS-protected install from a disclosed Linux fallback.
    logCredentialProtection();
  }
  // @ts-expect-error: typescript doesn't know about this global variable
  global.ipcHandlersRegistered = true;

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(
      path.join(
        __dirname,
        "..",
        "renderer",
        MAIN_WINDOW_VITE_NAME,
        "index.html",
      ),
    );
  }

  // Open dev tools?
  if (cydDevMode) {
    win.webContents.openDevTools();
    win.setSize(1500, 900);
  }

  // When devtools opens, make sure the window is wide enough
  win.webContents.on("devtools-opened", () => {
    if (win) {
      const [width, height] = win.getSize();
      if (width < 1500) {
        win.setSize(1500, height);
      }
    }
  });

  return win;
}

// Make sure there's only one instance of the app running
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
} else {
  app.on("second-instance", (event, commandLine, _) => {
    // Someone tried to run a second instance, focus the window
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    // commandLine is array of strings in which last element is deep link URL
    const cydURL = commandLine.pop();
    if (cydURL) {
      openCydURL(cydURL);
    }
  });
}

app.enableSandbox();
app.on("ready", initializeApp);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", async () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    await createWindow();
  }
});
