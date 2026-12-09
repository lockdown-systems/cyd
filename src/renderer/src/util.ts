import CydAPIClient from "../../cyd-api-client";
import type { DeviceInfo } from "./types";
import {
  normalizeError,
  parsePackagedException,
} from "../../shared/diagnostics";

// This function checks to see if there's a userEmail and deviceToken, and if so if the
// deviceToken is valid. The email could still be there, even if the token is invalid.
export async function getDeviceInfo(): Promise<DeviceInfo> {
  const deviceInfo: DeviceInfo = {
    userEmail: "",
    deviceDescription: "",
    deviceToken: "",
    deviceUUID: "",
    apiToken: "",
    valid: false,
  };

  const apiClient = new CydAPIClient();
  apiClient.initialize(await window.electron.getAPIURL());

  const deviceDescription =
    await window.electron.database.getConfig("deviceDescription");
  if (!deviceDescription) {
    // This should never happen
    deviceInfo["deviceDescription"] = "Unknown device";
  } else {
    deviceInfo["deviceDescription"] = deviceDescription;
  }

  const userEmail = await window.electron.database.getConfig("userEmail");
  if (userEmail) {
    deviceInfo["userEmail"] = userEmail;

    const deviceToken = await window.electron.database.getConfig("deviceToken");
    if (deviceToken && deviceToken.length > 0) {
      deviceInfo["deviceToken"] = deviceToken;

      const deviceUUID = await window.electron.database.getConfig("deviceUUID");
      if (deviceUUID) {
        deviceInfo["deviceUUID"] = deviceUUID;
      }

      apiClient.setUserEmail(userEmail);
      await apiClient.setDeviceToken(deviceToken);
      const pingResp = await apiClient.ping();
      if (pingResp) {
        deviceInfo["valid"] = true;
        console.log("Device is valid");
      } else {
        console.log("Device is invalid");
      }
    }
  } else {
    console.log("No userEmail found in config");
  }
  return deviceInfo;
}

export function getAccountIcon(accountType: string): string {
  switch (accountType) {
    case "X":
      return "fa-brands fa-x-twitter";
    case "Bluesky":
      return "fa-brands fa-bluesky";
    case "Facebook":
      return "fa-brands fa-facebook";
    default:
      return "fa-solid fa-gears";
  }
}

export function getBreadcrumbIcon(breadcrumbType: string): string {
  switch (breadcrumbType) {
    case "dashboard":
      return "fa-solid fa-house";
    case "database":
      return "fa-solid fa-database";
    case "build":
      return "fa-solid fa-screwdriver-wrench";
    case "delete":
      return "fa-solid fa-fire";
    case "import":
      return "fa-solid fa-file-import";
    case "review":
      return "fa-solid fa-eye";
    case "bluesky":
      return "fa-brands fa-bluesky";
    case "tombstone":
      return "fa-solid fa-skull";
    default:
      return "fa-solid fa-question";
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function logObj(obj: any) {
  return JSON.parse(JSON.stringify(obj));
}

export async function setAccountRunning(accountID: number, isRunning: boolean) {
  if (isRunning) {
    // Start power save blocker
    const powerSaveBlockerID =
      await window.electron.startPowerSaveBlocker(accountID);
    localStorage.setItem(
      `account-${accountID}-power-save-blocker-id`,
      JSON.stringify(powerSaveBlockerID),
    );
  } else {
    // Stop power save blocker
    const powerSaveBlockerID = localStorage.getItem(
      `account-${accountID}-power-save-blocker-id`,
    );
    if (powerSaveBlockerID) {
      window.electron.stopPowerSaveBlocker(
        accountID,
        JSON.parse(powerSaveBlockerID),
      );
      localStorage.removeItem(`account-${accountID}-power-save-blocker-id`);
    }
  }

  localStorage.setItem(
    `account-${accountID}-running`,
    JSON.stringify(isRunning),
  );
}

export async function getAccountRunning(accountID: number): Promise<boolean> {
  const isRunning = localStorage.getItem(`account-${accountID}-running`);
  return isRunning ? JSON.parse(isRunning) : false;
}

export async function openPreventSleepURL() {
  const platform = await window.electron.getPlatform();
  let url: string;
  if (platform === "darwin") {
    url = "https://docs.cyd.social/docs/tips/disable-sleep/mac";
  } else if (platform == "win32") {
    url = "https://docs.cyd.social/docs/tips/disable-sleep/windows";
  } else if (platform == "linux") {
    url = "https://docs.cyd.social/docs/tips/disable-sleep/linux";
  } else {
    url = "https://docs.cyd.social/docs/tips/disable-sleep/intro";
  }
  await window.electron.openURL(url);
}

export async function openURL(url: string) {
  await window.electron.openURL(url);
}

export const formattedDatetime = (date: string): string => {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hour12: true,
  };
  return new Date(date).toLocaleString("en-US", options);
};

export const showQuestionOpenModePremiumFeature =
  async (): Promise<boolean> => {
    return await window.electron.showQuestion(
      "You're about to run a job that normally requires Premium access, but you're running Cyd in open source developer mode, so you don't have to authenticate with the Cyd server to use these features.\n\nIf you're not contributing to Cyd, please support the project by paying for a Premium plan.",
      "Continue",
      "Cancel",
    );
  };

// Premium check helper functions
// Before switching to a premium check view, we need to store the reason and tasks that the user was trying to perform

export const setPremiumTasks = (accountID: number, tasks: string[]): void => {
  localStorage.setItem(`premiumTasks-${accountID}`, JSON.stringify(tasks));
};

export const getPremiumTasks = (accountID: number): string[] | null => {
  const tasks = localStorage.getItem(`premiumTasks-${accountID}`);
  return tasks ? JSON.parse(tasks) : null;
};

export const clearPremiumTasks = (accountID: number): void => {
  localStorage.removeItem(`premiumTasks-${accountID}`);
};

// Jobs type helper functions
// Before switching starting a set of jobs (save, archive, delete, migrate, etc.) we need to store the jobs type that the user was trying to perform

export const setJobsType = (accountID: number, type: string): void => {
  localStorage.setItem(`jobsType-${accountID}`, type);
};

export const getJobsType = (accountID: number): string | null => {
  return localStorage.getItem(`jobsType-${accountID}`);
};

export const clearJobsType = (accountID: number): void => {
  localStorage.removeItem(`jobsType-${accountID}`);
};

// Format an error to include the message and stack trace. When the error
// carries structured diagnostics (a packaged IPC exception or a
// DiagnosticError), they are appended as JSON so reports built with
// formatError alone still see them. The error's `sensitive` payload is
// deliberately NOT included: report text is always submitted, and the
// sensitive bucket must only reach sensitiveContextData (via
// formatErrorDetails + BaseViewModel.error).
export const formatError = (error: Error): string => {
  const details = formatErrorDetails(error);
  const lines = [details.message];
  if (details.stack) {
    lines.push("", details.stack);
  }
  if (details.diagnostics) {
    lines.push("", `diagnostics: ${JSON.stringify(details.diagnostics)}`);
  }
  return lines.join("\n");
};

// Structured view of an error that crossed the IPC boundary. The main
// process packs errors as a JSON string in `message` (serializeDiagnosticError
// in src/shared/diagnostics.ts); this parses that back out. Falls back to the
// raw error for anything else.
export interface ErrorDetails {
  message: string;
  stack?: string;
  diagnostics?: Record<string, unknown>;
  /** Private bucket (full URLs/paths): for sensitiveContextData only. */
  sensitive?: Record<string, unknown>;
}

export const formatErrorDetails = (error: unknown): ErrorDetails => {
  const err = normalizeError(error);
  const packaged = parsePackagedException(err.message);
  if (packaged) {
    return {
      message: packaged.message,
      stack: packaged.stack ?? err.stack,
      ...(packaged.diagnostics ? { diagnostics: packaged.diagnostics } : {}),
      ...(packaged.sensitive ? { sensitive: packaged.sensitive } : {}),
    };
  }
  return { message: err.message, stack: err.stack };
};

/**
 * The shareable diagnostics of a parsed error, as a report-data field: a
 * `{ diagnostics }` object when there are any, nothing when there are not.
 * Report builders spread it so `diagnostics` appears only when populated.
 */
export const diagnosticsField = (
  details: ErrorDetails,
): Record<string, unknown> =>
  details.diagnostics ? { diagnostics: details.diagnostics } : {};

// Breadcrumb helper functions for wizard pages
// These create common breadcrumb button objects to reduce duplication

export const createDashboardBreadcrumb = <T>(
  setState: (state: T) => void,
  dashboardState: T,
) => ({
  label: "Dashboard",
  action: () => setState(dashboardState),
  icon: getBreadcrumbIcon("dashboard"),
});

export const createBackBreadcrumb = <T>(
  label: string,
  setState: (state: T) => void,
  targetState: T,
  iconType?: string,
) => ({
  label,
  action: () => setState(targetState),
  icon: getBreadcrumbIcon(iconType || "back"),
});
