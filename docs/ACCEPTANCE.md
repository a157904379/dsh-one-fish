# Independent release acceptance

This document defines the independent-release gates and the verified source baseline. A delivered archive's result is recorded outside the archive in `verification/clean-final.json` and `verification/RELEASE-ACCEPTANCE.md`, tied to its exact SHA-256. Read that report's `ok`, stage exits, isolation audit and cleanup; this document alone does not establish a passed archive. The final source suite passed **209/209**, with zero failures, cancellations or skips (Node v24.19.0, pnpm 10.34.5).

## Reproducible commands

```sh
node scripts/verify-independence.mjs --require-installed --json verification/root-independence.json
node --test --test-timeout=30000 tests/root*.test.mjs
pnpm run pack:release
node scripts/verify-clean.mjs --archive verification/local-dsh-one-fish-2.0.0.tgz --report verification/clean-final.json
```

`--archive` is required. The clean runner accepts the actual tarball, not a checkout and not the former shared-mind/release runtime. `--store-dir /path/to/pnpm/store` can reuse cached registry content; resolution and installed package paths must remain under the newly extracted package's own node_modules.

## Verified local facts and root contract

The dsh-doc skill was loaded before implementation. The running installation manifest reports DSH CLI **0.2.2-rc.5**. The project installs that same CLI as a development dependency. Observed test runtime: **Node v24.19.0**, **pnpm 10.34.5**.

The root test imports real Cordis 4.1.0, DSH Tools, SystemPrompt, Connection and app-boot from this project's own dependency graph. Connection's actual package is `@deepseek-ai/dsh-client-connection`, resolved through the locally installed CLI's SDK dependency, rather than a fictional `dsh-connection` package. It never consults an active profile or an installation environment fallback.

The two root tiers are separate:

| Tier | What is actually exercised | Checkout result |
| --- | --- | --- |
| SDK Host construction | Real Cordis Context, real Tools/SystemPrompt/Connection; root mounted with ctx.plugin; all five real child plugins awaited | Passed on the current checkout; archive outcome is digest-bound in the external report |
| Real DSH config Loader | The project's installed CLI dependency `dsh-app-boot.boot`, a unique temporary JSON config, a real Include/Loader entry and the same five children | Passed on the current checkout; archive outcome is digest-bound in the external report |
| Existing GUI visual review | Current authenticated GUI in light/dark themes and rendered feedback | Pending; this session has no browser-control tool |

Root tests check owner-only exact Fetch routes, resolved asynchronous status objects, UI/tool result and failure parity, unknown target/action, invalid JSON/input, disabled/waiting services, thrown/empty component results, and unload. The tool caller uses a real DSH scoped agent context and a real agent/pre-step message to establish the operator identity. Public-agent and empty-execution identities fail the actual management guard; the guard is never replaced with a stub. Non-owner Connection Peers receive 403.

The Loader tier additionally exercises four successful HTTP/tool configuration actions against the actual root Loader entry: two memory budget patches, one Weixin offline configuration patch and one QQ offline configuration patch. An in-memory `configEditor.edit(entry, change)` fixture validates candidates with the real Fiber schema, preserves other root/channel fields and awaits completion. Memory and native save failures retain the previous saved state; memory's active budget remains unchanged. This fixture exercises the root-to-editor contract; actual active-profile patch persistence and HMR are separate observations.

The latest scoped checkout run reported **9 tests, 9 passes, 0 failures, 0 skips**: six root/clean-gate tests and three scanner acceptance/rejection tests. Both Host tiers reported five children, `lifecycleErrors:0` and counters `{fetch:0,timers:0,processes:0,model:0,secretReads:0}`, then removed root services, tools and exact routes on unload. The Loader tier reported `configSaves:4`. Error-level diagnostics, `Invalid effect` and lifecycle disposal failures fail the tests. Evidence: [scoped Host log](../verification/clean-review-root-rerun.log) and [fenced diagnostic report](../verification/clean-review-fenced-rerun.json). This is checkout evidence; the archive outcome requires the external digest-bound report.

The shipped suite also includes [real AgentLoop runner tests](../tests/tieba-host-runner.test.mjs) with a deterministic in-process `LlmAdapter`. Those explicit offline model cycles cover tool execution, report writing, turn completion, cancellation and resource disposal. The root counters above describe default Host activation only. In-process fixture requests are distinct from external model/platform network requests; the network audit measures attempted transport use separately.

Earlier [negative-archive evidence](../verification/clean-contract-failure.json) records an incomplete archive stopping at `ARCHIVE_FROZEN_LOCKFILE_MISSING` with pending Host tiers and cleanup. This review did not pack an archive or invoke the final clean runner.

## Independence gate

The production scan covers root runtime modules plus memory, channels and client code, including lazy modules and the real Tieba model runner. It checks old-plugin bare imports/dependency declarations, missing or escaping relative imports, undeclared runtime packages, host-specific path literals and production symlinks. It verifies manifest exports, patch/locale/icon resources, package allowlist coverage and vendored license/notices files. Comments and quoted import examples are treated as data.

The default scan supports archives before dependency installation and reports missing installed packages as warnings. `--require-installed` turns unresolved production package dependencies into `RUNTIME_DEPENDENCY_NOT_INSTALLED` failures; the clean runner always selects this strict mode after its frozen install. Dependencies resolving outside this package's own `node_modules` fail either mode.

One audited portability exception is explicit: `/opt/google/chrome` in the Linux browser executable candidate list is a standard optional system executable probe. It remains listed in scanner warnings. File-URL imports and user/old-profile paths still fail the gate.

The latest strict checkout scan found **223 production files, 11 declared runtime package names and 12 vendored license files**, including `channels/tieba/model-runner.js`. It passed with one standard Chrome probe warning and no missing dependency warnings. Evidence: [strict independence report](../verification/clean-review-strict-rerun.json). Package counts will be re-recorded from the final archive.

## Clean runner isolation and evidence

The runner creates one owned mkdtemp root, validates archive entries and rejects links, special entries, traversal paths, included `node_modules` and credential/environment files before extraction. The package's bundled lock is restored from `locks/pnpm-lock.yaml` when necessary, then pnpm install runs with `--frozen-lockfile` and `--ignore-scripts`; the lock hash must remain unchanged. Registry installation network and inherited proxy routing are allowed only for that installation stage.

Children use an environment allowlist. Old `DSH_PROFILE`, `DSH_PROFILE_DIR`, `DSH_INSTALL_DIR`, `DSH_NODE_EXECUTABLE`, `NODE_PATH`, inherited `NODE_OPTIONS` and platform secrets are absent. Explicit `HOME`, `USERPROFILE`, AppData, `DSH_HOME`, XDG state/config/data/cache, npm configuration/cache, pnpm home and temporary paths all point inside the owned temporary root. A dedicated check confirmed isolated `pnpm --version` works with these replacements: [tool evidence](../verification/clean-review-tools.json). The current profile is never installed, modified or restarted.

After installation, a Node preload blocks fetch, HTTP(S), socket/TLS, UDP and DNS, including callback/promise Resolver methods. A resolver hook rejects former plugin packages, dependency imports outside the package and file imports outside the owned sandbox. A separate active self-test deliberately triggers ten network APIs, an old-plugin import and an escaped file import and verifies their audit records; its expected probes use their own audit directory. Default Host counters and the production audit remain separate from these intentional self-tests.

Each preload writes an initial audit and records its PID, parent PID and entry file. Ordinary Node stages require their own PID audit. On the observed Node 24 runtime, `node --test` does not preload its parent process, so test stages require a matching preloaded worker audit for **every explicitly listed test file**, using parent PID and entry path. Missing or malformed audits keep network counts unknown and fail acceptance. The initial over-strict parent-PID diagnostic and corrected rerun are retained in [before](../verification/clean-review-fenced-diagnostics.json) and [after](../verification/clean-review-fenced-rerun.json) evidence; the corrected scoped run has complete audits, no missing workers, zero transport/old-plugin/escaped-import attempts and confirmed temporary cleanup.

The runner executes strict production closure/resource checks, real root entry import, all shipped tests and a separate real Host/Loader load-unload run. Evidence includes archive SHA-256, pnpm/Node versions, lock hash, archive/extracted per-file inventories, stage commands/PIDs/exit codes, test summary, Host tiers and raw per-process audit records. Temporary data is removed in `finally` on success or failure, including malformed-audit failures. A failed stage retains `ok:false`; an unexecuted Host tier remains pending.

No browser success is inferred from a manifest, a JavaScript parse, a temporary loader or a mock page. Visual verification and live-platform send/receive remain unobserved. Final whole-suite execution, packing and clean-archive acceptance belong to the lead after this review's stop-write handoff.
