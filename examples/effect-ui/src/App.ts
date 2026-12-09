import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { CounterPanel } from "./CounterPanel.ts";

/**
 * The root. It requires `FrondRuntime` and leaves it to the entry module, which provides it beside
 * the mount, as it would an HTTP client: one runtime per host, for as long as the app is mounted.
 */
export const App = Html.component({
  name: "App",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) => h.main(CounterPanel(h, { key: "a", props: { counterId: "a" } })),
});
