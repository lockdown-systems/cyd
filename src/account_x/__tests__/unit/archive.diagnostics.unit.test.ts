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
  countOpenFileResources,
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
  test("returns counts or nulls, never throws", () => {
    const result = countOpenFileResources();
    if (result.activeResources === null) {
      expect(result.fileLikeResources).toBeNull();
    } else {
      expect(result.activeResources).toBeGreaterThanOrEqual(0);
      expect(result.fileLikeResources).toBeGreaterThanOrEqual(0);
      expect(result.fileLikeResources!).toBeLessThanOrEqual(
        result.activeResources,
      );
    }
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
  test("attaches stage, code and file-handle counts", () => {
    const error = new Error(
      "EMFILE: too many open files, open 'archive.js'",
    ) as NodeJS.ErrnoException;
    error.code = "EMFILE";
    error.errno = -24;
    error.syscall = "open";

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
    db.close(); // force selectTweets etc. to throw

    const error = await saveArchive(
      db,
      "1.0.0",
      "tester",
      path.join(tmpDir, "archive.js"),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DiagnosticError);
    expect((error as DiagnosticError).diagnostics.stage).toBe("select");
  });

  test("wraps stream failures with stage=write and does not leave a partial silently reported as success", async () => {
    // A directory at the target path makes createWriteStream fail asynchronously
    const target = path.join(tmpDir, "archive.js");
    fs.mkdirSync(target);

    const error = await saveArchive(db, "1.0.0", "tester", target).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(DiagnosticError);
    expect((error as DiagnosticError).diagnostics.stage).toBe("write");
    expect((error as DiagnosticError).diagnostics.target).toBe("archive.js");
  });

  test("writes a valid archive when the target is writable", async () => {
    const target = path.join(tmpDir, "archive.js");
    await saveArchive(db, "1.0.0", "tester", target);
    const contents = fs.readFileSync(target, "utf-8");
    expect(contents.startsWith("window.archiveData=")).toBe(true);
  });
});
