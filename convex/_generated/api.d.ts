/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as comments from "../comments.js";
import type * as crons from "../crons.js";
import type * as emailList from "../emailList.js";
import type * as files from "../files.js";
import type * as friends from "../friends.js";
import type * as gallery from "../gallery.js";
import type * as homepage from "../homepage.js";
import type * as imageMigration from "../imageMigration.js";
import type * as lib_admin from "../lib/admin.js";
import type * as linkSuggestions from "../linkSuggestions.js";
import type * as links from "../links.js";
import type * as media from "../media.js";
import type * as pixelBoard from "../pixelBoard.js";
import type * as rob from "../rob.js";
import type * as robFields from "../robFields.js";
import type * as seeds_refresh2026 from "../seeds/refresh2026.js";
import type * as taste from "../taste.js";
import type * as tasteFields from "../tasteFields.js";
import type * as travel from "../travel.js";
import type * as users from "../users.js";
import type * as wetMode from "../wetMode.js";
import type * as work from "../work.js";
import type * as writingSchedule from "../writingSchedule.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  comments: typeof comments;
  crons: typeof crons;
  emailList: typeof emailList;
  files: typeof files;
  friends: typeof friends;
  gallery: typeof gallery;
  homepage: typeof homepage;
  imageMigration: typeof imageMigration;
  "lib/admin": typeof lib_admin;
  linkSuggestions: typeof linkSuggestions;
  links: typeof links;
  media: typeof media;
  pixelBoard: typeof pixelBoard;
  rob: typeof rob;
  robFields: typeof robFields;
  "seeds/refresh2026": typeof seeds_refresh2026;
  taste: typeof taste;
  tasteFields: typeof tasteFields;
  travel: typeof travel;
  users: typeof users;
  wetMode: typeof wetMode;
  work: typeof work;
  writingSchedule: typeof writingSchedule;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
