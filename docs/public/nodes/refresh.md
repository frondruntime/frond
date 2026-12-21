---
title: Params and refresh
description: Read when a node fetches with an input that changes, such as a filter or a page, or when a value must be fetched again without a new instance.
---

## Example

`Directory` is a room directory filtered by a `filter` param. `params` supplies the first params. `refresh` fetches again with params a caller hands it and writes the rooms into the box the acquire made, so the instance and its result stay the same.

<!-- region refresh.ts#directory -->

The test refreshes with another filter, then with an empty one that fails.

<!-- region refresh.test.ts#landedParams -->

A screen reads `Directory` with `Frond.Params.keep`, starts its field from `handle.params`, refreshes on each change, and shows a failed refresh from `handle.refreshState`.

<!-- region directory.tsx#screen -->

## A model result

A refresh of a `Model.Schema` result from `@frondruntime/sorus-effect` decodes the answer outside `context.update` and restores it inside the recipe. The result stays the instance the acquire made, and the restore lands or is dropped with the refresh's other writes.

```ts
const next = Model.decode(context.realm, Root, services)(answer);
context.update((_read, write) => {
  write.restore(context.result, next);
});
```

`Root` is the class of the result, `answer` the fetched data, and `services` the `Context.Context` the schema's decoding needs; a schema that needs none takes no third argument. `Model.restore` inside the recipe throws `sorus/made-in-recipe`, and the refresh ends in `Defect`: the call decodes, which makes boxes, and a recipe runs again when the refresh lands.

## Rules

- Params are a plain object of plain data, and a refresh aims at the whole object, never a patch, so a field it omits is not carried over. Params compare by value, as a key does.
- A value two consumers need to differ on at the same time belongs in the key, not the params: each instance has one set of params.
- A refresh changes the value only through boxes in the result, written with `context.update`, because the result object stays for the incarnation. The writes land with the params; a refresh that fails, is interrupted, or is superseded drops both.
- A refresh runs in the node's lane as `latest`. One aimed at the params in flight joins it; one aimed elsewhere supersedes it and interrupts its body.
- A refresh body names its own `timeout`; the acquire's does not carry over. With no incarnation, a refresh aimed at the params the next acquire fetches with, or at others with no earlier read, call or refresh waiting, runs or shares the acquire under the acquire's timeout; on a failed node, only other params restart it.

## Answers

| Call | Answers |
| --- | --- |
| `params: Frond.Params((key) => P)` | The node's first params, read once per instance from its key, so params a refresh landed end with the instance. A node that declares `params` declares a `refresh`. |
| `refresh: Frond.Refresh(body, options)` | Declares how the node fetches again. The body reads `context.params`, the params it aims at. |
| `RefreshContext` | An operation's context without `validity`, plus `update(recipe)`, which stages writes to the result's boxes. The recipe runs again at landing, so it computes from its `read` argument. |
| `RefreshOptions` | `timeout`, required, bounds the body once the lane runs it. |
| `handle.refresh(params?)` | An Effect that answers `void` once the refresh has landed, or a `ReadError` if it ended without landing. With no params it aims at the params in flight, else the landed ones. |
| `RefreshCall` | The type of `handle.refresh`: no argument for a node without params. Params that are not plain data, or params for a node that declares none, die with a `TypeError`. |
| `handle.params` | A Sorus computed of the landed params, or of the params the next acquire aims at. `undefined` for a node without params. |
| `handle.refreshState` | A Sorus computed of a `RefreshState`: `Settled`, `Running`, `Failed`, or `Defect`. A failure stays until a refresh lands or the incarnation ends. |
| `RefreshState` | The union `handle.refreshState` holds. |
| `Frond.Params.keep` | Passed in a hook's params position, reads the node with the params it holds and sets none. See [React](../react/react.md). |

## See also

- [Nodes and handles](./nodes.md): the key, and evict and the next read
- [Validity](../work/validity.md): a stale value starts a refresh
- [Live work and channels](../work/live.md): landed params restart the live body
- [React](../react/react.md): params and `Frond.Params.keep` in hooks
