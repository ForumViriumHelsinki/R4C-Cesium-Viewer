/**
 * Test-suite contract: the performance suite's network isolation
 * (tests/performance/mockNetwork.ts) covers every upstream the app can reach.
 *
 * The suite failed every nightly run while production pygeoapi was down,
 * because it measured the app through live services (#1079). The guard there
 * aborts any request to an outside host or to a dev/preview proxy prefix that
 * leads outside, so its prefix list must track `devProxy` in vite.config.js:
 * a new proxy entry missing from it would go live without the guard noticing.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, inflateSync } from 'node:zlib'
import { loadConfigFromFile } from 'vite'
import { describe, expect, it } from 'vitest'
import {
	EXTERNAL_PROXY_PREFIXES,
	isExternal,
	LOCAL_PROXY_PREFIXES,
	mockApiUrl,
	tilePng,
} from '../../performance/mockNetwork'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

describe('performance suite network isolation', () => {
	it('lists every dev/preview proxy prefix as external or local, and no others', async () => {
		const { config } = await loadConfigFromFile(
			{ command: 'serve', mode: 'test' },
			resolve(ROOT, 'vite.config.js'),
			ROOT,
			'silent'
		)
		const proxied = Object.keys(config.server?.proxy ?? {}).sort()
		// Control: the config loaded and has the proxy this contract is about.
		expect(proxied).toContain('/pygeoapi')
		expect(Object.keys(config.preview?.proxy ?? {}).sort()).toEqual(proxied)
		expect([...EXTERNAL_PROXY_PREFIXES, ...LOCAL_PROXY_PREFIXES].sort()).toEqual(proxied)
	})

	it('classifies requests that would leave the runner', () => {
		expect(isExternal('https://pygeoapi.dataportal.fi/collections')).toBe(true)
		expect(isExternal('https://tile.openstreetmap.org/1/0/0.png')).toBe(true)
		expect(isExternal('http://localhost:4173/pygeoapi/collections/x/items?f=json')).toBe(true)
		expect(isExternal('http://localhost:4173/helsinki-wms?REQUEST=GetMap')).toBe(true)
		expect(isExternal('http://localhost:4173/wms/proxy?REQUEST=GetMap')).toBe(true)

		expect(isExternal('http://localhost:4173/')).toBe(false)
		expect(isExternal('http://localhost:4173/assets/index-abc123.js')).toBe(false)
		expect(isExternal('http://localhost:4173/feature-flags/health')).toBe(false)
		// A prefix matches whole path segments only.
		expect(isExternal('http://localhost:4173/paavo-legend.png')).toBe(false)
		expect(isExternal('data:image/png;base64,AAAA')).toBe(false)
	})

	it('sends /pygeoapi requests to the mock server without the prefix', () => {
		expect(
			mockApiUrl(
				'http://localhost:4173/pygeoapi/collections/hsy_buildings_optimized/items?bbox=1,2,3,4'
			)
		).toBe('http://localhost:5050/collections/hsy_buildings_optimized/items?bbox=1,2,3,4')
	})

	it('serves a well-formed 256×256 RGB map tile', () => {
		const png = tilePng()
		expect(png.subarray(0, 8)).toEqual(
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
		)
		const chunks = []
		for (let offset = 8; offset < png.length; ) {
			const length = png.readUInt32BE(offset)
			const type = png.subarray(offset + 4, offset + 8)
			const data = png.subarray(offset + 8, offset + 8 + length)
			expect(png.readUInt32BE(offset + 8 + length), `${type} CRC`).toBe(
				crc32(Buffer.concat([type, data]))
			)
			chunks.push({ type: type.toString('ascii'), data })
			offset += 12 + length
		}
		expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND'])
		const ihdr = chunks[0].data
		expect([ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]]).toEqual([256, 256, 8, 2])
		// One filter byte per row plus three bytes per pixel.
		expect(inflateSync(chunks[1].data).length).toBe((256 * 3 + 1) * 256)
	})

	it('generates the mock API fixtures from a seed, not Math.random', () => {
		const generator = readFileSync(resolve(ROOT, 'mock-api/generate.ts'), 'utf8')
		expect(generator).toContain('const random = mulberry32(SEED)')
		expect(generator).not.toMatch(/Math\.random\s*\(/)
	})
})
