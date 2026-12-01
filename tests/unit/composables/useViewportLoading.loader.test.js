/**
 * The composable owns at most one ViewportBuildingLoader (#1076), and pauses it
 * while the deck.gl renderer covers the Cesium viewer (#1247).
 */

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { useViewportLoading } from '@/composables/useViewportLoading.js'
import { useFeatureFlagStore } from '@/stores/featureFlagStore'

const loaders = []
let failInitialize = false
vi.mock('@/services/datasource.js', () => ({ default: class {} }))
vi.mock('@/services/viewportBuildingLoader.js', () => ({
	default: class {
		constructor() {
			this.initialize = vi.fn(async () => {
				if (failInitialize) throw new Error('globe not ready')
			})
			this.shutdown = vi.fn(async () => {})
			this.setPaused = vi.fn()
			loaders.push(this)
		}
	},
}))

describe('useViewportLoading loader ownership', { tags: ['@unit'] }, () => {
	/** @type {import('@vue/test-utils').VueWrapper | null} */
	let wrapper = null
	let flags
	const viewer = { value: { camera: {}, isDestroyed: () => false } }

	/** @returns {ReturnType<typeof useViewportLoading>} */
	function mountComposable() {
		let loading
		wrapper = mount(
			defineComponent({
				setup() {
					loading = useViewportLoading(
						viewer,
						() => null,
						() => null
					)
					return () => h('div')
				},
			})
		)
		return loading
	}

	beforeEach(() => {
		loaders.length = 0
		failInitialize = false
		setActivePinia(createPinia())
		flags = useFeatureFlagStore()
		flags.setFlag('viewportStreaming', false)
		flags.setFlag('deckglRenderer', false)
	})

	afterEach(() => {
		wrapper?.unmount()
		wrapper = null
	})

	it('creates one loader when the flag turns on before initViewportStreaming runs', async () => {
		const loading = mountComposable()
		flags.setFlag('viewportStreaming', true)
		await flushPromises()
		await loading.initViewportStreaming()
		await flushPromises()

		expect(loaders).toHaveLength(1)
	})

	it('creates one loader when initViewportStreaming runs twice', async () => {
		flags.setFlag('viewportStreaming', true)
		const loading = mountComposable()
		await Promise.all([loading.initViewportStreaming(), loading.initViewportStreaming()])

		expect(loaders).toHaveLength(1)
	})

	it('creates a new loader after a failed initialize', async () => {
		flags.setFlag('viewportStreaming', true)
		const loading = mountComposable()
		failInitialize = true
		await expect(loading.initViewportStreaming()).rejects.toThrow('globe not ready')
		failInitialize = false
		await loading.initViewportStreaming()

		expect(loaders).toHaveLength(2)
		expect(loaders[1].initialize).toHaveBeenCalled()
	})

	it('pauses the loader while the deck.gl renderer is on', async () => {
		flags.setFlag('viewportStreaming', true)
		const loading = mountComposable()
		await loading.initViewportStreaming()
		const [loader] = loaders
		expect(loader.setPaused).toHaveBeenLastCalledWith(false)

		flags.setFlag('deckglRenderer', true)
		await flushPromises()
		expect(loader.setPaused).toHaveBeenLastCalledWith(true)

		flags.setFlag('deckglRenderer', false)
		await flushPromises()
		expect(loader.setPaused).toHaveBeenLastCalledWith(false)
	})

	it('starts the loader paused when the deck.gl renderer is already on', async () => {
		flags.setFlag('viewportStreaming', true)
		flags.setFlag('deckglRenderer', true)
		const loading = mountComposable()
		await loading.initViewportStreaming()

		const [loader] = loaders
		expect(loader.setPaused).toHaveBeenCalledWith(true)
		expect(loader.setPaused.mock.invocationCallOrder[0]).toBeLessThan(
			loader.initialize.mock.invocationCallOrder[0]
		)
	})
})
