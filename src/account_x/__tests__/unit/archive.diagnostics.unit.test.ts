import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";

import fs from "fs";
import os from "os";
import path from "path";

import Database from "better-sqlite3";

import { runMigrations } from "../../../database";
import { migrations } from "../../controller/migrations";
import { saveArchive } from "../../../account_x/archive";
import { DiagnosticError } from "../../../shared/diagnostics";
import { checkIntegrity } from "../../../database/integrity";
import {
  collectOpenFileDiagnostics,
  countOpenFileResources,
  isEmfileError,
  logOpenFileDiagnostics,
  retryOnEmfile,
  targetFileSystem,
  withArchiveDiagnostics,
} from "../../../fs_diagnostics";

vi.mock("electron-log/main", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe("checkIntegrity", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  test("reports ok for a healthy database", () => {
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)");
    expect(checkIntegrity(db)).toBe("ok");
  });

  test("defaults to the cheap quick_check and runs the full check on demand", () => {
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)");
    const pragmaSpy = vi.spyOn(db, "pragma");
    expect(checkIntegrity(db)).toBe("ok");
    expect(checkIntegrity(db, { full: true })).toBe("ok");
    const pragmas = pragmaSpy.mock.calls.map((call) => call[0]);
    expect(pragmas).toContain("quick_check");
    expect(pragmas).toContain("integrity_check");
  });

  test("reports the complaint instead of throwing on a broken schema lookup", () => {
    // A closed database cannot be integrity-checked; the result, not an
    // exception, is what callers record.
    db.close();
    expect(checkIntegrity(db)).toMatch(/failed/i);
  });
});

describe("countOpenFileResources", () => {
  test("returns active resource breakdown and OS FD count without throwing", () => {
    const result = countOpenFileResources();
    expect(result.activeResources).toBeGreaterThanOrEqual(0);
    expect(result.fileLikeResources).toBeGreaterThanOrEqual(0);
    expect(result.fileLikeResources!).toBeLessThanOrEqual(
      result.activeResources!,
    );
    expect(result.resourceBreakdown).not.toBeNull();
    const breakdownSum = Object.values(result.resourceBreakdown!).reduce(
      (sum, n) => sum + n,
      0,
    );
    expect(breakdownSum).toBe(result.activeResources);
    if (process.platform === "linux" || process.platform === "darwin") {
      expect(result.osOpenFdCount).toBeGreaterThan(0);
    } else {
      expect(result.osOpenFdCount).toBeNull();
    }
  });

  test("returns null osOpenFdCount on win32 or when fd directory cannot be read", () => {
    expect(
      countOpenFileResources({ platform: "win32" }).osOpenFdCount,
    ).toBeNull();
    expect(
      countOpenFileResources({
        platform: "linux",
        fdDir: path.join(os.tmpdir(), "cyd-nonexistent-fd-dir-xyz"),
      }).osOpenFdCount,
    ).toBeNull();
  });
});

describe("collectOpenFileDiagnostics and logOpenFileDiagnostics", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyd-fd-diag-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("reads OS FD count and resolves Linux symlinks with truncation cap", () => {
    const targets = ["a.sqlite3", "b.js", "c.zip"].map((name) => {
      const p = path.join(tmpDir, name);
      fs.writeFileSync(p, name);
      return p;
    });
    const fakeFdDir = path.join(tmpDir, "fd");
    fs.mkdirSync(fakeFdDir);
    targets.forEach((t, i) =>
      fs.symlinkSync(t, path.join(fakeFdDir, `${i + 3}`)),
    );

    const full = collectOpenFileDiagnostics({
      platform: "linux",
      fdDir: fakeFdDir,
      maxPaths: 10,
    });
    expect(full.osOpenFdCount).toBe(3);
    expect(full.openPaths).toEqual(expect.arrayContaining(targets));
    expect(full.openPathsTruncated).toBe(false);

    const capped = collectOpenFileDiagnostics({
      platform: "linux",
      fdDir: fakeFdDir,
      maxPaths: 2,
    });
    expect(capped.osOpenFdCount).toBe(3);
    expect(capped.openPaths).toHaveLength(2);
    expect(capped.openPathsTruncated).toBe(true);
  });

  test("logs detailed paths locally on win32 and swallows logger errors", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const snapshot = logOpenFileDiagnostics("archiveBuild-test", {
      platform: "win32",
      level: "warn",
      logger,
    });
    expect(snapshot.osOpenFdCount).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("archiveBuild-test"),
      expect.objectContaining({
        osOpenFdCount: null,
        openPaths: snapshot.openPaths,
      }),
    );

    const brokenLogger = {
      info: () => {
        throw new Error("log disk full");
      },
      warn: vi.fn(),
    };
    expect(
      logOpenFileDiagnostics("broken-log", {
        platform: "win32",
        logger: brokenLogger,
      }).osOpenFdCount,
    ).toBeNull();
  });
});

describe("isEmfileError and retryOnEmfile", () => {
  test("recognizes EMFILE and ENFILE across raw errors, DiagnosticError, and cause chains", () => {
    const emfile = Object.assign(new Error("EMFILE"), { code: "EMFILE" });
    const enfile = Object.assign(new Error("ENFILE"), { code: "ENFILE" });
    const diag = new DiagnosticError("write failed", {
      stage: "write",
      code: "EMFILE",
    });
    const causeWrapped = new Error("outer", { cause: emfile });
    const ebadf = Object.assign(new Error("bad fd"), { code: "EBADF" });

    expect(isEmfileError(emfile)).toBe(true);
    expect(isEmfileError(enfile)).toBe(true);
    expect(isEmfileError(diag)).toBe(true);
    expect(isEmfileError(causeWrapped)).toBe(true);
    expect(isEmfileError(ebadf)).toBe(false);
    expect(isEmfileError(new Error("plain"))).toBe(false);
    expect(isEmfileError(null)).toBe(false);
  });

  test("retries transient EMFILE with capped exponential backoff and succeeds", async () => {
    const delays: number[] = [];
    let calls = 0;

    const result = await retryOnEmfile(
      async () => {
        calls += 1;
        if (calls <= 3) {
          throw Object.assign(new Error("EMFILE"), { code: "EMFILE" });
        }
        return "recovered";
      },
      {
        maxRetries: 4,
        baseDelayMs: 50,
        maxDelayMs: 150,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toBe("recovered");
    expect(calls).toBe(4);
    expect(delays).toEqual([50, 100, 150]);
  });

  test("stops immediately on non-EMFILE errors and rethrows EMFILE after maxRetries", async () => {
    let nonEmfileCalls = 0;
    const sleep = vi.fn(async () => {});
    await expect(
      retryOnEmfile(
        async () => {
          nonEmfileCalls += 1;
          throw Object.assign(new Error("no entry"), { code: "ENOENT" });
        },
        { maxRetries: 3, sleep },
      ),
    ).rejects.toThrow("no entry");
    expect(nonEmfileCalls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();

    let emfileCalls = 0;
    const retries: number[] = [];
    await expect(
      retryOnEmfile(
        async () => {
          emfileCalls += 1;
          throw Object.assign(new Error("still out of fds"), {
            code: "EMFILE",
          });
        },
        {
          maxRetries: 2,
          baseDelayMs: 10,
          sleep: async () => {},
          onRetry: (_err, attempt) => retries.push(attempt),
        },
      ),
    ).rejects.toThrow("still out of fds");
    expect(emfileCalls).toBe(3);
    expect(retries).toEqual([1, 2]);
  });
});

describe("targetFileSystem", () => {
  test("reports the device of an existing directory", () => {
    const result = targetFileSystem(os.tmpdir());
    expect(result).not.toBeNull();
    expect(typeof result?.dev).toBe("number");
  });

  test("does not throw on a nonexistent path", () => {
    const result = targetFileSystem(
      path.join(os.tmpdir(), "cyd-definitely-does-not-exist-xyz"),
    );
    // Falls back to the parent directory, which exists
    expect(result === null || typeof result === "object").toBe(true);
  });
});

describe("withArchiveDiagnostics", () => {
  test("attaches stage, code, and FD counts without leaking paths", () => {
    const error = Object.assign(
      new Error("EMFILE: too many open files, open 'archive.js'"),
      { code: "EMFILE", errno: -24, syscall: "open" },
    );

    const wrapped = withArchiveDiagnostics(
      error,
      "write",
      path.join(os.tmpdir(), "archive.js"),
    );

    expect(wrapped).toBeInstanceOf(DiagnosticError);
    expect(wrapped.diagnostics).toMatchObject({
      stage: "write",
      code: "EMFILE",
      errno: -24,
      syscall: "open",
      target: "archive.js",
    });
    expect(wrapped.diagnostics).toHaveProperty("activeResources");
    expect(wrapped.diagnostics).toHaveProperty("fileLikeResources");
    expect(wrapped.diagnostics).toHaveProperty("osOpenFdCount");
    expect(wrapped.diagnostics).toHaveProperty("resourceBreakdown");
    expect(wrapped.diagnostics).not.toHaveProperty("openPaths");
    expect(JSON.stringify(wrapped.diagnostics)).not.toContain(os.tmpdir());
  });
});

describe("saveArchive failure diagnostics", () => {
  let db: Database.Database;
  let tmpDir: string;

  beforeEach(() => {
    db = new Database(":memory:");
    runMigrations(db, migrations);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyd-archive-test-"));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("wraps database read failures with stage=select", async () => {
    db.close();

    const error = await saveArchive(
      db,
      "1.0.0",
      "tester",
      path.join(tmpDir, "archive.js"),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DiagnosticError);
    expect((error as DiagnosticError).diagnostics.stage).toBe("select");
  });

  const trackWriteStreams = () => {
    const streams: fs.WriteStream[] = [];
    const orig = fs.createWriteStream.bind(fs);
    const spy = vi.spyOn(fs, "createWriteStream").mockImplementation((...a) => {
      const stream = orig(...a);
      streams.push(stream);
      return stream;
    });
    return { streams, restore: () => spy.mockRestore() };
  };

  test("wraps stream failures with stage=write and closes the stream before rejecting", async () => {
    const target = path.join(tmpDir, "archive.js");
    fs.mkdirSync(target);
    const { streams, restore } = trackWriteStreams();

    try {
      const error = await saveArchive(db, "1.0.0", "tester", target).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(DiagnosticError);
      expect((error as DiagnosticError).diagnostics).toMatchObject({
        stage: "write",
        target: "archive.js",
      });
      expect(streams).toHaveLength(1);
      expect(streams[0].closed).toBe(true);
    } finally {
      restore();
    }
  });

  test("writes a valid archive and waits for the write stream to close before resolving", async () => {
    const target = path.join(tmpDir, "archive.js");
    const { streams, restore } = trackWriteStreams();

    try {
      await saveArchive(db, "1.0.0", "tester", target);
      expect(streams).toHaveLength(1);
      expect(streams[0].closed).toBe(true);
    } finally {
      restore();
    }

    expect(
      fs.readFileSync(target, "utf-8").startsWith("window.archiveData="),
    ).toBe(true);
  });
});
