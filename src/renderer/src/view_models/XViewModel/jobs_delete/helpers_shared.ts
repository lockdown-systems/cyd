import type { XViewModel } from "../view_model";
import { AutomationErrorType } from "../../../automation_errors";
import { formatError } from "../../../util";
import {
  normalizeDeleteMutationResult,
  type XDeleteMutationResult,
} from "../graphql";

// The Following button on a followed account. X names it
// data-testid="<userID>-unfollow", one per account on the following list, so
// Cyd no longer has to reach it as the button inside the button inside the
// cell. See docs/x-capture/findings-20260914.md, finding 6.
export const UNFOLLOW_BUTTON_SELECTOR = '[data-testid$="-unfollow"]';

/**
 * Get the ct0 cookie required for GraphQL mutations
 * @returns The ct0 cookie value, or null if not found
 */
export async function deleteContentGetCookie(
  vm: XViewModel,
  errorType: AutomationErrorType,
): Promise<string | null> {
  const ct0: string | null = await window.electron.X.getCookie(
    vm.account.id,
    "x.com",
    "ct0",
  );

  vm.log("deleteContentGetCookie", ["ct0", ct0]);

  if (!ct0) {
    await vm.error(errorType, {});
    return null;
  }

  return ct0;
}

export const MAX_DELETE_ATTEMPTS = 3;

// Diagnostics from the final delete attempt, attached to error reports.
// Contains structured failure metadata, keys, and codes only — never
// credentials or full GraphQL bodies.
export type DeleteFailureDiagnostics = Pick<
  XDeleteMutationResult,
  | "rateLimitRemaining"
  | "rateLimitReset"
  | "retryAfter"
  | "bodyKeys"
  | "errorCodes"
  | "networkError"
  | "deleteFailure"
> & {
  // HTTP status of the final attempt, or 0 if no response was received.
  statusCode: number;
  attempts: number;
};

// Definitive rejections that retrying cannot fix: GraphQL errors on 200,
// non-transient 4xx (excluding 408 timeout and 429 rate limit), or no webview.
export function isNonTransientDeleteFailure(
  result: XDeleteMutationResult,
): boolean {
  if (result.status === 200 && result.hasGraphqlErrors) {
    return true;
  }
  if (
    result.status >= 400 &&
    result.status < 500 &&
    result.status !== 408 &&
    result.status !== 429
  ) {
    return true;
  }
  return (
    result.status === 0 &&
    result.deleteFailure.exceptionName === "WebviewUnavailable"
  );
}

// Retries transient failures (timeouts, network errors, 408, 5xx) up to
// MAX_DELETE_ATTEMPTS, waits out 429 rate limits, and stops immediately on
// non-transient rejections.
export async function deleteContentRetryLoop(
  vm: XViewModel,
  deleteFunction: () => Promise<XDeleteMutationResult>,
): Promise<{
  success: boolean;
  statusCode: number;
  diagnostics: DeleteFailureDiagnostics;
}> {
  let success = false;
  let statusCode = 0;
  let attempts = 0;
  let lastResult: XDeleteMutationResult | null = null;

  for (let tries = 0; tries < MAX_DELETE_ATTEMPTS; tries++) {
    // Pause if the previous delete left little quota in the window
    vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
    if (vm.rateLimitInfo.isRateLimited) {
      await vm.waitForRateLimit();
    }

    const result = await deleteFunction();
    attempts += 1;
    lastResult = result;
    statusCode = result.status;

    if (statusCode === 200 && !result.hasGraphqlErrors) {
      success = true;
      break;
    } else if (statusCode === 429) {
      // Rate limited
      vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
      await vm.waitForRateLimit();
      tries = 0; // Reset tries after rate limit
    } else if (isNonTransientDeleteFailure(result)) {
      // Definitive rejection (4xx, GraphQL error, or missing webview): do not retry
      vm.log("deleteContentRetryLoop", [
        "non-transient delete failure",
        {
          statusCode,
          operation: result.deleteFailure.operation,
          exceptionName: result.deleteFailure.exceptionName,
          errorSummary: result.deleteFailure.errorSummary,
        },
      ]);
      break;
    } else {
      // Transient failure (network error, timeout, 408, 5xx): retry up to MAX_DELETE_ATTEMPTS
      vm.log("deleteContentRetryLoop", [
        "statusCode",
        statusCode,
        "failed to delete, try #",
        tries,
        {
          exceptionName: result.deleteFailure.exceptionName,
          timedOut: result.deleteFailure.timedOut,
          aborted: result.deleteFailure.aborted,
          errorSummary: result.deleteFailure.errorSummary,
        },
      ]);
      if (tries < MAX_DELETE_ATTEMPTS - 1) {
        await vm.sleep(1000);
      }
    }
  }

  return {
    success,
    statusCode,
    diagnostics: {
      statusCode,
      attempts,
      rateLimitRemaining: lastResult?.rateLimitRemaining ?? null,
      rateLimitReset: lastResult?.rateLimitReset ?? null,
      retryAfter: lastResult?.retryAfter ?? null,
      bodyKeys: lastResult?.bodyKeys ?? null,
      errorCodes: lastResult?.errorCodes ?? null,
      networkError: lastResult?.networkError ?? statusCode === 0,
      deleteFailure:
        lastResult?.deleteFailure ??
        normalizeDeleteMutationResult(statusCode).deleteFailure,
    },
  };
}

/**
 * Update database after successful deletion
 * @returns true if update succeeded, false if error occurred
 */
export async function deleteContentUpdateDatabase(
  vm: XViewModel,
  updateFunction: () => Promise<void>,
  errorType: AutomationErrorType,
  itemData: unknown,
  index: number,
): Promise<boolean> {
  try {
    await updateFunction();
    return true;
  } catch (e) {
    await vm.error(
      errorType,
      {
        error: formatError(e as Error),
      },
      {
        item: itemData,
        index: index,
      },
      true,
    );
    return false;
  }
}

/**
 * Handle failed deletion by logging error and updating error count
 */
export async function deleteContentHandleFailure(
  vm: XViewModel,
  errorType: AutomationErrorType,
  diagnostics: DeleteFailureDiagnostics,
  itemData: unknown,
  index: number,
): Promise<void> {
  await vm.error(
    errorType,
    { ...diagnostics },
    {
      item: itemData,
      index: index,
    },
    true,
  );

  vm.progress.errorsOccured += 1;
  await vm.syncProgress();
}
