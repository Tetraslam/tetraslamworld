import { parseAdminIds } from "../../shared/home-content";

export const ADMIN_USER_IDS = parseAdminIds(
  process.env.NEXT_PUBLIC_ADMIN_USER_IDS,
  process.env.NEXT_PUBLIC_ADMIN_USER_ID,
);
export function isAdminUser(id: string | null | undefined) {
  return !!id && ADMIN_USER_IDS.includes(id);
}

// Every admin page, in the order the sidebar and the command menu list them.
export const ADMIN_PAGES = [
  ["/admin", "overview"],
  ["/admin/homepage", "homepage"],
  ["/admin/writing", "writing"],
  ["/admin/work", "work"],
  ["/admin/friends", "friends"],
  ["/admin/media", "media"],
  ["/admin/links", "links"],
  ["/admin/taste", "taste"],
  ["/admin/link-suggestions", "suggestions"],
  ["/admin/travel", "travel"],
  ["/admin/gallery", "gallery"],
  ["/admin/emails", "emails"],
  ["/admin/rob", "rob test"],
  ["/admin/wet-mode", "wet mode"],
] as const;
