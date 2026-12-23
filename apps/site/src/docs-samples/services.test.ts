/// <reference types="bun" />
// Backs the samples in docs/public/nodes/services.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect, Fiber } from "effect";
import {
  AppConfig,
  CreateGeocoder,
  Geocoder,
  type Point,
  startApp,
  type VendorGeocoder,
} from "./services";

// A stub of the vendor's client that records what the app did with it.
const vendor = (answer: (address: string) => Promise<Point>) => {
  const seen = { keys: [] as string[], closed: 0, aborted: 0 };
  const create = (apiKey: string): VendorGeocoder => {
    seen.keys.push(apiKey);
    return {
      lookup: (address, { signal }) => {
        signal.addEventListener("abort", () => seen.aborted++);
        return answer(address);
      },
      close: () => seen.closed++,
    };
  };
  return { create, seen };
};

const config = { apiUrl: "https://api.example.com", geocoderKey: "test-key" };

const startWith = (create: (apiKey: string) => VendorGeocoder) =>
  Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(AppConfig, config),
      Effect.provideService(CreateGeocoder, create)
    )
  );

test("the client is made with the configured key, and closed when the runtime stops", async () => {
  const { create, seen } = vendor(async () => ({ lat: 1, lng: 2 }));
  const runtime = await startWith(create);
  const { result } = await Effect.runPromise(runtime.handle(Geocoder).read);

  expect(await Effect.runPromise(result.lookup("1 Main St"))).toEqual({ lat: 1, lng: 2 });
  expect(seen.keys).toEqual(["test-key"]);
  await Effect.runPromise(runtime.stop);
  expect(seen.closed).toBe(1);
});

test("a rejected call fails with the wrapper's tag", async () => {
  const { create } = vendor(async () => {
    throw new Error("quota exceeded");
  });
  await using runtime = await startWith(create);
  const { result } = await Effect.runPromise(runtime.handle(Geocoder).read);

  const failure = await Effect.runPromise(Effect.flip(result.lookup("1 Main St")));
  expect(failure._tag).toBe("GeocoderFailed");
  expect(failure.cause).toEqual(new Error("quota exceeded"));
});

test("a caller that leaves aborts the vendor's request", async () => {
  const { create, seen } = vendor(() => new Promise<Point>(() => {}));
  await using runtime = await startWith(create);
  const { result } = await Effect.runPromise(runtime.handle(Geocoder).read);

  const fiber = Effect.runFork(result.lookup("1 Main St"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(seen.aborted).toBe(1);
});

test("the host provides the settings and the vendor's constructor around start", async () => {
  const { create, seen } = vendor(async () => ({ lat: 3, lng: 4 }));
  const realm = Realm.make();
  const runtime = await Effect.runPromise(startApp(realm, create));
  const { result } = await Effect.runPromise(runtime.handle(Geocoder).read);

  expect(await Effect.runPromise(result.lookup("2 Main St"))).toEqual({ lat: 3, lng: 4 });
  expect(seen.keys).toEqual(["demo-key"]);
  await Effect.runPromise(runtime.stop);
});

// #region fake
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
// #endregion
