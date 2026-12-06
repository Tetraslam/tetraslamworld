import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import {
  addWeeks,
  isWeek,
  latestWeekAnywhere,
  trailingGrade,
  weekNumber,
  weekOf,
  weekRange,
  weekToGrade,
} from "../shared/rob";

const modules = Object.fromEntries(
  ["rob", "lib/admin"].map((name) => [
    `../convex/${name}.ts`,
    () => import(`../convex/${name}`),
  ]),
);
modules["../convex/_generated/server.js"] = () =>
  import("../convex/_generated/server.js");
modules["../convex/_generated/api.js"] = () =>
  import("../convex/_generated/api.js");
beforeEach(() => vi.stubEnv("ADMIN_USER_IDS", "admin-test"));
afterEach(() => vi.unstubAllEnvs());

const week = "2026-11-30";
const grades = {
  week,
  company: { grade: "C" as const, note: " signed a contract ", private: true },
  personal: { grade: "D" as const, note: "ran a 10k", private: false },
};

test("weeks are named by their Monday", () => {
  expect(weekOf("2026-12-05")).toBe(week);
  expect(weekOf("2026-12-06")).toBe(week);
  expect(weekOf("2026-12-07")).toBe("2026-12-07");
  expect(isWeek(week)).toBe(true);
  expect(isWeek("2026-12-01")).toBe(false);
  expect(isWeek("2026-02-30")).toBe(false);
  expect(isWeek("last week")).toBe(false);
  expect(addWeeks("2026-03-02", 2)).toBe("2026-03-16");
  expect(weekNumber(week)).toBe(49);
  expect(weekNumber("2026-12-28")).toBe(53);
  expect(weekNumber("2027-01-04")).toBe(1);
  expect(weekRange(week)).toBe("nov 30 – dec 6");
  expect(weekRange("2026-12-28", true)).toBe("dec 28 – jan 3, 2027");
  expect(weekRange("2026-12-07")).toBe("dec 7 – 13");
});

test("a week comes up for grading on its Saturday", () => {
  expect(weekToGrade("2026-12-04")).toBe("2026-11-23");
  expect(weekToGrade("2026-12-05")).toBe(week);
  expect(weekToGrade("2026-12-06")).toBe(week);
  expect(weekToGrade("2026-12-07")).toBe(week);
});

test("the trailing grade is the mean of the last eight weeks", () => {
  const run = (...letters: string[]) =>
    letters.map((grade, index) => ({
      week: addWeeks(week, index),
      company: { grade },
      personal: { grade: "F" },
    })) as Parameters<typeof trailingGrade>[0];
  expect(trailingGrade([], "company")).toBeNull();
  expect(trailingGrade(run("A", "C"), "company")).toBe("B");
  expect(trailingGrade(run("A", "C"), "personal")).toBe("F");
  // Only the eight most recent count, and only weeks before the one asked.
  expect(trailingGrade(run("A", ...Array(8).fill("D")), "company")).toBe("D");
  expect(trailingGrade(run("A", "F"), "company", addWeeks(week, 1))).toBe("A");
});

test("only the owner grades, and private notes stay private", async () => {
  const t = convexTest(schema, modules);
  await expect(t.mutation(api.rob.save, grades)).rejects.toThrow(
    /UNAUTHORIZED/,
  );
  const reader = t.withIdentity({ subject: "reader" });
  await expect(reader.mutation(api.rob.save, grades)).rejects.toThrow(
    /UNAUTHORIZED/,
  );
  await expect(reader.mutation(api.rob.remove, { week })).rejects.toThrow(
    /UNAUTHORIZED/,
  );
  await expect(reader.query(api.rob.listAll, {})).rejects.toThrow(
    /UNAUTHORIZED/,
  );

  const admin = t.withIdentity({ subject: "admin-test" });
  await admin.mutation(api.rob.save, grades);
  const shown = await reader.query(api.rob.list, {});
  expect(shown).toEqual([
    {
      week,
      company: { grade: "C", note: null },
      personal: { grade: "D", note: "ran a 10k" },
    },
  ]);
  expect(JSON.stringify(shown)).not.toContain("contract");
  expect((await admin.query(api.rob.listAll, {}))[0].company).toEqual({
    grade: "C",
    note: "signed a contract",
    private: true,
  });
});

test("a week is graded once, and regrading replaces it", async () => {
  const t = convexTest(schema, modules);
  const admin = t.withIdentity({ subject: "admin-test" });
  await admin.mutation(api.rob.save, grades);
  await admin.mutation(api.rob.save, {
    ...grades,
    company: { grade: "B", note: "it closed", private: false },
  });
  const weeks = await t.query(api.rob.list, {});
  expect(weeks).toHaveLength(1);
  expect(weeks[0].company).toEqual({ grade: "B", note: "it closed" });
  await admin.mutation(api.rob.remove, { week });
  expect(await t.query(api.rob.list, {})).toEqual([]);
});

test("grades need a real week and a note", async () => {
  const t = convexTest(schema, modules);
  const admin = t.withIdentity({ subject: "admin-test" });
  const save = (changes: object) =>
    admin.mutation(api.rob.save, { ...grades, ...changes });
  await expect(save({ week: "2026-12-01" })).rejects.toThrow(/INVALID_WEEK/);
  await expect(
    save({ week: addWeeks(latestWeekAnywhere(), 1) }),
  ).rejects.toThrow(/INVALID_WEEK/);
  await expect(
    save({ personal: { grade: "D", note: "  ", private: false } }),
  ).rejects.toThrow(/INVALID_NOTE/);
  await expect(
    save({ personal: { grade: "D", note: "x".repeat(281), private: false } }),
  ).rejects.toThrow(/INVALID_NOTE/);
  await expect(
    save({ personal: { grade: "G", note: "hm", private: false } }),
  ).rejects.toThrow();
  expect(await t.query(api.rob.list, {})).toEqual([]);
});
