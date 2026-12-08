// Certificate diagnostics for TLS verification failures.
//
// Chromium rejects a certificate during an X webview load and Cyd's error
// report is left saying only "load failed". This module is the seam where
// the main process records what actually happened during certificate
// verification — which verification path ran, why, and what the issuing
// chain looks like — so the renderer can attach those details to an
// `x_loadURLError` report.
//
// Nothing here changes verification behavior: callers pass the same request
// Chromium gave them and return the same result they always did. This
// module only observes.
//
// Privacy: diagnostics carry the host and certificate metadata only — never
// URLs, paths, query strings, or page content.

import fs from "fs";
import path from "path";

import type {
  CertChainClass,
  CertDiagnostic,
  CertVerificationPath,
} from "./shared_types";

// Structural view of Electron's certificate verify-proc request. Declared
// here so this module stays free of electron imports (and unit-testable).
export interface CertificateVerifyRequestLike {
  hostname: string;
  certificate?: {
    data?: string;
    issuerName?: string;
    subjectName?: string;
    // Seconds since the epoch, as reported by Chromium
    validStart?: number;
    validExpiry?: number;
  } | null;
  isIssuedByKnownRoot?: boolean | null;
  verificationResult?: string | null;
  errorCode?: number | null;
}

// Best-effort classification of who issued the certificate. Chromium does
// not distinguish an enterprise root from a TLS-intercepting proxy root, so
// both land in "proxy-or-enterprise".
export const classifyCertificateChain = (
  isIssuedByKnownRoot: boolean | null | undefined,
  issuerName: string | null | undefined,
  subjectName: string | null | undefined,
): CertChainClass => {
  const issuer = issuerName?.trim() ?? "";
  const subject = subjectName?.trim() ?? "";
  if (issuer && subject && issuer === subject) {
    return "self-signed";
  }
  if (isIssuedByKnownRoot === true) {
    return "system";
  }
  if (isIssuedByKnownRoot === false) {
    return "proxy-or-enterprise";
  }
  return "unknown";
};

const validityToISO = (epochSeconds: number | undefined): string | null => {
  if (
    typeof epochSeconds !== "number" ||
    !Number.isFinite(epochSeconds) ||
    epochSeconds <= 0
  ) {
    return null;
  }
  return new Date(epochSeconds * 1000).toISOString();
};

// Values a certificate verify proc passes back to Chromium: 0 accepts the
// certificate, -3 defers to Chromium's own verification (which will reject
// an intercepting proxy's untrusted root with ERR_CERT_AUTHORITY_INVALID).
const VERIFICATION_RESULT_TRUST = 0;
const VERIFICATION_RESULT_CHROMIUM_DECIDES = -3;

export const buildCertDiagnostic = (
  request: CertificateVerifyRequestLike,
  verificationPath: CertVerificationPath,
  proxyConfigured: boolean,
): CertDiagnostic => {
  const issuerName = request.certificate?.issuerName ?? null;
  const subjectName = request.certificate?.subjectName ?? null;
  const isIssuedByKnownRoot = request.isIssuedByKnownRoot ?? null;
  return {
    at: new Date().toISOString(),
    host: request.hostname,
    verificationPath,
    verificationResult: request.verificationResult ?? null,
    errorCode: typeof request.errorCode === "number" ? request.errorCode : null,
    isIssuedByKnownRoot,
    chain: classifyCertificateChain(
      isIssuedByKnownRoot,
      issuerName,
      subjectName,
    ),
    issuerName,
    subjectName,
    validFrom: validityToISO(request.certificate?.validStart),
    validTo: validityToISO(request.certificate?.validExpiry),
    proxyConfigured,
  };
};

// Applies the MITM certificate policy: trust the proxy-generated certificate
// when the one on disk matches, otherwise defer to Chromium. Returns the
// verification result to pass back to Chromium plus the diagnostic to record.
export const evaluateCertificateForHost = (
  request: CertificateVerifyRequestLike,
  certsDir: string,
  proxyConfigured: boolean,
): {
  verificationResult: number;
  diagnostic: CertDiagnostic;
  readError: unknown;
} => {
  const certPath = path.join(certsDir, `${request.hostname}.pem`);
  let certData: string | null = null;
  let readError: unknown = null;
  try {
    certData = fs.readFileSync(certPath, "utf8");
  } catch (error) {
    certData = null;
    readError = error;
  }

  if (certData === null) {
    // The proxy generated this certificate moments ago, so a missing file
    // means the read path broke rather than that the cert is untrusted.
    // Preserve the historical behavior and trust it.
    return {
      verificationResult: VERIFICATION_RESULT_TRUST,
      diagnostic: buildCertDiagnostic(
        request,
        "mitm-missing-cert-file",
        proxyConfigured,
      ),
      readError,
    };
  }

  const normalize = (s: string) => s.trim().replace(/\r/g, "");
  const presented = request.certificate?.data ?? "";
  if (normalize(certData) === normalize(presented)) {
    return {
      verificationResult: VERIFICATION_RESULT_TRUST,
      diagnostic: buildCertDiagnostic(
        request,
        "mitm-generated-match",
        proxyConfigured,
      ),
      readError: null,
    };
  }

  // The cert on disk is not the cert being presented — most commonly the CA
  // was regenerated between runs. Chromium will reject the proxy cert with
  // ERR_CERT_AUTHORITY_INVALID because it does not trust our MITM CA.
  return {
    verificationResult: VERIFICATION_RESULT_CHROMIUM_DECIDES,
    diagnostic: buildCertDiagnostic(
      request,
      "mitm-mismatch-chromium",
      proxyConfigured,
    ),
    readError: null,
  };
};

// Ring buffer of recent verifications. Bounded so a long-running session
// can't grow it without limit, and recent enough that the diagnostic found
// when an error report is built is almost certainly the one that failed.
const MAX_ENTRIES = 25;
const MAX_AGE_MS = 5 * 60 * 1000;
let entries: CertDiagnostic[] = [];

export const recordCertDiagnostic = (diagnostic: CertDiagnostic): void => {
  entries.push(diagnostic);
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
};

export const getRecentCertDiagnostics = (host?: string): CertDiagnostic[] => {
  const cutoff = Date.now() - MAX_AGE_MS;
  const wanted = host?.toLowerCase();
  return entries
    .filter((entry) => Date.parse(entry.at) >= cutoff)
    .filter((entry) => (wanted ? entry.host.toLowerCase() === wanted : true))
    .slice()
    .reverse();
};

export const clearCertDiagnostics = (): void => {
  entries = [];
};
