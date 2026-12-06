import { PageHeader } from "@/components/page-header";
import {
  addWeeks,
  GRADE_NAMES,
  GRADES,
  type PublicRobEntry,
  ROB_TEST_URL,
  type RobWeek,
  RUBRIC,
  TRACKS,
  trailingGrade,
  weekNumber,
  weekOf,
  weekRange,
  weeksBetween,
} from "../../../shared/rob";
import styles from "./rob.module.css";

const YEAR = 52;
// Tallies and averages say nothing until there are a few weeks behind them.
const ENOUGH_WEEKS = 4;

function Entry({ track, entry }: { track: string; entry: PublicRobEntry }) {
  return (
    <>
      <dt>{track}</dt>
      <dd>
        <span className={styles.cell} data-grade={entry.grade}>
          {entry.grade}
        </span>
        {entry.note ?? <span className={styles.private}>kept private</span>}
      </dd>
    </>
  );
}

export function RobTest({ weeks, today }: { weeks: RobWeek[]; today: string }) {
  const graded = new Map(weeks.map((entry) => [entry.week, entry]));
  const first = weeks[0]?.week;
  const current = weekOf(today);
  // The strip always ends on a whole year, so it has its shape from week one.
  const slots = first
    ? Math.ceil((weeksBetween(first, current) + 1) / YEAR) * YEAR
    : 0;
  return (
    <div className="max-w-3xl mx-auto px-4 py-12">
      <PageHeader title="the rob test" />
      <p className={styles.lede}>
        every week gets a grade from A to F, once for the company and once for
        me, on{" "}
        <a href={ROB_TEST_URL} target="_blank" rel="noopener noreferrer">
          rob wachen’s rubric
        </a>
        . each grade comes with a line saying what earned it.
      </p>

      {first ? (
        <>
          <ol className={styles.strip}>
            {Array.from({ length: slots }, (_, index) => {
              const week = addWeeks(first, index);
              const entry = graded.get(week);
              const label = `week ${weekNumber(week)}, ${weekRange(week, true)}`;
              if (entry)
                return (
                  <li key={week}>
                    <a
                      href={`#${week}`}
                      title={`${label}: company ${entry.company.grade}, personal ${entry.personal.grade}`}
                    >
                      {TRACKS.map((track) => (
                        <span
                          key={track}
                          className={styles.cell}
                          data-grade={entry[track].grade}
                        >
                          {entry[track].grade}
                        </span>
                      ))}
                    </a>
                  </li>
                );
              const state = week < current ? "missed" : "ahead";
              return (
                <li
                  key={week}
                  title={state === "missed" ? `${label}: not graded` : label}
                >
                  <span className={styles.cell} data-state={state} />
                  <span className={styles.cell} data-state={state} />
                </li>
              );
            })}
          </ol>
          <p className={styles.caption}>
            one column a week, from {weekRange(first, true)}. company on top,
            personal below.
          </p>

          {weeks.length >= ENOUGH_WEEKS && (
            <table className={styles.tally}>
              <caption>how often each grade has come up</caption>
              <thead>
                <tr>
                  <td />
                  {GRADES.map((grade) => (
                    <th key={grade} scope="col">
                      {grade}
                    </th>
                  ))}
                  <th scope="col">last 8 avg</th>
                </tr>
              </thead>
              <tbody>
                {TRACKS.map((track) => (
                  <tr key={track}>
                    <th scope="row">{track}</th>
                    {GRADES.map((grade) => {
                      const count = weeks.filter(
                        (entry) => entry[track].grade === grade,
                      ).length;
                      return (
                        <td key={grade} data-empty={count === 0 || undefined}>
                          {count}
                        </td>
                      );
                    })}
                    <td>{trailingGrade(weeks, track)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className={styles.log}>
            {weeks.toReversed().map((entry) => (
              <section key={entry.week} id={entry.week}>
                <h2>
                  {weekRange(entry.week, true)}
                  <span>week {weekNumber(entry.week)}</span>
                </h2>
                <dl>
                  {TRACKS.map((track) => (
                    <Entry key={track} track={track} entry={entry[track]} />
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </>
      ) : (
        <p className={styles.caption}>no weeks graded yet.</p>
      )}

      <details className={styles.rubric}>
        <summary>the rubric</summary>
        {TRACKS.map((track) => (
          <section key={track}>
            <h2>{track}</h2>
            <dl>
              {GRADES.map((grade) => (
                <div key={grade}>
                  <dt>
                    <span className={styles.cell} data-grade={grade}>
                      {grade}
                    </span>
                    {GRADE_NAMES[grade]}
                  </dt>
                  <dd>{RUBRIC[track][grade]}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </details>
    </div>
  );
}
