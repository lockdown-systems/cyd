import fs from "fs";
import path from "path";

import { DiagnosticError, normalizeError } from "./shared/diagnostics";

/**
 * Main-process diagnostics for filesystem-heavy failure reports (archive
 * builds). Everything here is best-effort: when in doubt, omit the field
 * rather than throw, because diagnostics must never break the flow they
 * observe. Diagnostics carry basenames and numbers only; the full path
 * rides the `sensitive` payload, which reaches a report's
 * sensitiveContextData and nothing else.
 */

export interface OpenFileStats {
  /** Total entries reported by process.getActiveResourcesInfo(), when available */
  activeResources: number | null;
  /** Entries that look like file streams/requests */
  fileLikeResources: number | null;
}

export function countOpenFileResources(): OpenFileStats {
  try {
    const info = (
      process as NodeJS.Process & {
        getActiveResourcesInfo?: () => string[];
      }
    ).getActiveResourcesInfo?.();
    if (!Array.isArray(info)) {
      return { activeResources: null, fileLikeResources: null };
    }
    const fileLike = info.filter((entry) =>
      /fs|file|stream/i.test(String(entry)),
    ).length;
    return { activeResources: info.length, fileLikeResources: fileLike };
  } catch {
    return { activeResources: null, fileLikeResources: null };
  }
}

export interface TargetFileSystem {
  /** Device ID of the filesystem holding the target */
  dev?: number;
  /** Filesystem type magic from statfs, when the platform exposes it */
  fsType?: number;
}

export function targetFileSystem(targetPath: string): TargetFileSystem | null {
  try {
    let targetIsDirectory = false;
    try {
      targetIsDirectory = fs.statSync(targetPath).isDirectory();
    } catch {
      targetIsDirectory = false;
    }
    const dir = targetIsDirectory ? targetPath : path.dirname(targetPath);
    const out: TargetFileSystem = {};
    try {
      out.dev = fs.statSync(dir).dev;
    } catch {
      // ignore
    }
    // fs.statfs is available on Linux and macOS (Node >= 18.15)
    const statfs = (
      fs as typeof fs & {
        statfsSync?: (p: string) => { type: number | bigint };
      }
    ).statfsSync;
    if (statfs) {
      try {
        out.fsType = Number(statfs(dir).type);
      } catch {
        // ignore
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Stages an archive build can fail at, from preparation through extraction.
 * Kept as a union so a typo in a stage name is a type error, not a silent
 * gap in the reports.
 */
export type ArchiveDiagnosticsStage =
  "prepare" | "build" | "extract" | "select" | "write";

/**
 * Wrap an error in a DiagnosticError carrying filesystem diagnostics, so the
 * failure report can say how many handles the process held and where the
 * bytes were headed. The shareable diagnostics name the target by basename;
 * the full path goes to the `sensitive` payload so it can reach the report's
 * sensitiveContextData.
 */
export function withArchiveDiagnostics(
  error: unknown,
  stage: ArchiveDiagnosticsStage,
  targetPath: string,
  extra?: Record<string, unknown>,
  sensitive?: Record<string, unknown>,
): DiagnosticError {
  const err = normalizeError(error);
  const errnoError = err as NodeJS.ErrnoException;
  const openFiles = countOpenFileResources();
  const diagnostics: Record<string, unknown> = {
    stage,
    errorName: err.name,
    code: errnoError.code ?? null,
    errno: typeof errnoError.errno === "number" ? errnoError.errno : null,
    syscall: typeof errnoError.syscall === "string" ? errnoError.syscall : null,
    target: path.basename(targetPath),
    ...openFiles,
    ...(targetFileSystem(targetPath) ?? {}),
    ...(extra ?? {}),
  };
  return new DiagnosticError(
    err.message,
    diagnostics,
    sensitive === undefined ? { targetPath } : { targetPath, ...sensitive },
  );
}
