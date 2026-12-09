import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { act, Component, type ReactNode } from "react";
import { handleOf, useNode, useNodes } from "../src/index";
import { flush, guardEachTest, mount, start } from "./reactTestFixtures";

guardEachTest();

/**
 * An app's own boundary: once a child threw, its fallback offers a retry of the node that threw,
 * which resets the boundary once the retry is stepped.
 */
class RetryBoundary extends Component<
  { readonly children: ReactNode },
  { readonly thrown: { readonly error: unknown } | undefined }
> {
  override state: { readonly thrown: { readonly error: unknown } | undefined } = {
    thrown: undefined,
  };

  static getDerivedStateFromError(error: unknown) {
    return { thrown: { error } };
  }

  override render(): ReactNode {
    if (this.state.thrown === undefined) {
      return this.props.children;
    }
    const handle = handleOf(this.state.thrown.error);
    if (handle === undefined) {
      return <p>gone</p>;
    }
    const retry = (): Promise<void> =>
      Effect.runPromise(handle.retry).then(() => {
        this.setState({ thrown: undefined });
      });
    return (
      <button type="button" onClick={retry}>
        retry
      </button>
    );
  }
}

/** Clicks the fallback's retry, then lets the attempt it starts run. */
const clickRetry = async (container: HTMLElement): Promise<void> => {
  const button = container.querySelector("button");
  if (button === null) {
    throw new Error("no retry button is shown");
  }
  await act(async () => {
    button.click();
  });
  await flush();
};

describe("handleOf", () => {
  test("a fallback retries the Failed node its child threw, and the tree renders the value", async () => {
    const runtime = start();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            if (acquires === 1) {
              return yield* Effect.fail("broken" as const);
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(
      runtime,
      <RetryBoundary>
        <Seats />
      </RetryBoundary>
    );
    expect(view.text()).toBe("retry");
    expect(view.caught).toEqual([{ _tag: "Failure", error: "broken" }]);

    await clickRetry(view.container);
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("the one error a hook throws answers both handleOf and Frond.Report.from", async () => {
    const runtime = start();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("broken" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const thrown: Array<unknown> = [];
    class Keep extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
      override state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      override componentDidCatch(error: unknown) {
        thrown.push(error);
      }
      override render(): ReactNode {
        return this.state.failed ? <p>failed</p> : this.props.children;
      }
    }
    const Seats = () => <p>{useNode(Desk).result}</p>;
    await mount(
      runtime,
      <Keep>
        <Seats />
      </Keep>
    );
    const [error] = thrown;
    expect(handleOf(error)).toBe(runtime.handle(Desk));
    const report = Frond.Report.from(error);
    expect(report?.node?.name).toBe("Desk");
    expect(report?.work.kind).toBe("acquire");
  });

  test("a fallback retries a Defect node the same way", async () => {
    const runtime = start();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            if (acquires === 1) {
              return yield* Effect.die(new Error("desk wiring"));
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(
      runtime,
      <RetryBoundary>
        <Seats />
      </RetryBoundary>
    );
    expect(view.text()).toBe("retry");

    await clickRetry(view.container);
    expect(view.text()).toBe("2");
  });

  test("a dependent that failed with its dependency recovers the chain through its own handle", async () => {
    const runtime = start();
    let transports = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            transports += 1;
            if (transports === 1) {
              return yield* Effect.fail("offline" as const);
            }
            return "wire";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`${ctx.dependencies.transport.result} desk`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(
      runtime,
      <RetryBoundary>
        <Seats />
      </RetryBoundary>
    );
    expect(view.text()).toBe("retry");

    await clickRetry(view.container);
    expect(view.text()).toBe("wire desk");
    expect(transports).toBe(2);
  });

  test("the node useNodes threw is the one handleOf answers", async () => {
    const runtime = start();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(4);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Chairs extends Frond.Node(
      {
        name: "Chairs",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            if (acquires === 1) {
              return yield* Effect.fail("broken" as const);
            }
            return 2;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Room = () => {
      const { desk, chairs } = useNodes({ desk: [Desk], chairs: [Chairs] });
      return <p>{`${desk.result}/${chairs.result}`}</p>;
    };

    const view = await mount(
      runtime,
      <RetryBoundary>
        <Room />
      </RetryBoundary>
    );
    expect(view.text()).toBe("retry");

    await clickRetry(view.container);
    expect(view.text()).toBe("4/2");
  });

  test("answers no handle for what a hook did not throw for a failed node", async () => {
    const runtime = start();
    await Effect.runPromise(runtime.stop);
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(4);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(
      runtime,
      <RetryBoundary>
        <Seats />
      </RetryBoundary>
    );
    expect(view.text()).toBe("gone");
    expect(view.caught).toEqual([{ _tag: "Interrupted", reason: "Stopped" }]);
    expect(handleOf(new Error("broken"))).toBeUndefined();
    expect(handleOf("broken")).toBeUndefined();
    expect(handleOf(undefined)).toBeUndefined();
  });
});
