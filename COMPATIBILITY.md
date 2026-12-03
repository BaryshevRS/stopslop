# Compatibility

Last updated: 3.1.0 (2026-12-03)

StopSlop follows Semantic Versioning. Stable surfaces change incompatibly only
in a major release. Experimental surfaces may change in a minor release; such
changes are called out in the changelog.

| Surface | Tier | Compatibility policy |
| --- | --- | --- |
| CLI flags and exit codes | Stable | New flags may be added; existing flags and exit code meanings change only in a major release. |
| Versioned JSON report | Stable | Fields may be added within a `schemaVersion`; removing or changing one increments it and requires a major release. |
| SARIF 2.1.0 report | Stable | New rules and optional properties may be added; existing required fields remain compatible. |
| `stopslop.json` schema | Stable | New settings may be added; configuration valid in a 2.x release stays valid in every later 2.x release. |
| Programmatic Node.js API | Experimental | Exported functions and TypeScript types may change in a minor release. |
| Agent plugins (`stopslop` skill and stop hook for Claude Code, Codex, Cursor, Gemini CLI) | Experimental | When the hook runs, what it reports, and the skill's instructions may change in a minor release. |

Findings and scores are not a compatibility surface. Detector fixes, threshold
calibration, and Knip or Clone Alert updates can change what a release reports
for the same code; such changes are called out in the changelog. Pin the
StopSlop version in CI when a gate must not move without a commit.

Version 2.1.0 scores nested functions independently and adds a separate JSX
complexity check. Existing baseline files remain valid, but changed finding
identities and new JSX findings can cause a previously passing gate to fail.
Review new findings before accepting them into a baseline. The experimental
God Function check is disabled unless explicitly enabled. There are no new
deprecations.

## Version 3.1.0

Knip reports runtime import cycles by default. The `import-cycle` finding can
fail a CI gate and can be accepted in a baseline. To disable the check, set
`knip.rules.cycles` to `"off"` in `stopslop.json`. JSON schema version 7 includes
the new finding kind and summary count.

Directory scans inside a Git worktree skip ignored untracked files. Tracked
files and new files outside Git's ignore patterns remain eligible for analysis.

## Version 3.0.0

God Function runs by default and can add findings to an existing CI gate. Set
`"godFunction": false` to disable it. JSON report schema version 7 removes
`thresholds.godFunction.sizeComplexity`. Finding details report
`data.nestedComplexity` and `data.totalComplexity`.

## Runtime support

- Node.js 22.13 or later.
- ESM only.
- Git-base gating requires the `git` executable and a non-shallow checkout that
  contains the requested base revision.

## Deprecations

Version 3.0.0 deprecates `godFunction.sizeComplexity`. The setting is
accepted in existing configs and ignored.
