// A state as the tests compare it: on `Ready`, the result the node instance holds, so a test of a
// value reads the acquire's value, not the instance it is held in.
type WithResult<S> = S extends { readonly _tag: "Ready"; readonly value: infer V }
  ? Omit<S, "value"> & { readonly value: V extends { readonly result: infer R } ? R : V }
  : S;

export const readyResult = <S extends { readonly _tag: string }>(state: S): WithResult<S> =>
  (state._tag === "Ready" && "value" in state
    ? { ...state, value: (state.value as { readonly result: unknown }).result }
    : state) as WithResult<S>;
