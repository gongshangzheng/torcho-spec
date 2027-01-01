# Active Torcho Spec changes

Inventory from `torcho-spec` commit `d32ff49c` and `torcho-core` commit `d0d05cc2`. The Torcho Spec planning root contained nine active changes and no planning or aborted changes. The lists below include all 38 `TODO` headings, including parent headings, and the six headings already in progress or pending acceptance. Progress counts refer to leaves.

## `browser-task-graph-compute` (0/3)

- `TODO`: `upstream-freeze`, `snapshot-contract-tests`, `react-flow-refresh`.
- The shared snapshot contract and dependency and wave interfaces must freeze before implementation. Browser and embedded webview acceptance follow implementation.

## `personaplex-duplex-migration` (1/2)

- `TODO`: `cyberverse-migration-todos`.
- CyberVerse owns the backend migration. Update this task after verification in the CyberVerse repository.

## `task-graph-design-wiki` (4/9)

- `DOING`: `spec-wiki-server-page` (parent).
- `TODO`: `core-doc-embed-offline-read`, `compile-principles-offline-output`, `release-archive-content-chain`, `app-active-core-parameters`, `task-graph-host-core-flag`, `installed-browser-acceptance`, `app-webview-acceptance`.
- Core owns offline delivery and release packaging. Torcho App owns executable selection and embedded webview acceptance. The installed browser and webview checks require an end-to-end run.

## `task-split-and-dynamic-dependencies` (3/5)

- `DOING`: `in-place-subtree-split-acceptance`.
- `TODO`: `combined-split-dependency-validation`.
- The combined task depends on acceptance of the in-place split. Integration tests can exercise both operations before independent acceptance.

## `task-verify-state` (9/13)

- `TODO`: `core-principal-enforcement`, `driver-principal-workitems`, `authorization-self-verification-block`, `acceptance-outcome-transitions`, `core-principal-contract-tests`.
- The local CLI distinguishes `DOING` from pending acceptance (`VERIFY`) and rejects a recorder ID that matches the task driver. Core owns authenticated identity, independent verifier assignment, authorization, and explicit redispatch.

## `torcho-spec-release-contract` (4/7)

- `TODO`: `ci-platform-install-module-location`, `core-release-task-graph-load`, `core-enable-reuse-failure-protection`.
- The release tasks require a formal release installer, the platform CI matrix, and the Core consumer. A local package installation provides evidence for the local CLI only.

## `tspec-baseline-specs-and-fsm` (2/8)

- `DOING`: `six-core-baseline-specs`, `global-fsm-viewer-reads`.
- `VERIFY`: `automation-read-contract-validation`.
- `TODO`: `capability-contract-owners`, `retire-invalid-legacy-specs`, `remove-legacy-specs-validation`.
- The three migration tasks depend on acceptance of the six core specs. Global machine checks span the CLI and viewer.

## `tspec-cli-entity-discovery` (0/14)

- `VERIFY`: `command-definition-help-domain`.
- `TODO`: `derived-completions-skill-validation`, `full-retired-schema-templates`, `instruction-key-desc-content`, `task-handle-fact-action-projection`, `offline-roles-lock-permission-handoff`, `json-failure-diagnostics-budget`, `migrate-callers-machine-graph-hc`, `graph-host-interface-isolation`, `research-enabled-script-compatibility`, `skill-template-parity-install`, `cross-interface-blank-e2e`, `change-new-quick-boundary`, `criterion-evidence-acceptance-spec-write`.
- The change reported no startable leaves at the inventory snapshot. Several task contracts already have local implementation. Keep the recorded workflow states until independent review, platform checks, and cross-repository acceptance are complete.

## `tspec-go-migration-evaluation` (0/2)

- `TODO`: `await-interface-freeze-install`, `go-equivalence-cost-evaluation`.
- Evaluation follows interface freeze, installed CLI acceptance, and accumulation of representative test cases.

## Core delivery ledger

The `track-pending-mainline-builds` leaf `items-192-200-tspec` (`1261ef96`) remains `TODO`. It covers local installed CLI acceptance, including rejection without file changes, and `change quick --apply`, including structured guard errors. The Core gate is tracked by `task-submit-verifier-runtime` (0/2): guarded submit and queue integration, followed by signoff and runtime isolation verification.
