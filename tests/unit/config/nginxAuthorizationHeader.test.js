/**
 * Envoy's OIDC filter forwards the signed-in user's Google access token to
 * nginx as `Authorization: Bearer …` (`forwardAccessToken: true`, see
 * infrastructure argocd/apps/templates/regions4climate/
 * r4c-cesium-viewer-security-policy.yaml). nginx passes client headers through
 * to every proxied upstream unless told otherwise, so the token reached
 * storage.googleapis.com. GCS authenticates any bearer it receives, even for a
 * public object, and the token carries only openid/email/profile scopes, so
 * every NDVI range request came back 403. The same token also reached the
 * third-party map and data upstreams.
 *
 * Only `/oauth2/userinfo` may forward it (to Google's userinfo endpoint), and
 * `/feature-flags/` replaces it with the GOFF API key.
 *
 * nginx inherits `proxy_set_header` from the server block only when a location
 * defines none of its own, so each location that sets any header must clear
 * Authorization itself.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const conf = readFileSync('nginx/default.conf.template', 'utf8')

/** Locations allowed to send an Authorization header of their own choosing. */
const AUTH_ALLOWED = new Set(['= /oauth2/userinfo', '/feature-flags/'])

/** Top-level `location … { … }` blocks (4-space indent) with their bodies. */
function locations() {
	const re = /^ {4}location ([^{]+?) \{([\s\S]*?)\n {4}\}/gm
	return [...conf.matchAll(re)].map((m) => ({ name: m[1].trim(), body: m[2] }))
}

/** Server-level directives: the template with every location body removed. */
function serverLevel() {
	return conf.replace(/^ {4}location [^{]+\{[\s\S]*?\n {4}\}/gm, '')
}

const setsHeaders = (text) => /^\s*proxy_set_header\s/m.test(text)
const clearsAuth = (text) => /^\s*proxy_set_header\s+Authorization\s+""\s*;/m.test(text)

describe('nginx does not forward the OIDC access token to upstreams', () => {
	const proxied = locations().filter((l) => /^\s*proxy_pass\s/m.test(l.body))

	it('finds the proxied locations, /ndvi_public among them (guards against a vacuous pass)', () => {
		expect(proxied.length).toBeGreaterThan(10)
		expect(proxied.map((l) => l.name)).toContain('/ndvi_public')
	})

	it('clears Authorization at server level for locations that inherit headers', () => {
		expect(clearsAuth(serverLevel())).toBe(true)
	})

	it.each(
		proxied.filter((l) => !AUTH_ALLOWED.has(l.name)).map((l) => [l.name, l.body])
	)('location %s sends no Authorization upstream', (_name, body) => {
		if (setsHeaders(body)) {
			expect(clearsAuth(body)).toBe(true)
		} else {
			expect(clearsAuth(serverLevel())).toBe(true)
		}
	})
})
