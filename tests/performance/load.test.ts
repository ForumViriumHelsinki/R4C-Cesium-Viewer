import { type Browser, chromium, type Page, type Request } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { TEST_TIMEOUTS } from '../e2e/helpers/test-helpers'
import {
	clickByLabel,
	clickMap,
	closeTrackedPages,
	gotoReady,
	isSoftwareRenderer,
	MAP_CANVAS,
	openPage,
	probeResponsiveness,
	recordMetric,
	viewFrom,
	webglRenderer,
} from './harness'
import { assertMockApiReady } from './mockNetwork'

// Localhost URL for performance tests.
// CI serves the production bundle via `bun run preview` on :4173 (see the
// performance-tests job in .github/workflows/test.yml); local dev uses :5173.
// Mirrors playwright.config.ts baseURL handling. PERF_BASE_URL overrides both,
// for a preview on another port.
const LOCALHOST_URL =
	process.env.PERF_BASE_URL ?? (process.env.CI ? 'http://localhost:4173' : 'http://localhost:5173')

// Budget for gotoReady(): navigation until the viewer exists, the map canvas has
// a size and the global loading overlay is not active. The per-test timeouts of
// the tests that call it are this CI budget (45s) plus the test's own work
// budget, written as literals so the formatter keeps each test body flat.
const READY_TIMEOUT_MS = process.env.CI ? 45000 : 20000

/**
 * CI-aware performance configuration
 * CI environments often have:
 * - Software rendering (no GPU acceleration)
 * - Lower CPU resources
 * - Higher baseline latency
 */
const PERF_CONFIG = {
	// Load time thresholds (ms)
	INITIAL_LOAD: process.env.CI ? 10000 : 5000,
	DOM_READY: process.env.CI ? 4000 : 2000,
	FULL_LOAD: process.env.CI ? 10000 : 5000,

	// Runtime performance thresholds
	MIN_FPS: process.env.CI ? 15 : 30, // CI often has software rendering
	MAX_MEMORY_INCREASE_MB: process.env.CI ? 100 : 50,
	RAPID_INTERACTIONS_TIME: process.env.CI ? 5000 : 3000,

	// Network and stress test thresholds
	SLOW_NETWORK_TIMEOUT: process.env.CI ? 25000 : 15000,
	// 50 map clicks with a responsiveness probe after each. The first two CI runs
	// with the harness took about 42s (run 35857022407) and 43.4s (run
	// 35858081838), probe p50 568ms and 505ms: under SwiftShader the page's main
	// thread was in long tasks for about 95% of the session (40.8s, 43.1s). On a
	// real GPU the same session takes about 1.2s. 60s is the CI value plus about
	// 40% headroom (#961).
	SESSION_DURATION: process.env.CI ? 60000 : 30000,

	// Warmup configuration
	WARMUP_RUNS: 1, // Number of warmup runs before measurement
	FPS_MEASUREMENT_DURATION: 2000, // Duration to measure FPS (ms)
} as const

/**
 * Logs an asserted measurement next to its threshold (to the CI log and
 * metrics.jsonl), so thresholds are recalibrated from recorded CI values.
 */
function recordThreshold(metric: string, value: number, threshold: number): void {
	const test = expect.getState().currentTestName?.split(' > ').pop() ?? 'unknown'
	recordMetric(test, { metric, value: Math.round(value * 10) / 10, threshold })
}

const MB = 1024 * 1024

// The memory test's baseline is taken once HEAP_SETTLE_READINGS consecutive GC'd
// heap readings, HEAP_SETTLE_INTERVAL_MS apart, each differ from the previous one by
// less than HEAP_SETTLE_BYTES, within HEAP_SETTLE_MS. A single matching pair can
// fall between two loading bursts (a review run recorded -8 MB growth).
const HEAP_SETTLE_MS = 20000
const HEAP_SETTLE_INTERVAL_MS = 2000
const HEAP_SETTLE_BYTES = 5 * MB
const HEAP_SETTLE_READINGS = 2

// Grid-to-capital-region transition budget, the one
// tests/e2e/view-transition-performance.spec.ts asserts on a hardware renderer.
// Asserted only on a real GPU; under SwiftShader it is recorded (#1148).
const GRID_TO_CAPITAL_BUDGET_MS = 3000

/** Bound on the grid load and on the transition back, so a hang fails with a message. */
const GRID_LOAD_TIMEOUT_MS = 30000

/**
 * How long a test waits for a route handler to see a request (Node-side poll).
 * Against the preview build a move's first tile request started about 3 s after
 * it locally (SwiftShader); the CI runner is slower.
 */
const ROUTE_WAIT_MS = process.env.CI ? 20000 : 10000

/**
 * Areas the camera moves to so the viewport loader requests their building
 * tiles. All lie outside the start view (Helsinki centre at 2800 m), whose 50
 * tiles (lon 24.90-24.99) are still loading, three at a time, when a test
 * starts; tileIn() keeps those from being credited to a move, so every area's
 * band (±0.06° lon) stays clear of that range. Each test uses its own areas.
 */
type Area = readonly [lon: number, lat: number]
const AREAS = {
	tapiola: [24.805, 60.175],
	myyrmaki: [24.853, 60.262],
	tikkurila: [25.044, 60.293],
	vuosaari: [25.145, 60.21],
	matinkyla: [24.739, 60.16],
	leppavaara: [24.813, 60.219],
	espoonkeskus: [24.656, 60.205],
} as const satisfies Record<string, Area>

/** Camera height for those moves, below the 3000 m building-load ceiling. */
const AREA_VIEW_HEIGHT_M = 1500

/**
 * The viewport loader's building tiles in the Capital Region view
 * (urlStore.hsyGridBuildings).
 */
const BUILDING_TILES = '**/pygeoapi/collections/hsy_buildings_optimized/**'

/**
 * True for a building-tile request whose bbox centre lies in the ground a
 * viewFrom(area) camera sees: the camera looks north, so the band runs from just
 * south of the area to about 6 km north of it. At a height with no building
 * loads, tiles outside the areas alone passed both tests, so they are not counted.
 */
function tileIn(url: string, areas: readonly Area[]): boolean {
	const parsed = new URL(url)
	if (!parsed.pathname.startsWith('/pygeoapi/collections/hsy_buildings_optimized/')) return false
	const bbox = parsed.searchParams.get('bbox')?.split(',').map(Number)
	if (bbox?.length !== 4 || bbox.some(Number.isNaN)) return false
	const lon = (bbox[0] + bbox[2]) / 2
	const lat = (bbox[1] + bbox[3]) / 2
	return areas.some(
		([areaLon, areaLat]) =>
			Math.abs(lon - areaLon) <= 0.06 && lat >= areaLat - 0.01 && lat <= areaLat + 0.06
	)
}

/** Polls `predicate` every 100 ms until it holds or `timeoutMs` passes. The caller asserts. */
async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (!predicate() && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

/**
 * Helper function to measure performance with warmup runs
 * Warmup runs eliminate cold start effects and JIT compilation noise
 */
async function _measureWithStats(
	fn: () => Promise<void>,
	options = { iterations: 5, warmup: 2 }
): Promise<{ mean: number; p95: number; stddev: number }> {
	const measurements: number[] = []

	// Warmup runs (not measured)
	for (let i = 0; i < options.warmup; i++) {
		await fn()
	}

	// Measurement runs
	for (let i = 0; i < options.iterations; i++) {
		const start = Date.now()
		await fn()
		measurements.push(Date.now() - start)
	}

	measurements.sort((a, b) => a - b)
	const mean = measurements.reduce((a, b) => a + b, 0) / measurements.length
	const p95 = measurements[Math.floor(measurements.length * 0.95)]
	const variance =
		measurements.reduce((sum, val) => sum + (val - mean) ** 2, 0) / measurements.length

	return { mean, p95, stddev: Math.sqrt(variance) }
}

describe('Performance and Load Tests', { tags: ['@performance', '@integration'] }, () => {
	let browser: Browser
	let baselineContexts = 0

	beforeAll(async () => {
		// The suite's /pygeoapi data comes from the mock server (mockNetwork.ts).
		await assertMockApiReady()

		// PERF_TEST_CHROMIUM_ARGS sets the renderer. The CI job passes the software
		// (SwiftShader) flags playwright.config.ts uses; `just test-performance 1`
		// passes the same flags locally. Unset → the local GPU.
		// --enable-precise-memory-info: without it performance.memory is bucketed
		// (a probe read 793000000 bytes), so the memory test measured 0 MB growth
		// whatever the app did (#1039). --expose-gc lets that test read retained
		// memory after a full collection.
		// --host-resolver-rules: a second stop behind the mocks (mockNetwork.ts).
		// No outside host resolves, so a request that escapes routing fails rather
		// than reaching a live service. Node-side fetches (the mock API) are not
		// affected.
		browser = await chromium.launch({
			args: [
				'--enable-precise-memory-info',
				'--js-flags=--expose-gc',
				'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
				...(process.env.PERF_TEST_CHROMIUM_ARGS ?? '').split(/\s+/).filter(Boolean),
			],
		})

		// Verify server is responding before running tests
		const page = await openPage(browser)
		try {
			await page.goto(LOCALHOST_URL, { timeout: TEST_TIMEOUTS.ELEMENT_DATA_DEPENDENT })
			await page.waitForSelector(MAP_CANVAS, {
				state: 'visible',
				timeout: TEST_TIMEOUTS.ELEMENT_DATA_DEPENDENT,
			})
		} catch (error: any) {
			throw new Error(
				`Server at ${LOCALHOST_URL} not responding. In CI, ensure \`bun run preview\` ` +
					'serves the production build on :4173 (see the performance-tests job in ' +
					'.github/workflows/test.yml); locally, run `bun run dev` (:5173).\n' +
					`Original error: ${error.message}`
			)
		} finally {
			const unmocked = await closeTrackedPages('server check', false)
			expect(unmocked, 'requests that would have left the runner').toEqual([])
		}
		baselineContexts = browser.contexts().length
	}, 60000)

	// Close every page the test opened, including when it timed out: a leaked page
	// keeps rendering and fetching tiles through the tests after it (#961).
	afterEach(async (ctx) => {
		const unmocked = await closeTrackedPages(ctx.task.name, ctx.task.result?.state === 'fail')
		// A request no mock answered was aborted. Mock it in mockNetwork.ts rather
		// than let the suite depend on a live service again (#1079).
		expect(unmocked, 'requests that would have left the runner').toEqual([])
		expect(browser.contexts(), 'a test left a browser context open').toHaveLength(baselineContexts)
	}, 60000)

	afterAll(async () => {
		await browser?.close()
	})

	describe('Page Load Performance', () => {
		it('should load initial page within acceptable time', async () => {
			const page = await openPage(browser)

			// Warmup run (not measured) - eliminates cold start effects
			await page.goto(LOCALHOST_URL)
			await page.waitForSelector(MAP_CANVAS, { state: 'visible' })

			// Measured run. The timer starts before reload(), which itself waits for
			// the load event; started after it, the measurement missed that wait.
			const startTime = Date.now()
			await page.reload()
			await page.waitForSelector(MAP_CANVAS, {
				state: 'visible',
				timeout: PERF_CONFIG.INITIAL_LOAD + 5000,
			})
			const loadTime = Date.now() - startTime

			// Use CI-aware threshold
			recordThreshold('loadTimeMs', loadTime, PERF_CONFIG.INITIAL_LOAD)
			expect(loadTime).toBeLessThan(PERF_CONFIG.INITIAL_LOAD)
		})

		it('should reach DOMContentLoaded and load within budget', async (ctx) => {
			const page = await openPage(browser)

			// Warmup run. Use 'load' rather than 'networkidle': this is a Cesium map
			// that streams tiles continuously, so the network never goes idle and
			// 'networkidle' would hang past the 10s test timeout.
			await page.goto(LOCALHOST_URL)
			await page.waitForLoadState('load')
			await page.reload()

			// Measured run. loadEventEnd is 0 until the load handlers have returned.
			await page.waitForFunction(() => {
				const [navigation] = performance.getEntriesByType('navigation')
				return ((navigation as PerformanceNavigationTiming | undefined)?.loadEventEnd ?? 0) > 0
			})

			// Milestones from navigation start (startTime 0), not the duration of the
			// DOMContentLoaded and load event handlers, which is what this test used to
			// assert (#1039). First contentful paint is recorded, not asserted.
			const metrics = await page.evaluate(() => {
				const navigation = performance.getEntriesByType(
					'navigation'
				)[0] as PerformanceNavigationTiming
				const fcp = performance.getEntriesByName('first-contentful-paint')[0]
				return {
					domContentLoaded: navigation.domContentLoadedEventEnd,
					loadComplete: navigation.loadEventEnd,
					firstContentfulPaint: fcp ? fcp.startTime : null,
				}
			})

			recordThreshold('domContentLoadedMs', metrics.domContentLoaded, PERF_CONFIG.DOM_READY)
			recordThreshold('loadCompleteMs', metrics.loadComplete, PERF_CONFIG.FULL_LOAD)
			recordMetric(ctx.task.name, {
				metric: 'firstContentfulPaintMs',
				value: metrics.firstContentfulPaint,
			})
			expect(metrics.domContentLoaded).toBeGreaterThan(0)
			expect(metrics.domContentLoaded).toBeLessThan(PERF_CONFIG.DOM_READY)
			expect(metrics.loadComplete).toBeLessThan(PERF_CONFIG.FULL_LOAD)
		})

		it('should handle resource loading efficiently', async () => {
			const page = await openPage(browser)
			const resources: any[] = []

			// Monitor network requests
			page.on('response', async (response) => {
				resources.push({
					url: response.url(),
					status: response.status(),
					size: parseInt(response.headers()['content-length'] || '0', 10),
				})
			})

			await page.goto(LOCALHOST_URL)
			// 'load' (not 'networkidle'): the Cesium map streams tiles forever, so the
			// network never idles. JS/CSS/image resources are all requested by load.
			await page.waitForLoadState('load')

			// Analyze resource loading
			const jsResources = resources.filter((r) => r.url.includes('.js'))
			const cssResources = resources.filter((r) => r.url.includes('.css'))
			const imageResources = resources.filter(
				(r) => r.url.includes('.png') || r.url.includes('.jpg') || r.url.includes('.svg')
			)

			// Check that critical resources loaded successfully
			expect(jsResources.length).toBeGreaterThan(0)
			expect(jsResources.every((r) => r.status === 200)).toBe(true)

			// Check CSS resources
			if (cssResources.length > 0) {
				expect(cssResources.every((r) => r.status === 200)).toBe(true)
			}

			// Check image resources
			if (imageResources.length > 0) {
				expect(imageResources.every((r) => r.status === 200)).toBe(true)
			}
		})
	})

	describe('Runtime Performance', () => {
		it('should maintain good FPS during map interactions', async (ctx) => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			// FPS on a software rasterizer (SwiftShader / llvmpipe) is not representative,
			// so MIN_FPS is asserted only on a real GPU, which means local runs: the CI
			// runner has none. CI still measures and logs the value as a trend datapoint
			// before skipping (#843).
			const renderer = await page.evaluate(() => {
				const gl = document.createElement('canvas').getContext('webgl')
				const ext = gl?.getExtension('WEBGL_debug_renderer_info')
				return ext ? (gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : ''
			})
			const softwareRendering = /swiftshader|llvmpipe|software/i.test(renderer)

			// Warmup interactions (not measured)
			await clickMap(page, 400, 300)
			await page.waitForTimeout(TEST_TIMEOUTS.WAIT_TOOLTIP)

			// Measure FPS using Cesium's Scene.postRender event
			const fps = await page.evaluate((measureDuration: number) => {
				return new Promise<number>((resolve) => {
					const viewer = (window as any).__viewer
					if (!viewer) {
						resolve(0)
						return
					}

					const scene = viewer.scene
					const startTime = Date.now()
					let frameCount = 0

					// Force continuous rendering for accurate measurement
					const wasRequestRenderMode = scene.requestRenderMode
					scene.requestRenderMode = false

					const listener = () => {
						frameCount++
						if (Date.now() - startTime >= measureDuration) {
							scene.postRender.removeEventListener(listener)
							scene.requestRenderMode = wasRequestRenderMode
							resolve(frameCount / (measureDuration / 1000))
						}
					}

					scene.postRender.addEventListener(listener)
				})
			}, PERF_CONFIG.FPS_MEASUREMENT_DURATION)

			recordMetric(ctx.task.name, {
				renderer,
				fps: Math.round(fps * 10) / 10,
				asserted: !softwareRendering,
			})
			if (softwareRendering) {
				ctx.skip()
				return
			}

			// Use CI-aware threshold
			expect(fps).toBeGreaterThan(PERF_CONFIG.MIN_FPS)
		}, 65000)

		it('should handle memory usage efficiently', async (ctx) => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			// Read JS heap via Chromium's performance.memory (Playwright has no
			// Puppeteer-style page.metrics()). It is Chromium-only and works under
			// SwiftShader. Each read runs a full GC first (--js-flags=--expose-gc), so
			// it counts retained memory, not garbage awaiting collection.
			const readHeapBytes = () =>
				page.evaluate(() => {
					;(window as any).gc?.()
					return (performance as any).memory?.usedJSHeapSize as number | undefined
				})

			// Without performance.memory there is nothing to measure: skip rather than
			// compare 0 with 0.
			let initialHeapBytes = await readHeapBytes()
			if (initialHeapBytes === undefined) {
				ctx.skip('performance.memory is unavailable in this browser')
				return
			}
			// Bucketed values (whole 100 kB) mean --enable-precise-memory-info did not
			// take effect; growth below the bucket size would read as 0.
			expect(initialHeapBytes % 100_000, 'performance.memory is bucketed').not.toBe(0)

			// The heap keeps growing after gotoReady() while start-level data loads: a
			// local probe measured about 30 MB/s on a GPU, levelling off near 1.7 GB
			// after about 95s (#1039; tracked as #1054). A baseline taken during that
			// growth measures the loading, not the clicks. Wait for it to settle; if it
			// does not, skip.
			const settleStart = Date.now()
			const startupHeapBytes = initialHeapBytes
			let stableReadings = 0
			while (stableReadings < HEAP_SETTLE_READINGS && Date.now() - settleStart < HEAP_SETTLE_MS) {
				await page.waitForTimeout(HEAP_SETTLE_INTERVAL_MS)
				const current = (await readHeapBytes()) ?? 0
				stableReadings =
					Math.abs(current - initialHeapBytes) < HEAP_SETTLE_BYTES ? stableReadings + 1 : 0
				initialHeapBytes = current
			}
			const settled = stableReadings >= HEAP_SETTLE_READINGS
			if (!settled) {
				const growthMBPerS =
					(initialHeapBytes - startupHeapBytes) / MB / ((Date.now() - settleStart) / 1000)
				recordMetric(ctx.task.name, {
					metric: 'startupHeapGrowthMBPerS',
					value: Math.round(growthMBPerS * 10) / 10,
					heapMB: Math.round(initialHeapBytes / MB),
				})
				ctx.skip(
					`JS heap still growing ${growthMBPerS.toFixed(1)} MB/s after ${HEAP_SETTLE_MS / 1000}s ` +
						'of start-level loading; growth over the clicks would measure that instead'
				)
				return
			}

			// Perform memory-intensive operations
			for (let i = 0; i < 10; i++) {
				await clickMap(page, 300 + i * 10, 300 + i * 10)
				await page.waitForTimeout(TEST_TIMEOUTS.WAIT_BRIEF)
			}

			// Check memory after operations
			const finalHeapBytes = (await readHeapBytes()) ?? 0

			// Calculate memory growth in MB
			const memoryGrowthMB = (finalHeapBytes - initialHeapBytes) / MB

			// Use CI-aware threshold
			recordThreshold('memoryGrowthMB', memoryGrowthMB, PERF_CONFIG.MAX_MEMORY_INCREASE_MB)
			expect(memoryGrowthMB).toBeLessThan(PERF_CONFIG.MAX_MEMORY_INCREASE_MB)
			// Per-test timeout: page readiness, the heap settle wait and 10 clicks under
			// software rendering.
		}, 95000)

		it('should handle rapid user interactions without blocking', async () => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			const startTime = Date.now()

			// Perform rapid interactions: 20 clicks back to back, each sent as soon as
			// the browser acknowledged the previous one.
			for (let i = 0; i < 20; i++) {
				await clickMap(page, 300 + (i % 5) * 50, 300 + Math.floor(i / 5) * 50)
			}

			const responseTime = Date.now() - startTime

			// Use CI-aware threshold
			recordThreshold('responseTimeMs', responseTime, PERF_CONFIG.RAPID_INTERACTIONS_TIME)
			expect(responseTime).toBeLessThan(PERF_CONFIG.RAPID_INTERACTIONS_TIME)

			// Page should remain responsive
			await probeResponsiveness(page)
			// Vitest's expect has no Playwright toBeVisible matcher; use isVisible()
			expect(await page.locator(MAP_CANVAS).isVisible()).toBe(true)
			// Per-test timeout: page readiness plus the interaction budget; the 10s
			// global testTimeout covered neither.
		}, 65000)
	})

	describe('View Transitions', () => {
		it('should return from the statistical grid to the capital region within budget', async (ctx) => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)
			const renderer = await webglRenderer(page)
			const software = isSoftwareRenderer(renderer)

			// On a software renderer the whole test is informational. The CI runner
			// (SwiftShader, 2 vCPU) can take longer than GRID_LOAD_TIMEOUT_MS to load
			// the grid (the e2e version spent 49-51 s per attempt there on 2026-11-19),
			// so a timeout is recorded and skipped instead of failing the job. On a real
			// GPU a timeout is still a failure.
			const skipOnSoftwareTimeout = (step: string) => (error: unknown) => {
				if (!software) throw error
				recordMetric(ctx.task.name, {
					metric: 'gridToCapitalTransitionMs',
					value: null,
					timedOut: step,
					threshold: GRID_TO_CAPITAL_BUDGET_MS,
					renderer,
					asserted: false,
				})
				return 'timed-out' as const
			}

			// Enter grid view with the Layers tab's Grid button (the default tab) and
			// wait for the grid's cells, then for the colour pass after them.
			await clickByLabel(page, 'Statistical Grid view')
			const gridLoad = await page
				.waitForFunction(
					() =>
						(window as any).__viewer?.dataSources?._dataSources?.some(
							(ds: any) => ds.name === '250m_grid' && ds.entities?.values?.length > 0
						),
					undefined,
					{ timeout: GRID_LOAD_TIMEOUT_MS, polling: 250 }
				)
				.catch(skipOnSoftwareTimeout('grid load'))
			if (gridLoad === 'timed-out') {
				ctx.skip()
				return
			}
			await page.waitForTimeout(TEST_TIMEOUTS.WAIT_DATA_LOAD)
			await probeResponsiveness(page)

			// Back to the capital region. ViewModeCompact removes every data source and
			// reloads the postal-code areas, so the transition is done when the grid's
			// data source is gone and PostCodes has entities again. The e2e version of
			// this test waits for the same condition; networkidle does not mean done here.
			const start = Date.now()
			await clickByLabel(page, 'Capital Region view')
			const transition = await page
				.waitForFunction(
					() => {
						const sources: any[] = (window as any).__viewer?.dataSources?._dataSources ?? []
						return (
							!sources.some((ds) => ds.name === '250m_grid') &&
							sources.some((ds) => ds.name === 'PostCodes' && ds.entities?.values?.length > 0)
						)
					},
					undefined,
					{ timeout: GRID_LOAD_TIMEOUT_MS, polling: 50 }
				)
				.catch(skipOnSoftwareTimeout('transition'))
			if (transition === 'timed-out') {
				ctx.skip()
				return
			}
			const transitionMs = Date.now() - start

			recordMetric(ctx.task.name, {
				metric: 'gridToCapitalTransitionMs',
				value: transitionMs,
				threshold: GRID_TO_CAPITAL_BUDGET_MS,
				renderer,
				asserted: !software,
			})
			// Informational on a software renderer, as in the e2e spec (#1143): the CI
			// runner has no GPU. The budget is asserted on a real GPU, which means
			// `just test-performance` locally (#1148).
			if (software) {
				ctx.skip()
				return
			}
			expect(transitionMs).toBeLessThan(GRID_TO_CAPITAL_BUDGET_MS)
			// Per-test timeout: page readiness (45s CI budget), the grid load and the
			// transition, each bounded by GRID_LOAD_TIMEOUT_MS, and the settle wait.
		}, 120000)
	})

	describe('Network Performance', () => {
		it('should handle slow network conditions', async () => {
			const page = await openPage(browser)

			// Simulate slow network (3G): 100 ms more on every request, on top of the
			// mocks' own latency. fallback(), not continue(): continue() would send the
			// request past the mocks to the network.
			await page.route('**/*', async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 100))
				await route.fallback()
			})

			const startTime = Date.now()
			await page.goto(LOCALHOST_URL)

			// Should still load within reasonable time even with slow network
			await page.waitForSelector(MAP_CANVAS, {
				state: 'visible',
				timeout: PERF_CONFIG.SLOW_NETWORK_TIMEOUT,
			})

			const loadTime = Date.now() - startTime
			recordThreshold('loadTimeMs', loadTime, PERF_CONFIG.SLOW_NETWORK_TIMEOUT)
			expect(loadTime).toBeLessThan(PERF_CONFIG.SLOW_NETWORK_TIMEOUT)
		})

		it('should cache bundle assets across reloads', async () => {
			// The previous assertion ("the second load requests fewer resources") was
			// wrong for this app: Cesium streams a different set of dynamic map tiles on
			// every load, so the total request count is not monotonic across a reload.
			// This version looks only at the hashed same-origin bundle assets (which are
			// requested identically on both loads) and measures reuse via `transferSize`
			// rather than response status — Playwright reports 200 for a revalidated
			// (304) resource, so no status-based assertion can work here.
			// Without mocks: routing would turn off the HTTP cache this test measures.
			// It asserts only same-origin bundle assets, so external answers cannot
			// change its result.
			const page = await openPage(browser, { mockNetwork: false })

			// The resource-timing buffer defaults to 250 entries and this page records
			// well over 500; bundle assets happen to load first today, but a bundle
			// reorder would silently truncate the measurement.
			await page.addInitScript(() => performance.setResourceTimingBufferSize(5000))

			// `vite preview` sends `Cache-Control: no-cache` with an ETag, so the browser
			// revalidates and Chrome reports its fixed header-overhead estimate (300
			// bytes) with no body bytes. The predicate also holds for a pure memory-cache
			// hit (`transferSize === 0`), so it stays correct against production nginx,
			// which serves the same hashed assets with a long max-age.
			const HEADER_ONLY_TRANSFER_BYTES = 300

			// `App.vue` resolves several `defineAsyncComponent(() => import(...))` chunks
			// and `await import(...)` services after mount, so the bundle-asset set is
			// still growing when the canvas becomes visible — and it grows faster on the
			// cached reload than on the cold load. Sampling as soon as the map canvas is
			// visible would therefore compare two truncated, differently-truncated sets. Poll
			// until the count is unchanged across two consecutive checks so both samples
			// are complete and the cold-vs-reload comparison is over the same set.
			const SETTLE_INTERVAL_MS = 500
			const SETTLE_ATTEMPTS = 20

			const sampleBundleAssets = (target: Page) =>
				target.evaluate((origin) => {
					const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
					return entries
						.filter(
							(entry) =>
								entry.name.startsWith(`${origin}/assets/`) &&
								(entry.name.endsWith('.js') || entry.name.endsWith('.css'))
						)
						.map((entry) => ({ name: entry.name, transferSize: entry.transferSize }))
				}, LOCALHOST_URL)

			const sampleSettledBundleAssets = async (target: Page) => {
				let previous = await sampleBundleAssets(target)
				for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt++) {
					await target.waitForTimeout(SETTLE_INTERVAL_MS)
					const current = await sampleBundleAssets(target)
					if (current.length === previous.length && current.length > 0) return current
					previous = current
				}
				return previous
			}

			await page.goto(LOCALHOST_URL)
			await page.waitForSelector(MAP_CANVAS, { state: 'visible' })
			const coldEntries = await sampleSettledBundleAssets(page)

			expect(
				coldEntries.length,
				'no hashed /assets/*.js|css entries — the performance suite must run against `bun run preview` (just test-performance), not the dev server'
			).toBeGreaterThan(0)

			// Control: on a cold load every bundle asset must transfer a real body. If the
			// measurement mechanism ever starts returning zeros, this fails rather than
			// letting the reload assertion pass vacuously.
			expect(coldEntries.every((entry) => entry.transferSize > HEADER_ONLY_TRANSFER_BYTES)).toBe(
				true
			)

			await page.reload()
			await page.waitForSelector(MAP_CANVAS, { state: 'visible' })
			const reloadEntries = await sampleSettledBundleAssets(page)

			// The same hashed URLs are requested on both loads. Compare the name sets
			// rather than only the counts, so a chunk swapped for another of equal count
			// is not read as a match.
			expect([...reloadEntries.map((entry) => entry.name)].sort()).toEqual(
				[...coldEntries.map((entry) => entry.name)].sort()
			)
			expect(
				reloadEntries.filter((entry) => entry.transferSize <= HEADER_ONLY_TRANSFER_BYTES).length
			).toBe(reloadEntries.length)
			// Per-test timeout: this performs two full Cesium loads plus two settle
			// polls, and the global testTimeout is 10s.
		}, 60000)

		it('should handle concurrent API requests efficiently', async (ctx) => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			// The data API is the same-origin /pygeoapi path, answered by the mock
			// server. Camera moves to unloaded areas make the viewport loader request
			// building tiles; map clicks mostly cause WMS traffic, so the clicks this
			// test used to make left it counting startup preloads (#1079). Only
			// requests for the moved-to areas' tiles are counted.
			const areas = [AREAS.vuosaari, AREAS.matinkyla, AREAS.leppavaara, AREAS.espoonkeskus]
			const started = new Set<Request>()
			const responses: number[] = []
			let aborted = 0
			let counting = false
			page.on('request', (request) => {
				if (counting && tileIn(request.url(), areas)) started.add(request)
			})
			page.on('requestfinished', async (request) => {
				if (!started.has(request)) return
				responses.push((await request.response())?.status() ?? 0)
			})
			// The loader cancels tile requests the camera has moved away from; those
			// end here, and they are not failures.
			page.on('requestfailed', (request) => {
				if (started.has(request)) aborted++
			})

			counting = true
			const startTime = Date.now()
			// Four moves back to back, so each starts tile requests while the previous
			// move's are still in flight. The loader keeps three tile requests in
			// flight and starts the next as one ends, so the count never settles;
			// the measurement is the time until the first moved-to tile arrives.
			for (const area of areas) {
				await viewFrom(page, area[0], area[1], AREA_VIEW_HEIGHT_M)
			}
			await waitUntil(() => responses.length > 0, 10000)
			const totalTime = Date.now() - startTime

			recordThreshold('totalTimeMs', totalTime, 10000)
			const failedResponses = responses.filter((status) => status === 0 || status >= 400)
			recordMetric(ctx.task.name, {
				apiRequests: started.size,
				responses: responses.length,
				aborted,
				failedResponses: failedResponses.length,
			})
			expect(started.size, 'no building-tile request after the camera moves').toBeGreaterThan(0)
			// The mock answers every request, so any error response is the app's doing.
			expect(failedResponses, 'error responses from /pygeoapi/').toEqual([])
			expect(responses.length, 'no building-tile request completed').toBeGreaterThan(0)
			expect(totalTime).toBeLessThan(10000)
			// Per-test timeout: page readiness plus the 10s budget asserted above.
		}, 60000)
	})

	describe('Stress Testing', () => {
		it('should handle extended usage without degradation', async () => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			// Extended interaction session
			const startTime = Date.now()

			for (let i = 0; i < 50; i++) {
				// Random map interactions
				const x = 200 + Math.random() * 400
				const y = 200 + Math.random() * 300

				await clickMap(page, x, y)

				// Occasionally perform other interactions
				if (i % 10 === 0) {
					await page.mouse.wheel(0, Math.random() > 0.5 ? -100 : 100)
				}

				// Wait for the page to take a new task before the next interaction
				await probeResponsiveness(page)
			}

			const endTime = Date.now()
			const sessionDuration = endTime - startTime

			// Use CI-aware threshold
			recordThreshold('sessionDurationMs', sessionDuration, PERF_CONFIG.SESSION_DURATION)
			expect(sessionDuration).toBeLessThan(PERF_CONFIG.SESSION_DURATION)

			// Application should still be responsive
			// Vitest's expect has no Playwright toBeVisible matcher; use isVisible()
			expect(await page.locator(MAP_CANVAS).isVisible()).toBe(true)

			// Final interaction test
			await clickMap(page, 400, 300)
			// Per-test timeout: page readiness plus SESSION_DURATION and a margin, so the
			// session's own threshold is what fails, not the test timeout.
		}, 120000)

		it('should handle multiple browser tabs efficiently', async () => {
			const tabs: Page[] = []

			// Open multiple tabs
			for (let i = 0; i < 3; i++) {
				const page = await openPage(browser)
				await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)
				tabs.push(page)
			}

			// Interact with all tabs concurrently
			const interactions = tabs.map(async (page, index) => {
				for (let i = 0; i < 5; i++) {
					await clickMap(page, 300 + index * 50, 300 + i * 30)
					// Wait for the tab to take a new task before its next click
					await probeResponsiveness(page)
				}
			})

			await Promise.all(interactions)

			// All tabs should remain functional
			for (const page of tabs) {
				// Vitest's expect has no Playwright toBeVisible matcher; use isVisible()
				expect(await page.locator(MAP_CANVAS).isVisible()).toBe(true)
			}
			// Per-test timeout: three sequential page loads plus the interactions.
		}, 165000)

		it('should recover from temporary network failures', async (ctx) => {
			const page = await openPage(browser)
			await gotoReady(page, LOCALHOST_URL, READY_TIMEOUT_MS)

			// Fail the building tiles at the route. Each phase moves the camera to an
			// area not loaded yet, so the viewport loader requests tiles in every
			// phase; the clicks this test used to make did not reliably cause
			// /pygeoapi traffic (#1079). fallback() hands a request on to the mocks.
			let networkDown = false
			const handled = { aborted: 0, passed: 0 }

			// Only tiles of the areas this test moves to are counted.
			const areas = [AREAS.tapiola, AREAS.myyrmaki, AREAS.tikkurila]
			await page.route(BUILDING_TILES, async (route) => {
				const counted = tileIn(route.request().url(), areas)
				if (networkDown) {
					if (counted) handled.aborted++
					await route.abort('failed')
				} else {
					if (counted) handled.passed++
					await route.fallback()
				}
			})

			// Normal operation first
			await viewFrom(page, AREAS.tapiola[0], AREAS.tapiola[1], AREA_VIEW_HEIGHT_M)
			await waitUntil(() => handled.passed > 0, ROUTE_WAIT_MS)
			expect(handled.passed, 'no building-tile request before the failure').toBeGreaterThan(0)

			// Network failure: a move to a new area, and its requests fail
			networkDown = true
			await viewFrom(page, AREAS.myyrmaki[0], AREAS.myyrmaki[1], AREA_VIEW_HEIGHT_M)
			await waitUntil(() => handled.aborted > 0, ROUTE_WAIT_MS)
			expect(handled.aborted, 'no building-tile request was failed').toBeGreaterThan(0)
			// Wait for the application to handle the network error and take a new task
			await probeResponsiveness(page)

			// Application should still be responsive
			// Vitest's expect has no Playwright toBeVisible matcher; use isVisible()
			expect(await page.locator(MAP_CANVAS).isVisible()).toBe(true)

			// Restore the network. Requests for the next area, or retries of the failed
			// tiles, must go through again.
			networkDown = false
			const passedBeforeRestore = handled.passed
			await viewFrom(page, AREAS.tikkurila[0], AREAS.tikkurila[1], AREA_VIEW_HEIGHT_M)
			await waitUntil(() => handled.passed > passedBeforeRestore, ROUTE_WAIT_MS)
			expect(
				handled.passed,
				'no building-tile request went through after the network was restored'
			).toBeGreaterThan(passedBeforeRestore)

			recordMetric(ctx.task.name, { ...handled })
			expect(await page.locator(MAP_CANVAS).isVisible()).toBe(true)
			// Per-test timeout: page readiness and three route waits.
		}, 90000)
	})
})
