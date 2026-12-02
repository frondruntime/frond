import { type ReactNode, useState } from "react";
import admissions from "../../landing/fixtures/admissions.json";
import { CallTimeline, type Lane, laneEnd, usePlayhead } from "./CallTimeline";

// Four runs of `Room.join` on a test runtime (`landing/demoRuns.ts`), one per admission: `join` is
// called twice at once with the same input. The site's fixture test holds each run to a fresh one.
// The lanes come from the run: a call the runtime ran is a `CallStarted` and its `CallEnded`, at
// the test clock's times; a second call with no job of its own was refused or joined the first,
// which its caller's answer says.

type Run = (typeof admissions)[number];
type Answer = Run["first"];

/** What a second call does while the first is in flight, as the docs' operations page states it. */
const meaning: Readonly<Record<string, string>> = {
  queue: "Waits its turn.",
  reject: "Is refused.",
  join: "Joins the call in flight when made with the same input, and queues otherwise.",
  latest:
    "Supersedes the call in flight, whose signal aborts, unless made with the same input, which joins it.",
};

const answerText = (answer: Answer): string =>
  "reason" in answer && typeof answer.reason === "string" ? answer.reason : answer._tag;

interface Job {
  readonly from: number;
  readonly to: number;
}

// The calls the runtime ran, in order, at their clock times from the run's first event.
const jobsOf = (run: Run): ReadonlyArray<Job> => {
  const origin = run.events[0]?.at ?? 0;
  return run.events
    .filter((event) => event._tag === "CallStarted")
    .map((started) => ({
      from: started.at - origin,
      to:
        (run.events.find((event) => event._tag === "CallEnded" && event.job === started.job)?.at ??
          started.at) - origin,
    }));
};

const lanesOf = (run: Run): ReadonlyArray<Lane> => {
  const [first, second] = jobsOf(run);
  if (first === undefined) return [];
  const firstLane: Lane = {
    label: "first call",
    segments: [{ kind: "run", from: first.from, to: first.to }],
    answer: answerText(run.first),
  };
  const secondAnswer = answerText(run.second);
  if (second !== undefined) {
    return [
      firstLane,
      {
        label: "second call",
        segments: [
          { kind: "wait", from: first.from, to: second.from },
          { kind: "run", from: second.from, to: second.to },
        ],
        answer: secondAnswer,
      },
    ];
  }
  if (run.second._tag === "Interrupted") {
    return [
      firstLane,
      { label: "second call", segments: [], refusedAt: first.from, answer: secondAnswer },
    ];
  }
  return [
    firstLane,
    {
      label: "second call",
      segments: [{ kind: "joined", from: first.from, to: first.to }],
      answer: secondAnswer,
    },
  ];
};

// One axis for every run, so the tabs compare: as long as the longest run.
const scale = Math.max(
  ...admissions.map((run) => Math.max(...lanesOf(run).map((lane) => laneEnd(lane))))
);
const ticks = [0, scale / 2, scale];

// Real milliseconds per clock millisecond.
const slowdown = 9;

/** What the run shows, said under the admission's meaning. */
const notes: Readonly<Record<string, string>> = {
  queue: "Two requests, one after the other.",
  reject: "One request. The second caller is told at once.",
  join: "One request answers both callers.",
  latest: "Same input, so the second call joins: one request. A new input would supersede it.",
};

/**
 * The admissions demo: a tab per admission, a run button, and the two callers on a timeline.
 * `children` holds the operation's options line once per admission, highlighted at build time,
 * each marked `data-admission`; the widget shows the selected one.
 */
export function AdmissionsIsland({ children }: { readonly children?: ReactNode }) {
  const [admission, setAdmission] = useState("join");
  const { time, playing, play, reset } = usePlayhead(slowdown);
  const run = admissions.find((entry) => entry.admission === admission);
  if (run === undefined) return null;
  const lanes = lanesOf(run);
  const end = Math.max(...lanes.map((lane) => laneEnd(lane)));
  const played = time !== undefined && time >= end && !playing;

  return (
    <div className="frond-widget call-demo" data-admission={admission}>
      <header className="call-demo-head">
        <div className="call-demo-heading">
          <p className="call-demo-title">
            Room.join <span>admission: "{admission}"</span>
          </p>
        </div>
        <div className="call-demo-controls">
          <fieldset className="call-demo-tabs">
            <legend className="visually-hidden">Admission</legend>
            {admissions.map((entry) => (
              <button
                key={entry.admission}
                type="button"
                className="call-demo-tab"
                aria-pressed={entry.admission === admission}
                disabled={playing}
                onClick={() => {
                  setAdmission(entry.admission);
                  reset();
                }}
              >
                {entry.admission}
              </button>
            ))}
          </fieldset>
          <button
            type="button"
            className="call-demo-run"
            disabled={playing}
            onClick={() => play(end)}
          >
            {/* Both labels share one cell, the other hidden: the button is as wide as the
                longer, so the tabs beside it don't move after a run. */}
            <span className="call-demo-run-labels">
              <span className={played ? "" : "is-shown"}>run</span>
              <span className={played ? "is-shown" : ""}>run again</span>
            </span>
          </button>
        </div>
      </header>
      {/* Every admission's text in one cell, the others hidden: the row is as tall as the
          longest, so switching tabs moves nothing. */}
      <div className="call-demo-meaning">
        {admissions.map((entry) => (
          <p
            key={entry.admission}
            className={entry.admission === admission ? "is-selected" : ""}
            aria-hidden={entry.admission !== admission}
          >
            {meaning[entry.admission]} {notes[entry.admission]}
          </p>
        ))}
      </div>
      <CallTimeline lanes={lanes} scale={scale} ticks={ticks} time={time} />
      <div className="call-demo-code">{children}</div>
    </div>
  );
}
