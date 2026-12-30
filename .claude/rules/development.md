# Development

## Development Modes

| Mode            | Command                       | Backend                | Use Case            |
| --------------- | ----------------------------- | ---------------------- | ------------------- |
| Mock API        | `just dev-mock`               | Synthetic data (:5050) | Frontend UI work    |
| Full Stack      | `just dev` + `just db-seed`   | PostgreSQL (:5000)     | Feature development |
| Production Data | `just dev` + `just db-import` | 18GB dump              | Bug reproduction    |

**Choose Mock API when:**

- Developing UI components or styling
- No database queries need testing
- Want fastest possible iteration (no K8s/Docker)

**Choose Full Stack when:**

- Testing data fetching logic
- Verifying database queries
- Need realistic data relationships

**Choose Production Data when:**

- Reproducing a specific production bug
- Testing with real-world data distributions

## Verifying Changes in the Browser (`just dev-mock`)

- **Page reloads mid-check are Vite, not the app.** The first time a lazily
  loaded panel pulls in a dependency Vite hasn't pre-bundled (a Vuetify
  component, a d3 submodule), the dev server logs
  `optimized dependencies changed. reloading` and reloads the page. A Playwright
  `evaluate` in flight fails with "Execution context was destroyed". Check the
  dev-server log for that line and re-run; a cold dev server may do this several
  times before it settles.
- **Deep links need the camera params.** A URL with only
  `?level=postalcode&postalcode=00100` loaded at the start level in testing
  (2026-09); the same link with `lon`, `lat`, `alt`, `heading` and `pitch`
  restored the postal code. Copy the full URL the app writes after a search
  rather than hand-writing one.

## Skaffold/Kubernetes Development

**One-Command Start:**

```bash
just dev-mock  # Mock API (fastest - no database/K8s required)
just dev       # Local frontend + K8s services (fast iteration)
just dev-full  # All in containers (closer to production)
just stop      # Stop all services
```

**Profiles:**

- Default: Full stack with PostgreSQL + PostGIS
- `services-only`: Backend services only (use with `bun run dev`)
- `frontend-only`: Frontend only (assumes services running)
- `e2e-with-prod-data`: E2E testing with cloned production data

## Building

```bash
bun run build    # Production build (runs scripts/precompress.mjs after vite build)
bun run dev      # Development server with hot reload
bun run lint     # Biome check
bun run lint:fix # Biome auto-fix
```

`bun run build` ends with a precompression step (`scripts/precompress.mjs`)
that writes a gzip-9 `.gz` and a brotli-11 `.br` sibling for each large
compressible file in `dist/`. nginx serves them with `gzip_static` and
`brotli_static` (the image compiles `ngx_brotli`, #876), so a browser that
accepts `br` gets the `.br`. Sentry's large-payload size is the brotli size:
the `hsy_po.json` event reported exactly its brotli-11 size (#1235). If a build
artifact seems stale or doubled, check for orphaned `.gz` or `.br` files.

## Dev and Preview Servers Bind to Loopback

`bun run dev`, `bun run dev:test` and `bun run preview` listen on `localhost`
only (#969). Both servers carry the `devProxy` table from `vite.config.js`, and
its `/digitransit` entry adds `digitransit-subscription-key` to every request
it forwards. Bound to all interfaces, that makes the machine a forward proxy
that spends the key for anyone on the same network.

- **Device testing** (a phone or tablet on the LAN): opt in for that one run
  with `bun run dev -- --host`. Stop it when done.
- **Do not add `--host` back** to a script, `lighthouserc.cjs`, or `server.host`
  / `preview.host` in `vite.config.js`. `tests/unit/config/devServerLoopback.test.js`
  fails if you do.
- Every harness reaches the server at `http://localhost:<port>`: Playwright's
  `webServer`, the CI health check, `just test-performance`,
  `scripts/test-e2e-ci.mjs` and Lighthouse CI. On macOS Vite binds `[::1]`
  only, so `http://127.0.0.1:<port>` is refused. Use `localhost`.

## Merge Commits Must Be Conventional

The `conventional-pre-commit` hook validates **merge commits too** — git's
default `Merge remote-tracking branch '...'` subject is rejected. A
conflict-free `git merge main` auto-commits the default subject and fails
the hook immediately, so pass the message on the merge itself:

```bash
git merge main -m "chore(merge): merge main into <branch>"
```

When committing a conflict resolution, the same subject goes on the commit:

```bash
git commit -m "chore(merge): merge main into <branch>"
```

(The subject disappears on squash-merge anyway; it only needs to satisfy the
hook.)

## A PR Description Becomes the Commit Body — release-please Must Parse It

This repo squash-merges with `PR_BODY`, and GitHub hard-wraps the description at
72 characters. release-please's parser throws on any body line whose first word runs
into an unclosed `(` (`` `name( ``, `<call>(`, a fenced code line) and **silently
skips the commit**: a `feat:`/`fix:` PR merges green and cuts no release. Mechanism
and evidence: `docs/workflows/release-please-commit-parsing.md`.

- **The `Squash commit parses` check** (`enforce-conventional-commits.yml`) runs
  `scripts/check-commit-message.mjs` on the title and description and names the
  failing line: reword that sentence, or add an override section. The `Fix PR title`
  job's rewrite starts no new run, so edit the PR afterwards to re-run the check.
  Locally:
  `PR_NUMBER=12 PR_TITLE="$(gh pr view 12 --json title -q .title)" PR_BODY="$(gh pr view 12 --json body -q .body)" node scripts/check-commit-message.mjs`.
- **Prefer inline code to fenced blocks** in PR descriptions for this repo.
- **Check after merging any `feat:`/`fix:`/`perf:`/`revert:` PR** that the release
  PR picked it up:
  `gh pr list -R ForumViriumHelsinki/R4C-Cesium-Viewer --state open --head release-please--branches--main--components--r4c-cesium-viewer`
  (a `--search 'chore(main): release'` query returns nothing even while it is open).
  A dropped commit logs `commit could not be parsed`.
- **Recovery**: add a `BEGIN_COMMIT_OVERRIDE` / `END_COMMIT_OVERRIDE` section holding
  the conventional commit message to the merged PR's description, then re-run
  release-please with `workflow_dispatch`.
- **Do not name the override marker in a description you do not mean as an
  override.** release-please finds it as plain text anywhere in the description and
  parses whatever follows it instead of the commit.

## CI/CD

Container build/release use the org reusable workflows (`ForumViriumHelsinki/.github`) with a build-once/promote pattern.

- `container-build.yml` — calls `reusable-container-build.yml` on release-please PRs; produces a `:next-{version}` pre-release image
- `container-release.yml` — calls `reusable-container-release.yml` on `release: published`; promotes the pre-release image to semver tags via manifest retag (seconds, not minutes), with a full rebuild as fallback
- `release-please.yml` — manages releases and CHANGELOG via conventional commits
- `lighthouse.yml` — performance monitoring on PRs
- `upstream-contract.yml` — weekdays at 06:17 UTC and on `workflow_dispatch`, never on PRs: `scripts/upstream-contract.mjs` asks each live upstream (pygeoapi, kartta.hel.fi, kartta.hsy.fi, geo.stat.fi, SYKE) once and reports `down` (an outage, not an app regression), `drift` (a 4xx, the wrong body type, or a property the mock API emits that the live pygeoapi collection lacks) or `ok`. The test suites answer these services from mocks, so this is where an upstream change shows. Recorded drift goes in `KNOWN_DRIFT` with its issue. An entry that live has since fixed fails the run as `stale`, so the list cannot outlive the drift it records.

Sentry build args (`SENTRY_AUTH_TOKEN`, `VITE_SENTRY_DSN`) reach the build via the reusable workflows' `secret-build-args` passthrough — secrets cannot flow through plain `inputs.build-args` on reusable-workflow callers. The build arg `VITE_SENTRY_DSN` takes its value from the `SENTRY_DSN` secret, which Terraform writes (`infrastructure/github/secrets_sentry.tf`) with the DSN of the `r4c-cesium-viewer` Sentry project; `vite.config.js` uploads source maps to the same project (#1230). The repo secret named `VITE_SENTRY_DSN` is a hand-set leftover holding the legacy `regions4climate` DSN; do not read it. The non-secret `VITE_SENTRY_ENVIRONMENT=production` goes through plain `build-args`, and the Dockerfile forwards it to Vite. It is the only way a build reports as `production`: `src/utils/sentryEnvironment.js` tags any other production-mode build `local` (#995). CI builds (`test.yml`, `lighthouse.yml`) carry no DSN and send nothing to Sentry. `tests/unit/utils/sentryEnvironment.test.js` fails if a workflow other than the two container workflows sets `VITE_SENTRY_DSN`.

### Workflows That Push to PR Branches

`auto-fix.yml` runs on `workflow_run` whenever Test Suite or Lighthouse CI fails on any branch other than `main`, and it pushes `fix(auto):` commits to that branch. While `main`'s own Test Suite is red, every PR's Test Suite fails too, so every PR gets an AI auto-fix run. During a run that opens, rebases or merges several PRs, those commits race the run's own pushes. Disable the workflow for the duration and re-enable it afterwards, with a tracker so the re-enable is not forgotten:

    gh workflow disable auto-fix.yml
    gh workflow enable auto-fix.yml

That was done three times on 2026-09-23 and 2026-09-24 for the 24-PR issue round. `claude-review.yml` has been `disabled_manually` since 2026-03-19, so PRs get no Claude review. The file declares a trigger, but only the API state shows whether the workflow runs: `gh api repos/ForumViriumHelsinki/R4C-Cesium-Viewer/actions/workflows --paginate --jq '.workflows[] | "\(.state) \(.path)"'`.

### Verifying a Release Reached `deploy/values.yaml`

ArgoCD Image Updater writes two keys in `deploy/values.yaml`: `image.tag`, for the app, and `migrations.image.tag`. It does not always write both in one PR. 1.58.0 arrived in a single update (#990). 1.59.0 arrived as #1047, which bumped only `migrations.image.tag`, followed two minutes later by #1048, which bumped `image.tag`. Check the app key itself, `git show origin/main:deploy/values.yaml | awk '/^image:/{f=1} f && /^  tag:/{print; exit}'`. A match for the version anywhere in the file can come from the migrations key while the app still runs the old image.

### Security Scan (`bun audit` gate)

The Security Scan job runs `bun scripts/security/audit-gate.mjs` (locally: `just audit`). It is blocking and fails when:

- `bun audit` reports an advisory that is not on `.github/audit-allowlist.json`;
- an allowlist entry is malformed or past its `expires` date;
- a `package.json` override floor (`^x.y.z`) is itself inside a vulnerable range, checked against the npm bulk advisory endpoint that `bun audit` also uses.

Fix an advisory by raising a direct dependency or an override floor, then refresh the lockfile. `bun audit fix` (bun ≥1.4) moves transitive packages to the lowest safe version within their dependents' ranges. CI pins bun 1.3.14, so confirm the result with `mise exec bun@1.3.14 -- bun install --frozen-lockfile`. Allowlist an advisory only when no fixed version is reachable. Each entry needs the GHSA `id`, the `package`, a `reason` and an `expires` date (#947).

### Lighthouse CI

`lighthouse.yml` runs `lhci collect` against `bun run preview`. Hazards specific to this heavy CesiumJS app:

- **Performance numbers are measured under a pinned render profile ([ADR-011](../../docs/adr/ADR-011-lighthouse-render-profile.md)).** The runner has no GPU. `lighthouserc.cjs` forces SwiftShader for WebGL and CPU compositing, and the Lighthouse build caps Cesium at `LIGHTHOUSE_TARGET_FRAME_RATE` (0.5 fps, `src/utils/lighthouseRenderProfile.js`). The performance score, TBT, Speed Index and TTI are a trend between CI runs, not what users with a GPU see. Compare a PR's numbers with recent CI runs, never with a local run or with runs from before ADR-011. The `Check render profile` step fails the job when a run used another renderer or cap, or never started the viewer (no WebGL); the PR comment states the profile. Rendering performance on a real GPU is the Playwright performance tests' job (`tests/performance/`).
- **`chromeFlags` must be one space-separated string.** lhci 0.15 appends `' --headless=new'` to it with `+`, so an array is comma-joined into one bogus switch and no flag applies. That was the state until ADR-011. `tests/unit/ci/lighthouseRenderProfile.test.js` pins it.
- **Changing the profile breaks the series.** A different cap, renderer flag or Chrome flag makes later runs incomparable with earlier ones; say so in the PR that changes it.

- **Source maps cause `PROTOCOL_TIMEOUT`.** Lighthouse fetches response bodies over the DevTools protocol (hardcoded 30s). The multi-MB Cesium source maps — and the `valid-source-maps` / byte-weight audits that read them — reliably trip it and crash `lhci collect` entirely ("did not produce results"). The build step runs `LIGHTHOUSE=true bun run build`, and `vite.config.js` reads `process.env.LIGHTHOUSE` to **skip source maps for the Lighthouse build only** (the deploy/container build is unaffected and keeps maps for Sentry). Do **not** re-enable `valid-source-maps` in `lighthouserc.cjs` — no maps exist in that build by design. This is the timeout's real cause; it is **not** limited to terrain/3D binaries.
- **The blocked-tile run is a "shell" benchmark.** `blockedUrlPatterns` blocks heavy terrain/3D binaries (raster WMS tiles are unblocked). The warn thresholds in `lighthouserc.cjs` `assertions` are calibrated to CI runs under the render profile; the comment there names the runs.
- **Reproduce locally with `just lighthouse-local`** before pushing `lighthouserc.cjs` / build changes — CI runs are ~11 min, and `main` is unprotected so a broken config can merge before CI catches it. Locally SwiftShader uses its LLVM backend (Subzero in CI), so local numbers are their own series; the recipe runs the render-profile check too.
