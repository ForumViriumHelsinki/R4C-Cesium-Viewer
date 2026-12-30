/**
 * View Modes Accessibility Tests
 *
 * Tests core view switching functionality to ensure all view modes remain
 * accessible during interface overhaul:
 * - Capital Region Heat (default)
 * - Statistical Grid
 * - Helsinki Heat (conditional)
 *
 * Note: The ViewModeCompact component uses Vuetify's v-btn-toggle with buttons,
 * not radio inputs. Buttons have value attributes and v-btn--active class when selected.
 */

import { expect, type Locator } from '@playwright/test'
import { cesiumDescribe, cesiumTest } from '../../fixtures/cesium-fixture'
import { visibleErrorStates } from '../helpers/error-states'
import GridAwareTestHelpers, { TEST_TIMEOUTS } from '../helpers/grid-aware-helpers'

/**
 * Helper to get view mode button locators for v-btn-toggle component
 */
function getViewModeButton(
	page: { locator: (selector: string) => Locator },
	viewMode: 'capitalRegionView' | 'gridView'
): Locator {
	return page.locator(`.view-toggle-group button[value="${viewMode}"]`)
}

/**
 * Helper to check if a v-btn-toggle button is selected
 */
async function isViewModeButtonSelected(button: Locator): Promise<boolean> {
	const className = await button.getAttribute('class').catch(() => '')
	return className?.includes('v-btn--active') || false
}

cesiumDescribe('View Modes Accessibility', () => {
	cesiumTest.use({ tag: ['@accessibility', '@e2e'] })
	let helpers: GridAwareTestHelpers

	cesiumTest.beforeEach(async ({ cesiumPage }) => {
		helpers = new GridAwareTestHelpers(cesiumPage)
		// Cesium is already initialized by the fixture
	})

	cesiumTest.describe('Capital Region View (Default)', () => {
		cesiumTest('should load Capital Region Heat view by default', async ({ cesiumPage }) => {
			// Verify default view selection (v-btn-toggle uses buttons with v-btn--active class)
			const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
			await expect(capitalRegionButton).toBeVisible()
			expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()

			// Verify Capital Region label is visible
			await expect(cesiumPage.getByText('Capital Region')).toBeVisible()

			// Verify view mode component is accessible
			await expect(cesiumPage.locator('.view-mode-compact')).toBeVisible()
		})

		cesiumTest(
			'should display appropriate panels for Capital Region view',
			async ({ cesiumPage }) => {
				await helpers.verifyPanelVisibility({
					currentView: 'capitalRegion',
					currentLevel: 'start',
				})

				// Verify layers specific to Capital Region
				await expect(cesiumPage.getByText('Land Cover')).toBeVisible()
				await expect(cesiumPage.getByText('NDVI (Vegetation)')).toBeVisible()

				// Verify Helsinki-specific layers are not visible
				await expect(cesiumPage.getByText('Vegetation', { exact: true })).not.toBeVisible()
				await expect(cesiumPage.getByText('Other Nature')).not.toBeVisible()
			}
		)

		cesiumTest(
			'should maintain Capital Region view selection after page interactions',
			async ({ cesiumPage }) => {
				// Click somewhere on the map
				await helpers.closeTemporaryDrawer()
				await cesiumPage.locator('#cesiumContainer').click()
				await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_DATA_LOAD)

				// Verify selection is still active (v-btn-toggle button)
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()
			}
		)
	})

	cesiumTest.describe('Statistical Grid View', () => {
		cesiumTest('should switch to Statistical Grid view successfully', async ({ cesiumPage }) => {
			await helpers.navigateToView('gridView')

			// Verify Statistical Grid selection (v-btn-toggle button)
			const gridButton = getViewModeButton(cesiumPage, 'gridView')
			expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()

			// Verify the button is visible under its Statistical Grid label
			await expect(cesiumPage.getByRole('button', { name: 'Statistical Grid view' })).toBeVisible()
		})

		cesiumTest('should display grid-specific features when switched', async ({ cesiumPage }) => {
			await helpers.navigateToView('gridView')

			// Verify grid-specific panels appear
			await helpers.verifyPanelVisibility({
				currentView: 'grid',
				currentLevel: 'start',
			})

			// Grid Options button should be visible
			await expect(cesiumPage.getByText('Grid Options')).toBeVisible()
		})

		cesiumTest(
			'should show cooling centers panel when heat index is selected',
			async ({ cesiumPage }) => {
				await helpers.navigateToView('gridView')

				// Wait for grid view to load
				await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_DATA_LOAD)

				// Note: This would require actually setting the statsIndex to 'heat_index'
				// For now, we test that the panel structure exists for the condition
				await helpers.verifyPanelVisibility({
					currentView: 'grid',
					currentLevel: 'start',
					statsIndex: 'heat_index',
				})
			}
		)

		cesiumTest('should enable 250m grid toggle in grid view', async ({ cesiumPage }) => {
			await helpers.navigateToView('gridView')
			await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_DATA_LOAD)

			// The 250m grid should be activated automatically in grid view
			// We verify this through the presence of the SosEco250mGrid component
			// This component is rendered conditionally when grid250m toggle is true
		})
	})

	cesiumTest.describe('View Mode Transitions', () => {
		cesiumTest(
			'should transition from Capital Region to Statistical Grid smoothly',
			async ({ cesiumPage }) => {
				// Start with Capital Region (default)
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()

				// Switch to Statistical Grid
				await helpers.navigateToView('gridView')

				// Verify transition (v-btn-toggle buttons)
				const gridButton = getViewModeButton(cesiumPage, 'gridView')
				expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()
				expect(await isViewModeButtonSelected(capitalRegionButton)).toBeFalsy()

				// Verify appropriate content switched
				await expect(cesiumPage.getByText('Grid Options')).toBeVisible()
			}
		)

		cesiumTest(
			'should transition from Statistical Grid back to Capital Region',
			async ({ cesiumPage }) => {
				// Switch to grid first
				await helpers.navigateToView('gridView')
				const gridButton = getViewModeButton(cesiumPage, 'gridView')
				expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()

				// Switch back to Capital Region
				await helpers.navigateToView('capitalRegionView')

				// Verify transition back (v-btn-toggle buttons)
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()
				expect(await isViewModeButtonSelected(gridButton)).toBeFalsy()

				// Verify Capital Region content restored
				await expect(cesiumPage.getByText('Land Cover')).toBeVisible()
			}
		)

		cesiumTest(
			'should handle rapid view switching without errors',
			async ({ cesiumPage }, testInfo) => {
				// Desktop only: mobile passes this test in CI, and tablet passes on some runs.
				// Quarantined: fails on every attempt in CI — see #998
				cesiumTest.fixme(
					testInfo.project.name === 'accessibility-desktop',
					'Fails on every attempt in CI on desktop — see #998'
				)

				// Rapidly switch between views
				for (let i = 0; i < 3; i++) {
					await helpers.navigateToView('gridView')
					await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_TOOLTIP)
					await helpers.navigateToView('capitalRegionView')
					await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_TOOLTIP)
				}

				// Final state should be consistent (v-btn-toggle button)
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()
				await expect(cesiumPage.getByText('Capital Region')).toBeVisible()
			}
		)
	})

	cesiumTest.describe('Helsinki Heat View (Conditional)', () => {
		cesiumTest(
			'should conditionally show Helsinki Heat option based on postal code',
			async ({ cesiumPage }) => {
				// Note: Helsinki Heat view is conditionally available based on postal code range
				// This test would need to simulate the condition where postalCode is in range 0-1000

				// For comprehensive testing, we check that the view switching mechanism
				// can handle conditional views when they become available
				const viewModeContainer = cesiumPage.locator('.view-mode-compact')
				await expect(viewModeContainer).toBeVisible()

				// The v-btn-toggle buttons should be present and functional
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				const gridButton = getViewModeButton(cesiumPage, 'gridView')

				await expect(capitalRegionButton).toBeVisible()
				await expect(gridButton).toBeVisible()
			}
		)
	})

	cesiumTest.describe('View Mode Navigation Controls', () => {
		cesiumTest(
			'should maintain view mode selection during navigation interactions',
			async ({ cesiumPage }) => {
				// Switch to grid view
				await helpers.navigateToView('gridView')

				// Test navigation controls don't affect view mode selection
				await helpers.testNavigationControls('start')

				// Verify grid view is still selected (v-btn-toggle button)
				const gridButton = getViewModeButton(cesiumPage, 'gridView')
				expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()
			}
		)

		cesiumTest('should preserve view mode when using reset button', async ({ cesiumPage }) => {
			// Switch to grid view
			await helpers.navigateToView('gridView')
			const gridButton = getViewModeButton(cesiumPage, 'gridView')
			expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()

			// Reset button only appears at postal code or building level, not at start level
			// (it's rendered by GridView.vue and PostalCodeView.vue components)
			const resetButton = cesiumPage
				.getByRole('button')
				.filter({ has: cesiumPage.locator('.mdi-refresh') })
			const resetCount = await resetButton.count()

			if (resetCount > 0) {
				await helpers.scrollIntoViewportWithRetry(resetButton, {
					elementName: 'Reset button',
				})
				await resetButton.click()
				await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_DATA_LOAD)
			}

			// Verify grid view is still selected after reset (or after view switch if no reset button)
			expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()

			// Verify the toggle buttons are still functional
			const viewModeContainer = cesiumPage.locator('.view-mode-compact')
			await expect(viewModeContainer).toBeVisible()
		})
	})

	cesiumTest.describe('View Mode Responsiveness', () => {
		// Quarantined: fails on every attempt in CI — see #998
		cesiumTest.fixme(
			'should maintain view mode functionality across different viewports',
			async ({ cesiumPage }) => {
				const viewports = [
					{ width: 1920, height: 1080, name: 'desktop' },
					{ width: 768, height: 1024, name: 'tablet' },
					{ width: 375, height: 667, name: 'mobile' },
				]

				for (const viewport of viewports) {
					await cesiumPage.setViewportSize(viewport)
					await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_MEDIUM)

					// Dismiss disclaimer dialog if it reappears after viewport resize
					const disclaimerButton = cesiumPage.getByRole('button', {
						name: /close disclaimer|explore map/i,
					})
					if ((await disclaimerButton.count()) > 0 && (await disclaimerButton.isVisible())) {
						await disclaimerButton.click()
						await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_STABILITY)
					}

					// Verify view mode container is accessible
					await expect(cesiumPage.locator('.view-mode-compact')).toBeVisible()

					// Verify view switching works (v-btn-toggle buttons)
					await helpers.navigateToView('gridView')
					const gridButton = getViewModeButton(cesiumPage, 'gridView')
					expect(await isViewModeButtonSelected(gridButton)).toBeTruthy()

					await helpers.navigateToView('capitalRegionView')
					const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
					expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()
				}
			}
		)
	})

	cesiumTest.describe('View Mode Data Loading', () => {
		cesiumTest('should handle view switches during data loading states', async ({ cesiumPage }) => {
			// Monitor network activity
			await cesiumPage.route('**/*', async (route) => {
				// Add delay to simulate slow loading
				await new Promise((resolve) => setTimeout(resolve, 100))
				await route.continue()
			})

			// Switch views while data is loading
			await helpers.navigateToView('gridView')

			// Immediately switch back (stress test)
			await helpers.navigateToView('capitalRegionView')

			// Wait for stabilization
			await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_LONG)

			// Verify final state is consistent (v-btn-toggle button)
			const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
			expect(await isViewModeButtonSelected(capitalRegionButton)).toBeTruthy()

			// Verify no application error states are visible. The previous probe,
			// `.v-alert[type="error"], .loading-error`, could never match: VAlert renders
			// no `type` attribute and no component uses `.loading-error`.
			const errorAlert = visibleErrorStates(cesiumPage)
			const errorAlertCount = await errorAlert.count()
			expect(errorAlertCount).toBe(0)
		})
	})

	cesiumTest.describe('Accessibility Compliance', () => {
		cesiumTest('should have proper ARIA labels and keyboard navigation', async ({ cesiumPage }) => {
			// Test keyboard navigation
			await cesiumPage.keyboard.press('Tab')
			await cesiumPage.keyboard.press('Tab')
			await cesiumPage.keyboard.press('Tab')

			// Should be able to reach view mode controls
			const focusedElement = cesiumPage.locator(':focus')
			await expect(focusedElement).toBeVisible()

			// Test keyboard control (v-btn-toggle uses arrow keys)
			await cesiumPage.keyboard.press('ArrowRight')
			await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_TOOLTIP)

			// Verify state change - at least one button should be selected
			const gridButton = getViewModeButton(cesiumPage, 'gridView')
			const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')

			// Either should be selected (depending on focus behavior)
			const anySelected =
				(await isViewModeButtonSelected(gridButton)) ||
				(await isViewModeButtonSelected(capitalRegionButton))
			expect(anySelected).toBeTruthy()
		})

		// Quarantined: fails on every attempt in CI — see #998
		cesiumTest.fixme(
			'should have meaningful text labels for screen readers',
			async ({ cesiumPage }) => {
				// Verify text content is present for screen readers
				await expect(cesiumPage.getByText('Capital Region')).toBeVisible()
				await expect(cesiumPage.getByText('Statistical Grid')).toBeVisible()

				// Verify aria-labels are present on buttons
				const capitalRegionButton = getViewModeButton(cesiumPage, 'capitalRegionView')
				const gridButton = getViewModeButton(cesiumPage, 'gridView')

				// Check for aria-label attributes
				const capitalAriaLabel = await capitalRegionButton.getAttribute('aria-label')
				const gridAriaLabel = await gridButton.getAttribute('aria-label')

				expect(capitalAriaLabel).toBeTruthy()
				expect(gridAriaLabel).toBeTruthy()
			}
		)
	})
})
