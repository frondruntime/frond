---
title: Dependencies
description: Read when a node needs another node's result, or when an evict or a failure must reach the nodes built on it.
---

## Example

`Session` is the signed-in account: it reads the name the host keeps in `Names`, fails `SignedOut` while there is none, and holds a sealed token. `Transport` ([Lifetime and cleanup](../failures/lifetime.md)) declares `Session` and opens a socket with its token. `Directory` declares `Transport` and loads the room list over it, through a helper typed by `Frond.ViewOf`.

<!-- region session.ts#session -->

<!-- region cleanup.ts#transport -->

<!-- region dependencies.ts#directory -->

Evicting `Session` closes `Transport` and `Directory` with it. The next read of `Directory` builds all three again.

<!-- region dependencies.test.ts#cascade -->

A keyed node builds its dependency's key from its own. `Thread` is keyed by channel and post, reads the `Channel` of its channel, derives its replies from the channel's box, and replies through the channel's `post` operation.

<!-- region dependencies.ts#keyed -->

<!-- region dependencies.test.ts#sharedChannel -->

A Sorus model that needs what another node answers, such as a formatter or translations, takes it from the dependencies of the node that builds it. `Cart` declares `Formats` and hands its result to `Price`, so an evict of `Formats` ends `Cart` and the model together.

<!-- region dependencies.ts#model -->

## Rules

- Evicting a dependency evicts its dependents, so no dependent needs an evict of its own. A call through a view after that answers `Interrupted` with reason `Evicted`, because a view is pinned to the incarnation it was read from.
- A dependency that fails or dies fails its dependent with `DependencyFailed`, and the dependent's body does not run. Handle that tag where the dependent is read.
- Derive from a dependency's boxes with a Sorus computed made in the acquire, never a copy, so the dependent follows every write the dependency lands.
- A node that builds a model around another node's result, as a constructor argument or a `Model.context` field, declares that node as a dependency and reads it from `context.dependencies`. A refresh keeps the same result object and writes its boxes, so the model stays; an evict ends the owner with its models.
- The dependency links the node that declares it, not an object made there. A model handed to a node without that dependency, for example as an operation input, keeps the old instance after an evict.
- A call through a view's `operations` runs in the dependency's lane, queued with the dependency's own calls, so a reply never overtakes a post.
- Read dependencies only from your own node's `context` or `this`. `dependencies` is a protected member of the node class, so reading another node's, as `view.node.dependencies` or through `handle.read`'s instance, is a compile error: it would tie the reader to how that node is built. Code that reaches it past the type check gets a `TypeError` from a replaced node ([Testing](../tools/testing.md)).
- A node may read another key of its own class. A path that meets the same class and key again is a `DependencyCycle`, a defect raised before any body runs.

## Answers

| Call | Answers |
| --- | --- |
| `dependencies: Frond.Dependencies((key) => record)` | Names the nodes an acquire reads, each under a name. `context.dependencies` holds those names and no others; any other is a compile error. |
| `Frond.Dependency.on(Node, key?)` | Names one dependency. A keyed node takes its key, built from the dependent's own; a node without a key takes none. A bare class, a key left out, or a key for a node without one is a compile error. |
| `DependencyView` | One dependency as its dependent sees it: `result`, `operations`, `params`, `validity`, and `refresh` when the dependency declares one. |
| `DependencyViews` | The views of a record of dependencies, by the names declared. |
| `Frond.ViewOf<typeof Node>` | The view of one dependency on `Node`, the type of a helper that an acquire, a refresh, and an operation share. |
| `DependencyFailed` | Carries the failed dependency's node name in `dependency` and its failure or defect in `failure`. |
| `DependencyCycle` | A defect. `path` lists node names from the first repeat back to itself. |

## See also

- [Failures](../failures/failures.md): retrying a dependent restarts its failed dependencies
- [Lifetime and cleanup](../failures/lifetime.md): `Transport`, which closes with `Session`
- [Nodes and handles](nodes.md): evict and the next read
