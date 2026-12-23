# Services and SDKs

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/nodes/services.md.

Sections: Which way to provide it, Configuration, Wrap a third-party SDK, Provide them at start, Replace it in a test, Pitfalls, See also.

## Which way to provide it

| The app has | Provide it as | Because |
| --- | --- | --- |
| Configuration, a constructor, or a client with no lifetime of its own | A `Context.Reference` with a throwing default, provided around `Frond.Runtime.start` | Every body reads it with `yield*`, and a test provides another around `Testing.start` |
| A client that opens, holds, and closes something | A node whose `acquire` opens it with `Effect.acquireRelease` and answers functions that return Effects | The node closes it on evict and stop, and its dependents end with it |
| A value a screen shows | A node with a result ([Server data](https://frondruntime.dev/docs/work/server-data)) | Reads, validity, and refresh belong to nodes |

## Configuration

A reference with a throwing default fails loudly in a body that runs without it, where a silent default would reach production.

```ts
import { Context } from "effect";

interface AppConfig {
  readonly apiUrl: string;
  readonly geocoderKey: string;
}

// Settings the host knows before the app starts. A missing value fails at its first read, by name.
const AppConfig = Context.Reference<AppConfig>("app/AppConfig", {
  defaultValue: () => {
    throw new Error("app/AppConfig is not provided: provide it around Frond.Runtime.start");
  },
});
```

## Wrap a third-party SDK

The vendor's package is reached through a reference to its constructor, so the module never builds a client at import and a test passes a stub.

```ts
import { Context } from "effect";

// Stands for a vendor's package: a client made with a key, promise calls, and a close.
interface Point {
  readonly lat: number;
  readonly lng: number;
}

interface VendorGeocoder {
  readonly lookup: (address: string, options: { signal: AbortSignal }) => Promise<Point>;
  readonly close: () => void;
}

// How the app makes the vendor's client. The host passes the vendor's own constructor; a test passes a stub.
const CreateGeocoder = Context.Reference<(apiKey: string) => VendorGeocoder>("app/CreateGeocoder", {
  defaultValue: () => {
    throw new Error("app/CreateGeocoder is not provided: provide it around Frond.Runtime.start");
  },
});
```

`Geocoder` builds the client in its acquire and closes it with `Effect.acquireRelease`. Its result holds functions that return Effects, never the client: `Frond.fromPromise` turns each call into an Effect whose interruption aborts the request, and `Frond.Failure.classify` says how its failure is reported. Each function runs in its caller's fiber: called inside an operation, it takes that operation's timeout and report; called anywhere else, the caller bounds and handles it.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

class Geocoder extends Frond.Node(
  {
    name: "Geocoder",
    key: Frond.Key.singleton(),
    // The app sees Effects, never the vendor's promises or its client.
    result: Frond.Result.type<{
      lookup: (address: string) => Effect.Effect<Point, Frond.PromiseError<"GeocoderFailed">>;
    }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const { geocoderKey } = yield* AppConfig;
        const create = yield* CreateGeocoder;
        // Made once per incarnation, closed when the node is released or the runtime stops.
        const client = yield* Effect.acquireRelease(
          Effect.sync(() => create(geocoderKey)),
          (made) => Effect.sync(() => made.close())
        );
        return {
          lookup: (address: string) =>
            Frond.Failure.classify(
              // An interrupted caller aborts the vendor's request through the signal.
              Frond.fromPromise("GeocoderFailed", (signal) => client.lookup(address, { signal })),
              { GeocoderFailed: { recovery: "retry", report: "report" } }
            ),
        };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

A client whose calls must not overlap, such as one that keeps a session, serializes them with an Effect `Semaphore` made in the same acquire.

## Provide them at start

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

const startApp = (
  realm: Frond.RuntimeOptions["realm"],
  createGeocoder: (apiKey: string) => VendorGeocoder
) =>
  Frond.Runtime.start({ realm, closeTimeout: "5 seconds" }).pipe(
    Effect.provideService(AppConfig, {
      apiUrl: "https://api.example.com",
      geocoderKey: "demo-key",
    }),
    Effect.provideService(CreateGeocoder, createGeocoder)
  );
```

## Replace it in a test

A replacement has the original's result shape. It declares no dependencies of its own, so the test provides no configuration and builds no vendor client.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { Geocoder, type Point } from "./services";

class FixedGeocoder extends Frond.Node(
  {
    name: "FixedGeocoder",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{
      lookup: (address: string) => Effect.Effect<Point, Frond.PromiseError<"GeocoderFailed">>;
    }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return { lookup: () => Effect.succeed({ lat: 0, lng: 0 }) };
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// No settings and no vendor are provided: the fake needs neither.
test("a test replaces the wrapper with a fake of the same shape", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Geocoder, FixedGeocoder)] })
  );
  const { result } = await Effect.runPromise(runtime.handle(Geocoder).read);
  expect(await Effect.runPromise(result.lookup("anywhere"))).toEqual({ lat: 0, lng: 0 });
});
```

## Pitfalls

| Writing this | Does this | Write instead |
| --- | --- | --- |
| A client built at module level | Opens at import, in every test, and is never closed | A node's acquire with `Effect.acquireRelease`, or a reference to its constructor |
| A member that returns an Effect or a Promise, declared in the node class body | Puts the work on the class the UI holds, where a call gets no admission, timeout, or report | An operation, which calls functions returning Effects on the acquire's result |
| The SDK client in the result | Every caller reaches past the wrap, its failures unclassified and its calls not interruptible | Functions built on `Frond.fromPromise` |
| `Effect.promise` around the SDK call | A rejection becomes a defect, which no caller can catch by tag or classify | `Frond.fromPromise`, which fails with a tagged `PromiseError` and aborts its `AbortSignal` on interruption |
| A reference with a working default | A body that runs unprovided talks to the default in production | A default that throws, naming where to provide it |
| A secret written into a log, a report field, or a failure | Reaches the error tracker | Leave it out of `fields`, and keep it out of failure messages |

## See also

- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): what closes a node and when
- [Failures](https://frondruntime.dev/docs/failures/failures): classification and reports
- [Nodes and handles](nodes.md): `Frond.fromPromise` and what the class body holds
- [Testing](https://frondruntime.dev/docs/tools/testing): `Testing.start` and `Testing.replace`
