// The postal-code series starts null and stays undefined for areas with no heat
// data on the date, so the chart must still draw the building alone (#1116).

import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

const makeSelection = () => {
	const selection = {}
	for (const name of ['append', 'attr', 'call', 'selectAll', 'data', 'enter', 'on', 'style']) {
		selection[name] = vi.fn(() => selection)
	}
	selection.join = vi.fn((enter) => {
		enter(selection)
		return selection
	})
	return selection
}

vi.mock('@/services/plot.js', () => {
	const Plot = vi.fn(function () {
		this.initializePlotContainer = vi.fn()
		this.createSVGElement = vi.fn(() => makeSelection())
		this.createScaleBand = vi.fn(() => Object.assign(vi.fn(), { bandwidth: () => 10 }))
		this.createScaleLinear = vi.fn(() => vi.fn(() => 0))
		this.setupAxes = vi.fn()
		this.createTooltip = vi.fn()
		this.addTitle = vi.fn()
		this.addLegend = vi.fn()
	})
	return { default: Plot }
})

// Captures onResize so a test can drive the resize redraw from the Sentry trace.
const chartSize = vi.hoisted(() => ({ onResize: null }))
vi.mock('@/composables/useChartSize.js', () => ({
	useChartSize: (_container, options) => {
		chartSize.onResize = options.onResize
		return { width: { value: 400 }, height: { value: 250 }, cleanup: vi.fn() }
	},
}))

vi.mock('@/services/coldarea.js', () => ({
	default: vi.fn(function () {
		this.loadColdAreas = vi.fn(() => Promise.resolve())
	}),
}))

vi.mock('@/services/datasource.js', () => ({
	default: vi.fn(function () {
		this.changeDataSourceShowByName = vi.fn(() => Promise.resolve())
	}),
}))

vi.mock('@/stores/globalStore.js', () => ({
	useGlobalStore: () => ({
		buildingAddress: 'Testikatu 1',
		postalcode: '01530',
		level: 'building',
		view: 'capitalRegion',
	}),
}))

const props = vi.hoisted(() => ({}))
vi.mock('@/stores/propsStore.js', () => ({ usePropsStore: () => props }))

vi.mock('@/stores/toggleStore.js', () => {
	const store = reactive({
		hideColdAreas: ref(false),
		capitalRegionCold: false,
		setHideColdAreas: () => {},
	})
	return { useToggleStore: () => store }
})

import HSYBuildingHeatChart from '@/components/HSYBuildingHeatChart.vue'
import { CHART_SERIES_COLORS } from '@/constants/chartColors.js'
import Plot from '@/services/plot.js'

describe('HSYBuildingHeatChart — missing postal-code timeseries', { tags: ['@unit'] }, () => {
	let wrapper

	beforeEach(() => {
		props.buildingHeatExposure = 20
		props.buildingHeatTimeseries = [
			{ date: '2022-06-28', avg_temp_c: 30 },
			{ date: '2024-07-31', avg_temp_c: 31 },
		]
		props.postalcodeHeatTimeseries = null
	})

	afterEach(() => {
		if (wrapper) wrapper.unmount()
		wrapper = undefined
	})

	const mountChart = () => {
		wrapper = mount(HSYBuildingHeatChart, {
			attachTo: document.body,
			global: { stubs: { Timeline: true, 'v-switch': true } },
		})
		return vi.mocked(Plot).mock.instances.at(-1)
	}

	const lastDraw = (plot) => {
		const svg = vi.mocked(plot.createSVGElement).mock.results.at(-1).value
		return { bars: svg.data.mock.calls.at(-1)[0], legend: plot.addLegend.mock.calls.at(-1)[1] }
	}

	it.each([
		['null', null],
		['undefined', undefined],
	])('draws only the building series when the postal-code timeseries is %s', (_label, value) => {
		props.postalcodeHeatTimeseries = value

		const plot = mountChart()
		const { bars, legend } = lastDraw(plot)

		expect(bars).toEqual([
			{ date: '2022-06-28', value: 30, type: 'building' },
			{ date: '2024-07-31', value: 31, type: 'building' },
		])
		expect(legend).toEqual([{ name: 'Testikatu 1', color: CHART_SERIES_COLORS.focus }])
	})

	it('redraws on resize without throwing while the postal-code timeseries is null', () => {
		const plot = mountChart()

		expect(() => chartSize.onResize()).not.toThrow()
		expect(plot.createSVGElement).toHaveBeenCalledTimes(2)
	})

	it('adds the postal-code average once its timeseries is present', () => {
		const plot = mountChart()
		props.postalcodeHeatTimeseries = [
			[{ date: '2024-07-31', avg_temp_c: 28 }],
			[{ date: '2024-07-31', avg_temp_c: 30 }],
		]

		chartSize.onResize()
		const { bars, legend } = lastDraw(plot)

		expect(bars).toContainEqual({ date: '2024-07-31', value: 29, type: 'postalcode' })
		expect(legend).toEqual([
			{ name: 'Testikatu 1', color: CHART_SERIES_COLORS.focus },
			{ name: 'Average of 01530', color: CHART_SERIES_COLORS.baseline },
		])
	})
})
