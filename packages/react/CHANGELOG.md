# Changelog

## [0.7.1](https://github.com/frondruntime/frond/compare/react-v0.7.0...react-v0.7.1) (2026-12-11)


### Miscellaneous Chores

* **react:** Synchronize frondruntime versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/core bumped from 0.7.0 to 0.7.1

## [0.7.0](https://github.com/frondruntime/frond/compare/react-v0.6.1...react-v0.7.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* createRuntime requires the development and eventBufferSize options; leaving either out fails the type check and throws FrondRuntimeInvariantViolation at runtime. createTestRuntime defaults them to true and 512.
* Frond.MobX (createNode, the MobXNode types and FrondMobXProjectionError) is removed. Read node.result on the class node, or useNode in React.
* committed results are read-only and frozen in development; write through patchResult, setResult or an updater.
* useNode and useNodes throw FrondReactUsageError in development outside a MobX observer component, and do not rerender on result writes outside one.
* @frondruntime/react requires React 19 and suspends through React.use.

### Features

* @frondruntime/react requires React 19 and suspends through React.use. ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))
* committed results are read-only and frozen in development; write through patchResult, setResult or an updater. ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))
* createRuntime requires the development and eventBufferSize options; leaving either out fails the type check and throws FrondRuntimeInvariantViolation at runtime. createTestRuntime defaults them to true and 512. ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))
* Frond 0.7, the frozen committed snapshot result ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))
* Frond.MobX (createNode, the MobXNode types and FrondMobXProjectionError) is removed. Read node.result on the class node, or useNode in React. ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))
* useNode and useNodes throw FrondReactUsageError in development outside a MobX observer component, and do not rerender on result writes outside one. ([b079795](https://github.com/frondruntime/frond/commit/b0797955318525e649e6d21cd1d638968b0f8b97))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.7.0
  * peerDependencies
    * @frondruntime/core bumped from 0.6.1 to 0.7.0

## [0.6.1](https://github.com/frondruntime/frond/compare/react-v0.6.0...react-v0.6.1) (2026-11-20)


### Miscellaneous Chores

* **react:** Synchronize frondruntime versions


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.6.1
  * peerDependencies
    * @frondruntime/core bumped from 0.6.0 to 0.6.1

## [0.6.0](https://github.com/frondruntime/frond/compare/react-v0.5.0...react-v0.6.0) (2026-11-20)


### ⚠ BREAKING CHANGES

* Frond 0.6, a synchronous core for Hermes ([#28](https://github.com/frondruntime/frond/issues/28))

### Features

* Frond 0.6, a synchronous core for Hermes ([#28](https://github.com/frondruntime/frond/issues/28)) ([3767a73](https://github.com/frondruntime/frond/commit/3767a73e655dadf75a081a6a57a84c3b1ef84a0b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.6.0
  * peerDependencies
    * @frondruntime/core bumped from 0.5.0 to 0.6.0

## [0.5.0](https://github.com/frondruntime/frond/compare/react-v0.4.0...react-v0.5.0) (2026-10-22)


### ⚠ BREAKING CHANGES

* report message, name, fingerprint, tags, and contexts change shape; createRuntimeEventReports returns [] for non-reportable records; dependency-caused failures no longer produce their own reports.

### Features

* report errors by failing node, once at the source ([#24](https://github.com/frondruntime/frond/issues/24)) ([b98e22e](https://github.com/frondruntime/frond/commit/b98e22eec5717dff958920935bf741f02cf5416c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.5.0
  * peerDependencies
    * @frondruntime/core bumped from 0.4.0 to 0.5.0

## [0.4.0](https://github.com/frondruntime/frond/compare/react-v0.3.0...react-v0.4.0) (2026-08-02)


### ⚠ BREAKING CHANGES

* apps on this release require @frondruntime/hub at the matching version. A 0.3.x hub refuses the attachment with a message naming both versions, rather than accepting it and silently dropping the stream.

### Features

* typed signal lane, hub protocol 2, and the lint gate ([#18](https://github.com/frondruntime/frond/issues/18)) ([7363e4e](https://github.com/frondruntime/frond/commit/7363e4e2c1ecc81ac140fff563289d97891cd34b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.4.0
  * peerDependencies
    * @frondruntime/core bumped from 0.3.0 to 0.4.0

## [0.3.0](https://github.com/frondruntime/frond/compare/react-v0.2.0...react-v0.3.0) (2026-07-28)


### Miscellaneous Chores

* **react:** Synchronize frondruntime versions


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.3.0
  * peerDependencies
    * @frondruntime/core bumped from 0.2.0 to 0.3.0

## [0.2.0](https://github.com/frondruntime/frond/compare/react-v0.1.0...react-v0.2.0) (2026-07-27)


### ⚠ BREAKING CHANGES

* node authoring moves to serviceSpec.async/.effect(...) with flattened driver hooks; Driver.Async and Driver.Effect are removed from the public Driver namespace. Node and handle action calls are mode-native (the .async/.effect channels and handle.runAction are removed); use unwrapEffect/wrapPromise to cross the Promise/Effect boundary.

### Features

* mode-declared spec shapes, mode-native actions, lifecycle hardening (0.2.0) ([#13](https://github.com/frondruntime/frond/issues/13)) ([2b98dfb](https://github.com/frondruntime/frond/commit/2b98dfb256712a8fa86573f18ac0c08746bf7a28))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.2.0
  * peerDependencies
    * @frondruntime/core bumped from 0.1.0 to 0.2.0

## [0.1.0](https://github.com/frondruntime/frond/compare/react-v0.0.3...react-v0.1.0) (2026-07-15)


### ⚠ BREAKING CHANGES

* Node args must be canonical KeyInput values (JSON-shaped): functions, Dates, and class instances are rejected at compile time and at runtime with typed KeyErrors, including by React's arg fingerprinting. Action return values are no longer committed to node.result - update results exclusively through setResult/patchResult/setResultValidity. The snapshot API loses its purpose parameter (getSnapshotFor/getSnapshotSyncFor and RuntimeSnapshotPurpose removed; use getSnapshot/getSnapshotSync). The RuntimeEvents constructor namespace is removed; construct events as plain RuntimeEvent literals. Live-lease acquisition returns a Held | Failure | NodeMissing union that callers must narrow (Failure carries typed errors for acquisitions that recorded nothing). GraphFailure gains a ReleaseFailed variant. Driver.Effect pins its requirements channel to never. TimeBound result validity no longer overrides explicitly non-Current stored validity; runtime.stop() cleanup is uninterruptible and idempotent; event sinks deliver inline and are awaited before submissions settle.

### Features

* harden runtime lifecycle, enforce canonical args, unify result staging ([#11](https://github.com/frondruntime/frond/issues/11)) ([0a512e3](https://github.com/frondruntime/frond/commit/0a512e3084f86129bd35155d3780433e84b7e7c0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.1.0
  * peerDependencies
    * @frondruntime/core bumped from 0.0.3 to 0.1.0

## [0.0.3](https://github.com/frondruntime/frond/compare/react-v0.0.2...react-v0.0.3) (2026-06-30)


### Bug Fixes

* emit production JSX for published React dist ([#6](https://github.com/frondruntime/frond/issues/6)) ([af62ac4](https://github.com/frondruntime/frond/commit/af62ac4857c22231b4603765ad16a3535d484f51))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.0.3
  * peerDependencies
    * @frondruntime/core bumped from 0.0.2 to 0.0.3

## [0.0.2](https://github.com/frondruntime/frond/compare/react-v0.0.1...react-v0.0.2) (2026-06-27)


### Bug Fixes

* prepare package build pipeline ([#2](https://github.com/frondruntime/frond/issues/2)) ([7dfd180](https://github.com/frondruntime/frond/commit/7dfd180d1a7ff85238c10b6fd1723b5e3e8a3c72))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.0.2
  * peerDependencies
    * @frondruntime/core bumped from 0.0.1 to 0.0.2

## 0.0.1 (2026-06-27)


### Miscellaneous Chores

* **react:** Synchronize frondruntime versions


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 0.0.1
  * peerDependencies
    * @frondruntime/core bumped from 0.0.0 to 0.0.1
