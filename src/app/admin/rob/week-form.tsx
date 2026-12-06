"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { type FormEvent, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import {
  GRADE_NAMES,
  GRADES,
  type Grade,
  NOTE_LIMIT,
  type RobEntry,
  type RobWeek,
  RUBRIC,
  TRACKS,
  type Track,
  trailingGrade,
  weekRange,
} from "../../../../shared/rob";
import rob from "../../rob/rob.module.css";
import styles from "./form.module.css";

type Draft = Omit<RobEntry, "grade"> & { grade: Grade | null };
const blank: Draft = { grade: null, note: "", private: false };

function TrackFields({
  track,
  draft,
  trailing,
  onChange,
}: {
  track: Track;
  draft: Draft;
  trailing: Grade | null;
  onChange: (draft: Draft) => void;
}) {
  return (
    <fieldset className={styles.track}>
      <legend>
        {track}
        {trailing && <span>averaging {trailing} over the last 8 weeks</span>}
      </legend>
      <div className={styles.grades}>
        {GRADES.map((grade) => (
          <label key={grade} title={GRADE_NAMES[grade]}>
            <input
              type="radio"
              name={`${track}-grade`}
              value={grade}
              checked={draft.grade === grade}
              onChange={() => onChange({ ...draft, grade })}
              required
            />
            <span className={rob.cell} data-grade={grade}>
              {grade}
            </span>
          </label>
        ))}
      </div>
      <p className={styles.meaning}>
        {draft.grade && (
          <>
            <strong>{GRADE_NAMES[draft.grade]}.</strong>{" "}
            {RUBRIC[track][draft.grade]}
          </>
        )}
      </p>
      <input
        type="text"
        aria-label={`what happened, ${track}`}
        placeholder="what happened"
        value={draft.note}
        onChange={(event) => onChange({ ...draft, note: event.target.value })}
        maxLength={NOTE_LIMIT}
        required
      />
      <label className={styles.keepPrivate}>
        <input
          type="checkbox"
          checked={draft.private}
          onChange={(event) =>
            onChange({ ...draft, private: event.target.checked })
          }
        />
        keep this line private
      </label>
    </fieldset>
  );
}

export function WeekForm({
  week,
  saved,
  weeks,
}: {
  week: string;
  saved: RobWeek<RobEntry> | undefined;
  weeks: Array<RobWeek<RobEntry>>;
}) {
  const save = useMutation(api.rob.save);
  const remove = useMutation(api.rob.remove);
  const [drafts, setDrafts] = useState<Record<Track, Draft>>({
    company: saved?.company ?? blank,
    personal: saved?.personal ?? blank,
  });
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setStatus("");
    try {
      await action();
      setStatus(done);
    } catch (error) {
      setStatus(
        error instanceof ConvexError && typeof error.data?.message === "string"
          ? error.data.message
          : "couldn’t save. your draft is still here; try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const { company, personal } = drafts;
    const grades = [company.grade, personal.grade];
    if (!grades[0] || !grades[1]) return;
    const entries = {
      company: { ...company, grade: grades[0] },
      personal: { ...personal, grade: grades[1] },
    };
    void run(() => save({ week, ...entries }), "saved.");
  }
  return (
    <form onSubmit={submit}>
      {TRACKS.map((track) => (
        <TrackFields
          key={track}
          track={track}
          draft={drafts[track]}
          trailing={trailingGrade(weeks, track, week)}
          onChange={(draft) => {
            setDrafts({ ...drafts, [track]: draft });
            setStatus("");
          }}
        />
      ))}
      <div className={styles.actions}>
        <button type="submit" className="text-action" disabled={busy}>
          {busy ? "saving…" : saved ? "save changes" : "grade this week"}
        </button>
        {saved && (
          <button
            type="button"
            className="text-action"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove the grades for ${weekRange(week)}?`))
                void run(() => remove({ week }), "");
            }}
          >
            remove this week
          </button>
        )}
      </div>
      <output className={styles.status}>{status}</output>
    </form>
  );
}
