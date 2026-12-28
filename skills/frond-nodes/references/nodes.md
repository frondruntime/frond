# Nodes and handles

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/nodes/nodes.md.

Sections: Example, Rules, Answers, With Effect, See also.

## Example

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

## Rules

- Equal keys name one instance, whatever the order of their fields. A key is plain data: the
  instance keeps a frozen copy, and `runtime.handle` throws a `TypeError` for anything else, for a
  field that is not enumerable, for nesting deeper than 32 levels, and for a key text longer than
  2,048 characters.
- A handle addresses a class and key, across evicts. Taking one or watching its `state` makes no
  instance; the first read makes it, and `state` reads `Idle` until then.
- An evict that no read waits through to a value brings the node to rest: it keeps nothing of
  that life, and the next read starts a new incarnation with the key's first params
  ([Params and refresh](refresh.md)).
- A read, call or refresh issued while the evict's close runs waits for it: the node acquires again
  as the close ends, with its params, and serves requests in the order they were issued.
- A node's bodies may require only `Scope` or a `Context.Reference`, so another service, such as a
  `Context.Service`, fails to compile with a type error that does not name the fix: declare it as a
  `Context.Reference`. Default a reference to a production value or a named throw, as `Names` does, and
  provide it around `Frond.Runtime.start` ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)).
- Effects belong to the bodies in `Frond.Node`'s second argument, and the class body holds
  synchronous Sorus wiring: a consumer that runs a member runs it outside the lane, with no
  timeout, scope, or report.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Node({ name, key, result }, { acquire })` | The base class a node extends. The first argument declares the node: `name` labels it in tools and messages, `result: Frond.Result.type<R>()` names the type its acquire answers. The second holds its bodies: `acquire: Frond.Acquire(body, { timeout })`. Other fields belong to other pages. |
| the class body | Constructed by the runtime once per incarnation, after the acquire answers and before `Ready`. Fields read `this.result`, `this.key`, `this.params` (a computed), `this.dependencies` (protected: only the class itself reads it), `this.operations`, and `this.realm`. A refresh keeps the instance. A constructor that throws fails the acquire with `NodeConstructionFailed`; a `new` outside the runtime throws `TypeError`. |
| `this.addFinalizer(finalizer)` | Runs `finalizer` once, synchronously, as the incarnation's scope closes, last added first. The constructor runs outside Effect, so what it opens closes here. |
| `Frond.Key.singleton()` | The key of a node with one instance per runtime. `runtime.handle` takes no key for it. |
| `Frond.Key.structure<K>()` | The key of a node with one instance per `K`. Every field names the instance: keys that differ in any field name two instances. Data that should not name an instance goes in params. A key given with a field `K` does not declare does not compile, from a variable as from a literal. |
| `Frond.Key.none` | Fills the key's place in a hook's arguments for a singleton that takes params after it. |
| `Frond.NodeContext` | What an acquire body receives: `key`, `params`, `dependencies`, `realm`, `publish`, `subscribe`. |
| `Frond.AcquireOptions` | The options after an acquire body: `timeout` is required, a duration or `"unbounded"`; `closeTimeout` is optional, which bounds this node's close in place of the runtime's ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)); `defects: "opaque"` is optional, which keeps a defect's text out of every outlet ([Observability](https://frondruntime.dev/docs/tools/observability)). |
| `runtime.handle(Node, key?)` | The handle of the instance at that key. Equal keys answer the same handle while one is held. |
| `handle.state` | A Sorus computed of a `Frond.State`: `Idle`, `Pending`, `Ready` with `value`, `Failed` with `failure`, or `Defect` with `defect`. Read it in a place of the runtime's realm, such as `Realm.untracked`. |
| `handle.read` | An Effect answering the node's instance, whose `result` is the acquire's value, or failing with a `ReadError`. It starts an acquire from `Idle`, and reads while it runs share it. Once every waiting read is interrupted, the acquire is too and the node returns to `Idle`. |
| `handle.evict` | An Effect answering once the evict is ordered, without waiting for the close. A read waiting on the incarnation answers `Interrupted` with `Evicted`, and a result it would have landed is dropped. |
| `Frond.State<A>` | The type of `handle.state`. |
| `Frond.fromPromise(tag, run)` | An Effect running `run(signal)`, failing with a `PromiseError` of `tag` when the promise rejects or `run` throws. Interruption aborts the signal. |
| `Frond.PromiseError<Tag>` | The failure `fromPromise` answers: `_tag` is the caller's `tag`, and `cause` is what rejected. |
| `Frond.ResultOf<N>` | The value node class `N`'s acquire answers. |
| `Frond.KeyOf<N>` | The key type of node class `N`, `undefined` for a singleton. |
| `meta`, `NodeMeta` | A host's own object on a node's declaration, typed by the host's `declare module "@frondruntime/core" { interface NodeMeta { ... } }`. Refused until the host declares `NodeMeta`, and required once a field of it is. Frond stores it and reads nothing inside it, so it reaches no event, report, or inspection. |
| `Frond.metaOf(Node)` | The `meta` node class `Node` declared, or the one of the class it extends; `undefined` when none did. |

## With Effect

`handle.read` and `handle.evict` are Effects. [Operations](https://frondruntime.dev/docs/work/operations) covers
`Frond.runEffect`, which runs them from a promise.

## See also

- [Dependencies](dependencies.md): evict taking dependents down
- [Params and refresh](refresh.md): keys or params
- [Failures](https://frondruntime.dev/docs/failures/failures): a failed node until retry
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): what an incarnation's end closes
