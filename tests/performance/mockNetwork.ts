/**
 * Network isolation for the performance suite (load.test.ts).
 *
 * The suite measures the app, so no request may reach a service outside the
 * runner: an outage or a slow day at pygeoapi.dataportal.fi failed the suite on
 * every nightly run while the app was unchanged (#1079). openPage() installs
 * this on every page:
 *
 * - `/pygeoapi/**` is answered by the mock PyGeoAPI server (mock-api/), whose
 *   seeded fixtures give the same buildings and grid on every run. The request is
 *   fetched from Node, so the preview server's proxy target does not matter.
 * - Map imagery (`/helsinki-wms`, `/wms/proxy` GetMap) is a 256×256 opaque PNG,
 *   so tiles cost the browser a realistic decode and texture upload.
 * - Every other external API uses the shared e2e mocks in tests/setup/api-mocks/.
 * - Each mocked response waits MOCK_LATENCY_MS first: loading and unloading then
 *   see a network delay, but the same one on every run.
 * - Anything still bound for an outside host is aborted and recorded, and the
 *   suite's afterEach fails the test, so a new dependency cannot quietly put the
 *   suite back on a live service.
 *
 * `/feature-flags` is left alone: it is a local GOFF relay (localhost:1031 in
 * vite.config.js), and the e2e mock's empty answer would change which flags the
 * measured app runs with.
 */
import { deflateSync } from 'node:zlib'
import type { Page, Route } from 'playwright'
import { setupDataApiMocks } from '../setup/api-mocks/data-api-mocks'
import { setupDigitransitMocks } from '../setup/api-mocks/digitransit-mock'
import { setupHealthCheckMocks } from '../setup/api-mocks/health-check-mocks'
import { setupOsmTileMocks } from '../setup/api-mocks/osm-tile-mocks'
import { setupWmsMocks } from '../setup/api-mocks/wms-mocks'

/** Where the mock PyGeoAPI server listens (`just mock-api`, or the CI job's step). */
export const MOCK_API_URL = (process.env.PERF_MOCK_API_URL ?? 'http://localhost:5050').replace(
	/\/$/,
	''
)

/** Delay before every mocked response, in milliseconds. */
export const MOCK_LATENCY_MS = Number(process.env.PERF_MOCK_LATENCY_MS ?? 100)
if (!Number.isFinite(MOCK_LATENCY_MS) || MOCK_LATENCY_MS < 0) {
	throw new Error(`PERF_MOCK_LATENCY_MS must be a non-negative number, got ${MOCK_LATENCY_MS}`)
}

/**
 * Same-origin paths that the dev and preview servers proxy to outside hosts
 * (`devProxy` in vite.config.js). `/feature-flags` is not here: it proxies to a
 * local service. tests/unit/testContracts/perfMockNetwork.test.js fails when devProxy gains
 * a prefix that is in neither list.
 */
export const EXTERNAL_PROXY_PREFIXES = [
	'/pygeoapi',
	'/paavo',
	'/wms/proxy',
	'/helsinki-wms',
	'/ndvi_public',
	'/terrain-proxy',
	'/wms/layers',
	'/digitransit',
	'/hsy-action',
	'/vtt-api',
] as const

/** devProxy prefixes that stay on the runner, so the guard lets them through. */
export const LOCAL_PROXY_PREFIXES = ['/feature-flags'] as const

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** True when the request would leave the runner if nothing answered it. */
export function isExternal(rawUrl: string): boolean {
	const url = new URL(rawUrl)
	if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return false
	if (!LOCAL_HOSTS.has(url.hostname)) return true
	return EXTERNAL_PROXY_PREFIXES.some(
		(prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
	)
}

/** One page's external requests. */
export interface NetworkLog {
	/** Aborted by the guard: nothing mocks them. */
	unmocked: string[]
	/** Let through on a page opened without mocks (openPage `mockNetwork: false`). */
	live: string[]
}

/** The mock server URL for a `/pygeoapi/...` request: the prefix is dropped, as the proxy does. */
export function mockApiUrl(rawUrl: string): string {
	const url = new URL(rawUrl)
	return `${MOCK_API_URL}${url.pathname.replace(/^\/pygeoapi/, '')}${url.search}`
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function answerFromMockApi(route: Route): Promise<void> {
	const response = await route.fetch({ url: mockApiUrl(route.request().url()) })
	await route.fulfill({ response })
}

/**
 * Installs the mocks on `page` and returns the log the guard writes to.
 *
 * Playwright tries the most recently registered handler first, and
 * route.fallback() passes a request to the one registered before it. So the
 * guard is registered first (tried last) and the latency layer last (tried
 * first). A test's own page.route() runs before all of them and must end in
 * route.fallback(), not route.continue(), or its request skips the mocks.
 */
export async function installMockNetwork(page: Page): Promise<NetworkLog> {
	const log: NetworkLog = { unmocked: [], live: [] }

	await page.route('**/*', async (route) => {
		const url = route.request().url()
		if (!isExternal(url)) return route.fallback()
		log.unmocked.push(url)
		await route.abort('blockedbyclient')
	})

	await Promise.all([
		setupOsmTileMocks(page),
		setupWmsMocks(page),
		setupDataApiMocks(page),
		setupDigitransitMocks(page),
		setupHealthCheckMocks(page),
	])
	// See the module comment: the flag relay is local and stays unmocked.
	await page.unroute('**/feature-flags/**')

	const imagery = async (route: Route) => {
		if (/request=getmap/i.test(route.request().url())) {
			await route.fulfill({ status: 200, contentType: 'image/png', body: tilePng() })
		} else {
			await route.fallback()
		}
	}
	await page.route('**/helsinki-wms*', imagery)
	await page.route('**/wms/proxy*', imagery)

	await page.route('**/pygeoapi/**', answerFromMockApi)

	if (MOCK_LATENCY_MS > 0) {
		await page.route('**/*', async (route) => {
			if (isExternal(route.request().url())) await sleep(MOCK_LATENCY_MS)
			await route.fallback()
		})
	}

	return log
}

/** Throws with setup instructions unless the mock PyGeoAPI server answers. */
export async function assertMockApiReady(): Promise<void> {
	let detail: string
	try {
		const response = await fetch(`${MOCK_API_URL}/health`, { signal: AbortSignal.timeout(5000) })
		if (response.ok) return
		detail = `HTTP ${response.status}: ${await response.text()}`
	} catch (error) {
		detail = (error as Error).message
	}
	throw new Error(
		`The mock PyGeoAPI server at ${MOCK_API_URL} is not ready (${detail}). The performance ` +
			'suite answers /pygeoapi from it: run `just mock-api`, or set PERF_MOCK_API_URL.'
	)
}

let cachedTile: Buffer | undefined

/**
 * A 256×256 RGB PNG with a fixed pattern. Built here rather than checked in;
 * tests/unit/testContracts/perfMockNetwork.test.js checks it.
 */
export function tilePng(): Buffer {
	if (cachedTile) return cachedTile
	const size = 256
	const raw = Buffer.alloc((size * 3 + 1) * size)
	for (let y = 0; y < size; y++) {
		const row = y * (size * 3 + 1)
		raw[row] = 0 // filter: none
		for (let x = 0; x < size; x++) {
			const offset = row + 1 + x * 3
			raw[offset] = 120 + ((x * 7 + y * 3) % 60)
			raw[offset + 1] = 140 + ((x * 3 + y * 5) % 50)
			raw[offset + 2] = 110 + (((x ^ y) * 11) % 40)
		}
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(size, 0)
	header.writeUInt32BE(size, 4)
	header[8] = 8 // bit depth
	header[9] = 2 // colour type: RGB
	cachedTile = Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk('IHDR', header),
		pngChunk('IDAT', deflateSync(raw)),
		pngChunk('IEND', Buffer.alloc(0)),
	])
	return cachedTile
}

function pngChunk(type: string, data: Buffer): Buffer {
	const length = Buffer.alloc(4)
	length.writeUInt32BE(data.length)
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
	const crc = Buffer.alloc(4)
	crc.writeUInt32BE(crc32(body))
	return Buffer.concat([length, body, crc])
}

function crc32(bytes: Buffer): number {
	let crc = 0xffffffff
	for (const byte of bytes) {
		crc ^= byte
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
	}
	return (crc ^ 0xffffffff) >>> 0
}
