import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as GraphQL from "./graphql";
import type { XViewModel } from "./view_model";
import { X_AUTHORIZATION_HEADER } from "./types";
import { stubWebviewFetch } from "./test_util";
import type { XUserInfo } from "../../types_x";
import type { Account } from "../../../../shared_types";

interface MockWebview {
  executeJavaScript: ReturnType<typeof vi.fn>;
}

interface MockElectronX {
  getCookie: ReturnType<typeof vi.fn>;
  getImageDataURI: ReturnType<typeof vi.fn>;
}

describe("graphql.ts", () => {
  let mockVM: Partial<XViewModel>;
  let mockWebview: MockWebview;
  let mockElectronX: MockElectronX;

  beforeEach(() => {
    // Create mock webview
    mockWebview = {
      executeJavaScript: vi.fn(),
    };

    // Create mock Electron API
    mockElectronX = {
      getCookie: vi.fn(),
      getImageDataURI: vi.fn(),
    };

    // Setup window.electron mock
    (global as unknown as { window: { electron: unknown } }).window = {
      electron: {
        X: mockElectronX,
      },
    };

    // Create mock view model
    mockVM = {
      account: {
        id: 1,
      } as Partial<Account> as Account,
      log: vi.fn(),
      sleep: vi.fn().mockResolvedValue(undefined),
      getWebview: vi.fn().mockReturnValue(mockWebview),
      loadURLWithRateLimit: vi.fn().mockResolvedValue(undefined),
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("graphqlDelete", () => {
    const DELETE_TWEET_URL =
      "https://x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet";
    const runDelete = (
      url: string = DELETE_TWEET_URL,
      body: string = "{}",
      ct0: string = "token",
      referrer: string = "https://x.com/testuser",
    ) => GraphQL.graphqlDelete(mockVM as XViewModel, ct0, url, referrer, body);

    it("should normalize legacy bare 200 and 0 responses", async () => {
      mockWebview.executeJavaScript.mockResolvedValueOnce(200);
      const ok = await runDelete(DELETE_TWEET_URL, '{"test":"body"}');
      expect(ok.status).toBe(200);
      expect(ok.hasGraphqlErrors).toBe(false);
      expect(ok.deleteFailure).toEqual({
        exceptionName: null,
        timedOut: false,
        aborted: false,
        responseReceived: true,
        requestHostPath:
          "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
        operation: "DeleteTweet",
        operationId: "nxpZCY2K-I6QoFHAHeojFQ",
        httpStatus: 200,
        errorSummary: null,
      });

      mockWebview.executeJavaScript.mockResolvedValueOnce(0);
      const noResp = await runDelete("https://api.x.com/graphql/test");
      expect(noResp.status).toBe(0);
      expect(noResp.networkError).toBe(true);
      expect(noResp.deleteFailure.responseReceived).toBe(false);
      expect(noResp.deleteFailure.httpStatus).toBeNull();
      expect(noResp.deleteFailure.errorSummary).toBe(
        "No HTTP response received",
      );
    });

    it("should capture rate-limit headers, body shape, and drop smuggled junk", async () => {
      mockWebview.executeJavaScript.mockResolvedValueOnce({
        status: 503,
        rateLimitRemaining: 0,
        rateLimitReset: 1893456000,
        retryAfter: 120,
        bodyKeys: ["errors", 42 as unknown as string, "x".repeat(500)],
        errorCodes: ["nope" as unknown as number, 131],
        networkError: false,
      });

      const result = await runDelete();

      expect(result).toEqual({
        status: 503,
        rateLimitRemaining: 0,
        rateLimitReset: 1893456000,
        retryAfter: 120,
        bodyKeys: ["errors", "x".repeat(80)],
        errorCodes: [131],
        hasGraphqlErrors: true,
        networkError: false,
        deleteFailure: {
          exceptionName: null,
          timedOut: false,
          aborted: false,
          responseReceived: true,
          requestHostPath:
            "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
          operation: "DeleteTweet",
          operationId: "nxpZCY2K-I6QoFHAHeojFQ",
          httpStatus: 503,
          errorSummary: "HTTP 503 (codes: 131)",
        },
      });
    });

    it("should send POST with expected headers, referrer, and escaped body", async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { delete_tweet: {} } }), {
          status: 200,
          headers: {
            "x-rate-limit-remaining": "49",
            "x-rate-limit-reset": "1893456000",
          },
        }),
      );
      stubWebviewFetch(mockWebview, fetchSpy);

      const testBody = '{"operation":"delete","id":"123","note":"it\'s ok"}';
      const result = await runDelete(
        DELETE_TWEET_URL,
        testBody,
        "my-csrf-token",
      );

      const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(calledUrl).toBe(DELETE_TWEET_URL);
      expect(init.method).toBe("POST");
      expect(init.referrer).toBe("https://x.com/testuser");
      expect(init.body).toBe(testBody);
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers).toMatchObject({
        authorization: X_AUTHORIZATION_HEADER,
        "content-type": "application/json",
        "x-csrf-token": "my-csrf-token",
        "x-twitter-active-user": "yes",
        "x-twitter-auth-type": "OAuth2Session",
      });
      expect(result.status).toBe(200);
      expect(result.rateLimitRemaining).toBe(49);
      expect(result.rateLimitReset).toBe(1893456000);
      expect(result.bodyKeys).toEqual(["data"]);
      expect(result.deleteFailure.httpStatus).toBe(200);
      expect(result.deleteFailure.errorSummary).toBeNull();
    });

    it.each([
      {
        label: "TimeoutError",
        error: new DOMException("signal timed out", "TimeoutError"),
        timedOut: true,
        aborted: true,
        summary: "TimeoutError: signal timed out",
      },
      {
        label: "AbortError",
        error: new DOMException("The user aborted a request.", "AbortError"),
        timedOut: false,
        aborted: true,
        summary: "AbortError: The user aborted a request.",
      },
      {
        label: "TypeError",
        error: new TypeError("Failed to fetch"),
        timedOut: false,
        aborted: false,
        summary: "TypeError: Failed to fetch",
      },
    ])(
      "should classify $label with null httpStatus and strip URL query/fragment",
      async ({ label, error, timedOut, aborted, summary }) => {
        stubWebviewFetch(mockWebview, vi.fn().mockRejectedValue(error));

        const result = await runDelete(
          `${DELETE_TWEET_URL}?secret=1#frag`,
          '{"variables":{"tweet_id":"123"}}',
          "secret-ct0",
        );

        expect(result.status).toBe(0);
        expect(result.networkError).toBe(true);
        expect(result.deleteFailure).toEqual({
          exceptionName: label,
          timedOut,
          aborted,
          responseReceived: false,
          requestHostPath:
            "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
          operation: "DeleteTweet",
          operationId: "nxpZCY2K-I6QoFHAHeojFQ",
          httpStatus: null,
          errorSummary: summary,
        });
        expect(JSON.stringify(result)).not.toContain("secret");
        expect(JSON.stringify(result)).not.toContain("frag");
      },
    );

    it("should flag GraphQL errors on HTTP 200 while keeping empty 200 as success", async () => {
      stubWebviewFetch(
        mockWebview,
        vi
          .fn()
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                errors: [
                  {
                    code: 37,
                    message: "Authorization: Denied by access control",
                  },
                ],
                data: {},
              }),
              { status: 200 },
            ),
          )
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                errors: [{ code: null, message: "Failed to execute query" }],
              }),
              { status: 200 },
            ),
          )
          .mockResolvedValueOnce(new Response("", { status: 200 })),
      );

      const coded = await runDelete();
      expect(coded.hasGraphqlErrors).toBe(true);
      expect(coded.errorCodes).toEqual([37]);
      expect(coded.deleteFailure.httpStatus).toBe(200);
      expect(coded.deleteFailure.errorSummary).toBe(
        "GraphQL error (codes: 37): Authorization: Denied by access control",
      );

      const codeless = await runDelete();
      expect(codeless.hasGraphqlErrors).toBe(true);
      expect(codeless.errorCodes).toBeNull();
      expect(codeless.deleteFailure.errorSummary).toBe(
        "GraphQL error: Failed to execute query",
      );

      const emptyOk = await runDelete();
      expect(emptyOk.hasGraphqlErrors).toBe(false);
      expect(emptyOk.deleteFailure.errorSummary).toBeNull();
    });

    it("should summarize non-200 bodies safely and redact credentials and PII", async () => {
      stubWebviewFetch(
        mockWebview,
        vi
          .fn()
          .mockResolvedValueOnce(
            new Response("Rate limit exceeded", { status: 429 }),
          )
          .mockResolvedValueOnce(
            new Response('{"data":{"tweet":"private content truncated', {
              status: 502,
            }),
          )
          .mockResolvedValueOnce(
            new Response(
              "<!DOCTYPE html><html><title>@privateuser</title><body>secret tweet</body></html>",
              { status: 503 },
            ),
          )
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                errors: [
                  {
                    code: 32,
                    message:
                      "Failed for @alice (alice@example.com) with Bearer SUPERSECRETTOKEN ct0=0123456789abcdef0123456789abcdef at https://x.com/alice/status/999?token=xyz",
                  },
                ],
              }),
              { status: 401 },
            ),
          ),
      );

      expect((await runDelete()).deleteFailure.errorSummary).toBe(
        "HTTP 429: Rate limit exceeded",
      );

      const malformed = await runDelete();
      expect(malformed.deleteFailure.errorSummary).toBe(
        "HTTP 502: Malformed JSON response",
      );
      expect(JSON.stringify(malformed)).not.toContain("private content");

      const html = await runDelete();
      expect(html.deleteFailure.errorSummary).toBe("HTTP 503: HTML response");
      expect(JSON.stringify(html)).not.toContain("privateuser");

      const scrubbed = await runDelete(
        "https://user:pass@x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet?foo=bar",
      );
      const serialized = JSON.stringify(scrubbed);
      expect(scrubbed.deleteFailure.requestHostPath).toBe(
        "x.com/i/api/graphql/nxpZCY2K-I6QoFHAHeojFQ/DeleteTweet",
      );
      expect(scrubbed.deleteFailure.errorSummary).toContain(
        "HTTP 401 (codes: 32):",
      );
      for (const secret of [
        "user:pass",
        "foo=bar",
        "@alice",
        "alice@example.com",
        "SUPERSECRETTOKEN",
        "0123456789abcdef0123456789abcdef",
        "token=xyz",
        "/alice/status/999",
      ]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it("should report WebviewUnavailable and executeJavaScript rejections with null httpStatus", async () => {
      mockVM.getWebview = vi.fn().mockReturnValue(null);
      const missing = await runDelete();
      expect(missing.status).toBe(0);
      expect(missing.networkError).toBe(false);
      expect(missing.deleteFailure).toMatchObject({
        exceptionName: "WebviewUnavailable",
        responseReceived: false,
        httpStatus: null,
        errorSummary: "WebviewUnavailable: Webview is not available",
      });

      mockVM.getWebview = vi.fn().mockReturnValue(mockWebview);
      mockWebview.executeJavaScript.mockRejectedValueOnce(
        new Error("WebContents was destroyed"),
      );
      const rejected = await runDelete();
      expect(rejected.status).toBe(0);
      expect(rejected.deleteFailure).toMatchObject({
        exceptionName: "Error",
        responseReceived: false,
        httpStatus: null,
        errorSummary: "Error: WebContents was destroyed",
      });
    });
  });

  describe("graphqlGetViewerUser", () => {
    const mockViewerResponse = {
      data: {
        viewer: {
          user_results: {
            result: {
              rest_id: "123456789",
              legacy: {
                screen_name: "testuser",
                description: "Test bio",
                profile_image_url_https:
                  "https://pbs.twimg.com/profile_images/test.jpg",
                friends_count: 100,
                followers_count: 200,
                statuses_count: 500,
                favourites_count: 300,
              },
            },
          },
        },
      },
    };

    beforeEach(() => {
      mockElectronX.getCookie.mockResolvedValue("test-ct0-token");
      mockElectronX.getImageDataURI.mockResolvedValue(
        "data:image/png;base64,test",
      );
    });

    it("should return null if ct0 cookie is null", async () => {
      mockElectronX.getCookie.mockResolvedValue(null);

      const result = await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(result).toBeNull();
      expect(mockVM.log).toHaveBeenCalledWith(
        "graphqlGetViewerUser",
        "ct0 is null",
      );
    });

    it("should get ct0 cookie from electron API", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(mockElectronX.getCookie).toHaveBeenCalledWith(
        1,
        "api.x.com",
        "ct0",
      );
    });

    it("should load home URL before making request", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(mockVM.loadURLWithRateLimit).toHaveBeenCalledWith(
        "https://x.com/home",
      );
    });

    it("should return parsed user info on success", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      const result = await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(result).toEqual({
        username: "testuser",
        userID: "123456789",
        bio: "Test bio",
        profileImageDataURI: "data:image/png;base64,test",
        followingCount: 100,
        followersCount: 200,
        tweetsCount: 500,
        likesCount: 300,
      } as XUserInfo);
    });

    it("should fetch profile image data URI", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(mockElectronX.getImageDataURI).toHaveBeenCalledWith(
        1,
        "https://pbs.twimg.com/profile_images/test.jpg",
      );
    });

    it("should include correct headers in request", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      const jsCode = mockWebview.executeJavaScript.mock.calls[0][0];
      expect(jsCode).toContain(`"authorization": "${X_AUTHORIZATION_HEADER}"`);
      expect(jsCode).toContain("\"x-csrf-token\": 'test-ct0-token'");
      expect(jsCode).toContain('"x-twitter-active-user": "yes"');
      expect(jsCode).toContain('"x-twitter-client-language": "en"');
    });

    it("should use GET method", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      const jsCode = mockWebview.executeJavaScript.mock.calls[0][0];
      expect(jsCode).toContain('"method": "GET"');
    });

    it("should retry up to 3 times if response is null", async () => {
      mockWebview.executeJavaScript
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify(mockViewerResponse));

      const result = await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(result).toBeTruthy();
      expect(mockWebview.executeJavaScript).toHaveBeenCalledTimes(3);
      expect(mockVM.sleep).toHaveBeenCalledTimes(2); // Sleep before 2nd and 3rd try
    });

    it("should return null after 3 failed tries", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(null);

      const result = await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(result).toBeNull();
      expect(mockWebview.executeJavaScript).toHaveBeenCalledTimes(3);
      expect(mockVM.log).toHaveBeenCalledWith(
        "graphqlGetViewerUser",
        "failed to get userInfo after 3 tries",
      );
    });

    it("should retry if JSON parsing fails", async () => {
      mockWebview.executeJavaScript
        .mockResolvedValueOnce("invalid json")
        .mockResolvedValueOnce(JSON.stringify(mockViewerResponse));

      const result = await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(result).toBeTruthy();
      expect(mockWebview.executeJavaScript).toHaveBeenCalledTimes(2);
    });

    it("should log parsing errors", async () => {
      const invalidJSON = "not valid json";
      mockWebview.executeJavaScript
        .mockResolvedValueOnce(invalidJSON)
        .mockResolvedValueOnce(JSON.stringify(mockViewerResponse));

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(mockVM.log).toHaveBeenCalledWith(
        "graphqlGetViewerUser",
        expect.arrayContaining([
          "error parsing response:",
          invalidJSON,
          expect.any(Error),
        ]),
      );
    });

    it("should log each try attempt", async () => {
      mockWebview.executeJavaScript.mockResolvedValue(
        JSON.stringify(mockViewerResponse),
      );

      await GraphQL.graphqlGetViewerUser(mockVM as XViewModel);

      expect(mockVM.log).toHaveBeenCalledWith("graphqlGetViewerUser", "try #0");
    });
  });
});
