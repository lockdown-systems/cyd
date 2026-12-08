import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildCertFailureFields,
  extractNetError,
  hostFromUrl,
} from "./cert_diagnostics";
import type { CertDiagnostic } from "../../shared_types";

const sampleDiagnostic = (host: string): CertDiagnostic => ({
  at: new Date().toISOString(),
  host,
  verificationPath: "mitm-mismatch-chromium",
  verificationResult: "CERT_AUTHORITY_INVALID",
  errorCode: -202,
  isIssuedByKnownRoot: false,
  chain: "proxy-or-enterprise",
  issuerName: "Corp Proxy CA",
  subjectName: host,
  validFrom: "2024-01-01T00:00:00.000Z",
  validTo: "2027-01-01T00:00:00.000Z",
  proxyConfigured: true,
});

describe("extractNetError", () => {
  it("parses a Chromium error with a numeric code", () => {
    const message =
      "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_CERT_AUTHORITY_INVALID (-202) loading 'https://x.com/home'";
    expect(extractNetError(message)).toEqual({
      netErrorCode: "ERR_CERT_AUTHORITY_INVALID",
      netErrorNumber: -202,
    });
  });

  it("parses a Chromium error without a numeric code", () => {
    expect(extractNetError("net::ERR_NAME_NOT_RESOLVED")).toEqual({
      netErrorCode: "ERR_NAME_NOT_RESOLVED",
      netErrorNumber: undefined,
    });
  });

  it("returns empty fields for non-net errors", () => {
    expect(extractNetError("Load failed")).toEqual({
      netErrorCode: undefined,
      netErrorNumber: undefined,
    });
  });
});

describe("hostFromUrl", () => {
  it("returns the host without path or query", () => {
    expect(hostFromUrl("https://x.com/home?foo=bar&baz=1")).toBe("x.com");
  });

  it("returns null for an unparseable URL", () => {
    expect(hostFromUrl("not a url")).toBeNull();
  });
});

describe("buildCertFailureFields", () => {
  const setElectron = (value: unknown) => {
    (globalThis as { window?: unknown }).window = { electron: value };
  };

  beforeEach(() => {
    setElectron(undefined);
  });

  afterEach(() => {
    setElectron(undefined);
    vi.restoreAllMocks();
  });

  const certError = new Error(
    "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_CERT_AUTHORITY_INVALID (-202) loading 'https://x.com/home'",
  );

  it("attaches an available diagnostic for the failing host", async () => {
    const getRecentCertDiagnostics = vi
      .fn()
      .mockResolvedValue([sampleDiagnostic("x.com")]);
    setElectron({ getRecentCertDiagnostics });

    const fields = await buildCertFailureFields(
      certError,
      "https://x.com/home",
    );

    expect(getRecentCertDiagnostics).toHaveBeenCalledWith("x.com");
    expect(fields.netErrorCode).toBe("ERR_CERT_AUTHORITY_INVALID");
    expect(fields.netErrorNumber).toBe(-202);
    expect(fields.certDiagnostics?.verificationPath).toBe(
      "mitm-mismatch-chromium",
    );
    expect(fields.certDiagnostics?.host).toBe("x.com");
  });

  it("omits certDiagnostics when no diagnostic is available", async () => {
    setElectron({
      getRecentCertDiagnostics: vi.fn().mockResolvedValue([]),
    });

    const fields = await buildCertFailureFields(
      certError,
      "https://x.com/home",
    );

    expect(fields.netErrorCode).toBe("ERR_CERT_AUTHORITY_INVALID");
    expect(fields.certDiagnostics).toBeUndefined();
  });

  it("does not attach diagnostics to non-certificate errors", async () => {
    const getRecentCertDiagnostics = vi
      .fn()
      .mockResolvedValue([sampleDiagnostic("x.com")]);
    setElectron({ getRecentCertDiagnostics });

    const timeoutError = new Error(
      "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_TIMED_OUT (-7) loading 'https://x.com/home'",
    );
    const fields = await buildCertFailureFields(
      timeoutError,
      "https://x.com/home",
    );

    expect(fields.netErrorCode).toBe("ERR_TIMED_OUT");
    expect(fields.netErrorNumber).toBe(-7);
    expect(fields.host).toBe("x.com");
    expect(fields.certDiagnostics).toBeUndefined();
    expect(getRecentCertDiagnostics).not.toHaveBeenCalled();
  });

  it("still reports the net error when the diagnostics bridge is missing", async () => {
    setElectron({/* no cert diagnostics API */});

    const fields = await buildCertFailureFields(
      certError,
      "https://x.com/home",
    );

    expect(fields.netErrorCode).toBe("ERR_CERT_AUTHORITY_INVALID");
    expect(fields.certDiagnostics).toBeUndefined();
  });

  it("still reports the net error when the diagnostics IPC throws", async () => {
    setElectron({
      getRecentCertDiagnostics: vi.fn().mockRejectedValue(new Error("boom")),
    });

    const fields = await buildCertFailureFields(
      certError,
      "https://x.com/home",
    );

    expect(fields.netErrorCode).toBe("ERR_CERT_AUTHORITY_INVALID");
    expect(fields.certDiagnostics).toBeUndefined();
  });
});

describe("isCertRelatedReportData", () => {
  it("detects cert diagnostics, cert net errors, and cert wording", async () => {
    const { isCertRelatedReportData } = await import("./cert_diagnostics");
    expect(
      isCertRelatedReportData({ certDiagnostics: { host: "x.com" } }),
    ).toBe(true);
    expect(
      isCertRelatedReportData({ netErrorCode: "ERR_CERT_AUTHORITY_INVALID" }),
    ).toBe(true);
    expect(
      isCertRelatedReportData({ netErrorCode: "ERR_SSL_PROTOCOL_ERROR" }),
    ).toBe(true);
    expect(
      isCertRelatedReportData({ error: "net::ERR_CERT_AUTHORITY_INVALID" }),
    ).toBe(true);
    expect(isCertRelatedReportData({ netErrorCode: "ERR_TIMED_OUT" })).toBe(
      false,
    );
    expect(isCertRelatedReportData(null)).toBe(false);
    expect(isCertRelatedReportData("nope")).toBe(false);
  });
});
