// An Effect UI component over the Frond node. Frond's reads and operations are Effects, so a
// Query and a Command call them directly; the only bridge is from Sorus boxes to a Stream.
import { Command, Component, Query, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Program } from "@frondruntime/sorus-effect";
import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Counter } from "./Counter.ts";
import { FrondRuntime } from "./FrondRuntime.ts";

const CounterArgs = { counterId: Schema.String };

/**
 * The counter's value as the page shows it. A Frond result holds Sorus boxes, which no Schema
 * serializes, so the query answers plain data projected from them.
 */
const CounterValue = Schema.Struct({ count: Schema.Number });

/**
 * The counter's value while the page watches it. Each round reads the node, which starts an
 * acquire when it has no incarnation, then follows that incarnation's count box until the node's
 * state leaves it, as an evict does. The next round's read starts a new incarnation.
 */
export class WatchCounter extends Query.StreamService<WatchCounter>()("counters/WatchCounter", {
  args: CounterArgs,
  success: CounterValue,
  error: Schema.String,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { runtime } = yield* FrondRuntime;
      return ({ counterId }) => {
        const handle = runtime.handle(Counter, { counterId });
        const round = Stream.unwrap(
          handle.read.pipe(
            // An evict while the acquire runs interrupts this read; the next read starts anew.
            Effect.retry({
              while: (error) => error._tag === "Interrupted" && error.reason === "Evicted",
            }),
            Effect.mapError((error) => `read failed: ${error._tag}`),
            Effect.map((instance) => {
              const left = Program.changes(handle.state).pipe(
                Stream.filter((state) => !(state._tag === "Ready" && state.value === instance)),
                Stream.runHead
              );
              return Program.changes(instance.result.$count).pipe(
                Stream.map((count) => ({ count })),
                Stream.interruptWhen(left)
              );
            })
          )
        );
        return Stream.forever(round);
      };
    })
  );
}

/** Each incarnation's start and end, as the counters wrote them to the runtime's journal. */
export class WatchJournal extends Query.StreamService<WatchJournal>()("counters/WatchJournal", {
  success: Schema.Array(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { $journal } = yield* FrondRuntime;
      return () => Program.changes($journal);
    })
  );
}

export const CounterPanelMessage = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  ClickedEvict: {},
  SucceededIncrement: { count: Schema.Number },
  FailedIncrement: { reason: Schema.String },
});

/** Calls the node's operation; its write reaches the page through `WatchCounter`, not this. */
export class Increment extends Command.Service<Increment>()("counters/Increment", {
  args: CounterArgs,
  success: CounterPanelMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { runtime } = yield* FrondRuntime;
      return ({ counterId }) =>
        runtime
          .handle(Counter, { counterId })
          .operations.increment()
          .pipe(
            Effect.match({
              onSuccess: (count) => CounterPanelMessage.SucceededIncrement({ count }),
              onFailure: (error) => CounterPanelMessage.FailedIncrement({ reason: error._tag }),
            })
          );
    })
  );
}

/** Ends the node's incarnation. Silent: the page sees the end through `WatchCounter`. */
export class Evict extends Command.Service<Evict>()("counters/Evict", {
  args: CounterArgs,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { runtime } = yield* FrondRuntime;
      return ({ counterId }) => runtime.handle(Counter, { counterId }).evict;
    })
  );
}

export const CounterPanelNoDeps = Html.component({
  name: "CounterPanel",
  props: Schema.Struct({ counterId: Schema.String }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: CounterPanelMessage,
  queries: {
    counter: { query: WatchCounter, args: ({ props }) => ({ counterId: props.counterId }) },
    journal: { query: WatchJournal, args: () => ({}) },
  },
}).make({
  init: () => ({ error: null }),
  update: ($, message) =>
    CounterPanelMessage.match(message, {
      ClickedIncrement: () =>
        $.evolve({ error: null }).run(Increment.make({ counterId: $.props.counterId })),
      ClickedEvict: () => $.run(Evict.make({ counterId: $.props.counterId })),
      SucceededIncrement: () => $.model,
      FailedIncrement: ({ reason }) => $.evolve({ error: reason }),
    }),
  view: (h, model) =>
    h.section.attr("aria-label", `Counter ${h.props.counterId}`).children(
      AsyncResult.match(h.queries.counter, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("The counter failed."),
        onSuccess: ({ value }) =>
          h.output.attr("aria-label", "Count").children(String(value.count)),
      }),
      h.button.on("click", CounterPanelMessage.ClickedIncrement()).children("Increment"),
      h.button.on("click", CounterPanelMessage.ClickedEvict()).children("Evict"),
      model.error !== null && h.p.attr("role", "alert").children(model.error),
      AsyncResult.match(h.queries.journal, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) =>
          h.ol.attr("aria-label", "Journal").children(value.map((line) => h.li(line))),
      })
    ),
});

/**
 * The panel with its Layers: the queries and commands over one Frond runtime, which starts when
 * the panel mounts and stops when it unmounts.
 */
export const CounterPanel = CounterPanelNoDeps.pipe(
  Component.provide([WatchCounter.layer, WatchJournal.layer, Increment.layer, Evict.layer])
);
