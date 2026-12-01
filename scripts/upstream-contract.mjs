#!/usr/bin/env node
/**
 * Live contract check of the upstream services the app reads (#1079).
 *
 * The performance suite and the e2e suite answer these services from mocks
 * (tests/performance/mockNetwork.ts, tests/setup/api-mocks/, mock-api/), so
 * neither notices when a live service goes down or changes shape. This script
 * asks each live service once and reports, per service:
 *
 * - `ok`: it answered with the expected kind of body;
 * - `down`: no answer, a 5xx, or a timeout. The service is unavailable, which
 *   says nothing about the app;
 * - `drift`: it answered, but not in the shape the app and the mocks assume:
 *   a 4xx, another content type, or, for pygeoapi collections, a property the
 *   mock API emits that the live collection lacks;
 * - `known`: drift already recorded in KNOWN_DRIFT, with its issue;
 * - `stale`: a KNOWN_DRIFT property the live collection now has. Remove it
 *   from the list, so the list cannot outlive the drift it records.
 *
 * Run by `.github/workflows/upstream-contract.yml` on a schedule, never on pull
 * requests. Locally: `just mock-api` in one terminal, then
 * `node scripts/upstream-contract.mjs`. Exits 1 when any service is down,
 * drifted or stale; writes a table to $GITHUB_STEP_SUMMARY when set.
 */
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const PYGEOAPI = 'https://pygeoapi.dataportal.fi'
const TIMEOUT_MS = 30000

/**
 * pygeoapi collections mock-api serves (mock-api/server.ts COLLECTIONS). Each is
 * fetched from both, with the same query, and the property names compared.
 */
export const PYGEOAPI_COLLECTIONS = [
	'hsy_buildings_optimized',
	'heatexposure_optimized',
	'urban_heat_building',
	'tree',
	'coldarea',
	'adaptation_landcover',
	'tree_building_distance',
	'othernature',
	'hki_travel_time',
	'populationgrid',
	'capitalregion_postalcode',
]

/**
 * Mock-only properties already recorded, per collection. Each entry names the
 * issue that fixes it. Found on 2026-12-01 by this script's first run.
 */
export const KNOWN_DRIFT = {
	hsy_buildings_optimized: {
		issue: 1256,
		missingLive: [
			'avg_temp_c',
			'avgheatexposure',
			'avgheatexposuretobuilding',
			'c_kayttark',
			'c_valmpvm',
			'distancetounder40',
			'i_kerrlkm',
			'id',
			'katunimi_suomi',
			'measured_height',
			'osoitenumero',
			'pop_d_0_9',
			'pop_d_10_19',
			'pop_d_20_29',
			'pop_d_30_39',
			'pop_d_40_49',
			'pop_d_50_59',
			'pop_d_60_69',
			'pop_d_70_79',
			'pop_d_over80',
			'posno',
			'ratu',
			'year_of_construction',
		],
	},
	heatexposure_optimized: { issue: 1256, missingLive: ['date', 'heatexposure', 'id', 'temp_c'] },
	urban_heat_building: { issue: 1256, missingLive: ['i_kerrlkm'] },
}

/**
 * Judges a collection's mock-only properties against its KNOWN_DRIFT entry.
 * @returns {{ state: 'ok' | 'known' | 'drift' | 'stale', detail: string }}
 */
export function judgeDrift(missingLive, known) {
	const expected = new Set(known?.missingLive ?? [])
	const actual = new Set(missingLive)
	const unknown = missingLive.filter((name) => !expected.has(name))
	const fixed = [...expected].filter((name) => !actual.has(name))
	if (unknown.length) return { state: 'drift', detail: `mock-only: ${unknown.join(', ')}` }
	if (fixed.length) {
		return {
			state: 'stale',
			detail: `live now has ${fixed.join(', ')}: remove it from KNOWN_DRIFT (#${known.issue})`,
		}
	}
	if (expected.size) return { state: 'known', detail: `${expected.size} mock-only properties (#${known.issue})` }
	return { state: 'ok', detail: 'mock properties all present live' }
}

/**
 * The other services, with the query shape the app sends (vite.config.js
 * devProxy targets, src/stores/urlStore.js). `expect` is the body kind.
 */
export const SERVICES = [
	{
		name: 'Helsinki WMS basemap (kartta.hel.fi)',
		url: 'https://kartta.hel.fi/ws/geoserver/avoindata/ows?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=avoindata:Karttasarja_PKS&STYLES=&CRS=EPSG:4326&BBOX=60.16,24.93,60.17,24.95&WIDTH=256&HEIGHT=256&FORMAT=image/png',
		expect: 'png',
	},
	{
		name: 'Helsinki WFS buildings (kartta.hel.fi)',
		url: "https://kartta.hel.fi/ws/geoserver/avoindata/wfs?service=wfs&version=2.0.0&request=GetFeature&typeNames=avoindata%3ARakennukset_alue_rekisteritiedot&outputFormat=application/json&srsName=urn%3Aogc%3Adef%3Acrs%3AEPSG%3A%3A4326&count=1&CQL_FILTER=postinumero%3D%2700100%27",
		expect: 'geojson',
	},
	{
		name: 'HSY WMS capabilities (kartta.hsy.fi)',
		url: 'https://kartta.hsy.fi/geoserver/wms?request=getCapabilities',
		expect: 'xml',
	},
	{
		name: 'HSY layer groups (kartta.hsy.fi)',
		url: 'https://kartta.hsy.fi/action?action_route=GetHierarchicalMapLayerGroups',
		expect: 'json',
	},
	{
		name: 'Paavo postal code statistics (geo.stat.fi)',
		url: "https://geo.stat.fi/geoserver/postialue/wfs?service=WFS&request=GetFeature&typename=postialue:pno_tilasto&version=2.0.0&outputFormat=application/json&CQL_FILTER=kunta%20IN%20('091','092','049','235')&srsName=EPSG:4326&count=1",
		expect: 'geojson',
	},
	{
		name: 'SYKE flood WMS (paikkatiedot.ymparisto.fi)',
		url: 'https://paikkatiedot.ymparisto.fi/geoserver/ows?SERVICE=WMS&REQUEST=GetCapabilities',
		expect: 'xml',
	},
]

/** A small query every collection accepts; the mock and live get the same one. */
export function collectionQuery(collection) {
	return `/collections/${collection}/items?f=json&limit=5`
}

/**
 * Classifies an HTTP outcome. `response` is null when the request failed
 * (network error or timeout).
 */
export function classifyStatus(response) {
	if (!response) return 'down'
	if (response.status >= 500) return 'down'
	if (response.status >= 400) return 'drift'
	return 'ok'
}

/** Whether `body` (text or bytes) is the kind of body `expect` names. */
export function bodyMatches(expect, contentType, body) {
	const type = (contentType ?? '').toLowerCase()
	switch (expect) {
		case 'png':
			return (
				type.startsWith('image/png') &&
				Buffer.from(body).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
			)
		case 'xml':
			return /xml/.test(type) && /^\s*<\?xml|^\s*<\w/.test(String(body))
		case 'json':
			return parseJson(body) !== undefined
		case 'geojson':
			return parseJson(body)?.type === 'FeatureCollection'
		default:
			throw new Error(`unknown body kind: ${expect}`)
	}
}

function parseJson(body) {
	try {
		return JSON.parse(String(body))
	} catch {
		return undefined
	}
}

/** Property names across a FeatureCollection's features. */
export function propertyNames(collection) {
	const names = new Set()
	for (const feature of collection?.features ?? []) {
		for (const name of Object.keys(feature?.properties ?? {})) names.add(name)
	}
	return names
}

/**
 * Compares a mock and a live FeatureCollection for the same query.
 * `missingLive`: properties the mock emits and live lacks, so the app is tested
 * against data production does not have (drift). `missingMock`: live
 * properties the mock does not emit (reported, not a failure). With no live
 * features there is nothing to compare, and the result says so.
 */
export function compareCollections(mock, live) {
	const liveNames = propertyNames(live)
	const mockNames = propertyNames(mock)
	if ((live?.features ?? []).length === 0) {
		return { comparable: false, missingLive: [], missingMock: [] }
	}
	return {
		comparable: true,
		missingLive: [...mockNames].filter((name) => !liveNames.has(name)).sort(),
		missingMock: [...liveNames].filter((name) => !mockNames.has(name)).sort(),
	}
}

async function get(url) {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
		const body = Buffer.from(await response.arrayBuffer())
		return { status: response.status, contentType: response.headers.get('content-type'), body }
	} catch (error) {
		return { error: error.message }
	}
}

async function checkService(service) {
	const result = await get(service.url)
	if (result.error) return { name: service.name, state: 'down', detail: result.error }
	const state = classifyStatus(result)
	if (state !== 'ok') return { name: service.name, state, detail: `HTTP ${result.status}` }
	if (!bodyMatches(service.expect, result.contentType, result.body)) {
		return {
			name: service.name,
			state: 'drift',
			detail: `expected ${service.expect}, got ${result.contentType ?? 'no content type'}`,
		}
	}
	return { name: service.name, state: 'ok', detail: `HTTP ${result.status}` }
}

async function checkCollection(collection, mockApiUrl) {
	const name = `pygeoapi ${collection}`
	const query = collectionQuery(collection)
	const mock = await get(`${mockApiUrl}${query}`)
	if (mock.error || mock.status !== 200) {
		throw new Error(
			`mock API ${mockApiUrl}${query}: ${mock.error ?? `HTTP ${mock.status}`}. Start it with \`just mock-api\`.`
		)
	}
	const live = await get(`${PYGEOAPI}${query}`)
	if (live.error) return { name, state: 'down', detail: live.error }
	const state = classifyStatus(live)
	if (state !== 'ok') return { name, state, detail: `HTTP ${live.status}` }
	const liveJson = parseJson(live.body)
	if (liveJson?.type !== 'FeatureCollection') {
		return { name, state: 'drift', detail: 'not a FeatureCollection' }
	}
	const diff = compareCollections(parseJson(mock.body), liveJson)
	if (!diff.comparable) return { name, state: 'ok', detail: 'no live features to compare' }
	const judged = judgeDrift(diff.missingLive, KNOWN_DRIFT[collection])
	const liveOnly = diff.missingMock.length ? `; live-only: ${diff.missingMock.join(', ')}` : ''
	return { name, state: judged.state, detail: `${judged.detail}${liveOnly}` }
}

/** Markdown table for the job summary. */
export function summaryTable(results) {
	const escape = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
	return [
		'| Service | State | Detail |',
		'| --- | --- | --- |',
		...results.map((r) => `| ${escape(r.name)} | ${r.state} | ${escape(r.detail)} |`),
	].join('\n')
}

async function main() {
	const mockApiUrl = (process.env.MOCK_API_URL ?? 'http://localhost:5050').replace(/\/$/, '')
	const results = []
	for (const collection of PYGEOAPI_COLLECTIONS) {
		results.push(await checkCollection(collection, mockApiUrl))
	}
	for (const service of SERVICES) {
		results.push(await checkService(service))
	}

	const table = summaryTable(results)
	console.log(table)
	const down = results.filter((r) => r.state === 'down')
	const drift = results.filter((r) => r.state === 'drift' || r.state === 'stale')
	for (const r of down) console.log(`::warning title=Upstream down::${r.name}: ${r.detail}`)
	for (const r of drift) console.log(`::error title=Upstream contract ${r.state}::${r.name}: ${r.detail}`)
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`## Upstream contract\n\n${down.length} down, ${drift.length} drifted or stale, ${results.length} checked. ` +
				'A down service is an outage, not an app regression.\n\n' +
				`${table}\n`
		)
	}
	process.exitCode = down.length || drift.length ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main()
}
