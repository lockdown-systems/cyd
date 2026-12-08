import type { XViewModel } from "./view_model";
import { X_AUTHORIZATION_HEADER } from "./types";
import type { XUserInfo, XViewerResults } from "../../types_x";
import { sanitizeDiagnosticString } from "../../../../shared/diagnostics";

// What the delete mutation observed. Requests run inside the webview, so the
// only way to know what X returned is to bring it back out of the page. X can
// answer 5xx with a JSON error body, and its rate-limit headers are the only
// signal distinguishing "slow down" from "broken"; capture both, but never
// the body itself — only its shape.
export interface XDeleteMutationResult {
  // HTTP status, or 0 if the fetch itself failed (offline, timeout, blocked)
  status: number;
  rateLimitRemaining: number | null;
  rateLimitReset: number | null;
  retryAfter: number | null;
  // Top-level keys of the JSON response body, or null if it was not JSON
  bodyKeys: string[] | null;
  // Numeric X error codes from errors[].code, if any (never the messages)
  errorCodes: number[] | null;
  // True when the fetch threw (no response at all)
  networkError: boolean;
}

const EMPTY_MUTATION_RESULT: XDeleteMutationResult = {
  status: 0,
  rateLimitRemaining: null,
  rateLimitReset: null,
  retryAfter: null,
  bodyKeys: null,
  errorCodes: null,
  networkError: true,
};

// The webview can hand back anything; normalize whatever it returns into the
// shape the reports expect.
export function normalizeDeleteMutationResult(
  raw: unknown,
): XDeleteMutationResult {
  if (typeof raw === "number") {
    // Legacy/mocked shape: a bare status code
    return { ...EMPTY_MUTATION_RESULT, status: raw, networkError: raw === 0 };
  }
  if (raw === null || typeof raw !== "object") {
    return { ...EMPTY_MUTATION_RESULT };
  }
  const value = raw as Record<string, unknown>;
  const num = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const status = num(value.status);
  return {
    status: status ?? 0,
    rateLimitRemaining: num(value.rateLimitRemaining),
    rateLimitReset: num(value.rateLimitReset),
    retryAfter: num(value.retryAfter),
    bodyKeys: Array.isArray(value.bodyKeys)
      ? value.bodyKeys
          .filter((k): k is string => typeof k === "string")
          .slice(0, 25)
          .map((k) => sanitizeDiagnosticString(k, 80))
      : null,
    errorCodes: Array.isArray(value.errorCodes)
      ? value.errorCodes
          .map((c) => Number(c))
          .filter((n) => Number.isFinite(n))
          .slice(0, 10)
      : null,
    networkError: value.networkError === true,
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
  const raw: unknown = await vm.getWebview()?.executeJavaScript(`
            (async () => {
                const transactionID = [...crypto.getRandomValues(new Uint8Array(95))].map((x, i) => (i = x / 255 * 61 | 0, String.fromCharCode(i + (i > 9 ? i > 35 ? 61 : 55 : 48)))).join('');
                try {
                    const response = await fetch('${url}', {
                        "headers": {
                            "authorization": "${X_AUTHORIZATION_HEADER}",
                            "content-type": "application/json",
                            "x-client-transaction-id": transactionID,
                            "x-csrf-token": '${ct0}',
                            "x-twitter-active-user": "yes",
                            "x-twitter-auth-type": "OAuth2Session"
                        },
                        "referrer": '${referrer}',
                        "referrerPolicy": "strict-origin-when-cross-origin",
                        "body": '${body}',
                        "method": "POST",
                        "mode": "cors",
                        "credentials": "include",
                        "signal": AbortSignal.timeout(5000)
                    })
                    const header = (name) => {
                        const value = response.headers.get(name);
                        const parsed = value === null ? NaN : Number(value);
                        return Number.isFinite(parsed) ? parsed : null;
                    };
                    let bodyKeys = null;
                    let errorCodes = null;
                    try {
                        const text = await response.text();
                        const parsed = JSON.parse(text);
                        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            bodyKeys = Object.keys(parsed).slice(0, 25);
                            if (Array.isArray(parsed.errors)) {
                                errorCodes = parsed.errors
                                    .map((entry) => Number(entry && entry.code))
                                    .filter((code) => Number.isFinite(code))
                                    .slice(0, 10);
                            }
                        }
                    } catch {
                        // Body wasn't JSON; the status and headers still tell the story
                    }
                    return {
                        status: response.status,
                        rateLimitRemaining: header('x-rate-limit-remaining'),
                        rateLimitReset: header('x-rate-limit-reset'),
                        retryAfter: header('retry-after'),
                        bodyKeys: bodyKeys,
                        errorCodes: errorCodes,
                        networkError: false
                    };
                } catch (e) {
                    return {
                        status: 0,
                        rateLimitRemaining: null,
                        rateLimitReset: null,
                        retryAfter: null,
                        bodyKeys: null,
                        errorCodes: null,
                        networkError: true
                    };
                }
            })();
        `);
  return normalizeDeleteMutationResult(raw);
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
