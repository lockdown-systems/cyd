/**
 * Common job structure shared across platform account controllers.
 * Currently used by X jobs.
 */
export type PlatformJob = {
  id: number | null;
  status: string;
  startedAt: Date | null;
  finishedAt: Date | null;
  progressJSON: string;
  error: string | null;
};

export type ResponseData = {
  host: string;
  url: string;
  status: number;
  requestBody: string;
  responseHeaders: Record<string, string | string[] | undefined>;
  responseBody: string;
  processed: boolean;
};

export type ArchiveInfo = {
  folderEmpty: boolean;
  indexHTMLExists: boolean;
};

export function emptyArchiveInfo(): ArchiveInfo {
  return {
    folderEmpty: true,
    indexHTMLExists: false,
  };
}

// Models

export type ErrorReport = {
  id: number;
  createdAt: string;
  accountID: number;
  appVersion: string;
  clientPlatform: string;
  accountType: string;
  errorReportType: string;
  errorReportData: string;
  accountUsername: string;
  screenshotDataURI: string;
  sensitiveContextData: string;
  status: string; // "new", "submitted", and "dismissed"
};

// Certificate diagnostics
//
// When Chromium rejects a certificate during an X webview load, the error
// report is much more useful if it says *why* validation failed. These types
// are shared between the main process (which observes the certificate during
// verification) and the renderer (which attaches the diagnostics to the
// error report). They deliberately carry no URL paths, query strings, or
// page content: only the failing host and certificate metadata.

export type CertVerificationPath =
  // The proxy-generated certificate matched the one served locally.
  | "mitm-generated-match"
  // The proxy-generated certificate file could not be read (trusted anyway).
  | "mitm-missing-cert-file"
  // The presented certificate did not match the proxy-generated one, so
  // Chromium was asked to decide (this is the path that surfaces as
  // ERR_CERT_AUTHORITY_INVALID when the proxy CA is not trusted).
  | "mitm-mismatch-chromium"
  // No MITM override in effect; Chromium decided on its own.
  | "chromium";

// Best-effort classification of who issued the certificate.
//  - "system": issued by a root Chromium knows about
//  - "proxy-or-enterprise": not a known root (TLS interception proxy,
//    enterprise root CA, or an AV/web filter)
//  - "self-signed": issuer and subject are identical
//  - "unknown": could not be determined
export type CertChainClass =
  "system" | "proxy-or-enterprise" | "self-signed" | "unknown";

export type CertDiagnostic = {
  // ISO timestamp of when the certificate was verified
  at: string;
  // Host only, e.g. "x.com" — never a full URL
  host: string;
  // Which verification path produced this decision
  verificationPath: CertVerificationPath;
  // Chromium's own verification result, e.g. "OK" or "CERT_AUTHORITY_INVALID"
  verificationResult: string | null;
  // Chromium's net error code, e.g. -202 for ERR_CERT_AUTHORITY_INVALID
  errorCode: number | null;
  // Whether Chromium recognizes the root CA as a standard root
  isIssuedByKnownRoot: boolean | null;
  // Best-effort classification of the chain
  chain: CertChainClass;
  // Issuer distinguished name, e.g. "example-corp-proxy" — no URL data
  issuerName: string | null;
  // Subject common name, e.g. "x.com"
  subjectName: string | null;
  // ISO timestamps for the certificate validity window
  validFrom: string | null;
  validTo: string | null;
  // Whether a proxy was configured for the session at verification time
  proxyConfigured: boolean;
};
