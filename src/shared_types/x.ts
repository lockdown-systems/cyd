// X models

import type { PlatformJob } from "./common";

// status can be "pending", "running", "finished", "failed", "canceled"
export type XJob = PlatformJob & {
  jobType: string; // "login", "index", "archiveTweets", "deleteTweets", "deleteLikes", "downloadArchive"
  scheduledAt: Date;
};

export type XTweet = {
  id: number | null;
  username: string;
  tweetID: string; // id_str
  conversationID: string; // conversation_id_str
  createdAt: Date; // created_at
  likeCount: number; // favorite_count
  quoteCount: number; // quote_count
  replyCount: number; // reply_count
  retweetCount: number; // retweet_count
  isLiked: boolean; // favorited
  isRetweeted: boolean; // retweeted
  text: string; // full_text
  path: string; // "{username}/status/{tweetID}"
  addedToDatabaseAt: Date;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

export interface XUser {
  id: number | null;
  userID: string;
  name: string | null;
  screenName: string;
  profileImageDataURI: string | null;
}

// Other X types

export type XProgress = {
  currentJob: string;

  isIndexTweetsFinished: boolean;
  isIndexLikesFinished: boolean;
  isArchiveTweetsFinished: boolean;
  isArchiveLikesFinished: boolean;
  isIndexBookmarksFinished: boolean;
  isUnfollowEveryoneFinished: boolean;

  tweetsIndexed: number;
  retweetsIndexed: number;
  likesIndexed: number;
  unknownIndexed: number;

  totalTweetsToArchive: number;
  tweetsArchived: number;
  newTweetsArchived: number;

  totalLikesToArchive: number;
  likesArchived: number;

  totalBookmarksToIndex: number;
  bookmarksIndexed: number;

  totalTweetsToDelete: number;
  tweetsDeleted: number;

  totalRetweetsToDelete: number;
  retweetsDeleted: number;

  totalLikesToDelete: number;
  likesDeleted: number;

  totalBookmarksToDelete: number;
  bookmarksDeleted: number;

  accountsUnfollowed: number;

  totalTweetsToMigrate: number;
  migrateTweetsCount: number;
  migrateSkippedTweetsCount: number;
  migrateSkippedTweetsErrors: Record<string, string>;

  totalMigratedPostsToDelete: number;
  migrateDeletePostsCount: number;
  migrateDeleteSkippedPostsCount: number;

  errorsOccured: number;
};

export function emptyXProgress(): XProgress {
  return {
    currentJob: "",

    isIndexTweetsFinished: false,
    isIndexLikesFinished: false,
    isArchiveTweetsFinished: false,
    isArchiveLikesFinished: false,
    isIndexBookmarksFinished: false,
    isUnfollowEveryoneFinished: false,

    tweetsIndexed: 0,
    retweetsIndexed: 0,
    likesIndexed: 0,
    unknownIndexed: 0,

    totalTweetsToArchive: 0,
    tweetsArchived: 0,
    newTweetsArchived: 0,

    totalLikesToArchive: 0,
    likesArchived: 0,

    totalBookmarksToIndex: 0,
    bookmarksIndexed: 0,

    totalTweetsToDelete: 0,
    tweetsDeleted: 0,

    totalRetweetsToDelete: 0,
    retweetsDeleted: 0,

    totalLikesToDelete: 0,
    likesDeleted: 0,

    totalBookmarksToDelete: 0,
    bookmarksDeleted: 0,

    accountsUnfollowed: 0,

    totalTweetsToMigrate: 0,
    migrateTweetsCount: 0,
    migrateSkippedTweetsCount: 0,
    migrateSkippedTweetsErrors: {},

    totalMigratedPostsToDelete: 0,
    migrateDeletePostsCount: 0,
    migrateDeleteSkippedPostsCount: 0,

    errorsOccured: 0,
  };
}

export type XTweetItem = {
  id: string; // tweetID
  t: string; // text
  l: number; // likeCount
  r: number; // retweetCount
  d: string; // createdAt
  i: string[]; // image filenames
  v: string[]; // video filenames
  rt?: string; // retweetedTweetID, the post this one reposted
};

export type XTweetItemArchive = {
  url: string;
  username: string;
  tweetID: string;
  basename: string;
};

export type XArchiveStartResponse = {
  outputPath: string;
  items: XTweetItemArchive[];
};

export function emptyXArchiveStartResponse(): XArchiveStartResponse {
  return {
    outputPath: "",
    items: [],
  };
}

export type XRateLimitInfo = {
  isRateLimited: boolean;
  rateLimitReset: number;
};

export function emptyXRateLimitInfo(): XRateLimitInfo {
  return {
    isRateLimited: false,
    rateLimitReset: 0,
  };
}

// How long to wait out a rate limit X reports without saying when it lifts
export const DEFAULT_X_RATE_LIMIT_SECONDS = 900;

// Pause deletes when X says this many requests or fewer remain in the window
export const X_RATE_LIMIT_REMAINING_THRESHOLD = 2;

export type XIndexTimelineStats = {
  // Timeline responses recognized as one of X's timeline operations
  recognizedResponses: number;
  // Tweet entries found in those responses
  tweetEntries: number;
  // Tweet entries that produced a row in the database
  tweetsSaved: number;
  // GraphQL responses the proxy captured, whether or not they were
  // recognized. When Cyd sees posts on the page but zero of these, the
  // timeline requests never reached the parser at all.
  capturedResponses: number;
  // Operation names seen, after sanitizing to /^[A-Za-z0-9_]{1,64}$/ and
  // capping the list. "Seen but not recognized" is the fingerprint of X
  // changing the operation names again.
  seenOperations: string[];
};

export function emptyXIndexTimelineStats(): XIndexTimelineStats {
  return {
    recognizedResponses: 0,
    tweetEntries: 0,
    tweetsSaved: 0,
    capturedResponses: 0,
    seenOperations: [],
  };
}

export type XProgressInfo = {
  accountUUID: string;
  totalTweetsIndexed: number;
  totalTweetsArchived: number;
  totalRetweetsIndexed: number;
  totalLikesIndexed: number;
  totalBookmarksIndexed: number;
  totalUnknownIndexed: number;
  totalTweetsDeleted: number;
  totalRetweetsDeleted: number;
  totalLikesDeleted: number;
  totalBookmarksDeleted: number;
  totalConversationsDeleted: number;
  totalAccountsUnfollowed: number;
  totalTweetsMigratedToBluesky: number;
};

export function emptyXProgressInfo(): XProgressInfo {
  return {
    accountUUID: "",
    totalTweetsIndexed: 0,
    totalTweetsArchived: 0,
    totalRetweetsIndexed: 0,
    totalLikesIndexed: 0,
    totalBookmarksIndexed: 0,
    totalUnknownIndexed: 0,
    totalTweetsDeleted: 0,
    totalRetweetsDeleted: 0,
    totalLikesDeleted: 0,
    totalBookmarksDeleted: 0,
    totalConversationsDeleted: 0,
    totalAccountsUnfollowed: 0,
    totalTweetsMigratedToBluesky: 0,
  };
}

export type XDeleteTweetsStartResponse = {
  tweets: XTweetItem[];
};

export type XDatabaseStats = {
  tweetsSaved: number;
  tweetsDeleted: number;
  retweetsSaved: number;
  retweetsDeleted: number;
  likesSaved: number;
  likesDeleted: number;
  bookmarksSaved: number;
  bookmarksDeleted: number;
  accountsUnfollowed: number;
  tweetsMigratedToBluesky: number;
};

export function emptyXDatabaseStats(): XDatabaseStats {
  return {
    tweetsSaved: 0,
    tweetsDeleted: 0,
    retweetsSaved: 0,
    retweetsDeleted: 0,
    likesSaved: 0,
    likesDeleted: 0,
    bookmarksSaved: 0,
    bookmarksDeleted: 0,
    accountsUnfollowed: 0,
    tweetsMigratedToBluesky: 0,
  };
}

export type XDeleteReviewStats = {
  tweetsToDelete: number;
  retweetsToDelete: number;
  likesToDelete: number;
  bookmarksToDelete: number;
};

export function emptyXDeleteReviewStats(): XDeleteReviewStats {
  return {
    tweetsToDelete: 0,
    retweetsToDelete: 0,
    likesToDelete: 0,
    bookmarksToDelete: 0,
  };
}

export interface XImportArchiveResponse {
  status: string; // "success", "error"
  errorMessage: string;
  importCount: number;
  skipCount: number;
  updatedArchivePath?: string; // The updated path after directory rename for archive-only accounts
}

// Migration types

export type XMigrateTweetCounts = {
  totalTweetsCount: number;
  totalRetweetsCount: number;
  toMigrateTweets: XTweetItem[];
  cannotMigrateCount: number;
  alreadyMigratedTweets: XTweetItem[];
};

export function emptyXMigrateTweetCounts(): XMigrateTweetCounts {
  return {
    totalTweetsCount: 0,
    totalRetweetsCount: 0,
    toMigrateTweets: [],
    cannotMigrateCount: 0,
    alreadyMigratedTweets: [],
  };
}
