---
name: frond-nodes
description: "Use when declaring a Frond node class: its key, its acquire, its dependencies on other nodes, its params and refresh, or reading and evicting it through a handle. For operations and live work use frond-operations-and-workflows; for failures and timeouts frond-failures-and-cleanup."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond nodes: declarations, keys, dependencies, and refresh

Declares node classes: the key that names an instance, the acquire that loads it, the dependencies it reads, and the params a refresh loads again.

## Every skill assumes

For an agent writing an application on Frond, a runtime of nodes that load,
hold, and change state, built on Effect and on Sorus (`@frondruntime/sorus`),
whose realm and boxes hold every value a node shows. Import the namespace
with `import { Frond } from "@frondruntime/core"`: every call of core is a
member of it, such as `Frond.Runtime.start` and `Frond.Key.structure`. Test
runtimes come from `@frondruntime/core/testing` as `Testing`, and the hooks
from `@frondruntime/react`. The full documentation is at
<https://frondruntime.dev/docs/start>; this page is what to keep in mind
while writing code.

1. **Start one runtime per host, with the host's Sorus realm.**
   `Frond.Runtime.start({ realm, closeTimeout })` once; every box a node
   makes belongs to that realm, so a box read through another realm throws.
   Make a result's boxes with `context.realm` in the acquire, and name each
   box or computed value in a result with a leading `$`, as `$messages`.
   A body reads the host only through a `Context.Reference` provided around
   `Frond.Runtime.start`; any other service, a `Context.Service` included,
   fails to compile: declare it as a `Context.Reference`. Its default,
   shared by every runtime in the process, holds no state: a stateless
   production value or a throw naming it.

2. **Every acquire, refresh, and operation names its own `timeout`.** A
   positive finite duration or `"unbounded"`; none is inherited, and a
   missing one does not compile. A live body and a workflow name none:
   bound a step with `Frond.timeout(effect, duration)`, never
   `Effect.timeout`, which fails with no `TimedOut`. The runtime names a
   `closeTimeout` the same way, and an acquire's options may name its own
   in its place.

3. **An operation writes in `Frond.Journal.stage((stage) => section)`,
   through `Frond.Journal.update(stage, recipe)`.** The stage lands as its
   section succeeds and stays; a section that fails or is interrupted
   lands none of it. One stage per server change. A refresh writes with
   `context.update`. Keep a recipe a function of its `read`: it runs again.

## Rules

4. **A key names one instance; a handle addresses it.**
   - Equal keys name one instance, whatever the order of their fields. A
     key is plain data: the instance keeps a frozen copy, and
     `runtime.handle` throws a `TypeError` for anything else.
   - Taking a handle or watching its `state` makes no instance; the first
     read makes it, and `state` reads `Idle` until then. `state` is a Sorus
     computed value: read it inside a place of the runtime's realm.
   - `handle.read` answers the instance; the acquire's value is its
     `result`.
   - An evict ends the instance's incarnation, and the next read starts a
     new one with its own result and boxes. A held handle keeps addressing
     the key. A read waiting when the evict lands answers `Interrupted`
     with `Evicted`.

5. **A node reads another only through a declared dependency.**
   - Name every dependency with `Frond.Dependency.on(Node)`, or
     `Frond.Dependency.on(Node, key)` for a keyed node, its key built from
     the dependent's own. A helper the bodies share takes
     `Frond.ViewOf<typeof Node>`.
   - Evicting a dependency evicts its dependents. A call through a view
     after that answers `Interrupted` with `Evicted`: a view is pinned to
     the incarnation it was read from.
   - A node that builds a model around another node's result, such as a
     formatter or translations, declares that node and builds the model from
     `context.dependencies`, so an evict ends the owner with its models. A
     model handed to a node without that dependency keeps the old instance.
   - A dependency that fails or dies fails its dependent with
     `DependencyFailed`, and the dependent's body does not run. Handle
     that tag where the dependent is read.
   - A node may read another key of its own class. A path that meets the
     same class and key again is a `DependencyCycle`, a defect raised
     before any body runs.

6. **What two consumers need to differ on goes in the key; what one
   instance loads again goes in its params.**
   - Params are a plain object of plain data. A refresh aims at the whole
     object, never a patch, so a field it omits is not carried over.
   - A refresh changes the value only through the result's boxes, written
     with `context.update`: the result object stays for the incarnation.
     The params and those writes land together when the refresh succeeds. A refresh that fails, is interrupted, or is
     superseded drops the writes and leaves the landed params.
   - A `Model.Schema` result takes a fetched value through
     `Model.decode` outside `context.update` and `write.restore` inside
     it. Do not call `Model.decode` or `Model.restore` inside the recipe. A
     refresh whose recipe calls `Model.restore` ends in `Defect`. A schema
     failure also ends it in `Defect`, with sorus-effect's decode error,
     which has no code.
   - A refresh runs in the node's lane as `latest`: one aimed at the
     params in flight joins it; one aimed elsewhere supersedes it.

## Examples

### Nodes and handles

`Profile` is a user in the chat app, keyed by `userId`. `Frond.Node` makes its base class: `key`
declares one instance per user, and `acquire` loads the profile and retries the load twice inside
the acquire body.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

interface UserProfile {
  readonly id: string;
  readonly name: string;
}

class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.structure<{ readonly userId: string }>(),
    result: Frond.Result.type<UserProfile>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const load = Frond.fromPromise("ProfileUnavailable", async (signal) => {
          const response = await fetch(`/api/users/${context.key.userId}`, { signal });
          if (!response.ok) throw new Error(`Profile request failed with ${response.status}`);
          return (await response.json()) as UserProfile;
        });
        // The wrap goes around the whole retry, so it classifies what the retry gives up with.
        return yield* Frond.Failure.classify(load.pipe(Effect.retry({ times: 2 })), {
          ProfileUnavailable: { recovery: "retry", report: "report" },
        });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

The test reads one handle through `Idle`, `Ready`, an evict, and a second read.

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Profile } from "./nodes";

test("an evict ends the incarnation and the next read starts a new one", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const original = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async (input: string | URL | Request) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("offline");
        }
        return Response.json({ id: String(input).split("/").pop(), name: `Ada ${calls}` });
      }) as unknown as typeof fetch;

      try {
        const profile = runtime.handle(Profile, { userId: "ada" });
        const tagOf = () => Realm.untracked(runtime.realm, (read) => read(profile.state))._tag;

        expect(tagOf()).toBe("Idle");
        const first = yield* profile.read;
        expect(tagOf()).toBe("Ready");
        expect(calls).toBe(2);

        yield* profile.evict;
        expect(tagOf()).toBe("Idle");

        const second = yield* profile.read;
        expect(second).not.toBe(first);
        expect(second.result.id).toBe("ada");
        expect(calls).toBe(3);
        expect(runtime.handle(Profile, { userId: "ada" })).toBe(profile);
      } finally {
        globalThis.fetch = original;
        yield* runtime.stop;
      }
    })
  ));
```

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [nodes.md](references/nodes.md) | Read when declaring a node, addressing one of its instances by key, or reading a node's state and ending its incarnation. |
| [dependencies.md](references/dependencies.md) | Read when a node needs another node's result, or when an evict or a failure must reach the nodes built on it. |
| [refresh.md](references/refresh.md) | Read when a node fetches with an input that changes, such as a filter or a page, or when a value must be fetched again without a new instance. |
| [services.md](references/services.md) | Read when a node needs configuration, a server client, or a third-party SDK, or when a test must replace one. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, or reports and events read in code.
- `frond-hub`: seeing and driving the running app through the hub while building it or in an end-to-end run.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
