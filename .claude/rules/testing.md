---
paths:
  - 'tests/**'
  - 'playwright.config.ts'
  - 'vitest.config.js'
  - 'vitest.performance.config.js'
  - '.github/workflows/test.yml'
  - 'scripts/**'
---

# Testing

## Framework

Playwright for E2E testing, Vitest for unit tests. Chrome/Chromium only — Firefox, WebKit, and Safari are not tested (WebGL/Cesium requires Chromium engine).

## Fixture Selection

| Test needs Cesium?         | Use fixture                        | Import                                                    |
| -------------------------- | ---------------------------------- | --------------------------------------------------------- |
| No (page title, static UI) | `test` from `test-fixture`         | `import { test } from '../fixtures/test-fixture'`         |
| Yes (canvas, viewer, map)  | `cesiumTest` from `cesium-fixture` | `import { cesiumTest } from '../fixtures/cesium-fixture'` |

`cesiumTest` provides `cesiumPage` which is already navigated, modal dismissed, and Cesium initialized with retry logic. Do not duplicate this setup manually with `page.goto('/')`, `dismissModalIfPresent()`, or `waitForCesiumReady()`.

## Commands

```bash
bun run test:layer-controls     # Single accessibility test (fast iteration)
bun run test:accessibility      # All accessibility tests
bunx playwright test --ui       # Interactive UI mode
bun run test:accessibility:report  # View HTML report
```

## Tag-Based Execution

Tests are categorized with tags:

```bash
bunx playwright test --grep @accessibility
bunx playwright test --grep @performance
bunx playwright test --grep @e2e
bunx playwright test --grep @smoke
bunx playwright test --grep @wms
```

Combine tags: `bunx playwright test --grep "@accessibility.*@smoke"`

## Playwright Projects

Each spec belongs to one kind of project (#947):

| Project                                         | Collects                                                           | Run by                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `chromium`                                      | every `*.spec.ts` except `tests/e2e/accessibility/` (`testIgnore`) | `bun run test:e2e` (CI End-to-End job), `just test-file` on a non-accessibility spec                   |
| `accessibility-desktop` / `-tablet` / `-mobile` | `tests/e2e/accessibility/` at 1920×1080, 768×1024 and 375×667      | `bun run test:accessibility:<viewport>` (CI accessibility matrix), `just test-accessibility` (desktop) |
| `Mobile Chrome`                                 | `tests/e2e/` except accessibility, Pixel 5                         | no CI job; only unscoped runs such as `bun run test:e2e:mock`                                          |

`--project=chromium` on an accessibility spec therefore collects nothing; use
`--project=accessibility-desktop`. `tests/unit/ci/playwrightProjects.test.js`
fails if a spec is collected by both `chromium` and an `accessibility-*`
project, or if `test:e2e` runs any project other than `chromium`. The End-to-End
job's budget step fails when `bun run test:e2e --list` exceeds
`E2E_TEST_CEILING` in `.github/workflows/test.yml`; raise it deliberately when
adding specs.

The End-to-End job is a `--shard=i/N` matrix (`shardIndex`/`shardTotal` in
`test.yml`), because one worker with two retries does not fit the scoped set
into one 15-minute job. The `chromium` project sets `fullyParallel: true` so
Playwright shards by test rather than by file; with `workers: 1` it still runs
one test at a time. Each shard's budget step also fails above
`ceil(E2E_TEST_CEILING / shardTotal)` tests, and the contract test checks that
the shards cover every `test:e2e` test exactly once within that share. To
change the shard count, edit both matrix lists. To reproduce a CI shard
locally, set `CI=true`: without it `cesiumDescribe` adds a `beforeAll` hook,
and Playwright then groups that describe's tests differently across shards.

The accessibility job shards the same way, once per viewport: its matrix is
`viewport` × `shardIndex`/`shardTotal`, the three `accessibility-*` projects set
`fullyParallel: true`, and each leg runs
`bun run test:accessibility:<viewport> -- --shard=i/N -x`, so `-x` stops only
that shard. Each leg's check name and report artifact carry the viewport and
shard. The contract test checks the matrix, the artifact names, the Test Summary
dependency, and that each viewport's shards cover its tests exactly once with
no shard above `ceil(tests / shardTotal)`. Playwright splits by test count in
file order, not by duration, so a shard of slow tests can still overrun the
timeout. On desktop, `building-filters.spec.ts` tests took a median 22-66 s per
passing attempt in CI (2026-09-22 to 09-24), and the section-header test's
failing attempts about 185 s each.

A test that fails on every attempt in CI, retries included, is quarantined
with `test.fixme` (`cesiumTest.fixme` for the Cesium fixture) and the comment
`// Quarantined: fails on every attempt in CI — see #998` directly above it; a
test that passes on any attempt is flaky and stays in the run. When an
accessibility test fails every attempt on one viewport and passes on another,
quarantine only that project: call
`cesiumTest.fixme(testInfo.project.name === 'accessibility-desktop', '…')` first
in the test body, with the same comment above it.
`tests/unit/testContracts/e2eFixmeReferences.test.js` fails on any `fixme` under
`tests/e2e` without an issue reference in the comment above it or on its own
line. #998 lists the quarantined tests; remove the `fixme` when one is fixed.
`--list` still lists `fixme` tests, so the ceiling and the shard split do not
change when a test is quarantined.

## Playwright Renderer (SwiftShader by Default)

`playwright.config.ts` launches every Chromium project with SwiftShader
(`--use-gl=angle --use-angle=swiftshader`), locally and in CI, so a spec that
asserts a budget only on a hardware renderer skips everywhere by default. The
grid-to-capital transition in `tests/e2e/view-transition-performance.spec.ts`
is one: it records its time and skips under SwiftShader (#1143).

`PLAYWRIGHT_GPU=1` drops the SwiftShader flags and launches Chromium with
`--enable-gpu`, the flag `just test-performance` uses (#843, #1148). Only the
value `1` turns it on. `just test-e2e-gpu [args]` sets it for `bun run test:e2e`.
Narrow it with `-g`: `test:e2e` already passes `tests/e2e`, and Playwright ORs
path arguments, so a file name as the argument still runs the whole suite. The
recipe passes its arguments as `"$@"`, so a quoted `-g` value stays one argument
and the command below selects 1 test (`--list` to check):

```bash
just test-e2e-gpu -g "statistical grid to capital region"
```

On a software renderer, the `softwareFrameCap` option in
`tests/fixtures/test-fixture.ts` caps Cesium at `LIGHTHOUSE_TARGET_FRAME_RATE`
(0.5 fps, ADR-011). Uncapped, Cesium draws back to back while tiles stream in, each
frame blocks the main thread, and clicks hit the 8 s action timeout on a slow runner
(#1264). It is on in `cesiumTest`; a spec on the plain `test` fixture opts in with
`test.use({ softwareFrameCap: true })`. Leave it off where a spec waits for
`globe.tilesLoaded`, which the cap delays past 30 s. To reproduce the timeouts, run
the spec in the Playwright container with `docker run --cpus=1`.

The runner has no GPU, so CI never sets it. A local GPU run reported
`ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)` and
measured 240 ms. The test's end condition is the grid's data source gone and
`PostCodes` loaded again, as in `tests/performance/`: with the capital-region
switch delayed by 4 s, the former `networkidle` end condition measured 33 ms and
passed, and this one measured 4253 ms and failed (2026-11-19).
`tests/unit/ci/playwrightGpuSwitch.test.js` fails if the default stops being
SwiftShader, if the switch keeps a SwiftShader flag or, under `CI`,
`--disable-gpu`, or if the recipe stops passing `"$@"`. The same budget is also
measured in `tests/performance/` (see "Software-rendering skip" below).

## Running Playwright From Parallel Worktrees

`playwright.config.ts` starts `bun run dev:test` on port 5173 with
`reuseExistingServer: true`. When two worktrees run Playwright at once, the second
run reuses the first worktree's dev server and tests that worktree's code, and
reports it as its own. `just dev-mock` (5173 and the mock API on 5050), `just
test-overflow` and `just test-performance` (4173) collide the same way. Serialize
the runs, for example with a `mkdir` lock taken before and released (in a trap)
after each run, and check that nothing listens on the port before starting. Each
run then starts its own server from its own worktree.

## Layout Overflow Check (`tests/e2e/layout/`)

`panel-overflow.spec.ts` opens Analysis panels and fails when an element in the
sidebar or the analysis drawer extends past the box that clips or scrolls it, or
past the viewport (#1095, #1103). It runs in the `overflow-desktop`, `-tablet` and
`-mobile` projects (1280, 768 and 375 px wide) against the mock API, never in
`test:e2e` or the accessibility matrix, whose jobs have no backend.

| Command                                              | Runs                                                   |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `just test-overflow`                                 | Panels this branch can affect, at all three widths     |
| `just test-overflow all`                             | Every registry panel at every level and view (~10 min) |
| `just test-overflow climate-adaptation,grid-options` | Those registry ids                                     |

`scripts/overflow-targets.mjs` picks the panels. It maps each registry entry's
components to every module they reach (`reachableFrom` in
`tests/unit/contracts/sourceGraph.js`) and keeps the entries that reach a changed
file. Changes to the shared shell (`ControlPanel.vue`, `AnalysisPanel.vue`,
`App.vue`, `main.js`, `src/constants/layout.js`, `src/styles/`, `src/plugins/`,
dependencies, the check itself) select every panel. So does a change to any
component the shell reaches that no panel reaches, such as `AnalysisEntryList.vue`,
`ChartCard.vue` and the Layers-tab controls. Other files no panel reaches select
none.

The **Panel Overflow** CI job runs the same selection on pull requests, one leg
per viewport. It is informational: no ruleset requires it, and Test Summary lists
its result but never fails on it. The overflow projects run without retries,
since an overflow is deterministic and each failed attempt reloads the viewer.

- **The spec uses the plain `test` fixture, not `cesiumTest`.** In CI
  `cesiumTest` replaces Cesium with a mock; the check needs the panels the real
  app renders.
- **One page per viewport.** The viewer loads once in `beforeAll`; each case sets
  level and view through `globalStore` and opens the panel by its registry label.
  Most of a run is those three viewer loads. `just test-overflow` runs one
  worker: three parallel loads on one dev server made Cesium initialisation fail.
- **Each case asserts its panel opened before scanning**: the drawer in the
  viewport with the entry's title and its component mounted, the inline card
  with its title and its component mounted, or the entry's expansion panel
  expanded. A mounted component may be empty (no data for that view), so size
  is not required.
- **Layout waits poll for stability.** `waitForLayoutStable` in
  `tests/e2e/helpers/overflow.ts` waits until the sidebar, drawer, active tab pane
  and expansion panels stop moving. Vuetify's transitions leave no class that is
  reliably present while they run and absent after. When the wait gives up, the
  case gets a `layout-unstable` annotation naming the boxes that moved and scans
  anyway, so a red case is an overflow; its failure message says the layout was
  still moving.
- **The detector exempts what overhangs by design**: slider thumbs, the collapsed
  rail, and tab panes parked outside their window during a slide. A finding
  inside any other element is a real overflow. `scanned` must be above zero, so
  a closed sidebar cannot pass.
- **The control test** injects the pre-#1095 400 px timeline width and expects a
  finding. If it starts passing, the detector has stopped seeing overflows.

## Component Architecture for Testing

### Timeline Components by Navigation Level

| Level       | Component         | Selector                   | Notes                                                                                              |
| ----------- | ----------------- | -------------------------- | -------------------------------------------------------------------------------------------------- |
| Start       | None              | -                          | No timeline at start level                                                                         |
| Postal Code | `TimelineCompact` | `.timeline-compact`        | Rendered only when `level` is `postalCode` or `building` (`v-if="showTimeline"`); never CSS-hidden |
| Building    | `Timeline`        | `#heatTimeseriesContainer` | Only renders when "Building Heat Data" button clicked                                              |

**Key Insight:** `TimelineCompact` carries no Vuetify display utility class. Its presence is gated entirely by `v-if="showTimeline"` in `src/App.vue:116`, where `showTimeline` is `level === 'postalCode' || level === 'building'` (`src/App.vue:191`). The component's own scoped media queries (`src/components/TimelineCompact.vue:150` at `max-width: 960px` and `:163` at `max-width: 600px`) only shrink `min-width`/`max-width`/`gap` — neither sets `display: none`. So the element is either absent from the DOM or laid out and visible; there is no viewport at which it is present-but-hidden.

`toBeAttached()` and `toBeVisible()` are therefore equivalent for this element. The existing specs use `state: 'attached'` / `toBeAttached()` and should keep doing so — it is the narrower assertion, and it matches the component's actual gate (`v-if`).

### Building Selection Flow (FeaturePicker)

```
User Click on Cesium Canvas
    ↓
CesiumViewer.vue click handler
    - Filters drags (>5px movement threshold)
    - Debounces rapid clicks (500ms minimum interval)
    - Ignores clicks on control panel/timeline elements
    ↓
FeaturePicker.processClick(event)
    - Converts event coordinates to Cesium.Cartesian2
    ↓
FeaturePicker.pickEntity(windowPosition)
    - GUARD: Checks canvas dimensions (width/height > 0)
    - Uses viewer.scene.pick() to find entity
    - FILTER: Only processes entities with `_polygon` property
    ↓
FeaturePicker.handleFeatureWithProperties(entity)
    - At postal code level → handleBuildingFeature()
    ↓
Updates Pinia store (level='building')
```

**Critical Guards:**

1. Canvas must have valid dimensions (silently ignores clicks otherwise)
2. Only polygon entities (with `_polygon` property) are selectable
3. Entity must be a `Cesium.Entity` instance with properties

## Cesium & Store Global Variables

The app exposes Cesium and Pinia state on `window` in any build with `VITE_E2E_TEST=true`, whatever its `MODE`. That includes the CI bundle, which Build Frontend makes with `vite build` (`MODE=production`) and `VITE_E2E_TEST=true`. Some hooks are also set on the dev server and under Vitest:

| Variable                                                                                                           | Set by                                            | Set when                                             | Contains                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `window.__cesium`                                                                                                  | `useViewerInitialization.js`                      | `VITE_E2E_TEST=true`                                 | Cesium module                                                                                                  |
| `window.__viewer`                                                                                                  | `useViewerInitialization.js`                      | `VITE_E2E_TEST=true`                                 | Cesium.Viewer instance                                                                                         |
| `window.__featurepicker`                                                                                           | `useViewerInitialization.js`                      | `VITE_E2E_TEST=true`                                 | `Featurepicker` class, for driving a real pick without canvas clicks                                           |
| `window.globalStore`, `buildingStore`, `toggleStore`, `featureFlagStore` and a `use*Store()` getter returning each | `src/utils/e2eStoreHooks.js`, called by `main.js` | `VITE_E2E_TEST=true`, or `MODE` `development`/`test` | Live Pinia store instances                                                                                     |
| `window.__perfStats`                                                                                               | `src/utils/perfStats.js`                          | `VITE_E2E_TEST=true`, or the dev server              | Perf counters (limiter queue-wait, cache hit/miss/bytes, requestRender count); `reset()` zeroes between trials |
| `window.Cesium`                                                                                                    | NOT set by app                                    | -                                                    | Only set by CI mock fixture                                                                                    |

A normal production build (the container image, no `VITE_E2E_TEST`) sets none of these. `tests/unit/utils/e2eStoreHooks.test.js` pins the store row in both directions. Other `window` reads in specs, such as `cesiumViewer`, `__PINIA__` and `useGraphicsStore`, are never set by the app (#998).

Test helpers must check `window.__cesium || window.Cesium` — never just `window.Cesium`.

The store property is `postalcode` (lowercase), not `postalCode`. Reading from the store:

```typescript
const state = await page.evaluate(() => {
	const s = (window as any).globalStore;
	return { level: s.level, postalcode: s.postalcode, view: s.view };
});
```

## Mocking Cesium Entity Properties

Production reads entity properties via the public `ConstantProperty.getValue()` (see
`architecture.md` "Reading Cesium Entity Properties"). Unit-test mocks must therefore
expose a `getValue()` method — a raw `_value` field throws
`entity.properties?.x?.getValue is not a function` the moment the code is migrated.

```js
// ✅ mock the public surface (real Cesium ConstantProperty)
properties: {
	_measurement: {
		getValue: () => ({ temp_air: 23.5 });
	}
}

// ❌ couples to the private field; breaks once the code uses .getValue()
properties: {
	_measurement: {
		_value: {
			temp_air: 23.5;
		}
	}
}
```

This is the test-side half of the public-API migration (commits `91a2721`, `0bf0224`):
when a service switches a property read to `.getValue()`, its mock flips from
`{ _value: v }` to `{ getValue: () => v }` in the same commit.

## Deterministic Drilling Without Cesium Picks

`AccessibilityTestHelpers.drillToLevel` accepts `{ method: 'click' | 'store' }`. Use `'store'` when:

- Running in CI with the mock Cesium fixture (polygon picking is unreliable).
- Testing race conditions or rapid-click coordination — the store method lets you fire two transitions inside one `page.evaluate` tick.
- The journey doesn't actually need to validate the click→pick→entity path; it just needs the destination level.

```typescript
// Click path — exercises CesiumViewer.vue → FeaturePicker → store
await helpers.drillToLevel('postalCode', '00100');

// Store path — deterministic, faster, no Cesium dependency
await helpers.drillToLevel('postalCode', '00100', { method: 'store' });
```

## Error-State Probes

To assert that no error UI is showing, use `visibleErrorStates(page)` from `tests/e2e/helpers/error-states.ts`. It names the error components (error `v-alert`/`v-snackbar`, `.v-input--error`, Cesium's error panel, the app's `.error-*` blocks). Never probe with a class substring such as `[class*="error"]`: Vuetify renders `color="error"` as a `bg-error`/`text-error` class on any component, and the compass North button carries it whenever the heading is north (#947). `tests/unit/testContracts/` fails on substring class probes for any theme colour and checks the selector against real Vuetify rendering.

## Canvas Selector

Use `#cesiumContainer canvas` instead of bare `canvas` — multiple canvas elements exist on the page (Cesium widget canvas, compass canvas, etc.). Bare `canvas` causes strict mode violations.

## API Mock Safety

**Never intercept localhost in catch-all route handlers.** The WMS mock fallback `page.route('**/*')` will match Vite dev server module requests if URL substring matching is used carelessly:

```typescript
// ❌ WRONG: Catches http://localhost:5173/src/services/wms.js
page.route('**/*', (route) => {
	if (route.request().url().includes('wms')) {
		return route.fulfill({ body: TRANSPARENT_PNG });
	}
	return route.continue();
});

// ✅ CORRECT: Skip localhost, only intercept external requests
page.route('**/*', (route) => {
	const url = route.request().url();
	if (url.includes('localhost') || url.includes('127.0.0.1')) {
		return route.fallback();
	}
	if (url.includes('/wms')) {
		return route.fulfill({ body: TRANSPARENT_PNG });
	}
	return route.fallback();
});
```

**A catch-all passes requests on with `route.fallback()`, never `route.continue()`.**
Playwright runs the most recently registered handler first, so a catch-all
registered after the specific mocks sees every request before them.
`route.continue()` sends the request straight to the network and skips every
other handler; `route.fallback()` hands it to the next one. Until #1149 the WMS
catch-all used `continue()`, so the same-origin `/hsy-action`, `/wms/layers`,
`/wms/proxy` and `/helsinki-wms` mocks never ran and the HSY test depended on live
HSY. A mock fixture that is never served also goes unchecked: `TRANSPARENT_PNG`
had been a corrupt PNG the whole time (`tests/unit/testContracts/pngFixture.test.js`
now checks it). To prove a mock runs, assert something only the fixture contains.

**A `**/path` glob does not match the same path with a query string.** Measured with
Playwright 1.57 (#1055): `page.route('**/vtt-api', …)` intercepted `/vtt-api` but not
`/vtt-api?scenario=1&frame=120`, which the client actually sends. The unmatched request
then goes to the real proxy and the test fails for a reason unrelated to the code under
test. Match on the pathname with a predicate instead:

```typescript
const isVttApi = (url: URL) => url.pathname === '/vtt-api';
await page.route(isVttApi, (route) => route.fulfill({ json: frame }));
```

## Testing Cesium Interactions

**Common Pitfalls:**

1. **Canvas Dimension Guard**: Clicks silently ignored if canvas dimensions are 0
2. **Building Entity Loading**: Buildings may not be loaded when tests click
3. **Hardcoded Coordinates**: Static pixel positions don't guarantee hitting buildings

**Best Practices:**

```typescript
// 1. Wait for canvas to have valid dimensions
await page.waitForFunction(() => {
	const canvas = document.querySelector('#cesiumContainer canvas');
	return canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0;
});

// 2. Wait for buildings to load in datasource
await page.waitForFunction(() => {
	const viewer = window.__viewer;
	if (!viewer?.dataSources) return false;
	const dataSources = viewer.dataSources._dataSources;
	return dataSources.some(
		(ds) => ds.name?.startsWith('Buildings ') && ds.entities?.values.length > 0
	);
});

// 3. toBeAttached() is the narrower assertion; .timeline-compact is never CSS-hidden
await expect(page.locator('.timeline-compact')).toBeAttached();
```

## UI Element Text Selectors

Building level UI buttons use exact casing:

- `"Building Heat Data"` (not "Building heat data")
- `"Building Properties"` (not "Building properties")

## Icon Selectors (`.mdi-*`)

Icons render as inline SVG (custom `mdi-svg` iconset — see `architecture.md`), but the iconset **preserves the `mdi-*` class on the `.v-icon` element**, so existing icon locators keep working:

```typescript
page.getByRole('button').filter({ has: page.locator('.mdi-refresh') });
```

Locating a control by its `mdi-*` class is reliable. A brand-new icon must be regenerated into the path map (`node scripts/generate-mdi-iconset.mjs`) or it renders blank.

## Accessibility Specs Require Data

Most `tests/e2e/accessibility/*` specs are tagged `@requires-database` — they drill to postal-code / building levels that need seeded data, and the reset/back/compass controls only mount once data loads. Without a database they skip or fail, so **red accessibility/E2E checks locally (or on a config-only PR) are usually environmental, not a regression**. Notes:

- DB-free subset: `just dev-mock` + `bun run test:accessibility:mock` for the accessibility specs. `just test-e2e-mock` (sets `SKIP_REQUIRES_DATABASE=true`) runs the `chromium` project, which excludes them (see Playwright Projects).
- `camera-controls.spec.ts` runs on all three viewports (re-enabled in #927). Below the `md` breakpoint (the mobile and tablet projects) the control panel is a temporary drawer that covers the camera controls and takes clicks aimed at them, so the Camera Reactivity tests close it by clicking its scrim first.
- Setting `window.globalStore.level` alone does **not** mount the postal-code view; the data load gates the render. Use `AccessibilityTestHelpers.drillToLevel(..., { method: 'store' })` for deterministic level changes.

## Conditional Test Skip in Custom Fixtures

`cesiumTest.skip()` inside a test body (e.g., in a catch block) does **not** work — the test timeout kills the process before the skip executes. Use test-level skip instead:

```typescript
// ❌ WRONG: Skip inside catch — times out before reaching catch
cesiumTest('test name', async ({ cesiumPage }) => {
  try {
    await longRunningOperation()
  } catch {
    cesiumTest.skip() // Never reached if operation times out
  }
})

// ✅ CORRECT: Skip at test declaration level
cesiumTest.skip('test name — requires real Cesium entities', async ({ cesiumPage }) => {
  await longRunningOperation()
})

// ✅ CORRECT: Pre-check skip condition before expensive operations
cesiumTest('test name', async ({ cesiumPage }, testInfo) => {
  const hasEntities = await cesiumPage.evaluate(() => /* quick check */)
  if (!hasEntities) {
    testInfo.skip(true, 'No 3D entities available')
    return
  }
  await longRunningOperation()
})
```

## Vitest-Driven Playwright Suites (`tests/performance/`)

`tests/performance/load.test.ts` is a **Vitest** suite that drives a real Chromium via the `playwright` Node library directly — it does **not** use the Playwright test runner or the `cesium-fixture`. That hybrid has gotchas the rest of the E2E suite (Playwright-runner specs) never hits. When editing or adding tests here:

| Trap                 | Playwright-runner spec                | Vitest-driven suite                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visibility assert    | `await expect(locator).toBeVisible()` | **No `toBeVisible` matcher** — use `expect(await locator.isVisible()).toBe(true)`                                                                                                                                                            |
| Memory / heap        | `page.metrics()`                      | **No `page.metrics()`** (Puppeteer-only) — `page.evaluate(() => (performance as any).memory?.usedJSHeapSize)` (Chromium-only, works under SwiftShader; precise only with `--enable-precise-memory-info`, which `load.test.ts` launches with) |
| Response timing      | `response.timing()`                   | **No `response.timing()`** (Puppeteer-only) — use `response.request().timing()` if ever needed                                                                                                                                               |
| Server               | `webServer` auto-starts               | **No auto-start** — a preview/dev server must already be running (`just test-performance` handles this)                                                                                                                                      |
| Modal dismissal      | `cesiumPage` fixture dismisses it     | **Must dismiss manually** — `gotoReady()` in `tests/performance/harness.ts` does it (see below)                                                                                                                                              |
| Per-test time budget | spec timeout                          | bounded by the **global `testTimeout` (10s)** — a test that loads the map or whose own threshold (e.g. `SESSION_DURATION`) exceeds it needs an explicit per-test timeout that covers page readiness too: `it('…', async () => { … }, 60000)` |

**`networkidle` never settles on the Cesium map.** The 3D globe streams tiles continuously, so `page.waitForLoadState('networkidle')` hangs until it times out. Use `'load'` instead. If you must bound a `networkidle` wait, cap it **below** the 10s test timeout (`TEST_TIMEOUTS.ELEMENT_SCROLL` = 3s) and `.catch(() => {})` so the catch actually fires.

**Go through the harness (`tests/performance/harness.ts`).** Open pages with `openPage(browser)`, never `browser.newPage()`: the suite's `afterEach` closes them even when the test timed out, and then asserts no browser context is left open. Navigate with `gotoReady(page, url, timeout)`, which waits for `window.__viewer`, a sized `#cesiumContainer canvas` and no **active** global loading overlay (`.loading-overlay` is an eager `v-overlay` that is always in the DOM, so check `v-overlay--active`, not visibility). Contract tests in `tests/unit/testContracts/` fail on a raw `newPage`/`newContext` in `tests/performance/` and on an un-awaited page, locator, mouse or keyboard action (the `ACTIONS` list in `floatingPlaywrightActions.test.js`) under `tests/` (#961). That list also covers route registration (`page.route()`) and route-handler calls (`route.continue()`, `abort()`, `fulfill()`, `fallback()`), including a concise `setTimeout(() => route.continue(), ms)` callback; delay a route with `await new Promise((r) => setTimeout(r, ms))` and then `await route.fallback()` (#1039; `continue()` would skip the network mocks, see below).

**Click the map with `clickMap(page, x, y)`, not `locator.click()`.** Under SwiftShader, the renderer the CI runner uses, the page's main thread spends almost all of its time in long tasks once the map is up: 43.1s of long tasks during the 43.4s extended-usage session in CI (run 35858081838), and 10.2s of 10.9s in a local SwiftShader run. On a real GPU (`--enable-gpu`, Apple M4 Pro) the same session logged one 66ms long task (2026-09). A locator click first waits for Playwright's visible/enabled/stable checks, each of which needs that thread, and it took seconds per click. `clickMap` dispatches `page.mouse.click` at canvas coordinates and records how long the browser took to acknowledge it; `probeResponsiveness(page)` records an empty `page.evaluate` round trip. `gotoReady` also hides the disclaimer dialog and scrims and sets `pointer-events: none` on the floating controls (nav drawer, camera/zoom/compass controls, compact timeline), so clicks at map coordinates reach the canvas.

**No request leaves the runner.** `openPage()` installs `installMockNetwork()` (`tests/performance/mockNetwork.ts`): `/pygeoapi` comes from the mock API (`mock-api/`, seeded fixtures, fetched from Node at `PERF_MOCK_API_URL`, default `http://localhost:5050`), map imagery is a 256×256 PNG, the other upstreams use the e2e mocks in `tests/setup/api-mocks/`, and every mocked response waits `PERF_MOCK_LATENCY_MS` (default 100). Anything else bound for an outside host, or for a `devProxy` prefix that leads outside, is aborted, and `afterEach` fails the test with the URL; the browser also launches with `--host-resolver-rules` so an unrouted outside host does not resolve. Before this, production pygeoapi being down failed every nightly run (#1079). Consequences when editing:

- A test's own `page.route()` runs before the mocks and must end in `await route.fallback()`, not `route.continue()`, which sends the request past the mocks to the network.
- A new upstream needs a mock and an entry in `EXTERNAL_PROXY_PREFIXES` if it is a `devProxy` path; `tests/unit/testContracts/perfMockNetwork.test.js` fails when the list and `devProxy` differ.
- Playwright turns the HTTP cache off on a page with any route, so the bundle-cache test opens its page with `openPage(browser, { mockNetwork: false })`. Its external requests are recorded as `live` in `metrics.jsonl`.
- Cause API traffic with a camera move to an area not loaded yet (`viewFrom()`), not a map click: clicks mostly cause WMS traffic. The start view's 50 tiles are still loading when a test begins, so count only tiles in the moved-to area (`tileIn()`). Against `bun run dev` a new area's first tile started about 30 s after the move under SwiftShader; against the preview build, about 3 s. Run the suite against the preview, as `just test-performance` does.

**Informational output.** Each test's per-click latency, probe latency and long-task totals go to the log as `[perf] {…}` lines and to `$PERF_RESULTS_DIR/metrics.jsonl` (default `performance-results/`). A failed test also leaves a screenshot and a Playwright trace there. Each run first deletes the metrics file, screenshots and traces left by the previous one. The CI job uploads the directory with `if: always()`. Keep timings informational unless a threshold was calibrated from these CI numbers.

**The CI runner is far slower than local SwiftShader.** The statistical grid loaded in under 1 s under local SwiftShader, but the e2e grid-to-capital test spent 49-51 s per attempt on the CI runner (SwiftShader, 2 vCPU, 2026-11-19), and the perf version timed out a 30 s grid-load wait there on `main` (#1201). A wait that a software-renderer run reaches before its skip must not fail the job on a timeout: record the timeout as the metric and skip, and keep timeouts failing only on a real GPU.

**Software-rendering skip.** Headless Chromium uses SwiftShader unless launched with `--enable-gpu`, and the CI runner has no GPU, so GPU-bound metrics like FPS aren't representative there. Measure anyway, record the value, then `ctx.skip()`; the assertion runs only on a real GPU, which means `just test-performance` locally (it passes `--enable-gpu`, #843):

```ts
it('…fps…', async (ctx) => {
	const renderer = await page.evaluate(() => {
		const gl = document.createElement('canvas').getContext('webgl');
		const ext = gl?.getExtension('WEBGL_debug_renderer_info');
		return ext ? (gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : '';
	});
	// Frames per second from Cesium's scene.postRender, counted inside page.evaluate
	// (load.test.ts inlines the counter; the harness does not export one).
	const fps = await page.evaluate(countPostRenderFps, 2000);
	recordMetric(ctx.task.name, { renderer, fps });
	if (/swiftshader|llvmpipe|software/i.test(renderer)) {
		ctx.skip();
		return;
	}
	expect(fps).toBeGreaterThan(MIN_FPS);
});
```

The harness exports `webglRenderer(page)` and `isSoftwareRenderer(renderer)`, which
also treats an empty renderer string as software. `should return from the statistical
grid to the capital region within budget` uses them: it records
`gridToCapitalTransitionMs` and asserts the 3 s budget only on a GPU (#1148). Its
sidebar buttons are pressed with `clickByLabel(page, ariaLabel)`, a DOM click inside
the page. Like `clickMap`, it skips the actionability waits, and it reaches controls
under the floating panels that `gotoReady` made `pointer-events: none`. Its end
condition is the grid's data source gone and `PostCodes` loaded again, not
`networkidle`. Local runs (2026-11-19) recorded 195-244 ms on an Apple M4 Pro GPU
and 600-609 ms under SwiftShader.

The viewer is exposed as `window.__viewer` (double underscore, gated on `VITE_E2E_TEST`) — never `window.cesiumViewer`. The Performance Tests CI job runs on PRs as a **non-required** check (no ruleset lists it), on pushes to `main`, and on manual runs, with the SwiftShader flags from `playwright.config.ts` passed in `PERF_TEST_CHROMIUM_ARGS`. `just test-performance 1` reproduces it locally.

## No Wall-Clock Comparison Assertions in Unit Tests

Never assert that one implementation is faster than another by comparing
measured durations (`expect(newMs).toBeLessThan(oldMs)`). At small absolute
magnitudes (sub-15 ms), JIT warmup and GC noise on shared CI runners can make
the "slow" implementation win any single run — PR #874's benchmark failed CI
at 14.56 ms vs 14.07 ms exactly this way, despite a real 14× speedup on other
runs. Keep benchmark timings as informational `console.log` output and assert
correctness via behavior-equivalence checks instead. If a perf property must
be enforced, enforce it via the dedicated performance suite with baselines
(`tests/performance-baselines.json`), not inline unit assertions.

## Unit-Testing D3 Charts: Mock `useChartSize`

jsdom does no layout, so `clientWidth` is 0. Charts sized by
`useChartSize` return early at width 0 ("not laid out yet"), so a chart
unit test mounts without error and **asserts nothing about drawing**: a guard
test passes whether or not the guarded code is correct. Mock the composable with
a real width, and assert that the draw path ran (for example, that a data lookup
was called):

```js
vi.mock('@/composables/useChartSize.js', () => ({
	useChartSize: () => ({ width: { value: 400 }, height: { value: 250 }, cleanup: vi.fn() }),
}));
```

Mutation-check it: set the mocked width to 0 and confirm the test goes red.
`tests/unit/components/SocioEconomicsChart.test.js` is the reference.

## Static Contract Tests (`tests/unit/contracts/`)

`sourceGraph.js` builds the module graph from `src/main.js` (imports, dynamic
`import()`, worker `new URL(…, import.meta.url)`, and component tags, which
`unplugin-vue-components` resolves with no import) and records every `eventBus`
call. Two tests read it:

- `moduleReachability.test.js` fails on a `src/` module that nothing reaches.
  When you remove a component's last mount point, delete the component too, or
  add it to `ALLOWED_UNREACHABLE` with the reason.
- `eventBus-contract.test.js` fails on an emitted event with no listener, or a
  listener with no emitter, in reachable code. Name events with string literals
  so the scan can see them.

## Feature Flag Defaults Affect Test Assertions

The Pinia store defaults determine what's visible in tests without explicit setup:

| Store Default                                            | Impact                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| `statsIndex: 'heat_index'` (propsStore)                  | Climate Adaptation visible in grid view by default         |
| `coolingOptimizer: fallbackDefault: true` (flagMetadata) | Climate Adaptation enabled by default                      |
| `ndvi: fallbackDefault: true` (flagMetadata)             | NDVI toggle visible in **all** views (no view restriction) |

When writing `verifyPanelVisibility()` assertions, check store defaults rather than assuming elements need explicit activation.

## Regression-Contract Specs (Soft Assertions)

When a spec encodes contracts that are _known to be broken_ and tied to open issues — e.g. `tests/e2e/audit-2026-W19/user-journeys.spec.ts` — prefer `expect.soft()` over `expect()` for the broken assertions. Reserve hard `expect()` for structural pre/postconditions that must hold for the test to make sense.

```typescript
// Structural — bail if violated, test can't continue meaningfully
await expect(banner).toContainText(/Helsinki Keskusta|00100/i);

// Regression contract — soft so a single run surfaces *every* failure
expect
	.soft(await banner.textContent(), 'US-03 #711 — banner contains "undefined"')
	.not.toMatch(/\bundefined\b/i);
```

Benefits:

- One failing test reports every broken contract, not just the first — the report becomes a punch list.
- The test still fails (preserves regression-contract semantics).
- The message string carries the issue link, so failures are self-explanatory.

When the linked issue closes, **graduate the soft to a hard** `expect` so the next regression is loud. Don't leave soft assertions in place after their issue is fixed — they hide future regressions.

## The Sidebar Is Inert Until the Viewer Exists

`ControlPanel.vue` renders its tab content with `inert` and shows a
`.viewer-loading-hint` ("Loading map…") until `globalStore.cesiumViewer` is set
(#951). Tabs and the rail toggle stay usable. While the gate is closed:

- `getByRole` still resolves the controls; Playwright's role engine ignores `inert`.
- `click()` retries until the action timeout, because the browser delivers no
  pointer events to an inert subtree.
- `fill()` does not fail. Focus cannot enter the subtree, so the text goes nowhere
  and the field stays empty.

`cesiumTest` hands over a page with the gate open: the local path waits for the
viewer itself, and the CI path waits for the hint to detach. A spec that uses the
plain `test` fixture and touches the sidebar must wait as well:
`await page.locator('.viewer-loading-hint').waitFor({ state: 'detached' })`.

If viewer initialisation fails (the Cesium chunk does not load, or the Viewer
constructor throws), `globalStore.viewerInitFailed` is set and the hint is replaced
by `.viewer-init-error`, a passive `role="status"` hint with no button (#1153). The
top snackbar in `CesiumViewer.vue` owns the failure on both paths and offers Retry.
On the chunk-load path Retry reloads the page, because `cesiumProvider` caches the
rejected import (#1040). The loading hint detaches, but the tab content stays inert.
`cesiumTest`'s CI path then logs `Viewer initialisation failed` and hands over the
page with the content still inert.
`tests/unit/pages/ControlPanel.initFailure.test.js` covers both failure paths.

jsdom implements no `inert` behaviour. `tests/unit/pages/ControlPanel.preinit.test.js`
models it: it skips elements under `[inert]`, the same way a browser would.

## Navigation-Level Dependent UI Elements

Not all UI elements exist at all navigation levels:

| Element                    | Available At         | Component                         |
| -------------------------- | -------------------- | --------------------------------- |
| "Reset to start" menu item | postalCode, building | `App.vue` user menu               |
| Back button (`Go back`)    | postalCode, building | `ControlPanel.vue` sidebar header |
| Timeline compact           | postalCode, building | `App.vue` (`v-if="showTimeline"`) |
| Building Analysis button   | postalCode           | `ControlPanel.vue`                |
| Area/Building Properties   | postalCode/building  | `ControlPanel.vue`                |

Always check element existence before interaction when the navigation level might vary.
