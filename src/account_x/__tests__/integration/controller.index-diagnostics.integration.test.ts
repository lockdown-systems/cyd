/**
 * The timeline parser must fail with diagnostics that say *what* X returned
 * without carrying any of it: keys and codes only, never values.
 */
import "../../../__tests__/platform-fixtures/electronMocks";
import "../../../__tests__/platform-fixtures/network";

import { beforeEach, afterEach, test, expect, vi } from "vitest";

import { createPlatformPathMocks } from "../../../__tests__/platform-fixtures/tempPaths";
import { XAccountController } from "../../x_account_controller";
import {
  createXControllerTestContext,
  type XControllerTestContext,
} from "../fixtures/accountTestHarness";
import { USER_ORIGINALS_URL } from "../fixtures/mockMitmController";
import { packageExceptionForReport } from "../../../util";
import {
  parsePackagedException,
  DiagnosticError,
} from "../../../shared/diagnostics";

vi.mock("../../controller/index/saveTweetMedia", () => {
  return {
    saveTweetMedia: vi.fn(async () => ""),
  };
});

// Mock the util module
const pathMocks = createPlatformPathMocks("account_x_indexdiag");

vi.mock("../../../util", async () => {
  const actual =
    await vi.importActual<typeof import("../../../util")>("../../../util");
  return {
    ...actual,
    getSettingsPath: () => pathMocks.getSettingsPath(),
    getAccountSettingsPath: (accountID: number) =>
      pathMocks.getAccountSettingsPath(accountID),
    getDataPath: () => pathMocks.getDataPath(),
    getAccountDataPath: (accountType: string, accountUsername: string) =>
      pathMocks.getAccountDataPath(accountType, accountUsername),
  };
});

let controllerContext: XControllerTestContext | null = null;
let controller: XAccountController;

beforeEach(() => {
  controllerContext = createXControllerTestContext();
  controller = controllerContext.controller;
});

afterEach(() => {
  controllerContext?.cleanup();
  controllerContext = null;
  pathMocks.cleanup();
});

const pushResponse = (body: string) => {
  controller.mitmController.responseData = [
    {
      host: "x.com",
      url: USER_ORIGINALS_URL,
      status: 200,
      requestBody: "",
      responseHeaders: {},
      responseBody: body,
      processed: false,
    },
  ];
};

const captureParseError = async (): Promise<DiagnosticError> => {
  try {
    await controller.indexParseTweets();
  } catch (error) {
    return error as DiagnosticError;
  }
  throw new Error("expected indexParseTweets to throw");
};

test("throws diagnostics naming the missing instructions array, values excluded", async () => {
  pushResponse(
    JSON.stringify({
      data: {
        user: {
          result: {
            timeline: {
              timeline: { instructions: "secret-instructions-value" },
            },
          },
        },
      },
    }),
  );

  const error = await captureParseError();

  expect(error).toBeInstanceOf(DiagnosticError);
  expect(error.diagnostics.stage).toBe("instructions-missing");
  expect(error.diagnostics.instructionsType).toBe("string");
  expect(error.diagnostics.innerTimelineKeys).toEqual(["instructions"]);
  // Keys, never values
  expect(JSON.stringify(error.diagnostics)).not.toContain(
    "secret-instructions-value",
  );
});

test("throws diagnostics for a body that is not JSON at all", async () => {
  pushResponse("<html>not json</html>");

  const error = await captureParseError();

  expect(error).toBeInstanceOf(DiagnosticError);
  expect(error.diagnostics.stage).toBe("json-parse");
  expect(error.diagnostics.bodyLead).toBe("other");
});

test("throws diagnostics when the body has no recognizable timeline", async () => {
  pushResponse(JSON.stringify({ data: {} }));

  const error = await captureParseError();

  expect(error).toBeInstanceOf(DiagnosticError);
  expect(error.diagnostics.stage).toBe("timeline-unrecognized");
  expect(error.diagnostics.topLevelKeys).toEqual(["data"]);
});

test("diagnostics survive the IPC packaging round-trip", async () => {
  pushResponse(
    JSON.stringify({
      data: {
        user: {
          result: {
            timeline: {
              timeline: { instructions: "secret-instructions-value" },
            },
          },
        },
      },
    }),
  );

  const error = await captureParseError();
  const packaged = packageExceptionForReport(error);
  const parsed = parsePackagedException(packaged);
  expect(parsed?.diagnostics?.stage).toBe("instructions-missing");
  expect(JSON.stringify(parsed?.diagnostics)).not.toContain(
    "secret-instructions-value",
  );
});
