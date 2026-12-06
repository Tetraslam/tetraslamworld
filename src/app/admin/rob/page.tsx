"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import {
  addWeeks,
  TRACKS,
  today,
  weekNumber,
  weekOf,
  weekRange,
  weekToGrade,
} from "../../../../shared/rob";
import rob from "../../rob/rob.module.css";
import styles from "./form.module.css";
import { WeekForm } from "./week-form";

export default function AdminRobPage() {
  const { isAuthenticated } = useConvexAuth();
  const weeks = useQuery(api.rob.listAll, isAuthenticated ? {} : "skip");
  const [week, setWeek] = useState(() => weekToGrade());
  const saved = weeks?.find((entry) => entry.week === week);
  return (
    <div className={styles.form}>
      <div className={styles.formHeader}>
        <h1>the rob test</h1>
        <a href="/rob" target="_blank" rel="noreferrer" className="text-action">
          view page ↗
        </a>
      </div>
      <div className={styles.weekPicker}>
        <button
          type="button"
          className="text-action"
          onClick={() => setWeek(addWeeks(week, -1))}
        >
          ← earlier
        </button>
        <strong>{weekRange(week, true)}</strong>
        <span>week {weekNumber(week)}</span>
        <button
          type="button"
          className="text-action"
          onClick={() => setWeek(addWeeks(week, 1))}
          disabled={week >= weekOf(today())}
        >
          later →
        </button>
      </div>
      {weeks ? (
        // Remounting on a new week or a fresh save resets the draft to what
        // is stored, so the form never shows one week's notes under another.
        <WeekForm
          key={`${week}:${saved?.updatedAt ?? "new"}`}
          week={week}
          saved={saved}
          weeks={weeks}
        />
      ) : (
        <output className={styles.status}>loading saved weeks…</output>
      )}
      {weeks && weeks.length > 0 && (
        <ol className={styles.past} reversed>
          {weeks.toReversed().map((entry) => (
            <li key={entry.week}>
              {TRACKS.map((track) => (
                <span
                  key={track}
                  className={rob.cell}
                  data-grade={entry[track].grade}
                >
                  {entry[track].grade}
                </span>
              ))}
              <button
                type="button"
                className="text-action"
                onClick={() => setWeek(entry.week)}
                aria-current={entry.week === week || undefined}
              >
                {weekRange(entry.week, true)}
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
