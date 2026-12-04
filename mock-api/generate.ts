/**
 * @module mock-api/generate
 * Mock Data Generator
 *
 * Generates realistic GeoJSON fixtures for all PyGeoAPI collections used by
 * the R4C-Cesium-Viewer application. Uses real Helsinki region postal codes
 * and coordinate bounds to create synthetic but realistic building, tree,
 * heat exposure, and other geospatial data.
 *
 * For detailed documentation of building properties, see:
 * ../docs/data/BUILDING_PROPERTIES.md
 *
 * Features:
 * - Generates buildings with full property set (identifiers, location, type, heat data, population)
 * - Creates heat timeseries data for temporal visualization
 * - Produces matching urban heat building records for Helsinki view
 * - Generates trees, cold areas, landcover, and travel time data
 * - Configurable density and postal code count via CLI args
 *
 * @example
 * ```bash
 * bun run generate                    # Default: 50 buildings per postal code
 * bun run generate --density 100      # 100 buildings per postal code
 * bun run generate --postal-codes 10  # Only generate for 10 postal codes
 * bun run generate --seed 7           # Another fixed dataset (default seed: 1)
 * ```
 */

import { writeFileSync, mkdirSync, existsSync } from 'fs'
import { join } from 'path'

// ============================================================================
// Type Definitions
// ============================================================================

/**
 * Geographic coordinates for a postal code center point
 * @typedef {Object} PostalCodeCenter
 * @property {number} lat - Latitude in WGS84 decimal degrees
 * @property {number} lon - Longitude in WGS84 decimal degrees
 * @property {string} name - Finnish neighborhood name
 */
type PostalCodeCenter = { lat: number; lon: number; name: string }

/**
 * Heat timeseries entry for a specific measurement date
 * @typedef {Object} HeatTimeseriesEntry
 * @property {string} date - Measurement date in YYYY-MM-DD format
 * @property {number} avg_temp_c - Average surface temperature in Celsius
 * @property {number} avgheatexposure - Heat exposure value (0-1 scale, higher = hotter)
 */
type HeatTimeseriesEntry = {
	date: string
	avg_temp_c: number
	avgheatexposure: number
}

/**
 * GeoJSON Feature representing a building
 * @typedef {Object} BuildingFeature
 * @property {string} type - Always "Feature"
 * @property {string} id - Building ID (vtj_prt format: 9 digits + letter)
 * @property {Object} geometry - GeoJSON Polygon geometry
 * @property {Object} properties - Building properties (see BUILDING_PROPERTIES.md)
 */
type BuildingFeature = {
	type: 'Feature'
	id: string
	geometry: { type: 'Polygon'; coordinates: number[][][] }
	properties: Record<string, unknown>
}

// ============================================================================
// Configuration
// ============================================================================

/** Output directory for generated fixture files */
const FIXTURES_DIR = join(import.meta.dir, 'fixtures')

// Parse CLI args
const args = process.argv.slice(2)
const densityIdx = args.indexOf('--density')
const postalCodesIdx = args.indexOf('--postal-codes')
const seedIdx = args.indexOf('--seed')

/**
 * Seed for the generator. A fixed seed gives the same fixtures on every run, so
 * the performance suite measures the app against the same data each time.
 */
const SEED = seedIdx !== -1 ? Number(args[seedIdx + 1]) : 1
if (!Number.isInteger(SEED)) {
	throw new Error(`--seed must be an integer, got ${args[seedIdx + 1]}`)
}

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Every random value in the fixtures comes from here, never from Math.random. */
const random = mulberry32(SEED)

/** Number of buildings to generate per postal code area */
const BUILDINGS_PER_POSTAL = densityIdx !== -1 ? Number(args[densityIdx + 1]) : 50

/** Maximum number of postal codes to process (null = all) */
const MAX_POSTAL_CODES = postalCodesIdx !== -1 ? Number(args[postalCodesIdx + 1]) : null

// Helsinki region postal codes with approximate center coordinates
// Based on real postal code areas in Capital Region
const POSTAL_CODES: Record<string, { lat: number; lon: number; name: string }> = {
	'00100': { lat: 60.1699, lon: 24.9384, name: 'Helsinki keskusta' },
	'00120': { lat: 60.1633, lon: 24.9296, name: 'Punavuori' },
	'00130': { lat: 60.1653, lon: 24.9458, name: 'Kaartinkaupunki' },
	'00140': { lat: 60.1555, lon: 24.9516, name: 'Kaivopuisto' },
	'00150': { lat: 60.1608, lon: 24.9231, name: 'Eira' },
	'00160': { lat: 60.1629, lon: 24.9098, name: 'Katajanokka' },
	'00170': { lat: 60.1773, lon: 24.9527, name: 'Kruununhaka' },
	'00180': { lat: 60.1687, lon: 24.9656, name: 'Kluuvi' },
	'00200': { lat: 60.1848, lon: 24.9116, name: 'Kallio' },
	'00210': { lat: 60.1901, lon: 24.9301, name: 'Vallila' },
	'00220': { lat: 60.1881, lon: 24.9554, name: 'Sörnäinen' },
	'00240': { lat: 60.1838, lon: 24.9777, name: 'Käpylä' },
	'00250': { lat: 60.2008, lon: 24.9586, name: 'Toukola' },
	'00260': { lat: 60.2019, lon: 24.9301, name: 'Koskela' },
	'00270': { lat: 60.2081, lon: 24.9654, name: 'Vanhakaupunki' },
	'00280': { lat: 60.2173, lon: 24.9776, name: 'Viikki' },
	'00300': { lat: 60.1765, lon: 24.8886, name: 'Pikku Huopalahti' },
	'00310': { lat: 60.1852, lon: 24.8716, name: 'Kivihaka' },
	'00320': { lat: 60.1926, lon: 24.8819, name: 'Etelä-Haaga' },
	'00330': { lat: 60.2042, lon: 24.8811, name: 'Munkkiniemi' },
	'00340': { lat: 60.2175, lon: 24.8706, name: 'Kuusisaari' },
	'00350': { lat: 60.1992, lon: 24.8562, name: 'Munkkivuori' },
	'00360': { lat: 60.2122, lon: 24.8529, name: 'Pajamäki' },
	'00370': { lat: 60.2251, lon: 24.8629, name: 'Reimarla' },
	'00380': { lat: 60.2341, lon: 24.8507, name: 'Pitäjänmäki' },
	'00400': { lat: 60.2295, lon: 24.9152, name: 'Oulunkylä' },
	'00410': { lat: 60.2376, lon: 24.9016, name: 'Maunula' },
	'00420': { lat: 60.2248, lon: 24.8887, name: 'Pirkkola' },
	'00430': { lat: 60.2419, lon: 24.9301, name: 'Patola' },
	'00440': { lat: 60.2495, lon: 24.9086, name: 'Metsälä' },
	'00500': { lat: 60.1886, lon: 24.9747, name: 'Sörnäinen itä' },
	'00510': { lat: 60.1983, lon: 24.9861, name: 'Alppila' },
	'00520': { lat: 60.1866, lon: 24.9987, name: 'Itäkeskus' },
	'00530': { lat: 60.1948, lon: 25.0134, name: 'Kalasatama' },
	'00540': { lat: 60.2012, lon: 25.0289, name: 'Kulosaari' },
	'00550': { lat: 60.1884, lon: 25.0467, name: 'Herttoniemi' },
	'00560': { lat: 60.2011, lon: 25.0648, name: 'Roihuvuori' },
	'00570': { lat: 60.2139, lon: 25.0798, name: 'Laajasalo' },
	'00580': { lat: 60.1962, lon: 25.0932, name: 'Verkkosaari' },
	'00600': { lat: 60.2412, lon: 24.8762, name: 'Kaarela' },
	'00610': { lat: 60.2536, lon: 24.8619, name: 'Kannelmäki' },
	'00620': { lat: 60.2629, lon: 24.8753, name: 'Malminkartano' },
	'00630': { lat: 60.2388, lon: 24.8416, name: 'Myyrmäki' },
	'00640': { lat: 60.2295, lon: 24.8204, name: 'Martinlaakso' },
	'00650': { lat: 60.2182, lon: 24.8051, name: 'Vantaa' },
	'00660': { lat: 60.2488, lon: 24.7984, name: 'Hämevaara' },
	'00670': { lat: 60.2591, lon: 24.8201, name: 'Vantaanlaakso' },
	'00680': { lat: 60.2456, lon: 24.9441, name: 'Pakila' },
	'00690': { lat: 60.2513, lon: 24.9662, name: 'Pukinmäki' },
	'00700': { lat: 60.2619, lon: 24.9498, name: 'Malmi' },
	'00710': { lat: 60.2412, lon: 24.9896, name: 'Pihlajamäki' },
	'00720': { lat: 60.2501, lon: 25.0141, name: 'Puistola' },
	'00730': { lat: 60.2627, lon: 25.0367, name: 'Tapanila' },
	'00740': { lat: 60.2789, lon: 25.0512, name: 'Suutarila' },
	'00750': { lat: 60.2892, lon: 25.0159, name: 'Puistola pohj.' },
	'00760': { lat: 60.2745, lon: 24.9876, name: 'Suurmetsä' },
	'00770': { lat: 60.2888, lon: 24.9698, name: 'Jakomäki' },
	'00780': { lat: 60.2991, lon: 24.9429, name: 'Tapaninvainio' },
	'00790': { lat: 60.3081, lon: 24.9187, name: 'Viikki pohj.' },
	'00800': { lat: 60.2182, lon: 25.0987, name: 'Laajasalo' },
	'00810': { lat: 60.2096, lon: 25.1234, name: 'Herttoniemenranta' },
	'00820': { lat: 60.2189, lon: 25.1412, name: 'Roihupelto' },
	'00830': { lat: 60.2288, lon: 25.0823, name: 'Tammisalo' },
	'00840': { lat: 60.2129, lon: 25.1098, name: 'Laajasalo itä' },
	'00850': { lat: 60.2401, lon: 25.0456, name: 'Jollas' },
	'00860': { lat: 60.2187, lon: 25.0652, name: 'Santahamina' },
	'00870': { lat: 60.2341, lon: 25.1287, name: 'Vartiokylä' },
	'00880': { lat: 60.2433, lon: 25.1098, name: 'Roihupelto' },
	'00890': { lat: 60.2512, lon: 25.0876, name: 'Mellunmäki' },
	'00900': { lat: 60.1987, lon: 25.1623, name: 'Vuosaari' },
	'00910': { lat: 60.2102, lon: 25.1876, name: 'Vuosaari itä' },
	'00920': { lat: 60.2233, lon: 25.1512, name: 'Meri-Rastila' },
	'00930': { lat: 60.1889, lon: 25.1234, name: 'Aurinkolahti' },
	'00940': { lat: 60.1756, lon: 25.0987, name: 'Kontula' },
	'00950': { lat: 60.2412, lon: 25.1654, name: 'Vartiosaari' },
	'00960': { lat: 60.2112, lon: 25.2012, name: 'Östersundom' },
	'00970': { lat: 60.2245, lon: 25.1876, name: 'Mellunmäki itä' },
	'00980': { lat: 60.2401, lon: 25.2123, name: 'Vuosaari pohj.' },
	'00990': { lat: 60.2534, lon: 25.1234, name: 'Vuosaari lounais' },
	// Espoo
	'02100': { lat: 60.2048, lon: 24.6559, name: 'Espoon keskus' },
	'02150': { lat: 60.1614, lon: 24.7389, name: 'Otaniemi' },
	'02200': { lat: 60.1689, lon: 24.7123, name: 'Tapiola' },
	'02230': { lat: 60.1752, lon: 24.8012, name: 'Matinkylä' },
	'02320': { lat: 60.1598, lon: 24.7667, name: 'Haukilahti' },
	'02600': { lat: 60.2089, lon: 24.6234, name: 'Leppävaara' },
	'02700': { lat: 60.1889, lon: 24.6512, name: 'Kauniainen' },
	// Vantaa
	'01200': { lat: 60.2912, lon: 24.9512, name: 'Hakunila' },
	'01300': { lat: 60.2912, lon: 25.0412, name: 'Tikkurila' },
	'01350': { lat: 60.3145, lon: 25.0234, name: 'Hiekkaharju' },
	'01400': { lat: 60.2734, lon: 24.8512, name: 'Vantaa keskus' },
	'01450': { lat: 60.3012, lon: 24.8912, name: 'Korso' },
	'01510': { lat: 60.3189, lon: 24.9612, name: 'Vantaankoski' },
	'01600': { lat: 60.3312, lon: 24.8712, name: 'Martinlaakso' },
	'01620': { lat: 60.2789, lon: 24.8334, name: 'Myyrmäki' },
}

// ============================================================================
// Building Type Constants
// ============================================================================

/**
 * Finnish building usage type strings (kayttarks)
 * Used in Capital Region view for building classification
 * @see ../docs/data/BUILDING_PROPERTIES.md#building-type-strings-kayttarks
 */
const BUILDING_TYPES = ['Asuinrakennus', 'Liikerakennus', 'Teollisuusrakennus', 'Yleinen rakennus', 'Toimistorakennus']

/**
 * Numeric building usage codes (c_kayttark) per Statistics Finland classification
 * SOTE buildings (social/healthcare) are codes 211-259 and 311-369
 * These codes determine which buildings are highlighted when SOTE filter is enabled
 * @see https://www.stat.fi/meta/luokitukset/rakennus/001-1994/index.html
 * @see ../docs/data/BUILDING_PROPERTIES.md#building-type-codes-c_kayttark
 */
const BUILDING_TYPE_CODES = [
	111, // Residential apartment building
	121, // Row houses
	211, // SOTE: Day care center (päiväkoti)
	241, // SOTE: Elderly care home (vanhainkoti)
	311, // SOTE: Health center (terveyskeskus)
	511, // Office building
	611, // Commercial building
	711, // Industrial building
	811, // Educational building
]

/**
 * Building heating types (lammitystapa_s)
 * Describes the primary heating method for the building
 */
const HEATING_TYPES = ['DISTRICT_HEATING', 'ELECTRIC', 'OIL', 'GAS', 'GEOTHERMAL']

/**
 * Building construction materials in Finnish (rakennusaine_s)
 * Displayed in building tooltip when hovering
 * @see ../docs/data/BUILDING_PROPERTIES.md#construction-materials-rakennusaine_s
 */
const BUILDING_MATERIALS = ['Betoni', 'Tiili', 'Puu', 'Teräs', 'Kivi', 'Lasi'] // Concrete, Brick, Wood, Steel, Stone, Glass

/** Facade materials (julkisivu_s) */
const FACADE_MATERIALS = ['Betoni', 'Tiili', 'Puu', 'Metalli', 'Rappaus']

/** Heating fuels (lammitysaine_s) */
const HEATING_FUELS = ['Kaukolämpö', 'Sähkö', 'Öljy', 'Kaasu', 'Maalämpö']

/** Roof types and colours (roof_type, roof_*_color) */
const ROOF_TYPES = ['flat', 'gabled', 'hipped']
const ROOF_COLORS = ['dimgray', 'slategray', 'darkred', 'silver']

/** Value the live collection serves for a numeric attribute the source register leaves unset */
const NO_VALUE = 999999999

// ============================================================================
// Heat Data Constants
// ============================================================================

/**
 * Measurement dates for heat timeseries data
 * Includes summer dates (high heat) and one winter reference date (2021-02-18)
 * The winter date uses blue coloring in visualization
 */
const HEAT_DATA_DATES = [
	'2021-02-18', // Winter reference date (cold, blue visualization)
	'2021-06-25',
	'2021-07-15',
	'2021-08-10',
	'2022-06-28',
	'2022-07-18',
	'2023-07-15',
]

// ============================================================================
// Nature & Landcover Constants
// ============================================================================

/** Tree type categories for tree polygon data */
const TREE_TYPES = ['DECIDUOUS', 'CONIFEROUS', 'MIXED']

/**
 * Tree height category codes (koodi field)
 * T510-T550 represent different tree height ranges
 */
const TREE_CODES = ['T510', 'T520', 'T530', 'T540', 'T550']

/** Land cover classification types for adaptation analysis */
const LANDCOVER_TYPES = ['FOREST', 'WATER', 'URBAN', 'GRASS', 'AGRICULTURAL', 'BARE']

// ============================================================================
// Address Constants
// ============================================================================

/**
 * Real Finnish street names from Helsinki
 * Used to generate realistic addresses for mock buildings
 */
const STREET_NAMES = [
	'Mannerheimintie', 'Aleksanterinkatu', 'Esplanadi', 'Bulevardi', 'Fredrikinkatu',
	'Hämeentie', 'Mechelininkatu', 'Runeberginkatu', 'Tehtaankatu', 'Unioninkatu',
	'Kaivokatu', 'Lönnrotinkatu', 'Annankatu', 'Eerikinkatu', 'Iso Roobertinkatu',
	'Kampinkuja', 'Vironkatu', 'Pohjoisesplanadi', 'Eteläranta', 'Korkeavuorenkatu',
	'Laivurinkatu', 'Pietarinkatu', 'Apollonkatu', 'Caloniuksenkatu', 'Dagmarinkatu',
]

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Generate a random number within a range
 * @param {number} min - Minimum value (inclusive)
 * @param {number} max - Maximum value (exclusive)
 * @returns {number} Random number between min and max
 */
function randomInRange(min: number, max: number): number {
	return random() * (max - min) + min
}

/**
 * Select a random element from an array
 * @template T
 * @param {T[]} arr - Array to select from
 * @returns {T} Randomly selected element
 */
function randomChoice<T>(arr: T[]): T {
	return arr[Math.floor(random() * arr.length)]
}

/**
 * Generate a building ID in VTJ format (vtj_prt)
 * Format: 9 random digits followed by 1 uppercase letter (e.g., "123456789A")
 * This matches the format used by the Finnish Population Register Centre
 * @returns {string} Building ID in VTJ format
 */
function generateBuildingId(): string {
	const num = Math.floor(random() * 900000000) + 100000000
	const letter = String.fromCharCode(65 + Math.floor(random() * 26))
	return `${num}${letter}`
}

/**
 * Generate heat timeseries data for a building
 *
 * Creates an array of heat measurements across multiple dates, simulating
 * temperature variation over time. Used by BuildingStyler and heat charts
 * for temporal visualization.
 *
 * Temperature calculation:
 * - Summer dates: base 20°C + (heat exposure × 15°C range) = 20-35°C
 * - Winter date: base -5°C + (heat exposure × 10°C range) = -5 to +5°C
 *
 * @param {number} baseHeatExposure - Base heat exposure value (0-1 scale)
 * @returns {HeatTimeseriesEntry[]} Array of heat measurements per date
 * @see ../docs/data/BUILDING_PROPERTIES.md#heat-timeseries-structure
 */
function generateHeatTimeseries(baseHeatExposure: number): HeatTimeseriesEntry[] {
	return HEAT_DATA_DATES.map((date) => {
		// Add ±15% variation per date to simulate measurement differences
		const variation = randomInRange(-0.15, 0.15)
		const heatExposure = Math.max(0, Math.min(1, baseHeatExposure + variation))

		// Winter date (2021-02-18) uses different temperature range
		const isWinter = date === '2021-02-18'
		const baseTemp = isWinter ? -5 : 20
		const tempRange = isWinter ? 10 : 15

		return {
			date,
			avg_temp_c: baseTemp + heatExposure * tempRange,
			avgheatexposure: heatExposure,
		}
	})
}

/**
 * Generate a GeoJSON Polygon geometry for a building footprint
 *
 * Creates a rectangular polygon with random rotation (0-45°) centered
 * at the given coordinates. The polygon is closed (first and last
 * coordinate are identical) as required by GeoJSON spec.
 *
 * @param {number} centerLon - Center longitude in WGS84 decimal degrees
 * @param {number} centerLat - Center latitude in WGS84 decimal degrees
 * @param {number} [size=0.0003] - Approximate size in degrees (~30m at Helsinki latitude)
 * @returns {number[][][]} GeoJSON Polygon coordinates array
 */
function generatePolygon(centerLon: number, centerLat: number, size = 0.0003): number[][][] {
	const halfSize = size / 2
	const rotation = random() * Math.PI / 4 // Random rotation 0-45 degrees

	// Define rectangle corners relative to center
	const corners = [
		[-halfSize, -halfSize],
		[halfSize, -halfSize],
		[halfSize, halfSize],
		[-halfSize, halfSize],
		[-halfSize, -halfSize], // Close the polygon (GeoJSON requirement)
	]

	// Apply rotation matrix and translate to center coordinates
	const rotatedCorners = corners.map(([x, y]) => {
		const rx = x * Math.cos(rotation) - y * Math.sin(rotation)
		const ry = x * Math.sin(rotation) + y * Math.cos(rotation)
		return [centerLon + rx, centerLat + ry]
	})

	return [rotatedCorners]
}

// ============================================================================
// Feature Generators
// ============================================================================

/**
 * Generate a building feature for `hsy_buildings_optimized`
 *
 * Emits exactly the properties the live collection serves (its queryables at
 * pygeoapi.dataportal.fi/collections/hsy_buildings_optimized/queryables), so the
 * app and the performance suite meet the same shape as in production. Helsinki
 * view attributes (c_kayttark, i_kerrlkm, measured_height, avgheatexposuretobuilding,
 * address) are not here: they come from the Helsinki WFS and `urban_heat_building`.
 * The population age bands (pop_d_*) are derived client-side from the population grid.
 *
 * `scripts/upstream-contract.mjs` compares these property names with the live
 * collection daily.
 *
 * @param {string} postalCode - 5-digit Finnish postal code (e.g., "00100")
 * @param {PostalCodeCenter} center - Center coordinates of the postal code area
 * @returns {BuildingFeature} GeoJSON Feature with the live property set
 * @see ../docs/data/BUILDING_PROPERTIES.md
 */
function generateBuilding(postalCode: string, center: { lat: number; lon: number }) {
	const offset = 0.008 // ~800m spread around center
	const lon = center.lon + randomInRange(-offset, offset)
	const lat = center.lat + randomInRange(-offset, offset)

	const buildingId = generateBuildingId()
	const heatExposure = randomInRange(0.2, 0.8)
	const floors = Math.floor(randomInRange(1, 15))
	const area = randomInRange(50, 2000)
	const yearBuilt = Math.floor(randomInRange(1900, 2024))
	const municipalityCode = postalCode.startsWith('02') ? '049' : postalCode.startsWith('01') ? '092' : '091'
	const propertyId = `${municipalityCode}${String(Math.floor(randomInRange(0, 1e8))).padStart(8, '0')}`
	const streetNumber = Math.floor(randomInRange(1, 150))

	return {
		type: 'Feature',
		id: buildingId,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(lon, lat, 0.0002 + random() * 0.0003),
		},
		properties: {
			// Identifiers
			vtj_prt: buildingId,
			raktun: `${propertyId}${String(Math.floor(randomInRange(0, 1e4))).padStart(4, '0')}`,
			kiitun: propertyId,
			kokotun: String(Math.floor(randomInRange(1e9, 1e10))),

			// Location and address
			kunta: municipalityCode,
			postinumero: postalCode,
			katu: randomChoice(STREET_NAMES),
			osno1: streetNumber,
			oski1: randomChoice(['a', 'b', 'c', null]),
			osno2: NO_VALUE,
			oski2: null,

			// Building type and physical characteristics
			kayttarks: randomChoice(BUILDING_TYPES),
			rakennusaine_s: randomChoice(BUILDING_MATERIALS),
			julkisivu_s: randomChoice(FACADE_MATERIALS),
			lammitystapa_s: randomChoice(HEATING_TYPES),
			lammitysaine_s: randomChoice(HEATING_FUELS),
			olotila_s: 'Valmis/käyttöönotettu',
			kerrosten_lkm: floors,
			kerala: Math.round(area * floors),
			korala: NO_VALUE,
			kohala: NO_VALUE,
			ashala: NO_VALUE,
			asuntojen_lkm: NO_VALUE,
			area_m2: area,
			kavu: yearBuilt,
			viemari: 1,
			vesijohto: 1,

			// Source record dates
			poimintapvm: '20240419',
			created_at: '2025-02-05',
			updated_at: '2025-02-13',

			// Heat exposure per measurement date, read by the Capital Region view
			heat_timeseries: generateHeatTimeseries(heatExposure),
		},
	}
}

/**
 * Generate the heat exposure feature of one postal code
 *
 * The live `heatexposure_optimized` collection holds one feature per postal
 * code: the feature id is the postal code, and the app looks it up by that id
 * (heatExposureStore). Properties are the three averages the app requests with
 * `properties=avgheatexposure,hki_avgheatexposure,avgcoldexposure`.
 *
 * @param {string} postalCode - Postal code for the area
 * @param {PostalCodeCenter} center - Center coordinates
 * @returns {Object} GeoJSON Feature with heat exposure properties
 */
function generateHeatExposureArea(postalCode: string, center: { lat: number; lon: number }) {
	return {
		type: 'Feature',
		id: postalCode,
		geometry: {
			type: 'MultiPolygon',
			coordinates: [generatePolygon(center.lon, center.lat, 0.01 + random() * 0.01)],
		},
		properties: {
			postinumero: postalCode,
			avgheatexposure: randomInRange(0.3, 0.9),
			avgcoldexposure: null,
			hki_avgheatexposure: randomInRange(0.3, 0.9),
		},
	}
}

/**
 * Generate a tree canopy polygon
 *
 * Creates small polygons representing tree coverage areas.
 * Properties include height category (koodi), area, and average height.
 *
 * @param {string} postalCode - Postal code for the tree location
 * @param {PostalCodeCenter} center - Center coordinates
 * @param {number} index - Tree index
 * @returns {Object} GeoJSON Feature with tree properties
 */
function generateTree(postalCode: string, center: { lat: number; lon: number }, index: number) {
	const offset = 0.008
	const lon = center.lon + randomInRange(-offset, offset)
	const lat = center.lat + randomInRange(-offset, offset)

	const koodi = randomChoice(TREE_CODES)
	const height = 5 + random() * 20

	return {
		type: 'Feature',
		id: `TREE_${postalCode}_${index}`,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(lon, lat, 0.00005 + random() * 0.0001),
		},
		properties: {
			id: `TREE_${postalCode}_${index}`,
			kohde_id: `TREE_${postalCode}_${index}`,
			postinumero: postalCode,
			koodi,
			kuvaus: randomChoice(TREE_TYPES),
			p_ala_m2: Math.round(randomInRange(10, 200)),
			korkeus_ka_m: Math.round(height * 10) / 10,
			kunta: 'Helsinki',
		},
	}
}

/**
 * Generate a cooling area (cold spot) point
 *
 * Creates point features representing locations with low heat exposure
 * (parks, water bodies, shaded areas). Heat exposure is 0.0-0.4 range.
 * Used for cooling accessibility analysis (distancetounder40).
 *
 * @param {string} postalCode - Postal code for the area
 * @param {PostalCodeCenter} center - Center coordinates
 * @param {number} index - Cold area index
 * @returns {Object} GeoJSON Point Feature with cooling properties
 */
function generateColdArea(postalCode: string, center: { lat: number; lon: number }, index: number) {
	const offset = 0.005
	const lon = center.lon + randomInRange(-offset, offset)
	const lat = center.lat + randomInRange(-offset, offset)

	return {
		type: 'Feature',
		id: `COLD_${postalCode}_${index}`,
		geometry: {
			type: 'Point',
			coordinates: [lon, lat],
		},
		properties: {
			id: `COLD_${postalCode}_${index}`,
			posno: postalCode,
			heatexposure: randomInRange(0.0, 0.4), // Cold spots have low heat exposure
			temp_c: randomInRange(15, 22),
			date: '2023-07-15',
		},
	}
}

/**
 * Generate an urban heat building for Helsinki view
 *
 * Emits the properties of the live `urban_heat_building` collection. The app joins
 * these with Helsinki WFS buildings on `hki_id` (services/urbanheat.js), so both
 * ids are integers as live. Generated at half the density of regular buildings.
 *
 * @param {string} postalCode - Postal code
 * @param {PostalCodeCenter} center - Center coordinates
 * @param {number} index - Building index within the postal code
 * @returns {Object} GeoJSON Feature for Helsinki urban heat view
 */
function generateUrbanHeatBuilding(postalCode: string, center: { lat: number; lon: number }, index: number) {
	const offset = 0.008
	const lon = center.lon + randomInRange(-offset, offset)
	const lat = center.lat + randomInRange(-offset, offset)

	const heatExposure = randomInRange(0.2, 0.9)
	const floors = Math.floor(randomInRange(1, 15))
	const yearBuilt = Math.floor(randomInRange(1950, 2024))
	const buildingTypeCode = randomChoice(BUILDING_TYPE_CODES)
	const id = Number(postalCode) * 10000 + index
	const distanceToCoolArea = Math.floor(randomInRange(50, 2000))

	return {
		type: 'Feature',
		id,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(lon, lat, 0.0002 + random() * 0.0002),
		},
		properties: {
			id,
			hki_id: 1000000 + id,
			ratu: Math.floor(random() * 900000) + 100000,
			postinumero: postalCode,
			c_kayttark: String(buildingTypeCode), // Statistics Finland code, for the SOTE filter
			katunimi_suomi: randomChoice(STREET_NAMES),
			katunimi_ruotsi: randomChoice(STREET_NAMES),
			osoitenumero: String(Math.floor(randomInRange(1, 150))),
			year_of_construction: String(yearBuilt),
			measured_height: floors * 3.2 + randomInRange(-1, 2),
			roof_type: randomChoice(ROOF_TYPES),
			roof_median_color: randomChoice(ROOF_COLORS),
			roof_mode_color: randomChoice(ROOF_COLORS),
			avgheatexposuretobuilding: heatExposure,
			distancetounder40: distanceToCoolArea,
			locationunder40: `${(lat + randomInRange(-0.01, 0.01)).toFixed(6)}, ${(lon + randomInRange(-0.01, 0.01)).toFixed(6)}`,
			area_m2: Math.round(randomInRange(50, 2000)),
		},
	}
}

/**
 * Generate a land cover grid cell for adaptation analysis
 *
 * Creates larger grid polygons covering the entire Helsinki region
 * with land cover classification. Used for climate adaptation analysis.
 *
 * @param {number} index - Grid cell index
 * @returns {Object} GeoJSON Feature with land cover properties
 */
function generateAdaptationLandcover(index: number) {
	// Generate across entire Helsinki region
	const lon = randomInRange(24.5, 25.3)
	const lat = randomInRange(60.1, 60.35)

	return {
		type: 'Feature',
		id: `GRID_${String(index).padStart(6, '0')}`,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(lon, lat, 0.002),
		},
		properties: {
			id: `GRID_${String(index).padStart(6, '0')}`,
			grid_id: `GRID_${String(index).padStart(6, '0')}`,
			area_m2: Math.round(randomInRange(1000, 50000)),
			year: randomChoice([2020, 2021, 2022, 2023, 2024]),
			koodi: randomChoice(LANDCOVER_TYPES),
		},
	}
}

/**
 * Generate a tree-to-building distance record
 *
 * Creates point features linking trees to nearby buildings with
 * distance measurements. Used for analyzing tree coverage effects
 * on building heat exposure.
 *
 * @param {string} postalCode - Postal code
 * @param {PostalCodeCenter} center - Center coordinates
 * @param {number} index - Record index
 * @returns {Object} GeoJSON Point Feature with distance data
 */
function generateTreeBuildingDistance(postalCode: string, center: { lat: number; lon: number }, index: number) {
	return {
		type: 'Feature',
		id: `TBD_${postalCode}_${index}`,
		geometry: {
			type: 'Point',
			coordinates: [
				center.lon + randomInRange(-0.008, 0.008),
				center.lat + randomInRange(-0.008, 0.008),
			],
		},
		properties: {
			id: `TBD_${postalCode}_${index}`,
			postinumero: postalCode,
			distance: Math.round(randomInRange(1, 100)),
			building_id: generateBuildingId(),
			tree_id: `TREE_${postalCode}_${Math.floor(random() * 100)}`,
		},
	}
}

/**
 * Generate other nature surface polygons
 *
 * Creates polygons for non-tree natural surfaces like rocks,
 * sand, bare soil, and wetlands. Complements tree coverage data.
 *
 * @param {string} postalCode - Postal code
 * @param {PostalCodeCenter} center - Center coordinates
 * @param {number} index - Surface index
 * @returns {Object} GeoJSON Polygon Feature with nature surface properties
 */
function generateOtherNature(postalCode: string, center: { lat: number; lon: number }, index: number) {
	return {
		type: 'Feature',
		id: `NAT_${postalCode}_${index}`,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(
				center.lon + randomInRange(-0.008, 0.008),
				center.lat + randomInRange(-0.008, 0.008),
				0.0005 + random() * 0.001
			),
		},
		properties: {
			id: `NAT_${postalCode}_${index}`,
			kohde_id: `NAT_${postalCode}_${index}`,
			postinumero: postalCode,
			koodi: randomChoice(['ROCK', 'SAND', 'BARE_SOIL', 'WETLAND']),
			kuvaus: 'Other nature surface',
			p_ala_m2: Math.round(randomInRange(50, 500)),
			kunta: 'Helsinki',
		},
	}
}

/**
 * Generate a travel time accessibility point
 *
 * Creates points with multi-modal travel time data (walk, bike,
 * public transport, car) for accessibility analysis.
 *
 * @param {number} index - Point index
 * @returns {Object} GeoJSON Point Feature with travel time data
 */
function generateTravelTime(index: number) {
	const fromId = 5970000 + index * 100
	const lon = randomInRange(24.8, 25.1)
	const lat = randomInRange(60.15, 60.3)

	return {
		type: 'Feature',
		id: `TT_${fromId}`,
		geometry: {
			type: 'Point',
			coordinates: [lon, lat],
		},
		properties: {
			id: `TT_${fromId}`,
			from_id: fromId,
			travel_data: JSON.stringify({
				walk: Math.floor(randomInRange(5, 60)),
				bike: Math.floor(randomInRange(3, 40)),
				public_transport: Math.floor(randomInRange(10, 90)),
				car: Math.floor(randomInRange(5, 45)),
			}),
		},
	}
}

// Main generation function
function generate() {
	console.log('\n  Mock Data Generator')
	console.log('  ===================\n')
	console.log(`  Buildings per postal code: ${BUILDINGS_PER_POSTAL}`)
	console.log(`  Postal codes: ${MAX_POSTAL_CODES || 'all'}\n`)

	if (!existsSync(FIXTURES_DIR)) {
		mkdirSync(FIXTURES_DIR, { recursive: true })
	}

	const postalCodes = Object.entries(POSTAL_CODES).slice(0, MAX_POSTAL_CODES || undefined)

	// Buildings
	console.log('  Generating buildings...')
	const buildings: ReturnType<typeof generateBuilding>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < BUILDINGS_PER_POSTAL; i++) {
			buildings.push(generateBuilding(code, center))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'buildings.json'),
		JSON.stringify({ type: 'FeatureCollection', features: buildings }, null, 2)
	)
	console.log(`    Created ${buildings.length} buildings`)

	// Heat exposure
	console.log('  Generating heat exposure per postal code...')
	const heatAreas: ReturnType<typeof generateHeatExposureArea>[] = []
	for (const [code, center] of postalCodes) {
		heatAreas.push(generateHeatExposureArea(code, center))
	}
	writeFileSync(
		join(FIXTURES_DIR, 'heatexposure.json'),
		JSON.stringify({ type: 'FeatureCollection', features: heatAreas }, null, 2)
	)
	console.log(`    Created ${heatAreas.length} heat exposure features`)

	// Trees
	console.log('  Generating trees...')
	const trees: ReturnType<typeof generateTree>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < BUILDINGS_PER_POSTAL * 2; i++) {
			trees.push(generateTree(code, center, i))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'trees.json'),
		JSON.stringify({ type: 'FeatureCollection', features: trees }, null, 2)
	)
	console.log(`    Created ${trees.length} trees`)

	// Cold areas
	console.log('  Generating cold areas...')
	const coldAreas: ReturnType<typeof generateColdArea>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < Math.ceil(BUILDINGS_PER_POSTAL / 10); i++) {
			coldAreas.push(generateColdArea(code, center, i))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'coldarea.json'),
		JSON.stringify({ type: 'FeatureCollection', features: coldAreas }, null, 2)
	)
	console.log(`    Created ${coldAreas.length} cold areas`)

	// Urban heat buildings
	console.log('  Generating urban heat buildings...')
	const urbanHeatBuildings: ReturnType<typeof generateUrbanHeatBuilding>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < Math.ceil(BUILDINGS_PER_POSTAL / 2); i++) {
			urbanHeatBuildings.push(generateUrbanHeatBuilding(code, center, i))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'urban_heat_building.json'),
		JSON.stringify({ type: 'FeatureCollection', features: urbanHeatBuildings }, null, 2)
	)
	console.log(`    Created ${urbanHeatBuildings.length} urban heat buildings`)

	// Adaptation landcover
	console.log('  Generating adaptation landcover...')
	const landcover: ReturnType<typeof generateAdaptationLandcover>[] = []
	for (let i = 0; i < 500; i++) {
		landcover.push(generateAdaptationLandcover(i))
	}
	writeFileSync(
		join(FIXTURES_DIR, 'adaptation_landcover.json'),
		JSON.stringify({ type: 'FeatureCollection', features: landcover }, null, 2)
	)
	console.log(`    Created ${landcover.length} landcover areas`)

	// Tree building distance
	console.log('  Generating tree-building distances...')
	const treeBuildingDist: ReturnType<typeof generateTreeBuildingDistance>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < Math.ceil(BUILDINGS_PER_POSTAL / 2); i++) {
			treeBuildingDist.push(generateTreeBuildingDistance(code, center, i))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'tree_building_distance.json'),
		JSON.stringify({ type: 'FeatureCollection', features: treeBuildingDist }, null, 2)
	)
	console.log(`    Created ${treeBuildingDist.length} tree-building distances`)

	// Other nature
	console.log('  Generating other nature areas...')
	const otherNature: ReturnType<typeof generateOtherNature>[] = []
	for (const [code, center] of postalCodes) {
		for (let i = 0; i < Math.ceil(BUILDINGS_PER_POSTAL / 5); i++) {
			otherNature.push(generateOtherNature(code, center, i))
		}
	}
	writeFileSync(
		join(FIXTURES_DIR, 'othernature.json'),
		JSON.stringify({ type: 'FeatureCollection', features: otherNature }, null, 2)
	)
	console.log(`    Created ${otherNature.length} other nature areas`)

	// Travel time
	console.log('  Generating travel time data...')
	const travelTime: ReturnType<typeof generateTravelTime>[] = []
	for (let i = 0; i < 200; i++) {
		travelTime.push(generateTravelTime(i))
	}
	writeFileSync(
		join(FIXTURES_DIR, 'travel_time.json'),
		JSON.stringify({ type: 'FeatureCollection', features: travelTime }, null, 2)
	)
	console.log(`    Created ${travelTime.length} travel time entries`)

	// Population grid (simplified)
	console.log('  Generating population grid...')
	const popGrid: { type: string; id: string; geometry: object; properties: object }[] = []
	for (let i = 0; i < 100; i++) {
		popGrid.push({
			type: 'Feature',
			id: `POP_${i}`,
			geometry: {
				type: 'Polygon',
				coordinates: generatePolygon(
					randomInRange(24.7, 25.2),
					randomInRange(60.1, 60.35),
					0.005
				),
			},
			properties: {
				id: `POP_${i}`,
				population: Math.floor(randomInRange(100, 5000)),
				density: Math.floor(randomInRange(500, 10000)),
			},
		})
	}
	writeFileSync(
		join(FIXTURES_DIR, 'populationgrid.json'),
		JSON.stringify({ type: 'FeatureCollection', features: popGrid }, null, 2)
	)
	console.log(`    Created ${popGrid.length} population grid cells`)

	// Capital region postal codes
	console.log('  Generating capital region postal codes...')
	const postalCodeFeatures = Object.entries(POSTAL_CODES).map(([code, data]) => ({
		type: 'Feature',
		id: code,
		geometry: {
			type: 'Polygon',
			coordinates: generatePolygon(data.lon, data.lat, 0.015),
		},
		properties: {
			postinumero: code,
			nimi: data.name,
			kunta: code.startsWith('02') ? 'Espoo' : code.startsWith('01') ? 'Vantaa' : 'Helsinki',
		},
	}))
	writeFileSync(
		join(FIXTURES_DIR, 'capitalregion_postalcode.json'),
		JSON.stringify({ type: 'FeatureCollection', features: postalCodeFeatures }, null, 2)
	)
	console.log(`    Created ${postalCodeFeatures.length} postal code areas`)

	console.log('\n  Done! Fixtures saved to mock-api/fixtures/')
	console.log('  Start mock server with: cd mock-api && bun run dev\n')
}

generate()
