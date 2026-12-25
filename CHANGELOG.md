# Changelog

All notable changes to StopSlop will be documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.1.2](https://github.com/BaryshevRS/stopslop/compare/v3.1.1...v3.1.2) (2026-12-25)


### Bug Fixes

* update Clone Alert to 2.2.1 ([a08223f](https://github.com/BaryshevRS/stopslop/commit/a08223f2688af06c75575a7d092156570fa56269))
* upgrade Clone Alert to stop out-of-memory crashes on JSX text ([9d56e07](https://github.com/BaryshevRS/stopslop/commit/9d56e07d1f8715c2acf378104ac2c50849c9a835))

## [3.1.1](https://github.com/BaryshevRS/stopslop/compare/v3.1.0...v3.1.1) (2026-12-04)


### Bug Fixes

* exclude stopslop from unused dependencies ([7f76c95](https://github.com/BaryshevRS/stopslop/commit/7f76c95f4845a61ab1a39ebe3eb06bdb747f3d4a))

## [3.1.0](https://github.com/BaryshevRS/stopslop/compare/v3.0.0...v3.1.0) (2026-12-03)


### Features

* detect import cycles and respect Git ignores ([e7c45c3](https://github.com/BaryshevRS/stopslop/commit/e7c45c355e4118ea49948cb769f11fb3bee450bd))

## [3.0.0](https://github.com/BaryshevRS/stopslop/compare/v2.1.0...v3.0.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* JSON report schema 7 removes thresholds.godFunction.sizeComplexity. God Function runs by default and reports by local function count and SArF groups.

### Features

* add SArF extraction suggestions ([ca1cc0a](https://github.com/BaryshevRS/stopslop/commit/ca1cc0a667b5777f3bf79cce8f60497f732e15a1))
* enable God Function by default ([427234e](https://github.com/BaryshevRS/stopslop/commit/427234e82726653bbe83d769ddf76df55a0eedee))

## [2.1.0](https://github.com/BaryshevRS/stopslop/compare/v2.0.0...v2.1.0) (2026-11-22)


### Added

- Measure JSX cognitive complexity separately from function logic. Each nested
  function and callback now receives its own complexity score.
- Add an experimental, opt-in God Function check. Set `"godFunction": {}` in
  `stopslop.json` to detect large closures and inspect extraction candidates.

### Changed

- Complexity findings and scores can change for existing code. When upgrading
  from 2.0.0, existing baselines can report new findings because nested function
  identities and JSX rule IDs have changed. Review the findings before updating
  the baseline; CI gates may fail until they are addressed or accepted.

### Fixed

- Write complete JSON and SARIF reports to pipes before the CLI exits.

## [2.0.0](https://github.com/BaryshevRS/stopslop/compare/v1.2.1...v2.0.0) (2026-11-21)


### Breaking changes

- Require Node.js 22.13 or later. Node.js 20 and 22.12 are no longer supported.

### Changed

- Update Clone Alert from 1.1.5 to 2.0.0, Knip from 6.44.1 to 6.47.0,
  and Oxc Parser from 0.156.0 to 0.159.0. These updates can change findings
  and scores for the same codebase. Clone Alert 2.0 uses TypeScript 7.1 beta.
- Refresh the configuration schema with Knip's new options and plugins.
- Make the agent stop hook fall back to StopSlop 2 when no local version is installed.

## [1.2.1](https://github.com/BaryshevRS/stopslop/compare/v1.2.0...v1.2.1) (2026-11-02)

### Fixed

- Include anonymous callbacks, default exports, and other unnamed function
  owners in cognitive-complexity checks. Inline route handlers were previously
  skipped when no enclosing named function owned them. Nested functions remain
  counted once, as part of their owner.
- Recommend connecting an orphan feature to production when it is needed, or
  removing it with its test when it is not. Add a verified example to the README.

### Changed

- Update Knip from 6.39.0 to 6.44.1, Clone Alert from 1.1.3 to 1.1.5, and
  oxc-parser from 0.139.0 to 0.156.0. Engine updates can change findings and scores
  for the same codebase. Knip remains pinned to the verified version.
- Adapt the Knip integration to its catalog array API and regenerate the
  configuration schema from the updated Knip release.

## [1.2.0](https://github.com/BaryshevRS/stopslop/compare/v1.1.0...v1.2.0) (2026-10-02)


### Features

* add agent plugins with a stop hook and the stopslop skill ([3693e7a](https://github.com/BaryshevRS/stopslop/commit/3693e7ad4bf4d25caf6643ee14f2d31b9616ac22))
* agent plugins and rule help ([d11c3af](https://github.com/BaryshevRS/stopslop/commit/d11c3af457c0a74074babca5928a33e5a05fe374))
* **report:** explain every rule in SARIF and JSON ([da960c1](https://github.com/BaryshevRS/stopslop/commit/da960c1648610671b55ba6eb3257d22e1e86f312))

## [1.1.0](https://github.com/BaryshevRS/stopslop/compare/v1.0.0...v1.1.0) (2026-10-02)


### Features

* **dead-code:** report Knip configuration hints ([4e06762](https://github.com/BaryshevRS/stopslop/commit/4e06762878a6380234bc98f439fb6a26f85e0ad6))

## [1.0.0](https://github.com/BaryshevRS/stopslop/compare/v0.2.0...v1.0.0) (2026-08-05)


### Features

* optimize npm and Context7 discovery ([9a22e93](https://github.com/BaryshevRS/stopslop/commit/9a22e9305a0f1ea2dcfd35be04abcccef7f1752a))


### Miscellaneous Chores

* release 1.0.0 ([14c73a6](https://github.com/BaryshevRS/stopslop/commit/14c73a6e768aa774ee840275b8f32491b9ee6a9a))

## [0.2.0](https://github.com/BaryshevRS/stopslop/compare/v0.1.2...v0.2.0) (2026-08-05)


### Features

* make AI slop badge a baseline gate ([e1e599f](https://github.com/BaryshevRS/stopslop/commit/e1e599fd61c3897e798a534ea0866370f690557c))


### Bug Fixes

* **ci:** keep npm pack JSON clean ([c512786](https://github.com/BaryshevRS/stopslop/commit/c5127861c3f56ac014607e1c908aa3cbff34810a))

## [0.1.2] - 2026-08-02

### Fixed

- Invalid configuration, empty source scans, and hard analysis failures now exit
  with code 2 before writing reports, badges, or baselines.

### Changed

- StopSlop-owned configuration fields are validated at runtime instead of
  silently accepting unknown properties, wrong types, or invalid ranges.
- Knip is pinned to the verified 6.31.0 release, and the packed-package smoke
  test now executes a complete four-signal analysis in a clean consumer project.
- Detection thresholds are marked final and their two-axis calibration is
  documented consistently with the runtime defaults.

## [0.1.1] - 2026-08-02

### Fixed

- Windows path canonicalization for Git-base gating and Knip orphan-feature analysis.
- Cross-platform schema verification under CRLF checkouts.

### Changed

- npm releases now use GitHub Trusted Publishing with OIDC and no stored registry token.

## [0.1.0] - 2026-08-01

### Added

- Cognitive-complexity, god-module, god-class, and multi-class-file analysis.
- Clone detection through Clone Alert and dead-code analysis through Knip.
- Orphan-feature detection for code kept alive only by its paired test.
- Versioned JSON, terminal, Shields, and SARIF 2.1.0 reports.
- Committed baselines and temporary-worktree Git-base gating for new findings.
- Configurable thresholds, score calibration, and a published JSON Schema.

[0.1.2]: https://github.com/BaryshevRS/stopslop/releases/tag/v0.1.2
[0.1.1]: https://github.com/BaryshevRS/stopslop/releases/tag/v0.1.1
[0.1.0]: https://github.com/BaryshevRS/stopslop/releases/tag/v0.1.0
