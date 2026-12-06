import { ConvexError, v } from "convex/values";
import {
  isWeek,
  latestWeekAnywhere,
  NOTE_LIMIT,
  type RobEntry,
  TRACKS,
} from "../shared/rob";
import { mutation, query } from "./_generated/server";
import { requireAdmin } from "./lib/admin";
import { robEntry } from "./robFields";

// Grades are public. A note marked private never leaves this function.
const forVisitors = ({ grade, note, private: hidden }: RobEntry) => ({
  grade,
  note: hidden ? null : note,
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const weeks = await ctx.db.query("robWeeks").withIndex("by_week").collect();
    return weeks.map(({ week, company, personal }) => ({
      week,
      company: forVisitors(company),
      personal: forVisitors(personal),
    }));
  },
});

export const listAll = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const weeks = await ctx.db.query("robWeeks").withIndex("by_week").collect();
    return weeks.map(({ week, company, personal, updatedAt }) => ({
      week,
      company,
      personal,
      updatedAt,
    }));
  },
});

export const save = mutation({
  args: { week: v.string(), company: robEntry, personal: robEntry },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    if (!isWeek(args.week) || args.week > latestWeekAnywhere())
      throw new ConvexError({
        code: "INVALID_WEEK",
        message: "A week is named by its Monday and has to have started.",
      });
    const entries = { company: args.company, personal: args.personal };
    for (const track of TRACKS) {
      const note = entries[track].note.trim();
      if (!note || note.length > NOTE_LIMIT)
        throw new ConvexError({
          code: "INVALID_NOTE",
          message: `Each grade needs a line saying what happened, up to ${NOTE_LIMIT} characters.`,
        });
      entries[track] = { ...entries[track], note };
    }
    const existing = await ctx.db
      .query("robWeeks")
      .withIndex("by_week", (q) => q.eq("week", args.week))
      .unique();
    const fields = { ...entries, updatedAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert("robWeeks", { week: args.week, ...fields });
  },
});

export const remove = mutation({
  args: { week: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const existing = await ctx.db
      .query("robWeeks")
      .withIndex("by_week", (q) => q.eq("week", args.week))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});
