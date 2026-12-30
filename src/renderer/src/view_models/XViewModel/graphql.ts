import type { XViewModel } from "./view_model";
import { X_AUTHORIZATION_HEADER } from "./types";
import type { XUserInfo, XViewerResults } from "../../types_x";
import {
  sanitizeDiagnosticString,
  urlHostForReport,
} from "../../../../shared/diagnostics";

const MAX_ERROR_SUMMARY_LENGTH = 160;
const MAX_EXCEPTION_NAME_LENGTH = 80;

// Privacy-safe failure metadata attached under `deleteFailure` in error reports
// (no credentials, query strings, raw response bodies, emails, or @handles).
export interface DeleteFailureDetail {
  exceptionName: string | null;
  timedOut: boolean;
  aborted: boolean;
  responseReceived: boolean;
  requestHostPath: string | null;
  operation: string | null;
  operationId: string | null;
  // HTTP status from X, or null when no HTTP response was received.
  httpStatus: number | null;
  errorSummary: string | null;
}

// What the delete mutation observed inside the webview: status, rate-limit
// headers, response shape, and sanitized failure metadata (never raw bodies or
// credentials).
export interface XDeleteMutationResult {
  // HTTP status, or 0 when no HTTP response was received
  status: number;
  rateLimitRemaining: number | null;
  rateLimitReset: number | null;
  retryAfter: number | null;
  bodyKeys: string[] | null;
  errorCodes: number[] | null;
  hasGraphqlErrors: boolean;
  networkError: boolean;
  deleteFailure: DeleteFailureDetail;
}

export function parseDeleteRequestUrl(url: string): {
  requestHostPath: string | null;
  operation: string | null;
  operationId: string | null;
} {
  try {
    const parsed = new URL(String(url ?? "").trim());
    if (!parsed.host) {
      return { requestHostPath: null, operation: null, operationId: null };
    }
    const match = /\/graphql\/([^/?#]+)(?:\/([^/?#]+))?/.exec(parsed.pathname);
    return {
      requestHostPath: sanitizeDiagnosticString(
        `${parsed.host}${parsed.pathname}`,
        200,
      ),
      operationId: match?.[2] ? sanitizeDiagnosticString(match[1], 80) : null,
      operation: match
        ? sanitizeDiagnosticString(match[2] ?? match[1], 80)
        : null,
    };
  } catch {
    return { requestHostPath: null, operation: null, operationId: null };
  }
}

function sanitizeDeleteErrorText(
  raw: unknown,
  maxLength: number = MAX_ERROR_SUMMARY_LENGTH,
): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  let text = raw.replace(/\s+/g, " ").trim();
  if (!text) {
    return null;
  }
  text = text
    .replace(
      /https?:\/\/\S+/gi,
      (match) => urlHostForReport(match) ?? "<redacted-url>",
    )
    // Preserve benign messages like "Authorization: Denied by access control".
    .replace(
      /\bAuthorization\s*[:=]\s*(?:(?:Bearer|Basic)\s+\S+|[A-Za-z0-9+/=_-]{20,})/gi,
      "Authorization: <redacted>",
    )
    .replace(/\bBearer\s+\S+/gi, "Bearer <redacted>")
    .replace(
      /\b(ct0|auth_token|x-csrf-token|set-cookie|cookie|access_token|refresh_token|api_key|apikey|secret|password)\s*[:=]\s*\S+/gi,
      "$1=<redacted>",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "<redacted>",
    )
    .replace(/\b[a-f0-9]{32,}\b/gi, "<redacted>")
    .replace(
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      "<redacted-email>",
    )
    .replace(/(^|[\s(])@[A-Za-z0-9_]{1,30}\b/g, "$1@<redacted>");

  return sanitizeDiagnosticString(text, maxLength).trim() || null;
}

function buildDeleteErrorSummary(params: {
  status: number;
  statusText: string | null;
  responseReceived: boolean;
  hasGraphqlErrors: boolean;
  errorCodes: number[] | null;
  errorMessages: string[] | null;
  responseExcerpt: string | null;
  exceptionName: string | null;
  exceptionMessage: string | null;
  timedOut: boolean;
  aborted: boolean;
}): string | null {
  if (!params.responseReceived) {
    const reason = params.timedOut
      ? "request timed out"
      : params.aborted
        ? "request aborted"
        : null;
    const msg = params.exceptionMessage ?? reason;
    const raw = params.exceptionName
      ? msg
        ? `${params.exceptionName}: ${msg}`
        : params.exceptionName
      : (params.exceptionMessage ??
        (params.timedOut
          ? "Request timed out"
          : params.aborted
            ? "Request aborted"
            : "No HTTP response received"));
    return sanitizeDeleteErrorText(raw);
  }

  if (params.status === 200 && !params.hasGraphqlErrors) {
    return null;
  }
  const codes = params.errorCodes?.length
    ? ` (codes: ${params.errorCodes.join(", ")})`
    : "";
  const detail =
    (params.errorMessages?.length ? params.errorMessages.join("; ") : null) ??
    params.responseExcerpt ??
    params.statusText;
  const prefix =
    params.status === 200
      ? `GraphQL error${codes}`
      : `HTTP ${params.status}${codes}`;
  return sanitizeDeleteErrorText(detail ? `${prefix}: ${detail}` : prefix);
}

// The webview can hand back anything (including a legacy bare status code);
// normalize it into the shape error reports expect.
export function normalizeDeleteMutationResult(
  raw: unknown,
  url: string = "",
): XDeleteMutationResult {
  const { requestHostPath, operation, operationId } =
    parseDeleteRequestUrl(url);
  const value: Record<string, unknown> =
    typeof raw === "number"
      ? { status: Number.isFinite(raw) ? raw : 0 }
      : raw !== null && typeof raw === "object"
        ? (raw as Record<string, unknown>)
        : {};

  const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") {
      return null;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const status = num(value.status) ?? 0;
  const responseReceived =
    typeof value.responseReceived === "boolean"
      ? value.responseReceived
      : status > 0;
  const httpStatus = responseReceived && status > 0 ? status : null;

  const parsedErrorCodes = Array.isArray(value.errorCodes)
    ? value.errorCodes
        .map(num)
        .filter((n): n is number => n !== null)
        .slice(0, 10)
    : [];
  const errorCodes = parsedErrorCodes.length > 0 ? parsedErrorCodes : null;
  const hasGraphqlErrors =
    value.hasGraphqlErrors === true || errorCodes !== null;

  const errorMessages = Array.isArray(value.errorMessages)
    ? value.errorMessages
        .map((m) => sanitizeDeleteErrorText(m))
        .filter((m): m is string => m !== null)
        .slice(0, 3)
    : [];
  const exceptionName =
    typeof value.exceptionName === "string" && value.exceptionName.trim() !== ""
      ? sanitizeDiagnosticString(
          value.exceptionName.trim(),
          MAX_EXCEPTION_NAME_LENGTH,
        )
      : null;
  const timedOut = value.timedOut === true || exceptionName === "TimeoutError";
  const aborted =
    value.aborted === true || timedOut || exceptionName === "AbortError";
  const networkError =
    typeof value.networkError === "boolean"
      ? value.networkError
      : !responseReceived;

  const errorSummary =
    sanitizeDeleteErrorText(value.errorSummary) ??
    buildDeleteErrorSummary({
      status,
      statusText: sanitizeDeleteErrorText(value.statusText, 80),
      responseReceived,
      hasGraphqlErrors,
      errorCodes,
      errorMessages: errorMessages.length > 0 ? errorMessages : null,
      responseExcerpt: sanitizeDeleteErrorText(value.responseExcerpt),
      exceptionName,
      exceptionMessage: sanitizeDeleteErrorText(value.exceptionMessage),
      timedOut,
      aborted,
    });

  return {
    status,
    rateLimitRemaining: num(value.rateLimitRemaining),
    rateLimitReset: num(value.rateLimitReset),
    retryAfter: num(value.retryAfter),
    bodyKeys: Array.isArray(value.bodyKeys)
      ? value.bodyKeys
          .filter((k): k is string => typeof k === "string")
          .slice(0, 25)
          .map((k) => sanitizeDiagnosticString(k, 80))
      : null,
    errorCodes,
    hasGraphqlErrors,
    networkError,
    deleteFailure: {
      exceptionName,
      timedOut,
      aborted,
      responseReceived,
      requestHostPath,
      operation,
      operationId,
      httpStatus,
      errorSummary,
    },
  };
}

export async function graphqlDelete(
  vm: XViewModel,
  ct0: string,
  url: string,
  referrer: string,
  body: string,
): Promise<XDeleteMutationResult> {
  vm.log("graphqlDelete", [url, body]);
  const webview = vm.getWebview();
  if (!webview) {
    return normalizeDeleteMutationResult(
      {
        networkError: false,
        exceptionName: "WebviewUnavailable",
        exceptionMessage: "Webview is not available",
      },
      url,
    );
  }

  let raw: unknown;
  try {
    raw = await webview.executeJavaScript(`
      (async () => {
        const transactionID = [...crypto.getRandomValues(new Uint8Array(95))].map((x, i) => (i = x / 255 * 61 | 0, String.fromCharCode(i + (i > 9 ? i > 35 ? 61 : 55 : 48)))).join('');
        let signal;
        try {
          signal = AbortSignal.timeout(5000);
          const response = await fetch(${JSON.stringify(url)}, {
            headers: {
              "authorization": ${JSON.stringify(X_AUTHORIZATION_HEADER)},
              "content-type": "application/json",
              "x-client-transaction-id": transactionID,
              "x-csrf-token": ${JSON.stringify(ct0)},
              "x-twitter-active-user": "yes",
              "x-twitter-auth-type": "OAuth2Session"
            },
            referrer: ${JSON.stringify(referrer)},
            referrerPolicy: "strict-origin-when-cross-origin",
            body: ${JSON.stringify(body)},
            method: "POST",
            mode: "cors",
            credentials: "include",
            signal
          });
          const header = (name) => {
            const v = response.headers.get(name);
            const n = v === null ? NaN : Number(v);
            return Number.isFinite(n) ? n : null;
          };
          let bodyKeys = null, errorCodes = null, errorMessages = null, responseExcerpt = null, hasGraphqlErrors = false;
          try {
            const text = await response.text();
            let parsed;
            try { parsed = JSON.parse(text); } catch {}
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              bodyKeys = Object.keys(parsed).slice(0, 25);
              if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
                hasGraphqlErrors = true;
                const codes = parsed.errors
                  .map((e) => (e && e.code !== null && e.code !== undefined && e.code !== '' ? Number(e.code) : NaN))
                  .filter(Number.isFinite)
                  .slice(0, 10);
                if (codes.length) errorCodes = codes;
                const msgs = parsed.errors
                  .map((e) => (e && typeof e.message === 'string' ? e.message.slice(0, 160) : ''))
                  .filter(Boolean)
                  .slice(0, 3);
                if (msgs.length) errorMessages = msgs;
              } else if (response.status !== 200) {
                const top = [parsed.error, parsed.message, parsed.detail].find((v) => typeof v === 'string');
                if (top) responseExcerpt = top.slice(0, 160);
              }
            } else if (response.status !== 200 && typeof text === 'string') {
              const trimmed = text.trim();
              if (trimmed) {
                responseExcerpt = trimmed.startsWith('<')
                  ? 'HTML response'
                  : trimmed.startsWith('{') || trimmed.startsWith('[')
                    ? 'Malformed JSON response'
                    : trimmed.slice(0, 160);
              }
            }
          } catch {}
          return {
            status: response.status,
            statusText: typeof response.statusText === 'string' ? response.statusText.slice(0, 80) : null,
            rateLimitRemaining: header('x-rate-limit-remaining'),
            rateLimitReset: header('x-rate-limit-reset'),
            retryAfter: header('retry-after'),
            bodyKeys, errorCodes, hasGraphqlErrors, errorMessages, responseExcerpt,
            responseReceived: true,
            networkError: false
          };
        } catch (e) {
          const exceptionName = ((e && typeof e === 'object' && typeof e.name === 'string' && e.name) || 'Error').slice(0, 80);
          const exceptionMessage = (e && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(e ?? '')).slice(0, 200);
          const reasonName = signal && signal.reason && typeof signal.reason === 'object' ? String(signal.reason.name || '') : '';
          const timedOut = exceptionName === 'TimeoutError' || reasonName === 'TimeoutError';
          const aborted = timedOut || exceptionName === 'AbortError' || Boolean(signal && signal.aborted);
          return {
            status: 0,
            responseReceived: false,
            networkError: true,
            exceptionName, exceptionMessage, timedOut, aborted
          };
        }
      })();
    `);
  } catch (e) {
    return normalizeDeleteMutationResult(
      {
        networkError: false,
        exceptionName:
          e instanceof Error && e.name ? e.name : "ExecuteJavaScriptError",
        exceptionMessage:
          e instanceof Error
            ? e.message
            : String(e ?? "executeJavaScript failed"),
      },
      url,
    );
  }
  return normalizeDeleteMutationResult(raw, url);
}

export async function graphqlGetViewerUser(
  vm: XViewModel,
): Promise<XUserInfo | null> {
  vm.log("graphqlGetViewerUser");

  const url =
    "https://api.x.com/graphql/WBT8ommFCSHiy3z2_4k1Vg/Viewer?variables=%7B%22withCommunitiesMemberships%22%3Atrue%7D&features=%7B%22profile_label_improvements_pcf_label_in_post_enabled%22%3Atrue%2C%22rweb_tipjar_consumption_enabled%22%3Atrue%2C%22responsive_web_graphql_exclude_directive_enabled%22%3Atrue%2C%22verified_phone_label_enabled%22%3Afalse%2C%22creator_subscriptions_tweet_preview_api_enabled%22%3Atrue%2C%22responsive_web_graphql_skip_user_profile_image_extensions_enabled%22%3Afalse%2C%22responsive_web_graphql_timeline_navigation_enabled%22%3Atrue%7D&fieldToggles=%7B%22isDelegate%22%3Afalse%2C%22withAuxiliaryUserLabels%22%3Afalse%7D";
  const ct0 = await window.electron.X.getCookie(
    vm.account.id,
    "api.x.com",
    "ct0",
  );

  if (ct0 === null) {
    vm.log("graphqlGetViewerUser", "ct0 is null");
    return null;
  }

  // Give it 3 tries
  let tries = 0;
  while (tries < 3) {
    if (tries > 0) {
      // Sleep 1s before trying again
      await vm.sleep(1000);
    }

    vm.log("graphqlGetViewerUser", `try #${tries}`);

    // For reloading home
    await vm.loadURLWithRateLimit("https://x.com/home");

    // Make the graphql request
    const resp: string | null = await vm.getWebview()?.executeJavaScript(`
                (async () => {
                    const transactionID = [...crypto.getRandomValues(new Uint8Array(95))].map((x, i) => (i = x / 255 * 61 | 0, String.fromCharCode(i + (i > 9 ? i > 35 ? 61 : 55 : 48)))).join('');
                    try {
                        const response = await fetch('${url}', {
                            "headers": {
                                "authorization": "${X_AUTHORIZATION_HEADER}",
                                "content-type": "application/json",
                                "x-client-transaction-id": transactionID,
                                "x-csrf-token": '${ct0}',
                                "x-twitter-client-language": "en",
                                "x-twitter-active-user": "yes",
                                "origin": 'https://x.com',
                                "sec-fetch-site": "same-site",
                                "sec-fetch-mode": "cors",
                                "sec-fetch-dest": "empty"
                            },
                            "referrer": 'https://x.com/',
                            "method": "GET",
                            "mode": "cors",
                            "credentials": "include",
                            "signal": AbortSignal.timeout(5000)
                        })
                        if (response.status == 200) {
                            return await response.text();
                        }
                        return null;
                    } catch (e) {
                        return null;
                    }
                })();
            `);

    if (resp === null) {
      vm.log("graphqlGetViewerUser", "response is null");
      tries += 1;
      continue;
    } else {
      try {
        const viewerResults: XViewerResults = JSON.parse(resp);
        const userInfo: XUserInfo = {
          username:
            viewerResults.data.viewer.user_results.result.legacy.screen_name,
          userID: viewerResults.data.viewer.user_results.result.rest_id,
          bio: viewerResults.data.viewer.user_results.result.legacy.description,
          profileImageDataURI: await window.electron.X.getImageDataURI(
            vm.account.id,
            viewerResults.data.viewer.user_results.result.legacy
              .profile_image_url_https,
          ),
          followingCount:
            viewerResults.data.viewer.user_results.result.legacy.friends_count,
          followersCount:
            viewerResults.data.viewer.user_results.result.legacy
              .followers_count,
          tweetsCount:
            viewerResults.data.viewer.user_results.result.legacy.statuses_count,
          likesCount:
            viewerResults.data.viewer.user_results.result.legacy
              .favourites_count,
        };
        return userInfo;
      } catch (e) {
        vm.log("graphqlGetViewerUser", ["error parsing response:", resp, e]);
        tries += 1;
        continue;
      }
    }
  }

  vm.log("graphqlGetViewerUser", "failed to get userInfo after 3 tries");
  return null;
}
