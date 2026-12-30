import fs from "fs";
import path from "path";
import log from "electron-log/main";

import { DiagnosticError, normalizeError } from "./shared/diagnostics";

/**
 * Main-process diagnostics for filesystem-heavy failure reports (archive
 * builds). Everything here is best-effort: when in doubt, omit the field
 * rather than throw, because diagnostics must never break the flow they
 * observe. Diagnostics carry basenames, resource type names, and numbers
 * only; full paths never enter shareable diagnostics (the target path rides
 * the `sensitive` payload, and detailed open-FD paths stay in local
 * electron-log output only).
 */

export interface OpenFileStats {
  activeResources: number | null;
  fileLikeResources: number | null;
  osOpenFdCount: number | null;
  resourceBreakdown: Record<string, number> | null;
}

export interface OpenFileProbeOptions {
  platform?: NodeJS.Platform;
  fdDir?: string;
  maxPaths?: number;
}

export interface OpenFileDiagnosticsSnapshot extends OpenFileStats {
  // Local electron-log only; never attach to shareable error-report diagnostics.
  openPaths: string[];
  openPathsTruncated: boolean;
}

export interface LogOpenFileDiagnosticsOptions extends OpenFileProbeOptions {
  level?: "info" | "warn";
  logger?: Pick<typeof log, "info" | "warn">;
}

const DEFAULT_MAX_OPEN_PATHS = 100;

function readFdEntries(
  platform: NodeJS.Platform,
  fdDir?: string,
): { dir: string; entries: string[] } | null {
  const dir =
    fdDir ??
    (platform === "linux"
      ? "/proc/self/fd"
      : platform === "darwin"
        ? "/dev/fd"
        : null);
  if (!dir) return null;
  try {
    return { dir, entries: fs.readdirSync(dir) };
  } catch {
    return null;
  }
}

function collectActiveResourceStats(): Pick<
  OpenFileStats,
  "activeResources" | "fileLikeResources" | "resourceBreakdown"
> {
  const empty = {
    activeResources: null,
    fileLikeResources: null,
    resourceBreakdown: null,
  };
  try {
    const info = (
      process as NodeJS.Process & {
        getActiveResourcesInfo?: () => string[];
      }
    ).getActiveResourcesInfo?.();
    if (!Array.isArray(info)) return empty;
    const resourceBreakdown: Record<string, number> = {};
    let fileLikeResources = 0;
    for (const raw of info) {
      const name = String(raw);
      resourceBreakdown[name] = (resourceBreakdown[name] ?? 0) + 1;
      if (/fs|file|stream/i.test(name)) fileLikeResources += 1;
    }
    return {
      activeResources: info.length,
      fileLikeResources,
      resourceBreakdown,
    };
  } catch {
    return empty;
  }
}

export function countOpenFileResources(
  options?: Pick<OpenFileProbeOptions, "platform" | "fdDir">,
): OpenFileStats {
  const fd = readFdEntries(
    options?.platform ?? process.platform,
    options?.fdDir,
  );
  return {
    ...collectActiveResourceStats(),
    osOpenFdCount: fd ? fd.entries.length : null,
  };
}

function collectActiveHandlePaths(): string[] {
  const paths: string[] = [];
  try {
    const proc = process as NodeJS.Process & {
      _getActiveHandles?: () => unknown[];
      _getActiveRequests?: () => unknown[];
    };
    for (const items of [
      proc._getActiveHandles?.(),
      proc._getActiveRequests?.(),
    ]) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const rec = item as { path?: unknown; context?: { path?: unknown } };
        const raw = rec.path ?? rec.context?.path;
        if (typeof raw === "string" && raw) paths.push(raw);
        else if (Buffer.isBuffer(raw) && raw.length) {
          paths.push(raw.toString("utf8"));
        }
      }
    }
  } catch {
    // Private Node APIs are best-effort only.
  }
  return paths;
}

export function collectOpenFileDiagnostics(
  options?: OpenFileProbeOptions,
): OpenFileDiagnosticsSnapshot {
  const platform = options?.platform ?? process.platform;
  const maxPaths = options?.maxPaths ?? DEFAULT_MAX_OPEN_PATHS;
  const fd = readFdEntries(platform, options?.fdDir);
  const openPaths: string[] = [];
  const seen = new Set<string>();
  let openPathsTruncated = false;

  const addPath = (candidate: string): boolean => {
    if (!candidate || seen.has(candidate)) return true;
    if (openPaths.length >= maxPaths) {
      openPathsTruncated = true;
      return false;
    }
    seen.add(candidate);
    openPaths.push(candidate);
    return true;
  };

  // Only Linux /proc/self/fd entries are symlinks; macOS /dev/fd entries are char devices.
  if (fd && (platform === "linux" || options?.fdDir !== undefined)) {
    for (const entry of fd.entries) {
      try {
        if (!addPath(fs.readlinkSync(path.join(fd.dir, entry)))) break;
      } catch {
        // FD closed between readdir and readlink, or entry is not a symlink.
      }
    }
  }

  if (!openPathsTruncated) {
    for (const handlePath of collectActiveHandlePaths()) {
      if (!addPath(handlePath)) break;
    }
  }

  return {
    ...collectActiveResourceStats(),
    osOpenFdCount: fd ? fd.entries.length : null,
    openPaths,
    openPathsTruncated,
  };
}

export function logOpenFileDiagnostics(
  context: string,
  options?: LogOpenFileDiagnosticsOptions,
): OpenFileDiagnosticsSnapshot {
  const snapshot = collectOpenFileDiagnostics(options);
  const logger = options?.logger ?? log;
  try {
    logger[options?.level ?? "info"](`${context}: open file diagnostics`, {
      ...snapshot,
      openPathCount: snapshot.openPaths.length,
    });
  } catch {
    // Best-effort diagnostics must never break the caller.
  }
  return snapshot;
}

const EMFILE_CODES = new Set(["EMFILE", "ENFILE"]);

export function isEmfileError(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth++) {
    const code =
      (cur instanceof DiagnosticError ? cur.diagnostics.code : undefined) ??
      (cur as NodeJS.ErrnoException).code;
    if (typeof code === "string" && EMFILE_CODES.has(code)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

export interface RetryOnEmfileOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function retryOnEmfile<T>(
  operation: () => Promise<T>,
  options?: RetryOnEmfileOptions,
): Promise<T> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 4);
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 100);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 2000);
  const sleep = options?.sleep ?? defaultSleep;

  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isEmfileError(error) || attempt >= maxRetries) throw error;
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      options?.onRetry?.(error, attempt + 1, delayMs);
      await sleep(delayMs);
    }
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
