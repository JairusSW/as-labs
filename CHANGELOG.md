# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Stage 1

- Added the `as-labs` experimental package layout.
- Added root and feature-specific branch hinting imports.
- Added a root umbrella transform and a feature-scoped branch-hinting transform.
- Implemented wasm custom section emission for `metadata.code.branch_hint`.

### Stage 2

- Converted the transform implementation to TypeScript and built output under `dist/`.
- Added Vitest coverage for section placement, imported function indices, root entrypoints, and feature-specific transform entrypoints.

### Stage 3

- Added basic `as-test` coverage for AssemblyScript-facing imports and runtime semantics.
- Added release metadata, license, and packaging cleanup for npm publishing.
