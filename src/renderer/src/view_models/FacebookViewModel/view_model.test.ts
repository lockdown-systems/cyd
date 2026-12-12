import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FacebookViewModel } from "./view_model";
import * as AuthOps from "./auth";
import * as LangJobs from "./jobs_lang";
import {
  State,
  RunJobsState,
  FacebookJob,
  emptyFacebookProgress,
} from "./types";
import { PlatformStates } from "../../types/PlatformStates";
import { AutomationErrorType } from "../../automation_errors";
import type { FacebookAccount } from "../../../../shared_types";
import {
  createMockAccount,
  createMockWebview,
  createMockEmitter,
  createMockFacebookAccount,
  mockElectronAPI,
} from "../../test_util";

/**
 * Creates a mock FacebookJob for testing
 */
function createMockJob(
  jobType: string,
  overrides?: Partial<FacebookJob>,
): FacebookJob {
  return {
    id: 1,
    jobType: jobType as FacebookJob["jobType"],
    status: "pending",
    startedAt: null,
    finishedAt: null,
    progressJSON: JSON.stringify(emptyFacebookProgress()),
    error: null,
    ...overrides,
  };
}

/**
 * Overrides for creating mock Facebook ViewModels
 * Allows partial facebookAccount for convenience
 */
interface MockFacebookViewModelOverrides {
  facebookAccount?: Partial<FacebookAccount>;
}

/**
 * Creates a mock FacebookViewModel with mocked dependencies for testing
 */
function createMockFacebookViewModel(
  overrides?: MockFacebookViewModelOverrides,
): FacebookViewModel {
  const mockFacebookAccount = createMockFacebookAccount(
    overrides?.facebookAccount || {},
  );
  const mockAccount = createMockAccount({
    type: "Facebook",
    xAccount: null,
    facebookAccount: mockFacebookAccount,
  });
  const mockEmitter = createMockEmitter();
  const mockWebview = createMockWebview();

  const vm = new FacebookViewModel(mockAccount, mockEmitter);

  vm.webview = mockWebview;
  vm.webContentsID = 1;
  vm.isWebviewDestroyed = false;
  vm.runJobsState = RunJobsState.Default;
  vm.isPaused = false;
  vm.showBrowser = false;
  vm.showAutomationNotice = false;
  vm.domReady = true;

  vi.spyOn(vm, "log").mockImplementation(() => {});
  vi.spyOn(vm, "sleep").mockResolvedValue(undefined);
  vi.spyOn(vm, "waitForPause").mockResolvedValue(undefined);
  vi.spyOn(vm, "waitForLoadingToFinish").mockResolvedValue(undefined);
  vi.spyOn(vm, "loadURL").mockResolvedValue(undefined);
  vi.spyOn(vm, "loadBlank").mockResolvedValue(undefined);
  vi.spyOn(vm, "resetLogs").mockImplementation(() => {});

  return vm;
}

describe("FacebookViewModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockElectronAPI();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("constructor", () => {
    it("initializes to Login state when no stored identity", () => {
      const mockAccount = createMockAccount({
        type: "Facebook",
        xAccount: null,
        facebookAccount: createMockFacebookAccount({ accountID: null }),
      });
      const mockEmitter = createMockEmitter();

      const vm = new FacebookViewModel(mockAccount, mockEmitter);

      expect(vm.state).toBe(State.Login);
    });

    it("initializes to Dashboard state when identity is stored", () => {
      const mockAccount = createMockAccount({
        type: "Facebook",
        xAccount: null,
        facebookAccount: createMockFacebookAccount({ accountID: "123456789" }),
      });
      const mockEmitter = createMockEmitter();

      const vm = new FacebookViewModel(mockAccount, mockEmitter);

      expect(vm.state).toBe(State.FacebookWizardDashboard);
    });

    it("initializes with empty progress", () => {
      const vm = createMockFacebookViewModel();

      expect(vm.progress.wallPostsDeleted).toBe(0);
      expect(vm.progress.isDeleteActivityFinished).toBe(false);
      expect(vm.progress.currentJob).toBe("");
    });

    it("initializes with empty jobs array", () => {
      const vm = createMockFacebookViewModel();

      expect(vm.jobs).toEqual([]);
    });
  });

  describe("init", () => {
    it("sets state to Dashboard when account has stored accountID", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      const mockWebview = createMockWebview();

      await vm.init(mockWebview);

      expect(vm.state).toBe(State.FacebookWizardDashboard);
    });

    it("sets state to Login when account has no stored accountID", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: null },
      });
      const mockWebview = createMockWebview();

      await vm.init(mockWebview);

      expect(vm.state).toBe(State.Login);
    });

    it("resets currentJobIndex to 0", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.currentJobIndex = 5;
      const mockWebview = createMockWebview();

      await vm.init(mockWebview);

      expect(vm.currentJobIndex).toBe(0);
    });
  });

  describe("defineJobs", () => {
    it("always includes login job first", async () => {
      const vm = createMockFacebookViewModel();

      await vm.defineJobs();

      expect(vm.jobs[0].jobType).toBe("login");
    });

    it("includes language and delete jobs when deleteWallPosts is enabled", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: true },
      });

      await vm.defineJobs();

      const jobTypes = vm.jobs.map((j) => j.jobType);
      expect(jobTypes).toContain("saveUserLang");
      expect(jobTypes).toContain("setLangToEnglish");
      expect(jobTypes).toContain("deleteActivity");
      expect(jobTypes).toContain("restoreUserLang");
    });

    it("creates jobs in the correct order", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: true },
      });

      await vm.defineJobs();

      expect(vm.jobs.map((j) => j.jobType)).toEqual([
        "login",
        "saveUserLang",
        "setLangToEnglish",
        "deleteActivity",
        "restoreUserLang",
      ]);
    });

    it("only includes login job when no delete options are enabled", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: false },
      });

      await vm.defineJobs();

      expect(vm.jobs).toHaveLength(1);
      expect(vm.jobs[0].jobType).toBe("login");
    });

    it("adds a restore job when a previous run left the language unrestored", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: false, langNeedsRestore: true },
      });

      await vm.defineJobs();

      expect(vm.jobs.map((j) => j.jobType)).toEqual([
        "login",
        "restoreUserLang",
      ]);
    });

    it("initializes jobs with pending status", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: true },
      });

      await vm.defineJobs();

      for (const job of vm.jobs) {
        expect(job.status).toBe("pending");
      }
    });

    it("initializes jobs with null timestamps", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: true },
      });

      await vm.defineJobs();

      for (const job of vm.jobs) {
        expect(job.startedAt).toBeNull();
        expect(job.finishedAt).toBeNull();
      }
    });

    it("logs the defined jobs", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { deleteWallPosts: true },
      });

      await vm.defineJobs();

      expect(vm.log).toHaveBeenCalledWith("defineJobs", expect.any(Array));
    });
  });

  describe("reset", () => {
    it("resets progress to empty state", async () => {
      const vm = createMockFacebookViewModel();
      vm.progress.wallPostsDeleted = 100;
      vm.progress.isDeleteActivityFinished = true;

      await vm.reset();

      expect(vm.progress.wallPostsDeleted).toBe(0);
      expect(vm.progress.isDeleteActivityFinished).toBe(false);
    });

    it("clears jobs array", async () => {
      const vm = createMockFacebookViewModel();
      vm.jobs = [createMockJob("login"), createMockJob("deleteActivity")];

      await vm.reset();

      expect(vm.jobs).toEqual([]);
    });

    it("sets state to Dashboard", async () => {
      const vm = createMockFacebookViewModel();
      vm.state = PlatformStates.RunJobs;

      await vm.reset();

      expect(vm.state).toBe(State.FacebookWizardDashboard);
    });
  });

  describe("saveState and restoreState", () => {
    it("saves and restores state correctly", () => {
      const vm = createMockFacebookViewModel();

      vm.state = PlatformStates.RunJobs;
      vm.action = "testAction";
      vm.actionString = "Test action string";
      vm.progress.wallPostsDeleted = 50;
      vm.jobs = [createMockJob("login"), createMockJob("deleteActivity")];
      vm.currentJobIndex = 1;

      const savedState = vm.saveState();

      // Reset values
      vm.state = State.Login;
      vm.action = "";
      vm.actionString = "";
      vm.progress = emptyFacebookProgress();
      vm.jobs = [];
      vm.currentJobIndex = 0;

      // Restore
      vm.restoreState(savedState);

      expect(vm.state).toBe(PlatformStates.RunJobs);
      expect(vm.action).toBe("testAction");
      expect(vm.actionString).toBe("Test action string");
      expect(vm.progress.wallPostsDeleted).toBe(50);
      expect(vm.jobs).toHaveLength(2);
      expect(vm.currentJobIndex).toBe(1);
    });

    it("preserves all progress fields", () => {
      const vm = createMockFacebookViewModel();

      vm.progress.currentJob = "deleteActivity";
      vm.progress.wallPostsDeleted = 123;
      vm.progress.isDeleteActivityFinished = true;

      const savedState = vm.saveState();

      expect(savedState.progress.currentJob).toBe("deleteActivity");
      expect(savedState.progress.wallPostsDeleted).toBe(123);
      expect(savedState.progress.isDeleteActivityFinished).toBe(true);
    });
  });

  describe("runJob", () => {
    it("sets job status to running", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.jobs = [createMockJob("login")];

      vi.spyOn(AuthOps, "runJobLogin").mockResolvedValue(undefined);

      await vm.runJob(0);

      // Job should be started (status becomes running, then finished)
      expect(vm.jobs[0].startedAt).not.toBeNull();
    });

    it("sets currentJob in progress", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.jobs = [createMockJob("login")];

      vi.spyOn(AuthOps, "runJobLogin").mockResolvedValue(undefined);

      await vm.runJob(0);

      // After the job finishes, currentJob should have been set
      expect(vm.log).toHaveBeenCalledWith("runJob", "running job login");
    });

    it("logs job type when running", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.jobs = [createMockJob("login")];

      vi.spyOn(AuthOps, "runJobLogin").mockResolvedValue(undefined);

      await vm.runJob(0);

      expect(vm.log).toHaveBeenCalledWith("runJob", "running job login");
    });
  });

  describe("runJob saveUserLang reordering", () => {
    it("cancels setLangToEnglish and restoreUserLang when already English (US)", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789", userLang: "English (US)" },
      });
      vm.jobs = [
        createMockJob("saveUserLang", { id: 1 }),
        createMockJob("setLangToEnglish", { id: 2 }),
        createMockJob("deleteActivity", { id: 3 }),
        createMockJob("restoreUserLang", { id: 4 }),
      ];

      vi.spyOn(LangJobs, "runJobSaveUserLang").mockResolvedValue(undefined);

      await vm.runJob(0);

      // Both English-only jobs are canceled in the database...
      const updatedTypes = (
        window.electron.Facebook.updateJob as ReturnType<typeof vi.fn>
      ).mock.calls.map(
        (call) =>
          JSON.parse(call[1] as string) as { jobType: string; status: string },
      );
      const canceled = updatedTypes.filter((j) => j.status === "canceled");
      expect(canceled.map((j) => j.jobType).sort()).toEqual([
        "restoreUserLang",
        "setLangToEnglish",
      ]);

      // ...and removed from the in-memory queue so the runner moves on to
      // deleteActivity without ever running them
      expect(vm.jobs.map((j) => j.jobType)).toEqual([
        "saveUserLang",
        "deleteActivity",
      ]);
    });

    it("keeps the English jobs when the account is not in English (US)", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789", userLang: "Spanish" },
      });
      vm.jobs = [
        createMockJob("saveUserLang", { id: 1 }),
        createMockJob("setLangToEnglish", { id: 2 }),
        createMockJob("deleteActivity", { id: 3 }),
        createMockJob("restoreUserLang", { id: 4 }),
      ];

      vi.spyOn(LangJobs, "runJobSaveUserLang").mockResolvedValue(undefined);

      await vm.runJob(0);

      expect(vm.jobs.map((j) => j.jobType)).toEqual([
        "saveUserLang",
        "setLangToEnglish",
        "deleteActivity",
        "restoreUserLang",
      ]);
    });
  });

  describe("run", () => {
    it("handles Login state correctly", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: null },
      });
      vm.state = State.Login;

      const loginSpy = vi.spyOn(AuthOps, "login").mockResolvedValue(true);

      await vm.run();

      expect(loginSpy).toHaveBeenCalledWith(vm);
    });

    it("handles Dashboard state correctly", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.state = State.FacebookWizardDashboard;

      await vm.run();

      expect(vm.loadBlank).toHaveBeenCalled();
      expect(vm.state).toBe(State.FacebookWizardDashboardDisplay);
    });

    it("handles WizardDeleteOptions state", async () => {
      const vm = createMockFacebookViewModel();
      vm.state = PlatformStates.WizardDeleteOptions;

      await vm.run();

      expect(vm.showBrowser).toBe(false);
      expect(vm.state).toBe(PlatformStates.WizardDeleteOptionsDisplay);
    });

    it("handles WizardReview state", async () => {
      const vm = createMockFacebookViewModel();
      vm.state = PlatformStates.WizardReview;

      await vm.run();

      expect(vm.showBrowser).toBe(false);
      expect(vm.state).toBe(PlatformStates.WizardReviewDisplay);
    });

    describe("RunJobs state", () => {
      const JOB_TYPES = [
        "login",
        "saveUserLang",
        "setLangToEnglish",
        "deleteActivity",
        "restoreUserLang",
      ];

      function setupRunJobs(throwOn: string | null) {
        const vm = createMockFacebookViewModel({
          facebookAccount: { userLang: "Español" },
        });
        vm.state = PlatformStates.RunJobs;
        vm.jobs = JOB_TYPES.map((jobType, id) =>
          createMockJob(jobType, { id }),
        );
        vi.spyOn(vm, "error").mockResolvedValue(undefined);
        const modalSpy = vi
          .spyOn(vm, "showErrorModal")
          .mockResolvedValue(undefined);
        const runJobSpy = vi
          .spyOn(vm, "runJob")
          .mockImplementation(async (i: number) => {
            const job = vm.jobs[i];
            job.status = "running";
            if (job.jobType === throwOn) {
              throw new Error(`${throwOn} exploded`);
            }
            // Mirror what the real language jobs persist
            if (job.jobType === "setLangToEnglish") {
              vm.account.facebookAccount!.langNeedsRestore = true;
            }
            if (job.jobType === "restoreUserLang") {
              vm.account.facebookAccount!.langNeedsRestore = false;
            }
            job.status = "finished";
          });
        return { vm, runJobSpy, modalSpy };
      }

      it("runs every job in order when nothing throws", async () => {
        const { vm, runJobSpy } = setupRunJobs(null);

        await vm.run();

        expect(runJobSpy.mock.calls.map(([i]) => i)).toEqual([0, 1, 2, 3, 4]);
        expect(vm.state).toBe(PlatformStates.FinishedRunningJobs);
      });

      it("restores the user language before showing the error modal when deleteActivity throws", async () => {
        const { vm, runJobSpy, modalSpy } = setupRunJobs("deleteActivity");

        await vm.run();

        expect(vm.error).toHaveBeenCalledWith(
          AutomationErrorType.facebook_runJob_UnknownError,
          expect.anything(),
          null,
          true,
        );
        expect(runJobSpy.mock.calls.map(([i]) => i)).toEqual([0, 1, 2, 3, 4]);
        expect(vm.jobs[4].status).toBe("finished");
        expect(vm.account.facebookAccount?.langNeedsRestore).toBe(false);
        expect(modalSpy).toHaveBeenCalledTimes(1);
        const restoreCall = runJobSpy.mock.invocationCallOrder[4];
        expect(restoreCall).toBeLessThan(modalSpy.mock.invocationCallOrder[0]);
        expect(vm.state).toBe(PlatformStates.FinishedRunningJobs);
      });

      it("does not attempt a restore when login throws", async () => {
        const { vm, runJobSpy, modalSpy } = setupRunJobs("login");
        vm.account.facebookAccount!.langNeedsRestore = true;

        await vm.run();

        expect(runJobSpy.mock.calls.map(([i]) => i)).toEqual([0]);
        expect(vm.jobs[4].status).toBe("pending");
        expect(modalSpy).toHaveBeenCalledTimes(1);
      });

      it("does not attempt a restore when the language was never switched", async () => {
        const { vm, runJobSpy } = setupRunJobs("setLangToEnglish");

        await vm.run();

        expect(runJobSpy.mock.calls.map(([i]) => i)).toEqual([0, 1, 2]);
        expect(vm.jobs[4].status).toBe("pending");
      });

      it("reports a second error if the restore itself throws", async () => {
        const { vm, runJobSpy } = setupRunJobs("deleteActivity");
        runJobSpy.mockImplementation(async (i: number) => {
          const job = vm.jobs[i];
          job.status = "running";
          if (
            job.jobType === "deleteActivity" ||
            job.jobType === "restoreUserLang"
          ) {
            throw new Error(`${job.jobType} exploded`);
          }
          if (job.jobType === "setLangToEnglish") {
            vm.account.facebookAccount!.langNeedsRestore = true;
          }
          job.status = "finished";
        });

        await vm.run();

        expect(vm.error).toHaveBeenCalledTimes(2);
        expect(vm.state).toBe(PlatformStates.FinishedRunningJobs);
      });
    });

    it("handles FinishedRunningJobs state", async () => {
      const vm = createMockFacebookViewModel();
      vm.state = PlatformStates.FinishedRunningJobs;

      await vm.run();

      expect(vm.showBrowser).toBe(false);
      expect(vm.state).toBe(PlatformStates.FinishedRunningJobsDisplay);
    });

    it("falls back to appropriate state for unknown states", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: "123456789" },
      });
      vm.state = "UnknownState";

      await vm.run();

      expect(vm.state).toBe(State.FacebookWizardDashboard);
    });

    it("falls back to Login if no stored identity for unknown states", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { accountID: null },
      });
      vm.state = "UnknownState";

      await vm.run();

      expect(vm.state).toBe(State.Login);
    });
  });

  describe("error reports", () => {
    it("names the Facebook account the report is about by its username", async () => {
      const vm = createMockFacebookViewModel({
        facebookAccount: { username: "Test User" },
      });

      await vm.error(
        AutomationErrorType.facebook_unknownError,
        null,
        null,
        true,
      );

      const [, , , , username] = vi.mocked(
        window.electron.database.createErrorReport,
      ).mock.calls[0];
      expect(username).toBe("Test User");
    });
  });

  describe("emptyFacebookProgress", () => {
    it("returns a fresh empty progress object", () => {
      const progress = emptyFacebookProgress();

      expect(progress.currentJob).toBe("");
      expect(progress.wallPostsDeleted).toBe(0);
      expect(progress.wallPostsUntagged).toBe(0);
      expect(progress.wallPostsHidden).toBe(0);
      expect(progress.isDeleteActivityFinished).toBe(false);
    });

    it("returns a new object each time", () => {
      const progress1 = emptyFacebookProgress();
      const progress2 = emptyFacebookProgress();

      expect(progress1).not.toBe(progress2);
      expect(progress1).toEqual(progress2);
    });
  });
});
