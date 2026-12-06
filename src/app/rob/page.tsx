import { fetchQuery } from "convex/nextjs";
import type { Metadata } from "next";
import { api } from "../../../convex/_generated/api";
import { today } from "../../../shared/rob";
import { RobTest } from "./rob-test";

export const metadata: Metadata = {
  title: "the rob test",
  description:
    "a grade from A to F every week, for the company and for me, on rob wachen’s rubric.",
  alternates: { canonical: "/rob" },
};

// Which weeks count as missed depends on the date, so this renders per request.
export const dynamic = "force-dynamic";

export default async function RobPage() {
  return <RobTest weeks={await fetchQuery(api.rob.list, {})} today={today()} />;
}
