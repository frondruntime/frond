// Printed by docs/public/nodes/services.md.
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";

// #region config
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
// #endregion

// #region vendor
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
// #endregion

// #region geocoder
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
// #endregion

// #region start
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

// #endregion

export { AppConfig, CreateGeocoder, Geocoder, type Point, startApp, type VendorGeocoder };
