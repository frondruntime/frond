// Where a retry goes. A node that failed on its own reasons is retried itself. One that failed with
// `DependencyFailed` would only meet its dependency's standing failure again, so its retry goes on
// down, through each dependency that holds a failure now, to the failed nodes with no failed
// dependency of their own; their cascade returns every failed dependent they hold to `Idle`, and
// the next read recovers the chain. The walk only reads: the job that runs it steps the targets.
import { DependencyFailed } from "../dependency";
import type { Fault } from "./answer";

/**
 * The nodes a retry of `start` restarts, each once: none when `start` holds no failure, `start`
 * itself when it failed on its own or no dependency of it holds a failure, and otherwise the
 * targets of each failed dependency. `faultOf` reads the failure a node holds now, and
 * `dependenciesOf` the nodes it declares it depends on.
 */
export const retryTargets = <N>(
  start: N,
  faultOf: (node: N) => Fault | undefined,
  dependenciesOf: (node: N) => ReadonlyArray<N>
): ReadonlyArray<N> => {
  const targets = new Set<N>();
  // A node reached twice, below two dependents, is walked once.
  const walked = new Set<N>();
  const walk = (node: N): void => {
    if (walked.has(node)) {
      return;
    }
    walked.add(node);
    const fault = faultOf(node);
    if (fault === undefined) {
      return;
    }
    const failedBelow =
      fault._tag === "Failed" && fault.failure instanceof DependencyFailed
        ? dependenciesOf(node).filter((dependency) => faultOf(dependency) !== undefined)
        : [];
    if (failedBelow.length === 0) {
      targets.add(node);
      return;
    }
    for (const dependency of failedBelow) {
      walk(dependency);
    }
  };
  walk(start);
  return [...targets];
};
