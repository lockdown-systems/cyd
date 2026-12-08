import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Hoisted scratch dir so the mocked getAccountSettingsPath (hoisted too) can
// point at it.
const hoisted = vi.hoisted(() => ({ settingsPath: "" }));

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.0.0-test",
    getPath: () => os.tmpdir(),
  },
}));

vi.mock("./database", () => ({
  getAccount: vi.fn(() => ({ id: 1, type: "x" })),
}));

vi.mock("./util", async () => {
  const actual = await vi.importActual<typeof import("./util")>("./util");
  return {
    ...actual,
    findOpenPort: vi.fn(async () => 8123),
    getAccountSettingsPath: vi.fn(() => hoisted.settingsPath),
  };
});

vi.mock("http-mitm-proxy", () => ({
  Proxy: class MockProxy {
    listen = vi.fn(async () => undefined);
    close = vi.fn();
    onRequest = vi.fn();
  },
}));

import {
  getRecentCertDiagnostics,
  clearCertDiagnostics,
} from "./cert_diagnostics";
import { MITMController } from "./mitm";

type VerifyProc = (
  request: Record<string, unknown>,
  callback: (result: number) => void,
) => void;

const makeRequest = (
  certData: string,
  overrides: Record<string, unknown> = {},
) => ({
  hostname: "x.com",
  certificate: {
    data: certData,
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

describe("MITM certificate verify proc", () => {
  let certsDir: string;
  let ses: {
    setCertificateVerifyProc: ReturnType<typeof vi.fn>;
    setProxy: ReturnType<typeof vi.fn>;
    fetch: ReturnType<typeof vi.fn>;
  };
  let verifyProc: VerifyProc;

  beforeEach(async () => {
    hoisted.settingsPath = fs.mkdtempSync(
      path.join(os.tmpdir(), "cyd-mitm-test-"),
    );
    certsDir = path.join(hoisted.settingsPath, "ca", "certs");
    fs.mkdirSync(certsDir, { recursive: true });
    clearCertDiagnostics();

    ses = {
      setCertificateVerifyProc: vi.fn(),
      setProxy: vi.fn(),
      fetch: vi.fn().mockResolvedValue({ status: 200 }),
    };

    const controller = new MITMController(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await controller.startMITM(ses as any, ["x.com/i/api/graphql"]);
    verifyProc = ses.setCertificateVerifyProc.mock.calls[0][0] as VerifyProc;
  });

  afterEach(() => {
    fs.rmSync(hoisted.settingsPath, { recursive: true, force: true });
  });

  const verify = (request: Record<string, unknown>): number => {
    let result = -1;
    verifyProc(request, (r: number) => {
      result = r;
    });
    return result;
  };

  it("trusts a certificate that matches the generated on-disk cert and records it", () => {
    const pem =
      "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    fs.mkdirSync(certsDir, { recursive: true });
    fs.writeFileSync(path.join(certsDir, "x.com.pem"), pem);

    const result = verify(makeRequest(pem));

    expect(result).toBe(0);
    const diagnostics = getRecentCertDiagnostics("x.com");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].verificationPath).toBe("mitm-generated-match");
    expect(diagnostics[0].proxyConfigured).toBe(true);
    expect(diagnostics[0].errorCode).toBe(-202);
    expect(diagnostics[0].host).toBe("x.com");
  });

  it("defers to Chromium when the on-disk cert does not match and records it", () => {
    fs.mkdirSync(certsDir, { recursive: true });
    fs.writeFileSync(path.join(certsDir, "x.com.pem"), "different-cert\n");

    const result = verify(
      makeRequest(
        "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
      ),
    );

    expect(result).toBe(-3);
    const diagnostics = getRecentCertDiagnostics("x.com");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].verificationPath).toBe("mitm-mismatch-chromium");
    expect(diagnostics[0].chain).toBe("proxy-or-enterprise");
  });

  it("trusts the cert when the on-disk file is missing and records it", () => {
    const result = verify(
      makeRequest(
        "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
      ),
    );

    expect(result).toBe(0);
    const diagnostics = getRecentCertDiagnostics("x.com");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].verificationPath).toBe("mitm-missing-cert-file");
  });

  it("records diagnostics after MITM stops, when Chromium decides alone", async () => {
    const controller = new MITMController(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await controller.stopMITM(ses as any);
    const chromiumProc = ses.setCertificateVerifyProc.mock
      .calls[1][0] as VerifyProc;

    let result = -1;
    chromiumProc(makeRequest("ignored"), (r: number) => {
      result = r;
    });

    expect(result).toBe(-3);
    const diagnostics = getRecentCertDiagnostics("x.com");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].verificationPath).toBe("chromium");
    expect(diagnostics[0].proxyConfigured).toBe(false);
  });

  it("does not record verifications Chromium accepts after MITM stops", async () => {
    const controller = new MITMController(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await controller.stopMITM(ses as any);
    const chromiumProc = ses.setCertificateVerifyProc.mock
      .calls[1][0] as VerifyProc;

    let result = -1;
    chromiumProc(
      makeRequest("ignored", { verificationResult: "OK", errorCode: 0 }),
      (r: number) => {
        result = r;
      },
    );

    expect(result).toBe(-3);
    expect(getRecentCertDiagnostics("x.com")).toHaveLength(0);
  });
});
