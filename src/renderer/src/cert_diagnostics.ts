import type { CertDiagnostic } from "../../shared_types";

/**
 * Helpers for the x_loadURLError report: extract the structured Chromium
 * net error and attach recent certificate diagnostics (recorded in the main
 * process when Chromium rejected a certificate) to the report payload.
 *
 * Everything here is best-effort: diagnostics must never break error
 * reporting itself. Hosts only — never URLs, paths, or query strings.
 */

export type CertFailureFields = {
  netErrorCode?: string;
  netErrorNumber?: number;
  certDiagnostics?: CertDiagnostic;
};

export const extractNetError = (
  message: string,
): { netErrorCode?: string; netErrorNumber?: number } => {
  const match = /(ERR_[A-Z0-9_]+)(?:\s*\((-?\d+)\))?/.exec(message);
  if (!match) {
    return {};
  }
  const result: { netErrorCode?: string; netErrorNumber?: number } = {
    netErrorCode: match[1],
  };
  if (match[2] !== undefined) {
    result.netErrorNumber = parseInt(match[2], 10);
  }
  return result;
};

export const hostFromUrl = (url: string): string | null => {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
};

type CertDiagnosticsBridge = {
  getRecentCertDiagnostics?: (host?: string) => Promise<CertDiagnostic[]>;
};

export const buildCertFailureFields = async (
  error: unknown,
  url: string,
): Promise<CertFailureFields> => {
  const message = error instanceof Error ? error.message : String(error);
  const { netErrorCode, netErrorNumber } = extractNetError(message);

  const fields: CertFailureFields = {};
  if (netErrorCode !== undefined) {
    fields.netErrorCode = netErrorCode;
  }
  if (netErrorNumber !== undefined) {
    fields.netErrorNumber = netErrorNumber;
  }

  const host = hostFromUrl(url);
  try {
    const electron = (
      globalThis as { window?: { electron?: CertDiagnosticsBridge } }
    ).window?.electron;
    const getRecent = electron?.getRecentCertDiagnostics;
    if (typeof getRecent === "function") {
      const recent = await getRecent.call(electron, host ?? undefined);
      if (Array.isArray(recent) && recent.length > 0) {
        fields.certDiagnostics = recent[0];
      }
    }
  } catch {
    // Diagnostics are best-effort; never let them break error reporting.
  }

  return fields;
};
