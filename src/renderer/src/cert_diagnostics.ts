import type { CertDiagnostic } from "../../shared_types";

/**
 * Helpers for the x_loadURLError report: extract the structured Chromium
 * net error and attach recent certificate diagnostics (recorded in the main
 * process when Chromium rejected a certificate) to the report payload.
 *
 * Everything here is best-effort: diagnostics must never break error
 * reporting itself. Hosts only — never URLs, paths, or query strings.
 */

/**
 * Certificate-class net errors: anything Chromium raises for TLS/certificate
 * failures (e.g. ERR_CERT_AUTHORITY_INVALID, ERR_CERT_DATE_INVALID,
 * ERR_SSL_VERSION_OR_CIPHER_MISMATCH). Cert diagnostics are only attached to
 * these, so an unrelated failure never inherits them.
 */
export const isCertRelatedNetError = (
  netErrorCode: string | null | undefined,
): boolean => {
  if (!netErrorCode) return false;
  return /^ERR_(CERT|SSL)/.test(netErrorCode);
};

/**
 * True when a report payload (errorReportData JSON) looks like a
 * certificate-related failure. Used by the error report modal to decide
 * whether to show encrypted-connection guidance.
 */
export const isCertRelatedReportData = (data: unknown): boolean => {
  if (data === null || typeof data !== "object") return false;
  const d = data as {
    certDiagnostics?: unknown;
    netErrorCode?: unknown;
    error?: unknown;
  };
  if (d.certDiagnostics) return true;
  if (
    typeof d.netErrorCode === "string" &&
    isCertRelatedNetError(d.netErrorCode)
  ) {
    return true;
  }
  if (typeof d.error === "string") {
    const match = /(ERR_[A-Z0-9_]+)/.exec(d.error);
    if (match && isCertRelatedNetError(match[1])) {
      return true;
    }
    if (/certificate/i.test(d.error)) {
      return true;
    }
  }
  return false;
};

export type CertFailureFields = {
  netErrorCode?: string;
  netErrorNumber?: number;
  /** Host only — never the full URL. Always set when the URL parses. */
  host?: string;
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
  if (host !== null) {
    fields.host = host;
  }

  // Only cert-class failures attach diagnostics, so an unrelated error never
  // inherits a recent certificate verification from the same host.
  const certClass =
    isCertRelatedNetError(netErrorCode) || /certificate/i.test(message);
  if (!certClass) {
    return fields;
  }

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
