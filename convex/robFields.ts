import { v } from "convex/values";

export const robEntry = v.object({
  grade: v.union(
    v.literal("A"),
    v.literal("B"),
    v.literal("C"),
    v.literal("D"),
    v.literal("E"),
    v.literal("F"),
  ),
  note: v.string(),
  private: v.boolean(),
});
