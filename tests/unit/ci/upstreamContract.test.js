/**
 * scripts/upstream-contract.mjs classifies live upstream answers (#1079).
 *
 * Its verdict must keep an outage apart from a shape change, and its list of
 * known drift must not outlive the drift: a property that live gains is
 * reported as stale. The workflow that runs it must stay off pull requests,
 * because a live service's state says nothing about a change under review.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
	bodyMatches,
	classifyStatus,
	compareCollections,
	judgeDrift,
	KNOWN_DRIFT,
	PYGEOAPI_COLLECTIONS,
	summaryTable,
} from '../../../scripts/upstream-contract.mjs'

const fc = (...properties) => ({
	type: 'FeatureCollection',
	features: properties.map((p) => ({ type: 'Feature', properties: p })),
})

describe('upstream contract check', () => {
	it('tells an outage from a shape change', () => {
		expect(classifyStatus(null)).toBe('down')
		expect(classifyStatus({ status: 503 })).toBe('down')
		expect(classifyStatus({ status: 404 })).toBe('drift')
		expect(classifyStatus({ status: 200 })).toBe('ok')
	})

	it('recognises each body kind', () => {
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
		expect(bodyMatches('png', 'image/png', png)).toBe(true)
		expect(bodyMatches('png', 'text/xml', '<ServiceExceptionReport/>')).toBe(false)
		expect(bodyMatches('xml', 'application/vnd.ogc.wms_xml', '<?xml version="1.0"?><x/>')).toBe(
			true
		)
		expect(bodyMatches('geojson', 'application/json', JSON.stringify(fc({ a: 1 })))).toBe(true)
		expect(bodyMatches('geojson', 'application/json', '{"type":"Feature"}')).toBe(false)
		expect(bodyMatches('json', 'application/json', 'not json')).toBe(false)
	})

	it('compares property names in both directions', () => {
		expect(compareCollections(fc({ a: 1, b: 2 }), fc({ b: 2, c: 3 }))).toEqual({
			comparable: true,
			missingLive: ['a'],
			missingMock: ['c'],
		})
		expect(compareCollections(fc({ a: 1 }), fc()).comparable).toBe(false)
	})

	it('fails on new drift and on a known entry that live has fixed', () => {
		const known = { issue: 1, missingLive: ['a', 'b'] }
		expect(judgeDrift(['a', 'b'], known).state).toBe('known')
		expect(judgeDrift(['a', 'b', 'c'], known)).toMatchObject({
			state: 'drift',
			detail: 'mock-only: c',
		})
		expect(judgeDrift(['a'], known).state).toBe('stale')
		expect(judgeDrift([], undefined).state).toBe('ok')
		expect(judgeDrift(['x'], undefined).state).toBe('drift')
	})

	it('records known drift only for collections it checks', () => {
		for (const collection of Object.keys(KNOWN_DRIFT)) {
			expect(PYGEOAPI_COLLECTIONS).toContain(collection)
		}
	})

	it('escapes table cells', () => {
		expect(summaryTable([{ name: 'a|b', state: 'ok', detail: 'x\ny' }])).toContain(
			'| a\\|b | ok | x y |'
		)
	})

	it('runs on a schedule and by hand, never on pull requests', () => {
		const workflow = parse(
			readFileSync(join(process.cwd(), '.github/workflows/upstream-contract.yml'), 'utf8')
		)
		expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
	})
})
