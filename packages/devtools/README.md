# @frondruntime/devtools

The app's side of headless Frond devtools. An app attaches a running runtime to a devtools hub:
the attachment dials the hub over a WebSocket, streams the runtime's events to it, and answers
its snapshot requests with `runtime.inspect()`. The hub, a separate process, serves what it
receives to tools. Nothing attaches by itself: there is no environment check and no auto-attach.

```bash
bun add @frondruntime/devtools@next
```

1.0 is in beta under npm's `next` tag; `@frondruntime/core`, `@frondruntime/sorus`, and `effect`
are peer dependencies.

```ts
import { ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED, Protocol } from "@frondruntime/devtools";

const attachment = ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
  url: Protocol.defaultAttachUrl,
  name: "chat",
  realm,
});
// later
await attachment.close();
```

To send the runtime's failure reports and log lines too, make a tap before the runtime starts,
start the runtime with `tap.reporter` in its reporters and `tap.logger` among its loggers, and
pass `tap` to the attachment; `@frondruntime/hub`'s README shows it. A tap keeps up to `capacity`
(1024) reports and lines until an attachment sends them.

`ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, options)` is the same attachment as an Effect that runs until interrupted; it
needs `Socket.WebSocketConstructor` from `effect/socket` and a `Scope`.

No failure reaches the app: a refused dial, a malformed url, or a hub that closes leads to another
dial after `reconnectDelay`, until `close`, and nothing is thrown, rejected, or logged. Each dial in
a row that never opened doubles the wait, up to 16 times `reconnectDelay`, since the browser prints
a console line for every refused WebSocket; a connection that opens resets it. Only an
option out of range throws a `RangeError`, at once. Once the runtime stops, the attachment stays
and answers each snapshot request with no entries, until closed.

## Options

| Option | Default | Means |
| --- | --- | --- |
| `url` | required | The hub's url; `Protocol.defaultAttachUrl` is `ws://127.0.0.1:17391/attach`. |
| `name` | `"frond"` | The name sent in `Hello`, so the hub can tell runtimes apart. |
| `realm` | none | The runtime's realm, which a Sorus box in a value is read in; without it a box crosses as `{ _tag: "EncodedBox" }`. |
| `backlogCapacity` | `1024` | How many events, tap reports, log lines and Sorus writes wait, together, for a connection before the oldest is dropped. |
| `reconnectDelay` | `"2 seconds"` | How long to wait after a connection ends before dialing again; doubled after each refused dial, up to 16 times. |
| `depthLimit` | `32` | How deep a snapshot's values are walked. |
| `values` | `"full"` | The most of the app's values a snapshot answers with, whatever the hub asks; see below. |
| `sorus` | none | `{ shape, writes }`, both optional and both needing `realm`. `shape` is the app's Sorus state a hub may read now, as `read.snapshot` takes it: boxes, collections and models in plain objects and arrays, read in `realm`. `writes: true` sends each Sorus update that lands in `realm` to the hub's log, with what it changed, before and after; it looks through the nodes' values after every update, so it is off by default. |
| `actions` | none | `{ nodes, workflows }`, both optional: the node classes whose instances a hub may act on and open at a key, and the workflows it may run, through its write tools; without it every action is refused. |
| `tap` | none | The tap the runtime was started with, whose reports and log lines are sent beside the events. |

## Values cross bare

A snapshot carries the app's values as they are: keys, params, values, failures, and defects, each
encoded to JSON-safe data by `encode`. The one exception is `Frond.Sensitive`, which crosses as
`"<redacted>"` and is never unsealed. Anything else a value holds reaches the hub and every tool
it serves, so attach in a local build only.

## Value policy

`values` is the app's ceiling: a hub may ask for a policy with each snapshot request, and the app
answers with the lesser of the request and the ceiling, decided in one place, `policy.ts`. `full`,
every value as `encode` writes it, is the only policy so far; a policy that says less, such as
the shapes 0.7 sent, joins it there later.

## Protocol

JSON text frames, one message each, told apart by `_tag`, exported as the `Protocol` namespace:

- `Hello { version: 2, name, runtimeId, values, actions, writes, catalog? }`: the attachment's first
  message on each connection, with the runtime's id, the app's value ceiling, the names of the
  node classes it offered to act on, whether it sends Sorus writes, and `catalog`, each offered
  class's operations and each offered workflow, with each input's JSON Schema.
- `Event { event, dropped }`: one runtime event as the runtime emitted it, and how many events
  were lost since the one sent before it.
- `Reported { report, dropped }` and `Logged { log, dropped }`: one failure report or log line of
  the tap, and how many of the tap's were lost since the one sent before it.
- `Written { write, dropped }`: one Sorus update, with the time, the name it was made under, its
  stages, and the boxes, collections and atoms it changed, each with the places in nodes' values
  that hold it; and how many updates were lost since the one sent before it.
- `SnapshotAnswer { requestId, entries }`: the encoded inspection, one entry per instance.
- `SorusRequest { requestId }` and `SorusAnswer { requestId, declared, snapshot }`: whether the
  app declared a Sorus shape, and its snapshot now, encoded; `null` when the app declared none.
- `ActionRequest { requestId, action }` and `ActionAnswer { requestId, outcome }`: an evict,
  retry, mark, refresh or call on one instance, an open of an instance at a key, or a workflow
  run, and how it ended.
- `SnapshotRequest { requestId, values?, sources? }`: sent by the hub; answered once with the same
  `requestId`, at `values` or the ceiling, whichever says less. With `sources`, each Sorus source in
  a value is answered as an `EncodedSource`: its value, what Sorus knows of it, and where it and
  its dependencies stand in the value.

A frame that does not decode is ignored. `Protocol.defaultPort` is `17391` and
`Protocol.attachPath` is `/attach`.
