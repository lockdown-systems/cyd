import type { XViewModel } from "../view_model";
import { AutomationErrorType } from "../../../automation_errors";
import { formatError } from "../../../util";
import type { XDeleteMutationResult } from "../graphql";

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

/**
 * What the last delete attempt saw, attached to the failure report so a
 * 5xx report can distinguish "X is down" from "you are rate limited" from
 * "X rejected this specific tweet". Contains keys and codes only, never
 * response bodies or tokens.
 */
export interface DeleteFailureDiagnostics {
  statusCode: number;
  retryCount: number;
  rateLimitRemaining: number | null;
  rateLimitReset: number | null;
  retryAfter: number | null;
  bodyKeys: string[] | null;
  errorCodes: number[] | null;
  networkError: boolean;
}

/**
 * Execute a delete operation with retry logic and rate limit handling
 * @returns Object with success flag, final status code, and diagnostics from
 *   the final attempt
 */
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

  for (let tries = 0; tries < 3; tries++) {
    // Pause if the previous delete left little quota in the window
    vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
    if (vm.rateLimitInfo.isRateLimited) {
      await vm.waitForRateLimit();
    }

    const result = await deleteFunction();
    attempts += 1;
    lastResult = result;
    statusCode = result.status;

    if (statusCode === 200) {
      success = true;
      break;
    } else if (statusCode === 429) {
      // Rate limited
      vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
      await vm.waitForRateLimit();
      tries = 0; // Reset tries after rate limit
    } else {
      // Sleep 1 second and try again
      vm.log("deleteContentRetryLoop", [
        "statusCode",
        statusCode,
        "failed to delete, try #",
        tries,
      ]);
      await vm.sleep(1000);
    }
  }

  return {
    success,
    statusCode,
    diagnostics: {
      statusCode,
      retryCount: attempts,
      rateLimitRemaining: lastResult?.rateLimitRemaining ?? null,
      rateLimitReset: lastResult?.rateLimitReset ?? null,
      retryAfter: lastResult?.retryAfter ?? null,
      bodyKeys: lastResult?.bodyKeys ?? null,
      errorCodes: lastResult?.errorCodes ?? null,
      networkError: lastResult?.networkError ?? statusCode === 0,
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
    {
      statusCode: diagnostics.statusCode,
      retryCount: diagnostics.retryCount,
      rateLimitRemaining: diagnostics.rateLimitRemaining,
      rateLimitReset: diagnostics.rateLimitReset,
      retryAfter: diagnostics.retryAfter,
      bodyKeys: diagnostics.bodyKeys,
      errorCodes: diagnostics.errorCodes,
      networkError: diagnostics.networkError,
    },
    {
      item: itemData,
      index: index,
    },
    true,
  );

  vm.progress.errorsOccured += 1;
  await vm.syncProgress();
}
