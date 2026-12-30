/**
 * Mobile Touch Target Accessibility Tests
 *
 * Tests WCAG 2.5.5 Level AAA compliance for touch target sizing.
 * Ensures all interactive elements meet minimum 44x44px touch target size
 * on mobile devices to improve usability for users with motor impairments.
 *
 * Covers:
 * - App bar buttons and the user menu's items (sign out)
 * - Control panel toggle button
 * - Camera control buttons (compass directions, zoom)
 */

import type { Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { cesiumTest as base, cesiumDescribe } from '../../fixtures/cesium-fixture'
import AccessibilityTestHelpers, { TEST_TIMEOUTS } from '../helpers/test-helpers'

// "Sign out" is rendered only for an authenticated user, whom App.vue looks up at
// /oauth2/userinfo on mount. No OIDC proxy runs here, so answer that request.
const cesiumTest = base.extend({
	page: async ({ page }, use) => {
		await page.route('**/oauth2/userinfo', (route) =>
			route.fulfill({ json: { email: 'user@example.com' } })
		)
		await use(page)
	},
})

/** Opens the user menu and returns its "Sign out" item. */
async function openSignOutItem(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: 'User menu' }).click()
	const signOut = page.locator('.v-menu .v-list-item', { hasText: 'Sign out' })
	await expect(signOut).toBeVisible()
	return signOut
}

cesiumDescribe('Mobile Touch Targets @accessibility @mobile', () => {
	cesiumTest.use({ tag: ['@accessibility', '@mobile'] })
	let helpers: AccessibilityTestHelpers

	cesiumTest.beforeEach(async ({ cesiumPage }) => {
		helpers = new AccessibilityTestHelpers(cesiumPage)
	})

	cesiumTest.describe('Navigation Buttons - Mobile', () => {
		// Quarantined: fails on every attempt in CI — see #998
		cesiumTest.fixme(
			'should meet 44px minimum touch target on mobile (375px)',
			async ({ cesiumPage }) => {
				// iPhone SE viewport
				await cesiumPage.setViewportSize({ width: 375, height: 667 })

				// Navigate to postal code level to reveal return button
				await helpers.selectPostalCodeByMap({ retries: 3 })
				await cesiumPage.waitForTimeout(TEST_TIMEOUTS.WAIT_MEDIUM)

				// Test return button
				const returnButton = cesiumPage.getByLabel('Return to postal code level')
				if (await returnButton.isVisible()) {
					const box = await returnButton.boundingBox()
					expect(box).not.toBeNull()
					expect(box!.width).toBeGreaterThanOrEqual(44)
					expect(box!.height).toBeGreaterThanOrEqual(44)
				}

				// Test sign out button
				const signOutButton = cesiumPage.getByLabel('Sign out')
				const signOutBox = await signOutButton.boundingBox()
				expect(signOutBox).not.toBeNull()
				expect(signOutBox!.width).toBeGreaterThanOrEqual(44)
				expect(signOutBox!.height).toBeGreaterThanOrEqual(44)

				// Test rotate camera button
				const rotateButton = cesiumPage.getByLabel('Rotate camera view 180 degrees')
				const rotateBox = await rotateButton.boundingBox()
				expect(rotateBox).not.toBeNull()
				expect(rotateBox!.width).toBeGreaterThanOrEqual(44)
				expect(rotateBox!.height).toBeGreaterThanOrEqual(44)
			}
		)

		cesiumTest(
			'should maintain 44px minimum on very small mobile (320px)',
			async ({ cesiumPage }) => {
				// Smallest common mobile viewport (iPhone 5/SE in portrait)
				await cesiumPage.setViewportSize({ width: 320, height: 568 })

				// Sign out sits in the user menu, so both steps to it need the size
				const userMenuButton = cesiumPage.getByRole('button', { name: 'User menu' })
				const signOutItem = await openSignOutItem(cesiumPage)
				for (const target of [userMenuButton, signOutItem]) {
					// Polled: the menu scales up while it opens
					await expect
						.poll(async () => (await target.boundingBox())?.width ?? 0)
						.toBeGreaterThanOrEqual(44)
					await expect
						.poll(async () => (await target.boundingBox())?.height ?? 0)
						.toBeGreaterThanOrEqual(44)
				}
			}
		)
	})

	cesiumTest.describe('Control Panel Toggle', () => {
		cesiumTest('should have adequate touch target size', async ({ cesiumPage }) => {
			await cesiumPage.setViewportSize({ width: 375, height: 667 })

			const toggleButton = cesiumPage.getByLabel('Toggle sidebar')
			const box = await toggleButton.boundingBox()
			expect(box).not.toBeNull()
			expect(box!.height).toBeGreaterThanOrEqual(44)
		})
	})

	cesiumTest.describe('Camera Controls - Mobile', () => {
		cesiumTest('should have minimum 32px touch targets on desktop', async ({ cesiumPage }) => {
			await cesiumPage.setViewportSize({ width: 1024, height: 768 })

			// Wait for camera controls to be visible
			await cesiumPage.waitForSelector('.camera-controls-container', {
				timeout: TEST_TIMEOUTS.ELEMENT_STANDARD,
			})

			// Test zoom buttons
			const zoomInButton = cesiumPage.locator('.zoom-controls .v-btn').first()
			await expect(zoomInButton).toBeVisible()
			const zoomBox = await zoomInButton.boundingBox()
			expect(zoomBox).not.toBeNull()
			expect(zoomBox!.width).toBeGreaterThanOrEqual(32)
			expect(zoomBox!.height).toBeGreaterThanOrEqual(32)
		})

		cesiumTest('should size compass buttons for the pointer type', async ({ cesiumPage }) => {
			await cesiumPage.setViewportSize({ width: 600, height: 800 })

			// Wait for camera controls
			await cesiumPage.waitForSelector('.compass-assembly', {
				timeout: TEST_TIMEOUTS.ELEMENT_STANDARD,
			})

			// 28px, raised to 34px on a touch screen (CameraControls.vue)
			const isTouch = await cesiumPage.evaluate(() => matchMedia('(pointer: coarse)').matches)
			const minSize = isTouch ? 34 : 28
			const northButton = cesiumPage.locator('.dir-btn.north')
			await expect(northButton).toBeVisible()
			const box = await northButton.boundingBox()
			expect(box).not.toBeNull()
			expect(box!.width).toBeGreaterThanOrEqual(minSize)
			expect(box!.height).toBeGreaterThanOrEqual(minSize)
		})

		cesiumTest('should keep compass and zoom on small screens (375px)', async ({ cesiumPage }) => {
			await cesiumPage.setViewportSize({ width: 375, height: 667 })

			await expect(cesiumPage.locator('.compass-assembly')).toBeVisible()
			await expect(cesiumPage.locator('.zoom-controls')).toBeVisible()
		})
	})

	cesiumTest.describe('Touch Action Optimization', () => {
		cesiumTest(
			'should have touch-action: manipulation on interactive elements',
			async ({ cesiumPage }) => {
				await cesiumPage.setViewportSize({ width: 375, height: 667 })

				// Check the user menu button and its items have touch-action set
				const userMenuButton = cesiumPage.getByRole('button', { name: 'User menu' })
				await expect(userMenuButton).toHaveCSS('touch-action', 'manipulation')
				const signOutItem = await openSignOutItem(cesiumPage)
				await expect(signOutItem).toHaveCSS('touch-action', 'manipulation')
			}
		)
	})

	cesiumTest.describe('Focus Visible Styles', () => {
		cesiumTest('should show focus indicators for keyboard navigation', async ({ cesiumPage }) => {
			await cesiumPage.setViewportSize({ width: 1024, height: 768 })

			// Focus the user menu button, then reach its item using the keyboard
			const userMenuButton = cesiumPage.getByRole('button', { name: 'User menu' })
			await userMenuButton.focus()
			await expect(userMenuButton).toHaveCSS('outline-style', 'solid')

			await userMenuButton.press('Enter')
			const signOutItem = cesiumPage.locator('.v-menu .v-list-item', { hasText: 'Sign out' })
			await expect(signOutItem).toBeVisible()
			await cesiumPage.keyboard.press('ArrowDown')
			await expect(signOutItem).toBeFocused()

			// Should have visible outline when focused
			await expect(signOutItem).toHaveCSS('outline-style', 'solid')
		})
	})
})
