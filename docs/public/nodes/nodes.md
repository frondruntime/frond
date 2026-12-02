---
title: Nodes and handles
description: Read when declaring a node, addressing one of its instances by key, or reading a node's state and ending its incarnation.
---

## Example

`Profile` is a user in the chat app, keyed by `userId`. `Frond.Node` makes its base class: `key`
declares one instance per user, and `acquire` loads the profile and retries the load twice inside
the acquire body.

<!-- region nodes.ts#profile -->

The test reads one handle through `Idle`, `Ready`, an evict, and a second read.

<!-- region nodes.test.ts#evict -->

## Rules

- Equal keys name one instance, whatever the order of their fields. A key is plain data: the
  instance keeps a frozen copy, and `runtime.handle` throws a `TypeError` for anything else.
- A handle addresses a class and key, across evicts. Taking one or watching its `state` makes no
  instance; the first read makes it, and `state` reads `Idle` until then.
- An evict that no read waits through destroys the instance, so the key's next read makes a new
  one, at a new `instance` ordinal, with the key's first params ([Params and refresh](refresh.md)).
- A node's bodies may require only `Scope` or a `Context.Reference`, so another service fails to
  compile. Default a reference to a production value or to a throw that names it, as `Names` does
  ([Dependencies](dependencies.md)), and provide it around `Frond.Runtime.start`.
- A reference's default is built once and shared by every runtime in the process, so it holds no
  state of its own, or throws. State that belongs to one runtime goes in a node, or is provided
  around `Frond.Runtime.start`.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Node({ name, key, result }, { acquire })` | The base class a node extends. The first argument declares the node: `name` labels it in tools and messages, `result: Frond.Result.type<R>()` names the type its acquire answers. The second holds its bodies: `acquire: Frond.Acquire(body, { timeout })`. Other fields belong to other pages. |
| the class body | Constructed by the runtime once per incarnation, after the acquire answers and before `Ready`. Fields read `this.result`, `this.key`, `this.params` (a computed), `this.dependencies`, `this.operations`, and `this.realm`. A refresh keeps the instance. A constructor that throws fails the acquire with `NodeConstructionFailed`; a `new` outside the runtime throws `TypeError`. |
| `this.addFinalizer(finalizer)` | Runs `finalizer` once, synchronously, as the incarnation's scope closes, last added first. The constructor runs outside Effect, so what it opens closes here. |
| `Frond.Key.singleton()` | The key of a node with one instance per runtime. `runtime.handle` takes no key for it. |
| `Frond.Key.structure<K>(project?)` | The key of a node with one instance per `K`. With `project`, keys whose projections hold equal data share an instance, and its first key is `context.key`. |
| `Frond.Key.none` | Fills the key's place in a hook's arguments for a singleton that takes params after it. |
| `Frond.NodeContext` | What an acquire body receives: `key`, `params`, `dependencies`, `realm`, `publish`, `subscribe`. |
| `Frond.AcquireOptions` | The options after an acquire body: `timeout` is required, a duration or `"unbounded"`; `failures` is optional, and so is `closeTimeout`, which bounds this node's close in place of the runtime's ([Lifetime and cleanup](../failures/lifetime.md)). |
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

`handle.read` and `handle.evict` are Effects. [Operations](../work/operations.md) covers
`Frond.runEffect`, which runs them from a promise.

## See also

- [Dependencies](dependencies.md): evict taking dependents down
- [Params and refresh](refresh.md): keys or params
- [Failures](../failures/failures.md): a failed node until retry
- [Lifetime and cleanup](../failures/lifetime.md): what an incarnation's end closes
