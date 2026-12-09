import type { XViewModel } from "../view_model";
import { AutomationErrorType } from "../../../automation_errors";
import { UNFOLLOW_BUTTON_SELECTOR } from "./helpers_shared";
import {
  unfollowStepDiagnostics,
  type UnfollowStep,
  type UnfollowStepDiagnostics,
} from "./unfollow_diagnostics";

const CONFIRM_SELECTOR = 'button[data-testid="confirmationSheetConfirm"]';

/**
 * Check if there are any accounts left to unfollow
 * @returns true if finished (no more following)
 */
export async function unfollowEveryoneCheckIfFinished(
  vm: XViewModel,
): Promise<boolean> {
  if (vm.progress.isUnfollowEveryoneFinished) {
    vm.log("unfollowEveryoneCheckIfFinished", [
      "no more following users, ending job",
    ]);
    return true;
  }
  return false;
}

export type UnfollowRetry = {
  success: false;
  shouldRetry: true;
  shouldReload: boolean;
};

export type UnfollowFailure = {
  success: false;
  shouldRetry: false;
  shouldReload: boolean;
  diagnostics: UnfollowStepDiagnostics;
};

export type UnfollowAccountResult =
  | { success: true; shouldRetry: false; shouldReload: boolean }
  | UnfollowRetry
  | UnfollowFailure;

const failure = async (
  vm: XViewModel,
  step: UnfollowStep,
  selector: string,
): Promise<UnfollowFailure> => ({
  success: false,
  shouldRetry: false,
  shouldReload: true,
  diagnostics: await unfollowStepDiagnostics(vm, step, selector),
});

/**
 * The error type for a failed step. Each step maps to the error enum member
 * that names it, so reports say which step of the flow broke.
 */
export function unfollowErrorTypeForStep(
  step: UnfollowStep,
): AutomationErrorType {
  switch (step) {
    case "mouseover":
      return AutomationErrorType.x_runJob_unfollowEveryone_MouseoverFailed;
    case "click-unfollow":
      return AutomationErrorType.x_runJob_unfollowEveryone_ClickUnfollowFailed;
    case "wait-for-confirm":
      return AutomationErrorType.x_runJob_unfollowEveryone_WaitForConfirmButtonFailed;
    case "click-confirm":
      return AutomationErrorType.x_runJob_unfollowEveryone_ClickConfirmFailed;
    default:
      return AutomationErrorType.x_runJob_unfollowEveryone_OtherError;
  }
}

/**
 * Unfollow the first account in the following list
 *
 * Always the first one: once an account is unfollowed X swaps its button's
 * data-testid from "-unfollow" to "-follow", so the row stops matching
 * UNFOLLOW_BUTTON_SELECTOR and every account after it shifts up one position.
 *
 * @returns Object with success flag, whether the account was rate limited and should be retried
 *   and whether to reload the page, plus diagnostics when it failed
 */
export async function unfollowEveryoneUnfollowAccount(
  vm: XViewModel,
): Promise<UnfollowAccountResult> {
  // Mouseover the "Following" button on the next user
  if (!(await vm.scriptMouseoverElementFirst(UNFOLLOW_BUTTON_SELECTOR))) {
    return failure(vm, "mouseover", UNFOLLOW_BUTTON_SELECTOR);
  }

  // Click the unfollow button
  if (!(await vm.scriptClickElementFirst(UNFOLLOW_BUTTON_SELECTOR))) {
    return failure(vm, "click-unfollow", UNFOLLOW_BUTTON_SELECTOR);
  }

  // Wait for confirm button
  try {
    await vm.waitForSelector(CONFIRM_SELECTOR);
  } catch {
    vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
    if (vm.rateLimitInfo.isRateLimited) {
      await vm.waitForRateLimit();
      return { success: false, shouldRetry: true, shouldReload: true };
    }
    vm.log("unfollowEveryoneUnfollowAccount", [
      "wait for confirm button failed",
    ]);
    return failure(vm, "wait-for-confirm", CONFIRM_SELECTOR);
  }

  // Click the confirm button
  if (!(await vm.scriptClickElement(CONFIRM_SELECTOR))) {
    return failure(vm, "click-confirm", CONFIRM_SELECTOR);
  }

  // if we were rate limited the account wasn't actually unfollowed, so
  // wait it out and retry instead of moving on.
  await vm.sleep(500);
  vm.rateLimitInfo = await window.electron.X.isRateLimited(vm.account.id);
  if (vm.rateLimitInfo.isRateLimited) {
    await vm.waitForRateLimit();
    return { success: false, shouldRetry: true, shouldReload: true };
  }

  return { success: true, shouldRetry: false, shouldReload: false };
}

/**
 * Process a single unfollow iteration
 * @returns Object with success flag, error info, and reload flag
 */
export async function unfollowEveryoneProcessIteration(
  vm: XViewModel,
): Promise<{
  success: boolean;
  errorTriggered: boolean;
  errorType: AutomationErrorType | null;
  shouldReload: boolean;
  diagnostics?: UnfollowStepDiagnostics;
}> {
  // Check if finished
  if (await unfollowEveryoneCheckIfFinished(vm)) {
    return {
      success: true,
      errorTriggered: false,
      errorType: null,
      shouldReload: false,
    };
  }

  // Unfollow the account
  const result = await unfollowEveryoneUnfollowAccount(vm);
  if (!result.success) {
    // A rate limit isn't an error: we already waited it out, so just reload and retry
    // this same account instead of ending the job.
    if (result.shouldRetry) {
      return {
        success: false,
        errorTriggered: false,
        errorType: null,
        shouldReload: result.shouldReload,
      };
    }
    return {
      success: false,
      errorTriggered: true,
      errorType: unfollowErrorTypeForStep(result.diagnostics.step),
      shouldReload: result.shouldReload,
      diagnostics: result.diagnostics,
    };
  }

  // Update progress
  vm.progress.accountsUnfollowed += 1;
  await window.electron.X.setConfig(
    vm.account.id,
    "totalAccountsUnfollowed",
    `${vm.progress.accountsUnfollowed}`,
  );

  // Once the page has no accounts left to unfollow, reload it to get more
  const accountsLeft = await vm.countSelectorsFound(UNFOLLOW_BUTTON_SELECTOR);

  return {
    success: true,
    errorTriggered: false,
    errorType: null,
    shouldReload: accountsLeft === 0,
  };
}
