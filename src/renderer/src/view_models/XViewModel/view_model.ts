import { WebviewTag } from "electron";
import { BrowserViewModel } from "../BrowserViewModel";
import { URLChangedError } from "../BaseViewModel";
import {
  ArchiveInfo,
  emptyArchiveInfo,
  XJob,
  XProgress,
  emptyXProgress,
  XTweetItem,
  XTweetItemArchive,
  XRateLimitInfo,
  emptyXRateLimitInfo,
  XProgressInfo,
  emptyXProgressInfo,
  XDatabaseStats,
  emptyXDatabaseStats,
  Account,
} from "../../../../shared_types";
import { XUserInfo } from "../../types_x";
import { AutomationErrorType } from "../../automation_errors";
import { getJobsType, formatError } from "../../util";
import { xHasSomeData } from "../../util_x";
import { State, RunJobsState, XViewModelState } from "./types";
import {
  buildRedirectContext,
  detectVisibleSecurityPrompt,
  withRedirectContext,
} from "./redirect_context";
import * as AuthOps from "./auth";
import * as GraphQLOps from "./graphql";
import type { XDeleteMutationResult } from "./graphql";
import * as RateLimitOps from "./rate_limit";
import * as Helpers from "./helpers";
import * as IndexJobs from "./jobs_index/index";
import * as DeleteJobs from "./jobs_delete/index";
import * as MigrateJobs from "./jobs_migrate_to_bluesky";
import * as TombstoneJobs from "./jobs_tombstone";

export class XViewModel extends BrowserViewModel {
  public progress: XProgress = emptyXProgress();
  public rateLimitInfo: XRateLimitInfo = emptyXRateLimitInfo();
  public progressInfo: XProgressInfo = emptyXProgressInfo();
  public databaseStats: XDatabaseStats = emptyXDatabaseStats();
  public archiveInfo: ArchiveInfo = emptyArchiveInfo();
  public jobs: XJob[] = [];
  public currentJobIndex: number = 0;
  public currentTweetItem: XTweetItem | null = null;

  // This is used to track the user's progress through the wizard. If they want to review before
  // they delete, this lets them go back and change settings without starting over
  public isDeleteReviewActive: boolean = false;

  // Variables related to debugging
  public debugAutopauseEndOfStep: boolean = false;

  // Set by the login flow; carried into the redirectContext of any
  // URLChangedError thrown afterwards so reports can tell how far login got.
  public loginCompleted: boolean = false;
  public viewerFetched: boolean = false;

  /** X error reports are about an X account, which a username names. */
  protected get errorReportAccountLabel(): string {
    return this.account?.xAccount?.username ?? "";
  }

  /**
   * Build a URLChangedError carrying the redirectContext for this run: where
   * Cyd wanted to go, a coarse redacted classification of where X actually
   * took the browser, whether a security prompt is visible, and how far the
   * login flow had gotten.
   */
  async buildURLChangedError(
    expectedURL: string,
    actualURL: string,
  ): Promise<URLChangedError> {
    const webview = this.webview;
    const hasVisibleSecurityPrompt = webview
      ? await detectVisibleSecurityPrompt((code) =>
          webview.executeJavaScript(code),
        )
      : false;
    const redirectContext = buildRedirectContext({
      state: this.state,
      expectedURL,
      actualURL,
      hasVisibleSecurityPrompt,
      loginCompleted: this.loginCompleted,
      viewerFetched: this.viewerFetched,
    });
    this.log("buildURLChangedError", redirectContext);
    return new URLChangedError(expectedURL, actualURL, [], redirectContext);
  }

  async init(webview: WebviewTag) {
    if (
      this.account &&
      this.account.xAccount &&
      this.account.xAccount.username
    ) {
      this.state = State.WizardPrestart;
    } else {
      this.state = State.Login;
    }

    this.currentJobIndex = 0;

    await this.refreshDatabaseStats();

    super.init(webview);
  }

  async refreshDatabaseStats() {
    this.databaseStats = await window.electron.X.getDatabaseStats(
      this.account.id,
    );
    this.archiveInfo = await window.electron.archive.getInfo(this.account.id);
    this.emitter?.emit(`x-update-database-stats-${this.account.id}`);
    this.emitter?.emit(`x-update-archive-info-${this.account.id}`);
  }

  async defineJobs() {
    let shouldBuildArchive = false;
    const hasSomeData = await xHasSomeData(this.account.id);

    const jobTypes = [];

    const jobsType = getJobsType(this.account.id);

    // Migrate to Bluesky
    if (jobsType == "migrateBluesky") {
      jobTypes.push("migrateBluesky");
      shouldBuildArchive = true;
    } else if (jobsType == "migrateBlueskyDelete") {
      jobTypes.push("migrateBlueskyDelete");
      shouldBuildArchive = true;
    }
    // Tombstone
    else if (jobsType == "tombstone") {
      jobTypes.push("login");

      if (this.account.xAccount?.tombstoneUpdateBanner) {
        jobTypes.push("tombstoneUpdateBanner");
      }
      if (this.account.xAccount?.tombstoneUpdateBio) {
        jobTypes.push("tombstoneUpdateBio");
      }
      if (this.account.xAccount?.tombstoneLockAccount) {
        jobTypes.push("tombstoneLockAccount");
      }
    }
    // Save, archive, or delete
    else {
      jobTypes.push("login");

      if (this.account.xAccount?.saveMyData) {
        shouldBuildArchive = true;
        if (this.account.xAccount?.archiveTweets) {
          jobTypes.push("indexTweets");
          if (this.account.xAccount?.archiveTweetsHTML) {
            jobTypes.push("archiveTweets");
          }
        }
        if (this.account.xAccount?.archiveLikes) {
          jobTypes.push("indexLikes");
        }
        if (this.account.xAccount?.archiveBookmarks) {
          jobTypes.push("indexBookmarks");
        }
      }

      if (this.account.xAccount?.archiveMyData) {
        shouldBuildArchive = true;
        if (this.account.xAccount?.archiveTweetsHTML) {
          jobTypes.push("archiveTweets");
        }
        if (this.account.xAccount?.archiveBookmarks) {
          jobTypes.push("indexBookmarks");
        }
      }

      if (this.account.xAccount?.deleteMyData) {
        if (hasSomeData && this.account.xAccount?.deleteTweets) {
          jobTypes.push("deleteTweets");
          shouldBuildArchive = true;
        }
        if (hasSomeData && this.account.xAccount?.deleteRetweets) {
          jobTypes.push("deleteRetweets");
          shouldBuildArchive = true;
        }
        if (hasSomeData && this.account.xAccount?.deleteLikes) {
          jobTypes.push("deleteLikes");
          shouldBuildArchive = true;
        }
        if (hasSomeData && this.account.xAccount?.deleteBookmarks) {
          jobTypes.push("deleteBookmarks");
          shouldBuildArchive = true;
        }
        if (this.account.xAccount?.unfollowEveryone) {
          jobTypes.push("unfollowEveryone");
        }
      }
    }

    if (shouldBuildArchive) {
      jobTypes.push("archiveBuild");
    }

    try {
      this.jobs = await window.electron.X.createJobs(this.account.id, jobTypes);
      this.log("defineJobs", JSON.parse(JSON.stringify(this.jobs)));
    } catch (e) {
      await this.error(
        AutomationErrorType.x_unknownError,
        {
          error: formatError(e as Error),
        },
        {
          currentURL: this.webview?.getURL(),
        },
      );
      return;
    }
  }

  async reset() {
    this.progress = emptyXProgress();
    this.rateLimitInfo = emptyXRateLimitInfo();
    this.jobs = [];
    this.state = State.WizardPrestart;
  }

  // Returns what the page saw: status, rate-limit headers, and the shape of
  // the response body. See XDeleteMutationResult.
  async graphqlDelete(
    ct0: string,
    url: string,
    referrer: string,
    body: string,
  ): Promise<XDeleteMutationResult> {
    return GraphQLOps.graphqlDelete(this, ct0, url, referrer, body);
  }

  // Returns an XUserInfo object, or null on error
  async graphqlGetViewerUser(): Promise<XUserInfo | null> {
    return GraphQLOps.graphqlGetViewerUser(this);
  }

  async waitForRateLimit(): Promise<void> {
    return RateLimitOps.waitForRateLimit(this);
  }

  async loadURLWithRateLimit(
    url: string,
    expectedURLs: (string | RegExp)[] = [],
    redirectOk: boolean = false,
  ): Promise<boolean> {
    return RateLimitOps.loadURLWithRateLimit(
      this,
      url,
      expectedURLs,
      redirectOk,
    );
  }

  async syncProgress(): Promise<void> {
    return Helpers.syncProgress(this);
  }

  async indexTweetsHandleRateLimit(): Promise<boolean> {
    return IndexJobs.indexTweetsHandleRateLimit(this);
  }

  // Check if there is a "Something went wrong" message, and click retry if there is
  async indexTweetsCheckForSomethingWrong(): Promise<void> {
    return IndexJobs.indexTweetsCheckForSomethingWrong(this);
  }

  // When we get to the bottom of a tweets or likes feed, verify that we're actually
  // at the bottom. Do this by scrolling up, then down again, and making sure we still got the
  // final API response.
  // Returns true if we're actually at the bottom, false if we're not.
  async indexTweetsVerifyThereIsNoMore(): Promise<boolean> {
    return IndexJobs.indexTweetsVerifyThereIsNoMore(this);
  }

  async login(): Promise<void> {
    return AuthOps.login(this);
  }

  async loadUserStats(): Promise<void> {
    return AuthOps.loadUserStats(this);
  }

  async finishJob(jobIndex: number): Promise<void> {
    return Helpers.finishJob(this, jobIndex);
  }

  async errorJob(jobIndex: number): Promise<void> {
    return Helpers.errorJob(this, jobIndex);
  }

  // Load the following page, and return true if an error was triggered
  async unfollowEveryoneLoadPage(): Promise<boolean> {
    return DeleteJobs.unfollowEveryoneLoadPage(this);
  }

  async archiveSaveTweet(
    outputPath: string,
    tweetItem: XTweetItemArchive,
  ): Promise<boolean> {
    return IndexJobs.archiveSaveTweet(this, outputPath, tweetItem);
  }

  async getDatabaseStatsString(): Promise<string> {
    return Helpers.getDatabaseStatsString(this);
  }

  async runJob(jobIndex: number) {
    this.runJobsState = RunJobsState.Default;

    // Reset logs before each job, so the sensitive context data in error reports will only includes
    // logs from the current job
    this.resetLogs();

    await this.waitForPause();

    // Start the job
    this.jobs[jobIndex].startedAt = new Date();
    this.jobs[jobIndex].status = "running";
    await window.electron.X.updateJob(
      this.account.id,
      JSON.stringify(this.jobs[jobIndex]),
    );

    // Set the current job immediately
    this.progress.currentJob = this.jobs[jobIndex].jobType;
    await this.syncProgress();

    this.log("runJob", `running job ${this.jobs[jobIndex].jobType}`);
    switch (this.jobs[jobIndex].jobType) {
      case "login":
        await Helpers.runJobLogin(this, jobIndex);
        break;

      case "indexTweets":
        await IndexJobs.runJobIndexTweets(this, jobIndex);
        break;

      case "archiveTweets":
        await IndexJobs.runJobArchiveTweets(this, jobIndex);
        break;

      case "archiveBuild":
        await Helpers.runJobArchiveBuild(this, jobIndex);
        break;

      case "indexLikes":
        await IndexJobs.runJobIndexLikes(this, jobIndex);
        break;

      case "indexBookmarks":
        await IndexJobs.runJobIndexBookmarks(this, jobIndex);
        break;

      case "deleteTweets":
        await DeleteJobs.runJobDeleteTweets(this, jobIndex);
        break;

      case "deleteRetweets":
        await DeleteJobs.runJobDeleteRetweets(this, jobIndex);
        break;

      case "deleteLikes":
        await DeleteJobs.runJobDeleteLikes(this, jobIndex);
        break;

      case "deleteBookmarks":
        await DeleteJobs.runJobDeleteBookmarks(this, jobIndex);
        break;

      case "unfollowEveryone":
        await DeleteJobs.runJobUnfollowEveryone(this, jobIndex);
        break;

      case "migrateBluesky":
        await MigrateJobs.runJobMigrateBluesky(this, jobIndex);
        break;

      case "migrateBlueskyDelete":
        await MigrateJobs.runJobMigrateBlueskyDelete(this, jobIndex);
        break;

      case "tombstoneUpdateBanner":
        await TombstoneJobs.runJobTombstoneUpdateBanner(this, jobIndex);
        break;

      case "tombstoneUpdateBio":
        await TombstoneJobs.runJobTombstoneUpdateBio(this, jobIndex);
        break;

      case "tombstoneLockAccount":
        await TombstoneJobs.runJobTombstoneLockAccount(this, jobIndex);
        break;
    }
  }

  async run() {
    // Reset logs before running any state
    this.resetLogs();

    // Temp variables
    let databaseStatsString: string = "";
    let updatedAccount: Account | null = null;

    this.log("run", `running state: ${this.state}`);
    try {
      switch (this.state) {
        case State.Login:
          this.actionString = this.t("viewModels.x.wizard.login.action");
          this.instructions = this.t("viewModels.x.wizard.login.instructions", {
            action: this.actionString,
          });
          this.showBrowser = true;
          this.showAutomationNotice = false;
          await this.login();
          this.state = State.WizardPrestart;
          break;

        case State.WizardPrestart:
          // Only load user stats if we don't know them yet, or if there's a config telling us to,
          // and be sure to skip loading user stats if we're in archive-only mode
          if (
            (this.account.xAccount?.tweetsCount === -1 ||
              this.account.xAccount?.likesCount === -1 ||
              (await window.electron.X.getConfig(
                this.account.id,
                "reloadUserStats",
              )) == "true") &&
            !this.account.xAccount?.archiveOnly
          ) {
            await this.loadUserStats();
          }
          this.showBrowser = false;
          this.state = State.WizardStart;
          break;

        case State.WizardStart:
          this.showBrowser = false;
          await this.loadBlank();
          this.state = State.WizardDashboard;
          break;

        case State.WizardDashboard:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.dashboard");
          this.state = State.WizardDashboardDisplay;
          await this.loadBlank();
          break;

        case State.WizardDatabase:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.database");
          this.state = State.WizardDatabaseDisplay;
          await this.loadBlank();
          break;

        case State.WizardImportStart:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.importStart");
          await this.loadBlank();
          this.state = State.WizardImportStartDisplay;
          break;

        case State.WizardImporting:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.importing");
          await this.loadBlank();
          this.state = State.WizardImportingDisplay;
          break;

        case State.WizardBuildOptions:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.buildOptions");
          await this.loadBlank();
          this.state = State.WizardBuildOptionsDisplay;
          break;

        case State.WizardArchiveOptions:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.archiveOptions");
          await this.loadBlank();
          this.state = State.WizardArchiveOptionsDisplay;
          break;

        case State.WizardDeleteOptions:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.deleteOptions");
          await this.loadBlank();
          this.state = State.WizardDeleteOptionsDisplay;
          break;

        case State.WizardReview:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.review");
          await this.loadBlank();
          this.state = State.WizardReviewDisplay;
          break;

        case State.WizardDeleteReview:
          this.showBrowser = false;
          databaseStatsString = await this.getDatabaseStatsString();
          this.instructions =
            databaseStatsString !== ""
              ? this.t("viewModels.x.wizard.deleteReview.withStats", {
                  stats: databaseStatsString,
                })
              : this.t("viewModels.x.wizard.deleteReview.base");
          await this.loadBlank();
          this.state = State.WizardDeleteReviewDisplay;
          break;

        case State.WizardMigrateToBluesky:
          this.showBrowser = false;
          await this.loadBlank();
          this.instructions = this.t("viewModels.x.wizard.migrateToBluesky");
          this.state = State.WizardMigrateToBlueskyDisplay;
          break;

        case State.WizardTombstone:
          this.showBrowser = false;
          await this.loadURL("about:blank");
          this.instructions = this.t("viewModels.x.wizard.tombstone");
          this.state = State.WizardTombstoneDisplay;
          break;

        case State.WizardArchiveOnly:
          // Set the account to archive-only mode
          await window.electron.X.initArchiveOnlyMode(this.account.id);
          updatedAccount = await window.electron.database.getAccount(
            this.account.id,
          );
          if (updatedAccount !== null) {
            this.account = updatedAccount;
          }

          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.archiveOnly");
          await this.loadBlank();
          this.state = State.WizardArchiveOnlyDisplay;
          break;

        case State.FinishedRunningJobs:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.finishedJobs");
          await this.loadBlank();
          this.state = State.FinishedRunningJobsDisplay;
          break;

        case State.WizardCheckPremium:
          this.showBrowser = false;
          this.instructions = this.t("viewModels.x.wizard.checkPremium");
          await this.loadBlank();
          this.state = State.WizardCheckPremiumDisplay;
          break;

        case State.RunJobs:
          this.progress = await window.electron.X.resetProgress(
            this.account.id,
          );

          // Dismiss old error reports
          await window.electron.database.dismissNewErrorReports(
            this.account.id,
          );

          // i is starting at currentJobIndex instead of 0, in case we restored state
          for (let i = this.currentJobIndex; i < this.jobs.length; i++) {
            this.currentJobIndex = i;
            try {
              await this.runJob(i);
              if (this.debugAutopauseEndOfStep) {
                this.pause();
                await this.waitForPause();
              }
            } catch (e) {
              // The base error() path attaches the webview's diagnostics,
              // webContentsId and load phase to this report via
              // errorReportPageContext().
              await this.error(
                AutomationErrorType.x_runJob_UnknownError,
                withRedirectContext(
                  {
                    error: formatError(e as Error),
                  },
                  e,
                ),
              );
              break;
            }
          }
          this.currentJobIndex = 0;

          await this.refreshDatabaseStats();

          // Determine the next state
          this.state = State.FinishedRunningJobs;

          this.showBrowser = false;
          await this.loadBlank();
          break;

        case State.Debug:
          // Stay in this state until the user cancels it
          this.showBrowser = false;
          await this.loadBlank();
          this.instructions = this.t("viewModels.x.wizard.debug");
          while (this.state === State.Debug) {
            await this.sleep(1000);
          }
          break;
      }
    } catch (e) {
      await this.error(
        AutomationErrorType.x_runError,
        withRedirectContext(
          {
            error: formatError(e as Error),
            state: this.state,
            jobs: this.jobs,
            currentJobIndex: this.currentJobIndex,
          },
          e,
        ),
      );
    }
  }

  saveState(): XViewModelState {
    return {
      state: this.state as State,
      action: this.action,
      actionString: this.actionString,
      progress: this.progress,
      jobs: this.jobs,
      currentJobIndex: this.currentJobIndex,
    };
  }

  restoreState(state: XViewModelState) {
    this.state = state.state;
    this.action = state.action;
    this.actionString = state.actionString;
    this.progress = state.progress;
    this.jobs = state.jobs;
    this.currentJobIndex = state.currentJobIndex;
  }
}
