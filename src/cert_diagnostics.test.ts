import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildCertDiagnostic,
  classifyCertificateChain,
  clearCertDiagnostics,
  evaluateCertificateForHost,
  getRecentCertDiagnostics,
  recordCertDiagnostic,
  type CertificateVerifyRequestLike,
} from "./cert_diagnostics";
import type { CertDiagnostic } from "./shared_types";

const makeRequest = (
  overrides: Partial<CertificateVerifyRequestLike> = {},
): CertificateVerifyRequestLike => ({
  hostname: "x.com",
  certificate: {
    data: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
    issuerName: "Example Root CA",
    subjectName: "x.com",
    validStart: 1_700_000_000,
    validExpiry: 1_800_000_000,
  },
  isIssuedByKnownRoot: false,
  verificationResult: "CERT_AUTHORITY_INVALID",
  errorCode: -202,
  ...overrides,
});

describe("classifyCertificateChain", () => {
  it("classifies a known root as system", () => {
    expect(classifyCertificateChain(true, "DigiCert", "www.example.com")).toBe(
      "system",
    );
  });

  it("classifies an unknown root as proxy-or-enterprise", () => {
    expect(
      classifyCertificateChain(false, "Corp Proxy CA", "www.example.com"),
    ).toBe("proxy-or-enterprise");
  });

  it("classifies identical issuer and subject as self-signed", () => {
    expect(classifyCertificateChain(false, "x.com", "x.com")).toBe(
      "self-signed",
    );
  });

  it("classifies missing inputs as unknown", () => {
    expect(classifyCertificateChain(null, null, null)).toBe("unknown");
    expect(classifyCertificateChain(undefined, undefined, undefined)).toBe(
      "unknown",
    );
  });
});

describe("buildCertDiagnostic", () => {
  it("maps the verification request to a sanitized diagnostic", () => {
    const diagnostic = buildCertDiagnostic(
      makeRequest(),
      "mitm-mismatch-chromium",
      true,
    );

    expect(diagnostic.host).toBe("x.com");
    expect(diagnostic.verificationPath).toBe("mitm-mismatch-chromium");
    expect(diagnostic.proxyConfigured).toBe(true);
    expect(diagnostic.issuerName).toBe("Example Root CA");
    expect(diagnostic.subjectName).toBe("x.com");
    expect(diagnostic.verificationResult).toBe("CERT_AUTHORITY_INVALID");
    expect(diagnostic.errorCode).toBe(-202);
    expect(diagnostic.isIssuedByKnownRoot).toBe(false);
    expect(diagnostic.chain).toBe("proxy-or-enterprise");
    expect(diagnostic.validFrom).toBe(
      new Date(1_700_000_000 * 1000).toISOString(),
    );
    expect(diagnostic.validTo).toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
    expect(typeof diagnostic.at).toBe("string");
    // Host only: never a URL, path, or query string
    expect(JSON.stringify(diagnostic)).not.toContain("https://");
  });

  it("tolerates a missing certificate", () => {
    const diagnostic = buildCertDiagnostic(
      makeRequest({ certificate: null }),
      "chromium",
      false,
    );
    expect(diagnostic.issuerName).toBeNull();
    expect(diagnostic.subjectName).toBeNull();
    expect(diagnostic.validFrom).toBeNull();
    expect(diagnostic.validTo).toBeNull();
    expect(diagnostic.chain).toBe("proxy-or-enterprise");
  });
});

describe("evaluateCertificateForHost", () => {
  let certsDir: string;

  beforeEach(() => {
    certsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyd-test-certs-"));
  });

  afterEach(() => {
    fs.rmSync(certsDir, { recursive: true, force: true });
  });

  it("trusts a presented cert that matches the generated cert on disk", () => {
    const pem =
      "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    fs.writeFileSync(path.join(certsDir, "x.com.pem"), pem);

    const { verificationResult, diagnostic } = evaluateCertificateForHost(
      makeRequest({
        certificate: { ...makeRequest().certificate!, data: pem },
      }),
      certsDir,
      true,
    );

    expect(verificationResult).toBe(0);
    expect(diagnostic.verificationPath).toBe("mitm-generated-match");
    expect(diagnostic.proxyConfigured).toBe(true);
  });

  it("matches certs that differ only by line endings and outer whitespace", () => {
    const pem =
      "-----BEGIN CERTIFICATE-----\r\nMIIB\r\n-----END CERTIFICATE-----\r\n";
    fs.writeFileSync(path.join(certsDir, "x.com.pem"), `\n${pem}\n`);

    const { verificationResult } = evaluateCertificateForHost(
      makeRequest({
        certificate: {
          ...makeRequest().certificate!,
          data: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
        },
      }),
      certsDir,
      true,
    );

    expect(verificationResult).toBe(0);
  });

  it("defers to Chromium when the on-disk cert does not match", () => {
    fs.writeFileSync(path.join(certsDir, "x.com.pem"), "different-cert\n");

    const { verificationResult, diagnostic } = evaluateCertificateForHost(
      makeRequest(),
      certsDir,
      true,
    );

    expect(verificationResult).toBe(-3);
    expect(diagnostic.verificationPath).toBe("mitm-mismatch-chromium");
  });

  it("trusts the presented cert when the generated cert file is missing", () => {
    const { verificationResult, diagnostic } = evaluateCertificateForHost(
      makeRequest(),
      certsDir,
      true,
    );

    expect(verificationResult).toBe(0);
    expect(diagnostic.verificationPath).toBe("mitm-missing-cert-file");
  });
});

describe("recordCertDiagnostic / getRecentCertDiagnostics", () => {
  beforeEach(() => {
    clearCertDiagnostics();
  });

  const entry = (host: string, at: Date): CertDiagnostic => ({
    at: at.toISOString(),
    host,
    verificationPath: "mitm-mismatch-chromium",
    verificationResult: "CERT_AUTHORITY_INVALID",
    errorCode: -202,
    isIssuedByKnownRoot: false,
    chain: "proxy-or-enterprise",
    issuerName: "Example CA",
    subjectName: host,
    validFrom: null,
    validTo: null,
    proxyConfigured: true,
  });

  it("returns newest entries first", () => {
    const now = Date.now();
    recordCertDiagnostic(entry("a.com", new Date(now - 2000)));
    recordCertDiagnostic(entry("b.com", new Date(now - 1000)));

    const recent = getRecentCertDiagnostics();
    expect(recent.map((d) => d.host)).toEqual(["b.com", "a.com"]);
  });

  it("filters by host, case-insensitively", () => {
    recordCertDiagnostic(entry("x.com", new Date()));
    recordCertDiagnostic(entry("other.com", new Date()));

    const recent = getRecentCertDiagnostics("X.COM");
    expect(recent).toHaveLength(1);
    expect(recent[0].host).toBe("x.com");
  });

  it("drops entries older than the max age", () => {
    const old = new Date(Date.now() - 10 * 60 * 1000);
    recordCertDiagnostic(entry("old.com", old));
    recordCertDiagnostic(entry("fresh.com", new Date()));

    const recent = getRecentCertDiagnostics();
    expect(recent.map((d) => d.host)).toEqual(["fresh.com"]);
  });

  it("caps the buffer at 25 entries", () => {
    for (let i = 0; i < 30; i++) {
      recordCertDiagnostic(entry(`h${i}.com`, new Date()));
    }
    expect(getRecentCertDiagnostics()).toHaveLength(25);
  });
});
