# Changelog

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
