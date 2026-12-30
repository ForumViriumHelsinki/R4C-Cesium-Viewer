// Custom base test with automatic external API mocking.
//
// All tests that import `test` from this module get mocked APIs
// by default. Opt out per file with `test.use({ mockAPIs: false })`.
//
// Override a single API in a test:
//   await page.unroute('**/wms/proxy*')
//   await page.route('**/wms/proxy*', route => route.fulfill({ status: 503 }))
import { test as base } from '@playwright/test'
import { LIGHTHOUSE_TARGET_FRAME_RATE } from '../../src/utils/lighthouseRenderProfile.js'
import { setupAllApiMocks } from '../setup/api-mocks'

export const test = base.extend<{
	mockAPIs: boolean
	apiMocking: undefined
	softwareFrameCap: boolean
	renderProfile: undefined
}>({
	mockAPIs: [true, { option: true }],
	apiMocking: [
		async ({ page, mockAPIs }, use) => {
			if (mockAPIs) {
				await setupAllApiMocks(page)
			}
			await use()
		},
		{ auto: true },
	],
	// Caps Cesium's frame rate on a software renderer, as the Lighthouse build
	// does (ADR-011). A SwiftShader frame blocks the main thread for ~500 ms on
	// the CI runner, and Cesium draws back to back while tiles stream in, so
	// clicks time out on a slow runner (#1264). A GPU stays uncapped. Tiles load
	// more slowly under the cap, so a spec that needs `globe.tilesLoaded` opts
	// out with `test.use({ softwareFrameCap: false })`.
	softwareFrameCap: [true, { option: true }],
	renderProfile: [
		async ({ page, softwareFrameCap }, use) => {
			if (softwareFrameCap) {
				await page.addInitScript((targetFrameRate) => {
					let viewer: any
					Object.defineProperty(window, '__viewer', {
						configurable: true,
						enumerable: true,
						get: () => viewer,
						set: (value) => {
							viewer = value
							const gl = value?.scene?.context?._gl
							const ext = gl?.getExtension('WEBGL_debug_renderer_info')
							const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ''
							if (/swiftshader|llvmpipe|software/i.test(renderer)) {
								value.targetFrameRate = targetFrameRate
							}
						},
					})
				}, LIGHTHOUSE_TARGET_FRAME_RATE)
			}
			await use()
		},
		{ auto: true },
	],
})

export { expect } from '@playwright/test'
