#!/usr/bin/env node
// Unified, PR-only autoupdate engine for Yakitori's Umbrel App Store.
//
// Usage:
//   node .github/scripts/update-apps.mjs [--dry-run] [--app <app-id>] [--base <git-ref>] [--min-age-days <N>] [--skip-check]
//
// Safety guarantees:
//   - Never pushes to master; opens or updates a single rolling PR branch
//     (`update/<app-id>`) per app.
//   - Enforces a configurable release cooldown (`minAgeDays`, default 3 days)
//     so freshly-cut releases soak before an update PR is opened.
//   - Verifies every configured image via OCI Registry v2 (index digest when
//     multi-arch; always requires linux/amd64, and linux/arm64 when
//     requireArm64 is true).
//   - Handles `<upstream>-umbrel.N` suffixes without downgrading.
//   - Asserts manifest top-level keys and compose service names stay identical
//     and runs `.agents/skills/packaging-yakitori-umbrel-apps/scripts/check.sh`
//     as a hard gate before committing.

import {execFileSync, spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trim()
const CONFIG_PATH = path.join(ROOT, '.github/update-config.json')
const CHECK_SH = path.join(ROOT, '.agents/skills/packaging-yakitori-umbrel-apps/scripts/check.sh')

const TIMEOUT_MS = 20_000
const DAY_MS = 86_400_000
const INDEX_TYPES = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
]
const SINGLE_TYPES = [
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.v2+json',
]

function parseArgs(argv) {
	const opts = {dryRun: false, app: '', base: 'origin/master', skipCheck: false, minAgeDays: null}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (a === '--dry-run') opts.dryRun = true
		else if (a === '--skip-check') opts.skipCheck = true
		else if (a === '--app') opts.app = argv[++i] ?? ''
		else if (a === '--base') opts.base = argv[++i] ?? 'origin/master'
		else if (a === '--min-age-days') {
			const raw = argv[++i]
			const n = Number(raw)
			if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --min-age-days value: ${raw}`)
			opts.minAgeDays = n
		} else throw new Error(`Unknown argument: ${a}`)
	}
	return opts
}

function escapeRegExp(s) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Compare version strings such as 1.26.0, 0.167.20, 1.0.3b8, 0.2.2-rc.5, 0.6.0-umbrel.1.
function parseVersion(raw) {
	const clean = String(raw).replace(/^v/, '')
	// Split numeric core (x.y.z) from optional suffix (b7, -rc.5, -alpha.3, -umbrel.1)
	const m = clean.match(/^(\d+(?:\.\d+)*)(.*)$/)
	if (!m) return {nums: [], pre: clean}
	const nums = m[1].split('.').map(Number)
	const suffix = m[2] || ''
	return {nums, pre: suffix}
}

function compareVersions(aRaw, bRaw) {
	const a = parseVersion(aRaw)
	const b = parseVersion(bRaw)
	const len = Math.max(a.nums.length, b.nums.length)
	for (let i = 0; i < len; i++) {
		const av = a.nums[i] ?? 0
		const bv = b.nums[i] ?? 0
		if (av !== bv) return av > bv ? 1 : -1
	}
	if (a.pre === b.pre) return 0
	// A final release (no suffix) is newer than a prerelease (-rc.1, -alpha.1, b7).
	// A -umbrel.N patch suffix is newer than bare base, though callers normally strip it.
	const isPre = (s) => Boolean(s) && !s.startsWith('-umbrel.')
	if (!a.pre && isPre(b.pre)) return 1
	if (isPre(a.pre) && !b.pre) return -1
	const tok = (s) => s.match(/\d+|[A-Za-z]+/g) ?? []
	const at = tok(a.pre)
	const bt = tok(b.pre)
	for (let i = 0; i < Math.max(at.length, bt.length); i++) {
		const x = at[i] ?? ''
		const y = bt[i] ?? ''
		if (x === y) continue
		if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Number(x) > Number(y) ? 1 : -1
		return x > y ? 1 : -1
	}
	return 0
}

function stripUmbrelSuffix(version) {
	return version.replace(/-umbrel\.\d+$/, '')
}

async function fetchJson(url, headers = {}) {
	const res = await fetch(url, {
		headers: {'User-Agent': 'yakitoris-app-store-updater', ...headers},
		redirect: 'follow',
		signal: AbortSignal.timeout(TIMEOUT_MS),
	})
	if (!res.ok) {
		const err = new Error(`HTTP ${res.status} for ${url}`)
		err.status = res.status
		throw err
	}
	return res.json()
}

function ghHeaders() {
	const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
	const h = {Accept: 'application/vnd.github+json'}
	if (token) h.Authorization = `Bearer ${token}`
	return h
}

async function resolveGithubReleaseCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const releases = await fetchJson(
		`https://api.github.com/repos/${source.repo}/releases?per_page=30`,
		ghHeaders(),
	)
	const candidates = []
	for (const r of releases) {
		if (r.draft) continue
		if (r.prerelease && !source.includePrereleases) continue
		const m = re.exec(r.tag_name)
		if (m) candidates.push({ref: r.tag_name, version: m[1], publishedAt: r.published_at || r.created_at || null})
	}
	candidates.sort((x, y) => compareVersions(y.version, x.version))
	return candidates
}

async function resolveGithubTagCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const tags = await fetchJson(
		`https://api.github.com/repos/${source.repo}/tags?per_page=100`,
		ghHeaders(),
	)
	const candidates = []
	for (const t of tags) {
		const m = re.exec(t.name)
		if (m) candidates.push({ref: t.name, version: m[1], publishedAt: null, commitUrl: t.commit?.url || null})
	}
	candidates.sort((x, y) => compareVersions(y.version, x.version))
	return candidates
}

async function resolveGitlabReleaseCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const encoded = encodeURIComponent(source.repo)
	const releases = await fetchJson(
		`https://gitlab.com/api/v4/projects/${encoded}/releases?per_page=20`,
	)
	const candidates = []
	for (const r of releases) {
		const m = re.exec(r.tag_name)
		if (m) candidates.push({ref: r.tag_name, version: m[1], publishedAt: r.released_at || r.created_at || null})
	}
	candidates.sort((x, y) => compareVersions(y.version, x.version))
	return candidates
}

async function resolveGhcrTagCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const tok = await fetchJson(`https://ghcr.io/token?scope=repository:${source.repo}:pull`)
	const data = await fetchJson(`https://ghcr.io/v2/${source.repo}/tags/list?n=500`, {
		Authorization: `Bearer ${tok.token}`,
	})
	const candidates = []
	for (const t of data.tags ?? []) {
		const m = re.exec(t)
		if (m) candidates.push({ref: t, version: m[1], publishedAt: null})
	}
	candidates.sort((x, y) => compareVersions(y.version, x.version))
	return candidates
}

async function resolveSourceCandidates(source) {
	switch (source.type) {
		case 'github-release':
			return resolveGithubReleaseCandidates(source)
		case 'github-tag':
			return resolveGithubTagCandidates(source)
		case 'gitlab-release':
			return resolveGitlabReleaseCandidates(source)
		case 'ghcr-tag':
			return resolveGhcrTagCandidates(source)
		default:
			throw new Error(`Unsupported source type: ${source.type}`)
	}
}

async function resolveSource(source) {
	const candidates = await resolveSourceCandidates(source)
	return candidates[0] ?? null
}

async function resolveGhcrCreatedAt(repo, tag) {
	const url = `https://ghcr.io/v2/${repo}/manifests/${tag}`
	const {res, bearer} = await registryGet(url, [...INDEX_TYPES, ...SINGLE_TYPES].join(', '))
	if (!res.ok) return null
	const body = await res.json()
	if (body.annotations?.['org.opencontainers.image.created']) {
		return body.annotations['org.opencontainers.image.created']
	}
	let configDigest = body.config?.digest ?? null
	if (!configDigest && Array.isArray(body.manifests)) {
		const target =
			body.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64') ??
			body.manifests.find((m) => m.platform?.os && m.platform?.os !== 'unknown')
		if (target?.annotations?.['org.opencontainers.image.created']) {
			return target.annotations['org.opencontainers.image.created']
		}
		if (target?.digest) {
			const {res: mRes} = await registryGet(
				`https://ghcr.io/v2/${repo}/manifests/${target.digest}`,
				SINGLE_TYPES.join(', '),
				bearer,
			)
			if (mRes.ok) {
				const mBody = await mRes.json()
				if (mBody.annotations?.['org.opencontainers.image.created']) {
					return mBody.annotations['org.opencontainers.image.created']
				}
				configDigest = mBody.config?.digest ?? null
			}
		}
	}
	if (!configDigest) return null
	const {res: cfgRes} = await registryGet(
		`https://ghcr.io/v2/${repo}/blobs/${configDigest}`,
		'application/octet-stream',
		bearer,
	)
	if (!cfgRes.ok) return null
	const cfg = await cfgRes.json()
	return cfg.created ?? null
}

async function resolveCandidatePublishedAt(source, candidate) {
	if (candidate.publishedAt) return candidate.publishedAt
	if (source.type === 'github-tag' && candidate.commitUrl) {
		const commit = await fetchJson(candidate.commitUrl, ghHeaders())
		candidate.publishedAt = commit?.commit?.committer?.date || commit?.commit?.author?.date || null
		return candidate.publishedAt
	}
	if (source.type === 'ghcr-tag') {
		candidate.publishedAt = await resolveGhcrCreatedAt(source.repo, candidate.ref)
		return candidate.publishedAt
	}
	return null
}

function formatUtcTimestamp(ms) {
	return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

// Pick the newest candidate strictly newer than compareCurrent whose release
// timestamp is at least minAgeDays old. Tracks the newest skipped candidate (if
// any) so logs and PR summaries can report what is still soaking.
async function selectEligibleCandidate(source, candidates, compareCurrent, minAgeDays, nowMs = Date.now()) {
	const newer = candidates.filter((c) => compareVersions(c.version, compareCurrent) > 0)
	if (!newer.length) return {eligible: null, newest: candidates[0] ?? null, coolingDown: null}
	if (!minAgeDays || minAgeDays <= 0) return {eligible: newer[0], newest: newer[0], coolingDown: null}

	const minAgeMs = minAgeDays * DAY_MS
	let coolingDown = null
	for (const c of newer) {
		const publishedAt = await resolveCandidatePublishedAt(source, c)
		const publishedMs = publishedAt ? Date.parse(publishedAt) : Number.NaN
		if (!Number.isFinite(publishedMs)) {
			if (!coolingDown) coolingDown = {candidate: c, reason: 'release timestamp unavailable for cooldown check'}
			continue
		}
		const ageMs = nowMs - publishedMs
		if (ageMs < minAgeMs) {
			if (!coolingDown) {
				const ageDays = Math.max(0, ageMs / DAY_MS).toFixed(1)
				const readyAt = formatUtcTimestamp(publishedMs + minAgeMs)
				coolingDown = {
					candidate: c,
					reason: `${ageDays}d / ${minAgeDays}d cooldown (ready ${readyAt})`,
				}
			}
			continue
		}
		return {eligible: c, newest: newer[0], coolingDown}
	}
	return {eligible: null, newest: newer[0], coolingDown}
}

// --- OCI Registry v2 image inspection (Docker Hub + GHCR + generic) ----------

function parseImageRepo(repo) {
	const parts = repo.split('/')
	let registry = 'docker.io'
	if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) {
		registry = parts.shift()
	}
	let repository = parts.join('/')
	if (registry === 'docker.io' && !repository.includes('/')) repository = `library/${repository}`
	return {
		display: repo,
		apiHost: registry === 'docker.io' ? 'registry-1.docker.io' : registry,
		repository,
	}
}

async function registryBearerToken(challenge) {
	if (!challenge?.startsWith('Bearer ')) throw new Error(`Unsupported registry auth: ${challenge ?? 'none'}`)
	const params = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))
	const url = new URL(params.realm)
	if (params.service) url.searchParams.set('service', params.service)
	if (params.scope) url.searchParams.set('scope', params.scope)
	const data = await fetchJson(url.toString())
	return data.token || data.access_token
}

async function registryGet(url, accept, bearer = '') {
	const headers = {Accept: accept, 'User-Agent': 'yakitoris-app-store-updater'}
	if (bearer) headers.Authorization = `Bearer ${bearer}`
	let res = await fetch(url, {headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS)})
	if (res.status === 401 && !bearer) {
		const tok = await registryBearerToken(res.headers.get('www-authenticate'))
		headers.Authorization = `Bearer ${tok}`
		res = await fetch(url, {headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS)})
		return {res, bearer: tok}
	}
	return {res, bearer}
}

async function inspectImage(repo, tag, requireArm64) {
	const img = parseImageRepo(repo)
	const url = `https://${img.apiHost}/v2/${img.repository}/manifests/${tag}`
	const accept = requireArm64 ? INDEX_TYPES.join(', ') : [...INDEX_TYPES, ...SINGLE_TYPES].join(', ')
	const {res, bearer} = await registryGet(url, accept)
	if (res.status === 404) return {found: false, reason: `${repo}:${tag} not published (404)`}
	if (!res.ok) throw new Error(`Registry HTTP ${res.status} for ${repo}:${tag}`)

	const digest = res.headers.get('docker-content-digest')
	if (!digest) throw new Error(`Missing Docker-Content-Digest for ${repo}:${tag}`)
	const body = await res.json()
	const mediaType = (res.headers.get('content-type') || body.mediaType || '').split(';')[0].trim()

	const platforms = new Set()
	if (INDEX_TYPES.includes(mediaType) || Array.isArray(body.manifests)) {
		for (const m of body.manifests ?? []) {
			const os = m.platform?.os
			const arch = m.platform?.architecture
			if (os && arch && os !== 'unknown' && arch !== 'unknown') platforms.add(`${os}/${arch}`)
		}
	} else if (body.config?.digest) {
		const cfgUrl = `https://${img.apiHost}/v2/${img.repository}/blobs/${body.config.digest}`
		const {res: cfgRes} = await registryGet(cfgUrl, 'application/octet-stream', bearer)
		if (cfgRes.ok) {
			const cfg = await cfgRes.json()
			if (cfg.os && cfg.architecture) platforms.add(`${cfg.os}/${cfg.architecture}`)
		}
	}

	if (!platforms.has('linux/amd64')) {
		return {found: false, reason: `${repo}:${tag} missing linux/amd64 (has: ${[...platforms].join(', ') || 'none'})`}
	}
	if (requireArm64 && !platforms.has('linux/arm64')) {
		return {found: false, reason: `${repo}:${tag} missing linux/arm64 (has: ${[...platforms].join(', ')})`}
	}
	return {found: true, ref: `${repo}:${tag}@${digest}`, digest, platforms: [...platforms]}
}

// --- Guards & upstream diff helpers -----------------------------------------

async function runGuards(app, latest) {
	const notes = []
	let titleSuffix = ''
	for (const g of app.guards ?? []) {
		if (g.type === 'regexFileMatch') {
			const url = g.url.replaceAll('{ref}', latest.ref).replaceAll('{version}', latest.version)
			const res = await fetch(url, {
				headers: {'User-Agent': 'yakitoris-app-store-updater'},
				signal: AbortSignal.timeout(TIMEOUT_MS),
			})
			if (!res.ok) {
				notes.push(`⚠️ Guard could not fetch \`${url}\` (HTTP ${res.status}).`)
				continue
			}
			const text = await res.text()
			const matches = [...new Set([...text.matchAll(new RegExp(g.pattern, 'g'))].map((m) => m[1]))].sort()
			const found = matches.length ? matches.join(',') : 'unknown'
			if (found === g.expect) {
				notes.push(g.okNote.replaceAll('{found}', found))
			} else {
				titleSuffix += g.failTitleSuffix.replaceAll('{found}', found)
				notes.push(g.failNote.replaceAll('{found}', found))
			}
		}
	}
	return {notes, titleSuffix}
}

async function upstreamChangedWatchFiles(app, currentUpstream, latestRef) {
	const ghRepo = app.source.type.startsWith('github-') ? app.source.repo : null
	if (!ghRepo || !app.watchPaths?.length) return {compareUrl: null, changed: []}
	// Infer old tag using the same prefix/suffix shape as latestRef
	const oldRef = latestRef.replace(latestRef.match(/[0-9]+\.[0-9]+\.[0-9]+(?:[A-Za-z0-9.-]*)?/)?.[0] ?? '', currentUpstream)
	if (!oldRef || oldRef === latestRef) return {compareUrl: null, changed: []}
	const compareUrl = `https://github.com/${ghRepo}/compare/${oldRef}...${latestRef}`
	try {
		const data = await fetchJson(
			`https://api.github.com/repos/${ghRepo}/compare/${encodeURIComponent(oldRef)}...${encodeURIComponent(latestRef)}`,
			ghHeaders(),
		)
		const changed = (data.files ?? [])
			.map((f) => f.filename)
			.filter((name) => app.watchPaths.some((p) => name.includes(p)))
		return {compareUrl, changed}
	} catch {
		return {compareUrl, changed: []}
	}
}

async function headOk(url) {
	try {
		const res = await fetch(url, {
			method: 'HEAD',
			headers: {'User-Agent': 'yakitoris-app-store-updater'},
			redirect: 'follow',
			signal: AbortSignal.timeout(TIMEOUT_MS),
		})
		return res.ok
	} catch {
		return false
	}
}

// --- Safe file edits + structural assertions --------------------------------

function topLevelKeys(yamlText) {
	return [...yamlText.matchAll(/^([A-Za-z][A-Za-z0-9_]*):/gm)].map((m) => m[1])
}

function composeServices(yamlText) {
	const idx = yamlText.search(/^services:\s*$/m)
	if (idx === -1) return []
	const slice = yamlText.slice(idx)
	return [...slice.matchAll(/^  ([a-z][a-z0-9_-]*):$/gm)].map((m) => m[1])
}

async function applyUpdates(app, currentVersion, latest, resolvedImages) {
	const appDir = path.join(ROOT, app.id)
	const composePath = path.join(appDir, 'docker-compose.yml')
	const manifestPath = path.join(appDir, 'umbrel-app.yml')

	const oldCompose = fs.readFileSync(composePath, 'utf8')
	const oldManifest = fs.readFileSync(manifestPath, 'utf8')

	// 1. Update docker-compose.yml image pins
	let newCompose = oldCompose
	for (let i = 0; i < app.images.length; i++) {
		const spec = app.images[i]
		const pinned = resolvedImages[i].ref
		const tagRe = spec.matchTagPattern ? new RegExp(spec.matchTagPattern) : null
		const lineRe = new RegExp(`^([ \\t]*image:[ \\t]*)${escapeRegExp(spec.repo)}:([^\\s@]+)(?:@sha256:[a-f0-9]{64})?([ \\t]*)$`, 'gm')
		let matched = 0
		newCompose = newCompose.replace(lineRe, (full, prefix, oldTag, suffix) => {
			if (tagRe && !tagRe.test(oldTag)) return full
			matched++
			return `${prefix}${pinned}${suffix}`
		})
		if (matched !== spec.expectedCount) {
			throw new Error(`${app.id}: expected ${spec.expectedCount} image ref(s) for ${spec.repo}, matched ${matched}`)
		}
	}

	// Update first-line header comment version if present (e.g., `# Conatus 1.6.0 ...`).
	const oldBase = stripUmbrelSuffix(currentVersion)
	const lines = newCompose.split('\n')
	if (lines[0]?.startsWith('#') && lines[0].includes(oldBase)) {
		lines[0] = lines[0].replace(oldBase, latest.version)
		newCompose = lines.join('\n')
	}

	// 2. Update umbrel-app.yml version, assets (if still 200 at new tag), and releaseNotes
	let verMatched = 0
	let newManifest = oldManifest.replace(/^version:\s*["']?[^"'\n]+["']?\s*$/m, () => {
		verMatched++
		return `version: "${latest.version}"`
	})
	if (verMatched !== 1) throw new Error(`${app.id}: expected 1 version line in umbrel-app.yml, matched ${verMatched}`)

	if (app.assetsRepo) {
		const assetRe = new RegExp(
			`https://raw\\.githubusercontent\\.com/${escapeRegExp(app.assetsRepo)}/(?:v?${escapeRegExp(oldBase)}|core/v${escapeRegExp(oldBase)})/(\\S+)`,
			'g',
		)
		const assetPaths = [...new Set([...newManifest.matchAll(assetRe)].map((m) => m[1]))]
		if (assetPaths.length) {
			const checks = await Promise.all(
				assetPaths.map((p) => headOk(`https://raw.githubusercontent.com/${app.assetsRepo}/${latest.ref}/${p}`)),
			)
			if (checks.every(Boolean)) {
				newManifest = newManifest.replace(
					assetRe,
					(_, relPath) => `https://raw.githubusercontent.com/${app.assetsRepo}/${latest.ref}/${relPath}`,
				)
			} else {
				console.log(`  [${app.id}] Some icon/gallery assets missing at ${latest.ref}; keeping previous URLs`)
			}
		}
	}

	const releaseUrl = app.releaseUrlTemplate
		? app.releaseUrlTemplate.replaceAll('{ref}', latest.ref).replaceAll('{version}', latest.version)
		: `https://github.com/${app.source.repo}/releases/tag/${latest.ref}`

	// Replace releaseNotes whether it's `releaseNotes: ""` or a multi-paragraph `>-` block.
	// Never uses the /s flag, so it cannot eat subsequent top-level keys.
	const rnRe = /^releaseNotes:.*\n(?:(?:  .*)?\n)*/m
	let rnMatched = 0
	newManifest = newManifest.replace(rnRe, () => {
		rnMatched++
		return `releaseNotes: >-\n  Updates ${app.name} to ${latest.version}. See what changed upstream:\n  ${releaseUrl}\n`
	})
	if (rnMatched !== 1) throw new Error(`${app.id}: expected 1 releaseNotes field in umbrel-app.yml, matched ${rnMatched}`)

	// 3. Structural invariants (guards against regex corruption)
	if (JSON.stringify(topLevelKeys(newManifest)) !== JSON.stringify(topLevelKeys(oldManifest))) {
		throw new Error(`${app.id}: umbrel-app.yml top-level keys changed; aborting`)
	}
	if (JSON.stringify(composeServices(newCompose)) !== JSON.stringify(composeServices(oldCompose))) {
		throw new Error(`${app.id}: docker-compose.yml services changed; aborting`)
	}

	return {composePath, manifestPath, oldCompose, oldManifest, newCompose, newManifest, releaseUrl}
}

function runStoreChecker(appId, baseRef) {
	const res = spawnSync(CHECK_SH, [appId, '--check-images', '--check-urls', '--base', baseRef], {
		cwd: ROOT,
		encoding: 'utf8',
		env: process.env,
	})
	return {ok: res.status === 0, output: (res.stdout || '') + (res.stderr || '')}
}

function git(args, opts = {}) {
	return execFileSync('git', args, {cwd: ROOT, encoding: 'utf8', ...opts}).trim()
}

function remoteBranchAlreadyAtVersion(branch, appId, targetVersion) {
	try {
		execFileSync('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {
			cwd: ROOT,
			stdio: 'ignore',
		})
		const mf = git(['show', `refs/remotes/origin/${branch}:${appId}/umbrel-app.yml`])
		const m = mf.match(/^version:\s*["']?([^"'\n]+)["']?\s*$/m)
		return m?.[1] === targetVersion
	} catch {
		return false
	}
}

function openOrUpdatePr({app, latest, releaseUrl, guardRes, diffInfo, checkOutput, coolingDown}) {
	const branch = `update/${app.id}`
	const baseBranch = process.env.GITHUB_REF_NAME || 'master'

	git(['config', 'user.name', 'yakitori'])
	git(['config', 'user.email', '89288375+Oni-giri@users.noreply.github.com'])

	const startRef = git(['rev-parse', 'HEAD'])
	try {
		git(['checkout', '-B', branch, startRef])
		git(['add', app.id])
		git(['commit', '-m', `${app.id}: update to ${latest.version}`])
		git(['push', '--force', 'origin', `${branch}:${branch}`])

		const title = `${app.id}: update to ${latest.version}${guardRes.titleSuffix}`
		const sections = [
			`Bumps **${app.name}** to [${latest.ref}](${releaseUrl}) (pinned multi-arch image digest${app.images.length > 1 ? 's' : ''}).`,
		]
		if (coolingDown) {
			sections.push(`Note: newer release \`${coolingDown.candidate.version}\` is still soaking (${coolingDown.reason}).`)
		}
		if (guardRes.notes.length) sections.push(guardRes.notes.join('\n\n'))
		if (diffInfo.compareUrl) {
			if (diffInfo.changed.length) {
				sections.push(
					`**Upstream deployment files changed** ([compare](${diffInfo.compareUrl})):\n` +
						diffInfo.changed.slice(0, 15).map((f) => `- \`${f}\``).join('\n'),
				)
			} else {
				sections.push(`Upstream diff: ${diffInfo.compareUrl} (no watched compose/env/Dockerfile paths changed).`)
			}
		}
		if (app.reviewNotes) sections.push(`**Review checklist:** ${app.reviewNotes}`)
		sections.push(`Validated with \`check.sh ${app.id} --check-images --check-urls --base origin/master\`:\n\`\`\`text\n${checkOutput.trim()}\n\`\`\``)
		const body = sections.join('\n\n')

		// Check for an existing open PR on the rolling branch
		const existing = spawnSync('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--jq', '.[0].number'], {
			cwd: ROOT,
			encoding: 'utf8',
		})
		const prNum = existing.status === 0 ? existing.stdout.trim() : ''
		if (prNum) {
			const edit = spawnSync('gh', ['pr', 'edit', prNum, '--title', title, '--body', body], {cwd: ROOT, encoding: 'utf8'})
			if (edit.status !== 0) console.error(`::warning::Failed to update PR #${prNum}: ${edit.stderr}`)
			else console.log(`  [${app.id}] Updated PR #${prNum}`)
		} else {
			const create = spawnSync('gh', ['pr', 'create', '--base', baseBranch, '--head', branch, '--title', title, '--body', body], {
				cwd: ROOT,
				encoding: 'utf8',
			})
			if (create.status !== 0) {
				const compare = `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY || 'Oni-giri/yakitoris-app-store'}/compare/${baseBranch}...${branch}?expand=1`
				console.log(`::warning title=Pull request not created::Pushed ${branch}, but gh pr create failed (enable Settings > Actions > General > Allow GitHub Actions to create and approve pull requests). Open manually: ${compare}`)
			} else {
				console.log(`  [${app.id}] Opened PR: ${create.stdout.trim()}`)
			}
		}
	} finally {
		// Always return cleanly to the base commit for the next app in the loop
		git(['checkout', '--force', '--detach', startRef])
	}
}

async function main() {
	const opts = parseArgs(process.argv.slice(2))
	const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
	const defaultMinAgeDays = Number.isFinite(Number(config.minAgeDays)) ? Number(config.minAgeDays) : 0
	const apps = opts.app ? config.apps.filter((a) => a.id === opts.app) : config.apps
	if (!apps.length) throw new Error(`No matching app in ${CONFIG_PATH} for --app=${opts.app}`)

	const summary = []
	let hadFailure = false

	for (const app of apps) {
		const manifestPath = path.join(ROOT, app.id, 'umbrel-app.yml')
		if (!fs.existsSync(manifestPath)) {
			console.log(`[SKIP] ${app.id}: directory not present in this checkout`)
			continue
		}
		const manifestText = fs.readFileSync(manifestPath, 'utf8')
		const verMatch = manifestText.match(/^version:\s*["']?([^"'\n]+)["']?\s*$/m)
		if (!verMatch) {
			console.error(`[FAIL] ${app.id}: could not parse version from umbrel-app.yml`)
			hadFailure = true
			continue
		}
		const currentVersion = verMatch[1]
		// For wrapper apps whose image tag itself contains -umbrel.N (e.g. artex), compare full string.
		const compareCurrent = app.source.tagPattern.includes('-umbrel') ? currentVersion : stripUmbrelSuffix(currentVersion)
		const minAgeDays =
			opts.minAgeDays !== null
				? opts.minAgeDays
				: Number.isFinite(Number(app.minAgeDays))
					? Number(app.minAgeDays)
					: defaultMinAgeDays

		try {
			const candidates = await resolveSourceCandidates(app.source)
			if (!candidates.length) {
				console.log(`[SKIP] ${app.id}: no matching upstream release found`)
				continue
			}

			// Optional notice when upstream source is ahead of a custom wrapper image
			let notice = ''
			if (app.upstreamNotice) {
				const up = await resolveSource(app.upstreamNotice).catch(() => null)
				if (up && compareVersions(up.version, stripUmbrelSuffix(currentVersion)) > 0) {
					notice = ` (upstream ${app.upstreamNotice.repo} at ${up.ref} — wrapper rebuild needed)`
				}
			}

			const {eligible: latest, newest, coolingDown} = await selectEligibleCandidate(
				app.source,
				candidates,
				compareCurrent,
				minAgeDays,
			)
			if (!latest) {
				if (coolingDown) {
					console.log(`[WAIT] ${app.id}: ${currentVersion} -> ${coolingDown.candidate.version} cooling down (${coolingDown.reason})`)
					summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${coolingDown.candidate.version}\` | Cooldown: ${coolingDown.reason} |`)
					continue
				}
				console.log(`[OK]   ${app.id}: current (${currentVersion}, latest=${newest.version})${notice}`)
				summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${newest.version}\` | Current${notice} |`)
				continue
			}

			// Verify all lockstep images exist & meet platform requirements
			const resolvedImages = []
			let missingReason = ''
			for (const spec of app.images) {
				const tag = spec.tagTemplate.replaceAll('{version}', latest.version).replaceAll('{ref}', latest.ref)
				const info = await inspectImage(spec.repo, tag, app.requireArm64)
				if (!info.found) {
					missingReason = info.reason
					break
				}
				resolvedImages.push(info)
			}
			if (missingReason) {
				console.log(`[WAIT] ${app.id}: ${currentVersion} -> ${latest.version} skipped (${missingReason})`)
				summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | Waiting: ${missingReason} |`)
				continue
			}

			if (!opts.dryRun && remoteBranchAlreadyAtVersion(`update/${app.id}`, app.id, latest.version)) {
				console.log(`[OPEN] ${app.id}: update/${app.id} already targets ${latest.version}`)
				summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | PR branch already at ${latest.version} |`)
				continue
			}

			const guardRes = await runGuards(app, latest)
			const diffInfo = await upstreamChangedWatchFiles(app, stripUmbrelSuffix(currentVersion), latest.ref)
			const edits = await applyUpdates(app, currentVersion, latest, resolvedImages)

			// Write temporarily to run check.sh; restore immediately in --dry-run mode.
			fs.writeFileSync(edits.composePath, edits.newCompose)
			fs.writeFileSync(edits.manifestPath, edits.newManifest)

			let checkRes = {ok: true, output: '(check.sh skipped)'}
			if (!opts.skipCheck) {
				checkRes = runStoreChecker(app.id, opts.base)
			}

			if (opts.dryRun) {
				fs.writeFileSync(edits.composePath, edits.oldCompose)
				fs.writeFileSync(edits.manifestPath, edits.oldManifest)
				if (!checkRes.ok) {
					console.error(`[FAIL] ${app.id}: ${currentVersion} -> ${latest.version} failed check.sh:\n${checkRes.output}`)
					hadFailure = true
					summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | Check failed |`)
				} else {
					const watchNote = diffInfo.changed.length ? ` (watched files changed: ${diffInfo.changed.slice(0, 3).join(', ')})` : ''
					console.log(`[PLAN] ${app.id}: ${currentVersion} -> ${latest.version}${guardRes.titleSuffix}${watchNote} [check.sh PASS]`)
					summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | Ready for PR${guardRes.titleSuffix} |`)
				}
				continue
			}

			if (!checkRes.ok) {
				fs.writeFileSync(edits.composePath, edits.oldCompose)
				fs.writeFileSync(edits.manifestPath, edits.oldManifest)
				console.error(`::error title=${app.id} update check failed::check.sh failed for ${app.id} ${latest.version}:\n${checkRes.output}`)
				hadFailure = true
				summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | Check failed |`)
				continue
			}

			openOrUpdatePr({app, latest, releaseUrl: edits.releaseUrl, guardRes, diffInfo, checkOutput: checkRes.output, coolingDown})
			summary.push(`| \`${app.id}\` | \`${currentVersion}\` | \`${latest.version}\` | PR opened/updated${guardRes.titleSuffix} |`)
		} catch (err) {
			console.error(`[ERR]  ${app.id}: ${err.message}`)
			hadFailure = true
			summary.push(`| \`${app.id}\` | \`${currentVersion}\` | ? | Error: ${err.message} |`)
		}
	}

	if (process.env.GITHUB_STEP_SUMMARY && summary.length) {
		fs.appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`## Store App Update Check\n\n| App | Current | Latest | Status |\n| --- | --- | --- | --- |\n${summary.join('\n')}\n`,
		)
	}

	if (hadFailure) process.exit(1)
}

await main()
