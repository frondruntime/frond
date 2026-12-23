// Printed by docs/public/work/server-data.md.
import { Frond } from "@frondruntime/core";
import { Box, Computed } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

interface Task {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
}

/** The task server did not answer. */
class Unreachable extends Frond.Failure.Tagged("Unreachable")({
  recovery: "retry",
  report: "expected",
}) {}

// How the app reaches the task server. The host and each test provide it.
interface TaskServer {
  readonly list: () => Effect.Effect<ReadonlyArray<Task>, Unreachable>;
  readonly complete: (id: string) => Effect.Effect<void, Unreachable>;
}

const TaskServer = Context.Reference<TaskServer>("app/TaskServer", {
  defaultValue: () => {
    throw new Error("app/TaskServer is not provided: provide it around Frond.Runtime.start");
  },
});

// #region load
class Tasks extends Frond.Node(
  {
    name: "Tasks",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{
      $rows: Box<ReadonlyArray<Task>>;
      $open: Computed<number>;
    }>(),
    // Stale when the app marks it, so a change made anywhere can say the list is out of date.
    resultValidity: { policy: "manual" },
  },
  {
    // The acquire's timeout bounds the request: no `Frond.timeout` inside.
    acquire: Frond.Acquire(
      function* (context) {
        const rows = yield* (yield* TaskServer).list();
        const $rows = Box.make(context.realm, rows);
        // Derived from the rows, never a second copy kept in step.
        const $open = Computed.make(context.realm, (read) =>
          read($rows).reduce((count, task) => (task.done ? count : count + 1), 0)
        );
        return { $rows, $open };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const rows = yield* (yield* TaskServer).list();
        context.update((_read, write) => write(context.result.$rows, rows));
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
// #endregion

// #region change
class TaskActions extends Frond.Node(
  {
    name: "TaskActions",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<void>(),
    dependencies: Frond.Dependencies(() => ({ tasks: Frond.Dependency.on(Tasks) })),
  },
  {
    acquire: Frond.Acquire(function* () {}, { timeout: "unbounded" }),
    operations: {
      complete: Frond.Operation(
        function* (context, id: string) {
          // A request that failed or never answered may still have written, so the list is
          // marked stale in every case, and the next read of `Tasks` asks the server again.
          yield* (yield* TaskServer)
            .complete(id)
            .pipe(Effect.ensuring(context.dependencies.tasks.validity.invalidate));
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

// #endregion

export { type Task, TaskActions, TaskServer, Tasks, Unreachable };
