/**
 * One runtime event as a demo's fixture holds it: the fields of `Frond.RuntimeEvent` the log
 * prints. A node event names its node and instance; a workflow event names its workflow.
 */
export interface LoggedEvent {
  readonly seq: number;
  readonly _tag: string;
  readonly node?: string;
  readonly instance?: number;
  readonly workflow?: string;
  readonly call?: string;
  readonly end?: string;
  readonly reason?: string;
}

const subjectOf = (event: LoggedEvent): string =>
  event.node === undefined ? (event.workflow ?? "") : `${event.node} #${event.instance}`;

// How the event's work ended, why its incarnation ended, or the call it started.
const detailOf = (event: LoggedEvent): string =>
  event.end ?? event.reason ?? (event._tag === "CallStarted" ? (event.call ?? "") : "");

const detailClass = (event: LoggedEvent): string =>
  event.end === "Failure" || event.end === "Defect"
    ? "event-log-detail is-failed"
    : "event-log-detail";

/**
 * The tail of a run's events, one row each: its `seq`, its tag, the node and instance (or the
 * workflow) it is about, and how it ended. The log keeps `rows` rows, so the demo around it never
 * changes height: older events scroll off the top. Before the first event, `idle` names what starts
 * the run and the rows under it show the run's first events, dimmed and hidden from assistive
 * technology, so the log is never an empty box.
 */
export function EventLog({
  events,
  shown,
  rows = 5,
  idle,
}: {
  readonly events: ReadonlyArray<LoggedEvent>;
  /** How many of `events` have happened so far. */
  readonly shown: number;
  readonly rows?: number;
  readonly idle: string;
}) {
  const tail = events.slice(Math.max(0, shown - rows), shown);
  const newest = tail.at(-1);
  const preview = tail.length === 0 ? events.slice(0, idle === "" ? rows : rows - 1) : [];
  return (
    <div
      className="event-log"
      role="log"
      aria-label="Runtime events"
      style={{ minHeight: `calc(${rows} * var(--event-log-row))` }}
    >
      {tail.length === 0 && idle !== "" ? <p className="event-log-idle">{idle}</p> : null}
      {preview.map((event) => (
        <p key={event.seq} className="event-log-row is-pending" aria-hidden="true">
          <EventCells event={event} />
        </p>
      ))}
      {tail.map((event) => (
        <p
          key={event.seq}
          className={event === newest ? "event-log-row is-newest" : "event-log-row"}
        >
          <EventCells event={event} />
        </p>
      ))}
    </div>
  );
}

// One event's cells: its `seq`, its tag, its subject, and its detail.
function EventCells({ event }: { readonly event: LoggedEvent }) {
  return (
    <>
      <span className="event-log-seq">{event.seq}</span>
      <span className="event-log-tag">{event._tag}</span>
      <span className="event-log-subject">{subjectOf(event)}</span>
      <span className={detailClass(event)}>{detailOf(event)}</span>
    </>
  );
}
