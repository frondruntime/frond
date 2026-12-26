import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Component, type ReactNode } from "react";
import { failureOf, useNode } from "../src/index";
import { guardEachTest, mount, start } from "./reactTestFixtures";

guardEachTest();

/** An app's own boundary, whose fallback shows why the node it caught failed. */
class Why extends Component<{ readonly children: ReactNode }, { readonly error: unknown }> {
  override state: { readonly error: unknown } = { error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render(): ReactNode {
    if (this.state.error === undefined) {
      return this.props.children;
    }
    const failure = failureOf(this.state.error);
    switch (failure?._tag) {
      case "Failure":
        return <p>{`failed: ${String(failure.error)}`}</p>;
      case "Defect":
        return <p>{`crashed: ${(failure.defect as Error).message}`}</p>;
      case "Interrupted":
        return <p>{`interrupted: ${failure.reason}`}</p>;
      case undefined:
        return <p>unknown</p>;
    }
  }
}

const deskOf = (body: () => Effect.Effect<number, string>) =>
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* body();
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

describe("failureOf", () => {
  test("a fallback reads the failure a Failed node declared", async () => {
    const Desk = deskOf(() => Effect.fail("closed"));
    const Seats = () => <p>{useNode(Desk).result}</p>;
    const view = await mount(
      start(),
      <Why>
        <Seats />
      </Why>
    );
    expect(view.text()).toBe("failed: closed");
  });

  test("a fallback reads what a Defect node died of", async () => {
    const Desk = deskOf(() => Effect.die(new Error("no chairs")));
    const Seats = () => <p>{useNode(Desk).result}</p>;
    const view = await mount(
      start(),
      <Why>
        <Seats />
      </Why>
    );
    expect(view.text()).toBe("crashed: no chairs");
  });

  test("answers undefined for an error no hook threw", () => {
    expect(failureOf(new Error("plain"))).toBeUndefined();
    expect(failureOf("broken")).toBeUndefined();
    expect(failureOf(Object.assign(new Error("odd"), { outcome: 3 }))).toBeUndefined();
  });

  test("answers undefined for an app's own error that carries an outcome-shaped field", () => {
    class CheckoutError extends Error {
      readonly outcome = { _tag: "Failure", error: "declined" } as const;
    }
    expect(failureOf(new CheckoutError())).toBeUndefined();
  });
});
