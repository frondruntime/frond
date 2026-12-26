// Printed by docs/public/work/recipes.md. Needs @frondruntime/sorus-machine 1.0.0-beta.2.
import { Frond } from "@frondruntime/core";
import { Machine } from "@frondruntime/sorus-machine";
import { Context, Effect, Schema } from "effect";

const spec = Machine.spec({
  states: {
    Idle: { error: Schema.optional(Schema.String) },
    Sending: { attempt: Schema.Number },
    Sent: { code: Schema.String },
  },
  events: {
    Send: { attempt: Schema.Number },
    Delivered: { attempt: Schema.Number, code: Schema.String },
    Failed: { attempt: Schema.Number, error: Schema.String },
  },
  commands: { Deliver: { attempt: Schema.Number } },
  reject: ["busy", "sent"],
  ignore: ["late", "stale"],
});

// #region table
export const definition = Machine.definition(spec, {
  Idle: {
    Send: Machine.handle({ to: ["Sending"], commands: ["Deliver"] }),
    Delivered: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
  },
  Sending: {
    Send: Machine.reject("busy"),
    Delivered: Machine.handle({ to: ["Sent"], ignore: ["stale"] }),
    Failed: Machine.handle({ to: ["Idle"], ignore: ["stale"] }),
  },
  Sent: {
    Send: Machine.reject("sent"),
    Delivered: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
  },
});
// #endregion

export class InviteFlow extends Machine(definition, {
  Idle: {
    Send: (_state, event, kit) =>
      kit.to(
        { _tag: "Sending", attempt: event.attempt },
        { _tag: "Deliver", attempt: event.attempt }
      ),
  },
  Sending: {
    Delivered: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "Sent", code: event.code })
        : kit.ignore("stale"),
    Failed: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "Idle", error: event.error })
        : kit.ignore("stale"),
  },
}) {}

// #region machine
// How the app delivers an invite. The host and each test provide it.
export const DeliverInvite = Context.Reference<(roomId: string) => Effect.Effect<string, Error>>(
  "app/DeliverInvite",
  { defaultValue: () => () => Effect.die("app/DeliverInvite is not provided") }
);

// The machine lives as long as the node: the acquire makes it on the runtime's realm, and its
// scope holds the runner, so an evict or `stop` detaches it and interrupts a delivery in flight.
export class Invite extends Frond.Node(
  {
    name: "Invite",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<InviteFlow>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const flow = InviteFlow.make(context.realm, { _tag: "Idle" });
        const deliver = yield* DeliverInvite;
        yield* Machine.attachScoped(flow, {
          // A delivery that stalls fails after 30 seconds, so a wait always ends.
          run: (command) =>
            deliver(context.key.roomId).pipe(
              Effect.timeoutOrElse({
                duration: "30 seconds",
                orElse: () => Effect.fail(new Error("timed out")),
              }),
              Effect.matchEffect({
                onSuccess: (code) =>
                  Effect.sync(() =>
                    flow.send({ _tag: "Delivered", attempt: command.attempt, code })
                  ),
                onFailure: (error) =>
                  Effect.sync(() =>
                    flow.send({ _tag: "Failed", attempt: command.attempt, error: error.message })
                  ),
              })
            ),
          // A delivery that dies sends Failed too.
          onCrash: (command) => ({ _tag: "Failed", attempt: command.attempt, error: "crashed" }),
        });
        return flow;
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      // A send moves the machine outside any journal stage: the move lands at once, and the
      // operation answers the state it left. A second tap while it waits is the table's to refuse.
      send: Frond.Operation(
        function* (context) {
          const flow = context.result;
          return yield* Effect.sync(() => {
            const state = flow.peek();
            flow.send({
              _tag: "Send",
              attempt: state._tag === "Sending" ? state.attempt : Date.now(),
            });
            return flow.peek()._tag;
          });
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
// #endregion
