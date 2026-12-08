import type { XViewModel } from "../view_model";
import { sendXDeleteMutation } from "./operations";
import type { XDeleteMutationResult } from "../graphql";

/**
 * Delete a single like (unfavorite) via GraphQL API
 * @returns What the page saw (status, rate-limit headers, body shape)
 */
export async function deleteLikeItem(
  vm: XViewModel,
  ct0: string,
  tweetId: string,
): Promise<XDeleteMutationResult> {
  return await sendXDeleteMutation(vm, ct0, "UnfavoriteTweet", {
    tweet_id: tweetId,
  });
}

/**
 * Delete a single bookmark via GraphQL API
 * @returns What the page saw (status, rate-limit headers, body shape)
 */
export async function deleteBookmarkItem(
  vm: XViewModel,
  ct0: string,
  tweetId: string,
): Promise<XDeleteMutationResult> {
  return await sendXDeleteMutation(vm, ct0, "DeleteBookmark", {
    tweet_id: tweetId,
  });
}
