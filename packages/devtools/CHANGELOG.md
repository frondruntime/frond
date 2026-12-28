# Changelog

## [1.0.0-beta.4](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-beta.2...devtools-v1.0.0-beta.4) (2026-12-28)


### ⚠ BREAKING CHANGES

* code that reads `instance.dependencies` or `view.node.dependencies` from outside the node's class no longer compiles. Read the dependency through your own node's declared dependencies instead.

### Features

* Frond 1.0.0-beta.4 ([#65](https://github.com/frondruntime/frond/issues/65)) ([634540a](https://github.com/frondruntime/frond/commit/634540a65f7366be2060e8d33c209d0635544b26))
* **hub:** show Sorus state in depth, and log each Sorus write when the app asks ([#63](https://github.com/frondruntime/frond/issues/63)) ([32e78d7](https://github.com/frondruntime/frond/commit/32e78d73f65e5240a6d3ecb39a3b8b3a42f8cf11))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-beta.4
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-beta.2 to 1.0.0-beta.4

## [1.0.0-beta.2](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-beta.1...devtools-v1.0.0-beta.2) (2026-12-26)


### ⚠ BREAKING CHANGES

* **core:** an operation writes with Frond.Journal.stage and Frond.Journal.update in place of context.update, takes optimistic on the stage, and uses Frond.Journal.invalidate or confirm in place of context.validity

### Features

* **core:** a runtime is AsyncDisposable and stops on await using ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* **core:** defects "opaque" on every body kind keeps a defect's text out of every outlet ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* **core:** operation bodies write through Frond.Journal stages, and Frond.Operation drops optimistic and the call-held validity ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* move to Sorus 1.0.0-beta.2 ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* **react:** failureOf reads the outcome a hook threw ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))


### Bug Fixes

* **core:** a caller that leaves as its call settles no longer interrupts the call ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* **core:** stop starts its shutdown even if a step before it throws ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))
* **hub:** a request takes only an answer of the kind it asked for ([f05717a](https://github.com/frondruntime/frond/commit/f05717a3118d9593ab21950b83437ab9fbf8fde4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-beta.2
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-beta.1 to 1.0.0-beta.2

## [1.0.0-beta.1](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-beta.0...devtools-v1.0.0-beta.1) (2026-12-23)


### ⚠ BREAKING CHANGES

* **core:** refuse every read and listing of a replaced node's dependencies

### Features

* **core:** expose read-only result validity in refresh bodies ([89d4f3a](https://github.com/frondruntime/frond/commit/89d4f3a6938ca142f70448e8331c4a0f74dd8b38))
* **core:** Runtime.start takes replace, and Frond.Runtime.replace is on the main entry ([89d4f3a](https://github.com/frondruntime/frond/commit/89d4f3a6938ca142f70448e8331c4a0f74dd8b38))


### Bug Fixes

* **core:** end a successful acquire or close span with no value ([89d4f3a](https://github.com/frondruntime/frond/commit/89d4f3a6938ca142f70448e8331c4a0f74dd8b38))
* **core:** refuse every read and listing of a replaced node's dependencies ([89d4f3a](https://github.com/frondruntime/frond/commit/89d4f3a6938ca142f70448e8331c4a0f74dd8b38))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-beta.1
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-beta.0 to 1.0.0-beta.1

## [1.0.0-beta.0](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-alpha.2...devtools-v1.0.0-beta.0) (2026-12-21)


### Features

* move to Sorus 1.0.0-beta.0 and the 1.0 beta line ([113d394](https://github.com/frondruntime/frond/commit/113d3942e69e33120c0def9229edd0faaaeb9cc4))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-beta.0
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-alpha.2 to 1.0.0-beta.0

## [1.0.0-alpha.2](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-alpha.1...devtools-v1.0.0-alpha.2) (2026-12-14)


### ⚠ BREAKING CHANGES

* **core:** `Frond.Key.structure` takes no projection, and a key with fields beyond its key type no longer compiles; events and inspect entries carry `keyText` for `identity`; a classify wrap inside a retry or a catch that fails again is lost; an operation body's invalidate lands with its call.

### Features

* **core:** exact structure keys without projections, keyText, and optimistic operations ([#45](https://github.com/frondruntime/frond/issues/45)) ([1fa1259](https://github.com/frondruntime/frond/commit/1fa1259e9a8067c30777a00b5fd0ac4ad043a051))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-alpha.2
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-alpha.1 to 1.0.0-alpha.2

## [1.0.0-alpha.1](https://github.com/frondruntime/frond/compare/devtools-v1.0.0-alpha.0...devtools-v1.0.0-alpha.1) (2026-12-09)


### ⚠ BREAKING CHANGES

* **core:** the failures option is removed, context.node leaves body contexts, and dependencies and params functions must be wrapped in Frond.Dependencies and Frond.Params. See the Changelog page.

### Features

* **core:** classify failures by their error class, type self in node bodies, and finish stop before it answers ([#41](https://github.com/frondruntime/frond/issues/41)) ([dd9a7b2](https://github.com/frondruntime/frond/commit/dd9a7b22707adf8c3a6bb6cdebc173832ba14e72))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/core bumped to 1.0.0-alpha.1
  * peerDependencies
    * @frondruntime/core bumped from 1.0.0-alpha.0 to 1.0.0-alpha.1
