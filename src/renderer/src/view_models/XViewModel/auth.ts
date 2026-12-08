import type { XViewModel } from "./view_model";
import { URLChangedError } from "../BaseViewModel";
import { AutomationErrorType } from "../../automation_errors";
import { formatError } from "../../util";
import type { XUserInfo } from "../../types_x";
import { withRedirectContext } from "./redirect_context";

export async function login(vm: XViewModel): Promise<void> {
  vm.showBrowser = true;

  // Reset login progress markers for this attempt; they are carried into any
  // redirectContext captured while logging in
  vm.loginCompleted = false;
  vm.viewerFetched = false;

  vm.log("login", "logging in");

  // Load the login page and wait for it to redirect to home
  await vm.loadURLWithRateLimit("https://x.com/login", [
    "https://x.com/home",
    "https://x.com/i/",
  ]);
  if (vm.cancelWaitForURL) {
    // If the user clicks archive only before the page is done loading, we cancel the login
    vm.log("login", "Login cancelled");
    return;
  }
  try {
    await vm.waitForURL("https://x.com/home");
    if (vm.cancelWaitForURL) {
      // If the user clicks archive only after the page is done loading, while we're waiting for the URL to change
      vm.log("login", "Login cancelled");
      return;
    }
  } catch (e) {
    if (e instanceof URLChangedError) {
      await vm.error(
        AutomationErrorType.X_login_URLChanged,
        withRedirectContext(
          {
            error: formatError(e as Error),
          },
          e,
        ),
        {
          currentURL: vm.webview?.getURL(),
        },
      );
    } else {
      await vm.error(
        AutomationErrorType.X_login_WaitingForURLFailed,
        withRedirectContext(
          {
            error: formatError(e as Error),
          },
          e,
        ),
        {
          currentURL: vm.webview?.getURL(),
        },
      );
    }
  }

  // We're logged in
  vm.log("login", "login succeeded");
  vm.loginCompleted = true;
  vm.showAutomationNotice = true;
  await vm.sleep(1000);

  await vm.waitForPause();

  // Load home
  vm.log("login", "getting username and userID and profile picture");
  vm.instructions = vm.t("viewModels.x.auth.discoveringProfile");

  if (vm.webview?.getURL() != "https://x.com/home") {
    await vm.loadURLWithRateLimit("https://x.com/home");
  }

  // See if cookie overlay is present, and if so click "Refuse non-essential cookies"
  if (await vm.doesSelectorExist('div[data-testid="BottomBar"]')) {
    await vm.scriptClickElementWithinElementLast(
      'div[data-testid="BottomBar"]',
      "button",
    );
    await vm.sleep(500);
    await vm.scriptClickElementWithinElementLast(
      'div[data-testid="BottomBar"]',
      "button",
    );
  }

  const userInfo: XUserInfo | null = await vm.graphqlGetViewerUser();
  if (userInfo !== null) {
    vm.viewerFetched = true;
  }
  if (userInfo === null) {
    await vm.error(AutomationErrorType.X_login_GetViewerUserFailed, {
      error: "userInfo is null",
    });
    return;
  }

  // Save the user information
  if (vm.account && vm.account.xAccount) {
    vm.account.xAccount.username = userInfo.username;
    vm.account.xAccount.userID = userInfo.userID;
    vm.account.xAccount.bio = userInfo.bio;
    vm.account.xAccount.profileImageDataURI = userInfo.profileImageDataURI;
    vm.account.xAccount.followersCount = userInfo.followersCount;
    vm.account.xAccount.followingCount = userInfo.followingCount;
    vm.account.xAccount.tweetsCount = userInfo.tweetsCount;
    vm.account.xAccount.likesCount = userInfo.likesCount;
  }
  await window.electron.database.saveAccount(JSON.stringify(vm.account));
  vm.log("login", ["saved user information", userInfo]);

  // Tell XView to reload mediaPath, now that we have a username
  vm.emitter?.emit(`x-reload-media-path-${vm.account.id}`);

  await vm.waitForPause();
}

export async function loadUserStats(vm: XViewModel): Promise<void> {
  vm.log("loadUserStats", "loading user stats");
  vm.showBrowser = true;
  vm.showAutomationNotice = true;

  vm.log("login", "getting user stats");
  vm.instructions = vm.t("viewModels.x.auth.loadingStats");

  await vm.login();
  await window.electron.X.setConfig(vm.account.id, "reloadUserStats", "false");

  await vm.waitForPause();
}
