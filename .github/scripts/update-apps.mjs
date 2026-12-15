#!/usr/bin/env node
// Unified autoupdate engine for Yakitori's Umbrel App Store.
//
// Usage:
//   node .github/scripts/update-apps.mjs [--dry-run] [--no-merge] [--app <app-id>] [--base <git-ref>]
//                                        [--min-age-days <N>] [--skip-check]
//
// For every app in .github/update-config.json it looks for a newer upstream
// release of the app itself and of each separately released `components`
// image, then builds one commit per app on a rolling `update/<app-id>` branch
// and opens (or refreshes) a pull request.
//
// A plain version bump is merged straight away. The pull request stays open
// for a human only when the update is "held":
//   - check.sh fails (then nothing is pushed at all),
//   - a configured guard fails (e.g. upstream switched PostgreSQL major),
//   - the major version changes (1.x -> 2.x),
//   - an upstream file listed in `holdPaths` (compose example, env template)
//     differs between the shipped and the new release, or cannot be compared;
//     a new setting name counts even when upstream only added it commented out,
//   - the release notes of any release being skipped over mention a breaking
//     change, a migration or upgrade step,
//   - auto-merge is disabled for the app or the whole store.
//
// Safety guarantees:
//   - Never pushes to master directly: every change goes through a pull
//     request, merged by this script only when nothing above holds it.
//   - Enforces a release cooldown (`minAgeDays`, default 3 days) so broken or
//     pulled releases have time to disappear before they ship.
//   - Verifies every image via OCI Registry v2 (always requires linux/amd64;
//     linux/arm64 only when requireArm64 is true).
//   - Never force-pushes over commits a person added to an update branch.
//   - Handles `<upstream>-umbrel.N` suffixes without downgrading, and bumps
//     `-umbrel.N` when only a component image changes.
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
const REPO_SLUG = process.env.GITHUB_REPOSITORY || 'Oni-giri/yakitoris-app-store'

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
	const opts = {dryRun: false, noMerge: false, app: '', base: 'origin/master', skipCheck: false, minAgeDays: null}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (a === '--dry-run') opts.dryRun = true
		else if (a === '--no-merge') opts.noMerge = true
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

// --- Versions ----------------------------------------------------------------

// Compare version strings such as 1.26.0, 0.167.20, 1.0.3b8, 0.2.2-rc.5, 0.6.0-umbrel.1.
function parseVersion(raw) {
	const clean = String(raw).replace(/^v/, '')
	const m = clean.match(/^(\d+(?:\.\d+)*)(.*)$/)
	if (!m) return {nums: [], pre: clean}
	return {nums: m[1].split('.').map(Number), pre: m[2] || ''}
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
	// A -umbrel.N patch suffix is newer than the bare base.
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

// 1.4.2 -> 1.4.2-umbrel.1, 1.4.2-umbrel.3 -> 1.4.2-umbrel.4
function bumpUmbrelSuffix(version) {
	const m = version.match(/^(.*)-umbrel\.(\d+)$/)
	return m ? `${m[1]}-umbrel.${Number(m[2]) + 1}` : `${version}-umbrel.1`
}

function majorOf(version) {
	return parseVersion(stripUmbrelSuffix(version)).nums[0] ?? 0
}

// --- HTTP --------------------------------------------------------------------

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

// Returns the body, null on 404, and throws on anything else.
async function fetchTextOrNull(url, headers = {}) {
	const res = await fetch(url, {
		headers: {'User-Agent': 'yakitoris-app-store-updater', ...headers},
		redirect: 'follow',
		signal: AbortSignal.timeout(TIMEOUT_MS),
	})
	if (res.status === 404) return null
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
	return res.text()
}

function ghHeaders() {
	const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
	const h = {Accept: 'application/vnd.github+json'}
	if (token) h.Authorization = `Bearer ${token}`
	return h
}

// --- Release sources ---------------------------------------------------------

async function resolveGithubReleaseCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const releases = await fetchJson(`https://api.github.com/repos/${source.repo}/releases?per_page=50`, ghHeaders())
	const candidates = []
	for (const r of releases) {
		if (r.draft) continue
		if (r.prerelease && !source.includePrereleases) continue
		const m = re.exec(r.tag_name)
		if (m) candidates.push({ref: r.tag_name, version: m[1], publishedAt: r.published_at || r.created_at || null, notes: r.body ?? ''})
	}
	return candidates
}

async function resolveGithubTagCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const tags = await fetchJson(`https://api.github.com/repos/${source.repo}/tags?per_page=100`, ghHeaders())
	const candidates = []
	for (const t of tags) {
		const m = re.exec(t.name)
		if (m) candidates.push({ref: t.name, version: m[1], publishedAt: null, commitUrl: t.commit?.url || null})
	}
	return candidates
}

async function resolveGitlabReleaseCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const encoded = encodeURIComponent(source.repo)
	const releases = await fetchJson(`https://gitlab.com/api/v4/projects/${encoded}/releases?per_page=20`)
	const candidates = []
	for (const r of releases) {
		const m = re.exec(r.tag_name)
		if (m) candidates.push({ref: r.tag_name, version: m[1], publishedAt: r.released_at || r.created_at || null, notes: r.description ?? ''})
	}
	return candidates
}

// Tags of any OCI registry (GHCR, Docker Hub, ...). `repo` is an image repo
// such as `oni-giri/artex` (GHCR, for backwards compatibility with
// `ghcr-tag`) or `docker.io/getmaxun/maxun-browser`.
async function resolveRegistryTagCandidates(source) {
	const re = new RegExp(source.tagPattern)
	const image = source.type === 'ghcr-tag' ? `ghcr.io/${source.repo}` : source.repo
	const img = parseImageRepo(image)
	const {res} = await registryGet(`https://${img.apiHost}/v2/${img.repository}/tags/list?n=1000`, 'application/json')
	if (!res.ok) throw new Error(`Registry HTTP ${res.status} listing tags of ${image}`)
	const data = await res.json()
	const candidates = []
	for (const t of data.tags ?? []) {
		const m = re.exec(t)
		if (m) candidates.push({ref: t, version: m[1], publishedAt: null, image})
	}
	return candidates
}

async function resolveSourceCandidates(source) {
	let candidates
	switch (source.type) {
		case 'github-release':
			candidates = await resolveGithubReleaseCandidates(source)
			break
		case 'github-tag':
			candidates = await resolveGithubTagCandidates(source)
			break
		case 'gitlab-release':
			candidates = await resolveGitlabReleaseCandidates(source)
			break
		case 'ghcr-tag':
		case 'registry-tag':
			candidates = await resolveRegistryTagCandidates(source)
			break
		default:
			throw new Error(`Unsupported source type: ${source.type}`)
	}
	candidates.sort((x, y) => compareVersions(y.version, x.version))
	return candidates
}

async function resolveImageCreatedAt(image, tag) {
	const img = parseImageRepo(image)
	const base = `https://${img.apiHost}/v2/${img.repository}`
	const {res, bearer} = await registryGet(`${base}/manifests/${tag}`, [...INDEX_TYPES, ...SINGLE_TYPES].join(', '))
	if (!res.ok) return null
	const body = await res.json()
	if (body.annotations?.['org.opencontainers.image.created']) return body.annotations['org.opencontainers.image.created']
	let configDigest = body.config?.digest ?? null
	if (!configDigest && Array.isArray(body.manifests)) {
		const target =
			body.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64') ??
			body.manifests.find((m) => m.platform?.os && m.platform?.os !== 'unknown')
		if (target?.annotations?.['org.opencontainers.image.created']) return target.annotations['org.opencontainers.image.created']
		if (target?.digest) {
			const {res: mRes} = await registryGet(`${base}/manifests/${target.digest}`, SINGLE_TYPES.join(', '), bearer)
			if (mRes.ok) {
				const mBody = await mRes.json()
				if (mBody.annotations?.['org.opencontainers.image.created']) return mBody.annotations['org.opencontainers.image.created']
				configDigest = mBody.config?.digest ?? null
			}
		}
	}
	if (!configDigest) return null
	const {res: cfgRes} = await registryGet(`${base}/blobs/${configDigest}`, 'application/octet-stream', bearer)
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
	if (candidate.image) {
		candidate.publishedAt = await resolveImageCreatedAt(candidate.image, candidate.ref)
		return candidate.publishedAt
	}
	return null
}

function formatUtcTimestamp(ms) {
	return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

// Pick the newest candidate strictly newer than compareCurrent whose release
// timestamp is at least minAgeDays old. Also reports the newest candidate that
// is still soaking, for logs and PR bodies.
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
				coolingDown = {candidate: c, reason: `${ageDays}d / ${minAgeDays}d cooldown (ready ${formatUtcTimestamp(publishedMs + minAgeMs)})`}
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
	return {display: repo, apiHost: registry === 'docker.io' ? 'registry-1.docker.io' : registry, repository}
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
	let failed = false
	for (const g of app.guards ?? []) {
		if (g.type !== 'regexFileMatch') {
			failed = true
			titleSuffix += ' (guard could not run)'
			notes.push(`⚠️ Unknown guard type \`${g.type}\`; this updater cannot run it.`)
			continue
		}
		const url = g.url.replaceAll('{ref}', latest.ref).replaceAll('{version}', latest.version)
		const res = await fetch(url, {headers: {'User-Agent': 'yakitoris-app-store-updater'}, signal: AbortSignal.timeout(TIMEOUT_MS)})
		if (!res.ok) {
			// A guard that cannot run must not let the update through unseen.
			failed = true
			titleSuffix += ' (guard could not run)'
			notes.push(`⚠️ Guard could not fetch \`${url}\` (HTTP ${res.status}).`)
			continue
		}
		const text = await res.text()
		const matches = [...new Set([...text.matchAll(new RegExp(g.pattern, 'g'))].map((m) => m[1]))].sort()
		const found = matches.length ? matches.join(',') : 'unknown'
		if (found === g.expect) {
			notes.push(g.okNote.replaceAll('{found}', found))
		} else {
			failed = true
			titleSuffix += g.failTitleSuffix.replaceAll('{found}', found)
			notes.push(g.failNote.replaceAll('{found}', found))
		}
	}
	return {notes, titleSuffix, failed}
}

// The shipped release's tag, inferred from the new tag's shape:
// v1.2.4 + 1.2.3 -> v1.2.3, n8n@3.5.6 + 3.4.3 -> n8n@3.4.3, core/v0.17.0 -> core/v0.16.0.
function inferOldRef(latestRef, currentUpstream) {
	const ver = latestRef.match(/[0-9]+\.[0-9]+\.[0-9]+(?:[A-Za-z0-9.-]*)?/)?.[0]
	if (!ver) return null
	const oldRef = latestRef.replace(ver, currentUpstream)
	return oldRef === latestRef ? null : oldRef
}

function gitHost(source) {
	if (source.type === 'github-release' || source.type === 'github-tag') return 'github'
	if (source.type === 'gitlab-release') return 'gitlab'
	return null
}

function rawUrl(source, ref, file) {
	if (gitHost(source) === 'github') return `https://raw.githubusercontent.com/${source.repo}/${ref}/${file}`
	return `https://gitlab.com/${source.repo}/-/raw/${ref}/${file}`
}

async function tagExists(source, ref) {
	try {
		if (gitHost(source) === 'github') {
			await fetchJson(`https://api.github.com/repos/${source.repo}/git/ref/tags/${encodeURIComponent(ref)}`, ghHeaders())
		} else {
			await fetchJson(`https://gitlab.com/api/v4/projects/${encodeURIComponent(source.repo)}/repository/tags/${encodeURIComponent(ref)}`)
		}
		return true
	} catch {
		return false
	}
}

// What a deployment file means, minus what changes every release anyway: the
// release's own version number (upstream compose files usually pin their own
// image tag), comments and blank lines.
function normalizeDeploymentFile(text, version) {
	if (text === null) return null
	return text
		.replaceAll(version, '{version}')
		.split('\n')
		.map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd())
		.filter((l) => l.trim() !== '')
		.join('\n')
}

// --- Deterministic review checks ----------------------------------------------
// Plain-code answers to "what would a reviewer look for in this upstream
// change?". They only ever add holds or explain them.

// Setting names an env template or compose file mentions, including
// commented-out ones (`# AUTH_ENABLED=false`): a new commented option is often
// how upstream documents a new security or data setting.
function settingNames(text) {
	const names = new Set()
	for (const line of text.split('\n')) {
		const m = line.match(/^\s*(?:#+\s*)?(?:export\s+)?(?:-\s*)?["']?([A-Z][A-Z0-9_]{2,})["']?\s*[=:]/)
		if (m) names.add(m[1])
		for (const ref of line.matchAll(/\$\{([A-Z][A-Z0-9_]{2,})/g)) names.add(ref[1])
	}
	return names
}

// Service names under a compose file's `services:` key, whatever the indent.
function serviceNames(text) {
	const lines = text.split('\n')
	const start = lines.findIndex((l) => /^services:\s*(#.*)?$/.test(l))
	if (start === -1) return null
	const names = new Set()
	let indent = null
	for (const line of lines.slice(start + 1)) {
		if (!line.trim() || line.trim().startsWith('#')) continue
		const lead = line.match(/^ */)[0].length
		if (lead === 0) break
		indent ??= lead
		const m = lead === indent && line.match(/^\s*["']?([A-Za-z0-9._-]+)["']?:\s*(#.*)?$/)
		if (m) names.add(m[1])
	}
	return names
}

// image repo -> tag for every `image:` line.
function imageTags(text) {
	const out = new Map()
	for (const m of text.matchAll(/^\s*image:\s*["']?([^\s"'@]+?):([^\s"'@]+)/gm)) out.set(m[1], m[2])
	return out
}

const leadingMajor = (tag) => tag.match(/^v?(\d+)/)?.[1] ?? null

// What changed in one upstream deployment file, in reviewer terms.
// `holds` are reasons to stop on their own; `details` explain a diff.
function analyzeDeploymentChange(before, after) {
	const holds = []
	const details = []
	const oldNames = settingNames(before)
	const newNames = settingNames(after)
	const added = [...newNames].filter((n) => !oldNames.has(n)).sort()
	const removed = [...oldNames].filter((n) => !newNames.has(n)).sort()
	if (added.length) holds.push(`new settings ${added.map((n) => `\`${n}\``).join(', ')}`)
	if (removed.length) details.push(`removed settings ${removed.map((n) => `\`${n}\``).join(', ')}`)
	const oldSvc = serviceNames(before)
	const newSvc = serviceNames(after)
	if (oldSvc && newSvc) {
		const addedSvc = [...newSvc].filter((n) => !oldSvc.has(n))
		const removedSvc = [...oldSvc].filter((n) => !newSvc.has(n))
		if (addedSvc.length) details.push(`new services ${addedSvc.map((n) => `\`${n}\``).join(', ')}`)
		if (removedSvc.length) details.push(`removed services ${removedSvc.map((n) => `\`${n}\``).join(', ')}`)
	}
	const oldImages = imageTags(before)
	for (const [repo, tag] of imageTags(after)) {
		const was = oldImages.get(repo)
		if (!was) continue
		const a = leadingMajor(was)
		const b = leadingMajor(tag)
		if (a && b && a !== b) details.push(`\`${repo}\` major ${a} → ${b}`)
	}
	return {holds, details}
}

// Lines of the release notes, for every release being skipped over, that
// announce something a plain bump must not ship unseen.
const RELEASE_NOTE_FLAGS = [
	/\bBREAKING\b/,
	/(?<!non[- ])(?<!no )\bbreaking changes?\b/i,
	/\bmigration (guide|required|needed|steps?|instructions)\b/i,
	/\bmanual(ly)? (migration|intervention|steps?|action|upgrade)\b/i,
	/\b(before|when) upgrading\b/i,
	/\bupgrade (guide|instructions|notes)\b/i,
	/\baction required\b/i,
]

function releaseNoteFlags(releases) {
	const flags = []
	for (const r of releases) {
		for (const raw of (r.notes ?? '').split('\n')) {
			const line = raw.trim()
			if (line && RELEASE_NOTE_FLAGS.some((re) => re.test(line))) flags.push({ref: r.ref, line: line.slice(0, 200)})
		}
	}
	return flags
}

// Compares each `holdPaths` file between the shipped tag and the new tag.
// Returns {changed: [...], details: {file: [..]}, unknown: reason|null}.
async function heldFilesChanged(track, oldRef, newRef, oldVersion, newVersion) {
	const holdPaths = track.holdPaths ?? []
	const details = {}
	if (!holdPaths.length) return {changed: [], details, unknown: null}
	if (!gitHost(track.source)) return {changed: [], details, unknown: null}
	if (!oldRef) return {changed: [], details, unknown: 'could not infer the shipped upstream tag'}
	if (!(await tagExists(track.source, oldRef))) return {changed: [], details, unknown: `shipped upstream tag \`${oldRef}\` not found`}
	const changed = []
	const missing = []
	try {
		for (const file of holdPaths) {
			const [before, after] = await Promise.all([
				fetchTextOrNull(rawUrl(track.source, oldRef, file)),
				fetchTextOrNull(rawUrl(track.source, newRef, file)),
			])
			// Missing at both tags means the config points at the wrong file, so
			// nothing is being watched: treat it as "cannot compare", not "unchanged".
			if (before === null && after === null) {
				missing.push(file)
				continue
			}
			const analysis = before !== null && after !== null ? analyzeDeploymentChange(before, after) : {holds: [], details: []}
			const differs = normalizeDeploymentFile(before, oldVersion) !== normalizeDeploymentFile(after, newVersion)
			// New commented-out settings do not survive normalization; still hold.
			if (differs || analysis.holds.length) changed.push(file)
			const notes = [...analysis.holds, ...analysis.details]
			if (before === null) notes.push('file is new upstream')
			if (after === null) notes.push('file was removed upstream')
			if (notes.length) details[file] = notes
		}
	} catch (err) {
		return {changed, details, unknown: `could not compare upstream files (${err.message})`}
	}
	if (missing.length) {
		return {changed, details, unknown: `\`holdPaths\` not found upstream at either tag: ${missing.map((f) => `\`${f}\``).join(', ')}`}
	}
	return {changed, details, unknown: null}
}

// Informational: which `watchPaths` changed upstream (GitHub compare API,
// capped at 300 files by GitHub, so never used to decide anything).
async function watchedFilesChanged(track, oldRef, newRef) {
	const host = gitHost(track.source)
	if (!host || !oldRef) return {compareUrl: null, changed: []}
	if (host === 'gitlab') {
		return {compareUrl: `https://gitlab.com/${track.source.repo}/-/compare/${oldRef}...${newRef}`, changed: []}
	}
	const compareUrl = `https://github.com/${track.source.repo}/compare/${oldRef}...${newRef}`
	if (!track.watchPaths?.length) return {compareUrl, changed: []}
	try {
		const data = await fetchJson(
			`https://api.github.com/repos/${track.source.repo}/compare/${encodeURIComponent(oldRef)}...${encodeURIComponent(newRef)}`,
			ghHeaders(),
		)
		const changed = (data.files ?? []).map((f) => f.filename).filter((name) => track.watchPaths.some((p) => name.includes(p)))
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
	const after = yamlText.slice(idx + 'services:'.length)
	const nextTop = after.search(/\n[A-Za-z][A-Za-z0-9_]*:/)
	const slice = nextTop === -1 ? after : after.slice(0, nextTop)
	return [...slice.matchAll(/^  ([a-z][a-z0-9_-]*):$/gm)].map((m) => m[1])
}

// `image: repo:tag[@digest]`, or a lockstep env var such as
// `BROWSERPIER_BROWSER_IMAGE: repo:tag[@digest]` when `envVar` is set.
function imageLineRe(spec) {
	const key = spec.envVar ? escapeRegExp(spec.envVar) : 'image'
	return new RegExp(
		`^([ \\t]*${key}:[ \\t]*["']?)${escapeRegExp(spec.repo)}:([^\\s@"']+)(?:@sha256:[a-f0-9]{64})?(["']?[ \\t]*)$`,
		'gm',
	)
}

function pinImages(compose, images, resolved, appId) {
	let out = compose
	for (let i = 0; i < images.length; i++) {
		const spec = images[i]
		const tagRe = spec.matchTagPattern ? new RegExp(spec.matchTagPattern) : null
		let matched = 0
		out = out.replace(imageLineRe(spec), (full, prefix, oldTag, suffix) => {
			if (tagRe && !tagRe.test(oldTag)) return full
			matched++
			return `${prefix}${resolved[i].ref}${suffix}`
		})
		if (matched !== spec.expectedCount) {
			throw new Error(`${appId}: expected ${spec.expectedCount} ${spec.envVar || 'image'} ref(s) for ${spec.repo}, matched ${matched}`)
		}
	}
	return out
}

// Current version of a component, read back from its first image's tag.
function componentCurrentVersion(compose, comp, appId) {
	const spec = comp.images[0]
	const m = imageLineRe(spec).exec(compose)
	if (!m) throw new Error(`${appId}: component ${comp.name}: no ${spec.repo} reference in docker-compose.yml`)
	const tplRe = new RegExp(`^${escapeRegExp(spec.tagTemplate).replace('\\{version\\}', '(.+)')}$`)
	const v = tplRe.exec(m[2])
	if (!v) throw new Error(`${appId}: component ${comp.name}: tag ${m[2]} does not match ${spec.tagTemplate}`)
	return v[1]
}

async function updateAssetUrls(app, manifest, oldBase, latest) {
	if (!app.assetsRepo) return manifest
	const assetRe = new RegExp(
		`https://raw\\.githubusercontent\\.com/${escapeRegExp(app.assetsRepo)}/(?:v?${escapeRegExp(oldBase)}|core/v${escapeRegExp(oldBase)})/(\\S+)`,
		'g',
	)
	const assetPaths = [...new Set([...manifest.matchAll(assetRe)].map((m) => m[1]))]
	if (!assetPaths.length) return manifest
	const checks = await Promise.all(assetPaths.map((p) => headOk(`https://raw.githubusercontent.com/${app.assetsRepo}/${latest.ref}/${p}`)))
	if (!checks.every(Boolean)) {
		console.log(`  [${app.id}] Some icon/gallery assets missing at ${latest.ref}; keeping previous URLs`)
		return manifest
	}
	return manifest.replace(assetRe, (_, relPath) => `https://raw.githubusercontent.com/${app.assetsRepo}/${latest.ref}/${relPath}`)
}

function releaseUrlFor(track, latest) {
	if (track.releaseUrlTemplate) {
		return track.releaseUrlTemplate.replaceAll('{ref}', latest.ref).replaceAll('{version}', latest.version)
	}
	if (gitHost(track.source) === 'gitlab') return `https://gitlab.com/${track.source.repo}/-/releases/${latest.ref}`
	if (gitHost(track.source) === 'github') return `https://github.com/${track.source.repo}/releases/tag/${latest.ref}`
	return null
}

// --- Per-track evaluation ----------------------------------------------------

// A track is the app itself or one of its components: a release source plus
// the images that follow it.
async function evaluateTrack(track, currentVersion, compareCurrent, minAgeDays, requireArm64) {
	const candidates = await resolveSourceCandidates(track.source)
	if (!candidates.length) return {state: 'none'}
	const {eligible: latest, newest, coolingDown} = await selectEligibleCandidate(track.source, candidates, compareCurrent, minAgeDays)
	if (!latest) {
		if (coolingDown) return {state: 'cooling', coolingDown}
		return {state: 'current', newest}
	}
	const resolvedImages = []
	for (const spec of track.images) {
		const tag = spec.tagTemplate.replaceAll('{version}', latest.version).replaceAll('{ref}', latest.ref)
		const info = await inspectImage(spec.repo, tag, requireArm64)
		if (!info.found) return {state: 'waiting', latest, reason: info.reason}
		resolvedImages.push(info)
	}
	const shipped = stripUmbrelSuffix(currentVersion)
	const oldRef = inferOldRef(latest.ref, shipped)
	const [held, watched] = await Promise.all([
		heldFilesChanged(track, oldRef, latest.ref, shipped, latest.version),
		watchedFilesChanged(track, oldRef, latest.ref),
	])
	const skipped = candidates.filter((c) => compareVersions(c.version, compareCurrent) > 0 && compareVersions(c.version, latest.version) <= 0)
	const noteFlags = releaseNoteFlags(skipped)
	return {state: 'ready', latest, resolvedImages, coolingDown, held, watched, noteFlags, releaseUrl: releaseUrlFor(track, latest)}
}

// --- Git / GitHub ------------------------------------------------------------

function runStoreChecker(appId, baseRef) {
	const res = spawnSync(CHECK_SH, [appId, '--check-images', '--check-urls', '--base', baseRef], {cwd: ROOT, encoding: 'utf8', env: process.env})
	return {ok: res.status === 0, output: (res.stdout || '') + (res.stderr || '')}
}

function git(args, opts = {}) {
	return execFileSync('git', args, {cwd: ROOT, encoding: 'utf8', ...opts}).trim()
}

function gh(args) {
	return spawnSync('gh', args, {cwd: ROOT, encoding: 'utf8'})
}

function remoteBranchVersion(branch, appId) {
	try {
		execFileSync('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {cwd: ROOT, stdio: 'ignore'})
		const mf = git(['show', `refs/remotes/origin/${branch}:${appId}/umbrel-app.yml`])
		return mf.match(/^version:\s*["']?([^"'\n]+)["']?\s*$/m)?.[1] ?? null
	} catch {
		return null
	}
}

// A pull request for exactly this update that a human closed without merging
// is a rejection: never reopen or auto-merge it.
function rejectedPr(branch, title) {
	const res = gh(['pr', 'list', '--head', branch, '--state', 'closed', '--json', 'number,title,mergedAt', '--limit', '100'])
	// Unknown is not "not rejected": stop rather than reopen a rejected update.
	if (res.status !== 0) throw new Error(`could not list closed PRs for ${branch}: ${res.stderr.trim()}`)
	return JSON.parse(res.stdout || '[]').find((p) => !p.mergedAt && p.title === title) ?? null
}

// The updater writes exactly one commit on top of the base branch. Anything
// else on `update/<app-id>` was pushed by a person; never force-push over it.
function manualCommitsOn(branch, appId, baseRef) {
	try {
		execFileSync('git', ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {cwd: ROOT, stdio: 'ignore'})
	} catch {
		return false // no such branch
	}
	const subjects = git(['log', '--format=%s', `${baseRef}..refs/remotes/origin/${branch}`]).split('\n').filter(Boolean)
	return subjects.length > 1 || subjects.some((s) => !s.startsWith(`${appId}: update to `))
}

function openPrNumber(branch) {
	const res = gh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--jq', '.[0].number'])
	return res.status === 0 ? res.stdout.trim() : ''
}

function pushAndOpenPr({appId, title, body, startRef, baseBranch}) {
	const branch = `update/${appId}`
	git(['config', 'user.name', 'yakitori'])
	git(['config', 'user.email', '89288375+Oni-giri@users.noreply.github.com'])
	try {
		git(['checkout', '-B', branch, startRef])
		git(['add', appId])
		git(['commit', '-m', title])
		git(['push', '--force', 'origin', `${branch}:${branch}`])
		const headSha = git(['rev-parse', 'HEAD'])

		let prNum = openPrNumber(branch)
		if (prNum) {
			const edit = gh(['pr', 'edit', prNum, '--title', title, '--body', body])
			if (edit.status !== 0) console.log(`::warning::Failed to update PR #${prNum}: ${edit.stderr}`)
			else console.log(`  [${appId}] Updated PR #${prNum}`)
		} else {
			const create = gh(['pr', 'create', '--base', baseBranch, '--head', branch, '--title', title, '--body', body])
			if (create.status !== 0) {
				console.log(
					`::warning title=Pull request not created::Pushed ${branch}, but gh pr create failed (enable Settings > Actions > General > Allow GitHub Actions to create and approve pull requests): ${create.stderr}`,
				)
				return {prNum: '', headSha}
			}
			prNum = create.stdout.trim().match(/\/pull\/(\d+)/)?.[1] ?? ''
			console.log(`  [${appId}] Opened PR: ${create.stdout.trim()}`)
		}
		return {prNum, headSha, branch}
	} finally {
		// Always return cleanly to the base commit for the next app in the loop.
		git(['checkout', '--force', '--detach', startRef])
	}
}

// Rebase-merge keeps the commit authored by yakitori and history linear.
// `sha` makes GitHub refuse the merge if the branch moved since we pushed.
// A fresh PR can be refused for a few seconds while GitHub computes whether it
// is mergeable, hence the retries.
async function mergePr({appId, prNum, headSha, branch}) {
	let merge
	for (let attempt = 1; attempt <= 4; attempt++) {
		merge = gh(['api', '-X', 'PUT', `repos/${REPO_SLUG}/pulls/${prNum}/merge`, '-f', 'merge_method=rebase', '-f', `sha=${headSha}`])
		if (merge.status === 0 || attempt === 4) break
		await new Promise((r) => setTimeout(r, attempt * 5000))
	}
	if (merge.status !== 0) {
		console.log(`::warning title=${appId} auto-merge failed::PR #${prNum} left open: ${merge.stderr || merge.stdout}`)
		return false
	}
	console.log(`  [${appId}] Merged PR #${prNum}`)
	gh(['api', '-X', 'DELETE', `repos/${REPO_SLUG}/git/refs/heads/${branch}`])
	return true
}

// --- Main --------------------------------------------------------------------

function trackLabel(app, comp) {
	return comp ? comp.name : app.name
}

async function main() {
	const opts = parseArgs(process.argv.slice(2))
	const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
	const defaultMinAgeDays = Number.isFinite(Number(config.minAgeDays)) ? Number(config.minAgeDays) : 0
	const storeAutoMerge = config.autoMerge !== false && !opts.noMerge
	const apps = opts.app ? config.apps.filter((a) => a.id === opts.app) : config.apps
	if (!apps.length) throw new Error(`No matching app in ${CONFIG_PATH} for --app=${opts.app}`)
	// Skipping the cooldown is for one urgent fix, never for the whole store.
	if (opts.minAgeDays !== null && opts.minAgeDays < defaultMinAgeDays && !opts.app) {
		throw new Error(`--min-age-days below the store default (${defaultMinAgeDays}) needs --app`)
	}

	// Build every update on the current tip of the base branch, and compare
	// version bumps against it, not against a stale local ref.
	const baseMatch = opts.base.match(/^origin\/(.+)$/)
	if (baseMatch) git(['fetch', '--quiet', 'origin', `+refs/heads/${baseMatch[1]}:refs/remotes/origin/${baseMatch[1]}`])
	if (!opts.dryRun && git(['rev-parse', 'HEAD']) !== git(['rev-parse', opts.base])) {
		// In CI the base may have moved since the run was triggered; locally,
		// never switch the user's checkout.
		if (!process.env.GITHUB_ACTIONS) throw new Error(`HEAD is not ${opts.base}; check out ${opts.base} before running without --dry-run`)
		git(['checkout', '--quiet', '--detach', opts.base])
	}
	const startRef = git(['rev-parse', 'HEAD'])
	const baseBranch = baseMatch?.[1] ?? 'master'
	const summary = []
	let hadFailure = false
	const row = (id, cur, next, status) => summary.push(`| \`${id}\` | \`${cur}\` | \`${next}\` | ${status} |`)

	for (const app of apps) {
		const appDir = path.join(ROOT, app.id)
		const manifestPath = path.join(appDir, 'umbrel-app.yml')
		const composePath = path.join(appDir, 'docker-compose.yml')
		if (!fs.existsSync(manifestPath)) {
			console.log(`[SKIP] ${app.id}: directory not present in this checkout`)
			continue
		}
		const oldManifest = fs.readFileSync(manifestPath, 'utf8')
		const oldCompose = fs.readFileSync(composePath, 'utf8')
		const currentVersion = oldManifest.match(/^version:\s*["']?([^"'\n]+)["']?\s*$/m)?.[1]
		if (!currentVersion) {
			console.error(`[FAIL] ${app.id}: could not parse version from umbrel-app.yml`)
			hadFailure = true
			continue
		}
		const minAgeDays = (track) =>
			opts.minAgeDays !== null
				? opts.minAgeDays
				: Number.isFinite(Number(track.minAgeDays))
					? Number(track.minAgeDays)
					: Number.isFinite(Number(app.minAgeDays))
						? Number(app.minAgeDays)
						: defaultMinAgeDays

		try {
			// 1. Evaluate the app itself, then each separately released component.
			const changes = [] // {comp, from, result}
			const status = []

			// For wrapper apps whose image tag itself carries -umbrel.N (e.g. artex), compare the full string.
			const compareCurrent = app.source.tagPattern.includes('-umbrel') ? currentVersion : stripUmbrelSuffix(currentVersion)
			const main = await evaluateTrack(app, currentVersion, compareCurrent, minAgeDays(app), app.requireArm64)
			let notice = ''
			if (app.upstreamNotice) {
				const up = (await resolveSourceCandidates(app.upstreamNotice).catch(() => []))[0]
				if (up && compareVersions(up.version, stripUmbrelSuffix(currentVersion)) > 0) {
					notice = ` (upstream ${app.upstreamNotice.repo} at ${up.ref}: wrapper rebuild needed)`
				}
			}
			if (main.state === 'ready') changes.push({comp: null, from: stripUmbrelSuffix(currentVersion), result: main})
			else if (main.state === 'cooling') status.push(`${app.name} ${main.coolingDown.candidate.version} cooling down (${main.coolingDown.reason})`)
			else if (main.state === 'waiting') status.push(`${app.name} ${main.latest.version} waiting: ${main.reason}`)
			else if (main.state === 'current') status.push(`${app.name} current (latest=${main.newest.version})${notice}`)
			else status.push(`${app.name}: no matching upstream release found`)

			for (const comp of app.components ?? []) {
				const from = componentCurrentVersion(oldCompose, comp, app.id)
				const res = await evaluateTrack(comp, from, from, minAgeDays(comp), comp.requireArm64 ?? app.requireArm64)
				if (res.state === 'ready') changes.push({comp, from, result: res})
				else if (res.state === 'cooling') status.push(`${comp.name} ${res.coolingDown.candidate.version} cooling down (${res.coolingDown.reason})`)
				else if (res.state === 'waiting') status.push(`${comp.name} ${res.latest.version} waiting: ${res.reason}`)
				else if (res.state === 'current') status.push(`${comp.name} current (${from})`)
			}

			if (!changes.length) {
				console.log(`[OK]   ${app.id} ${currentVersion}: ${status.join('; ')}`)
				row(app.id, currentVersion, currentVersion, status.join('; '))
				continue
			}

			// 2. New package version: the upstream version when the app itself moves,
			//    otherwise a -umbrel.N bump for a component-only update.
			const mainChange = changes.find((c) => !c.comp)
			const newVersion = mainChange ? mainChange.result.latest.version : bumpUmbrelSuffix(currentVersion)
			const title = `${app.id}: update to ${newVersion}`

			// 3. Decide whether a human has to look at it.
			const holds = []
			const notes = []
			let titleSuffix = ''
			if (mainChange) {
				const guardRes = await runGuards(app, mainChange.result.latest)
				notes.push(...guardRes.notes)
				titleSuffix = guardRes.titleSuffix
				if (guardRes.failed) holds.push('a guard failed (see above)')
			}
			for (const c of changes) {
				const label = trackLabel(app, c.comp)
				const to = c.result.latest.version
				if (majorOf(c.from) !== majorOf(to)) holds.push(`${label} changes major version (${c.from} → ${to})`)
				if (c.result.held.unknown) holds.push(`${label}: ${c.result.held.unknown}`)
				if (c.result.held.changed.length) {
					const files = c.result.held.changed.map((f) => {
						const d = c.result.held.details[f]
						return d?.length ? `\`${f}\` (${d.join('; ')})` : `\`${f}\``
					})
					holds.push(`${label} changed upstream deployment files: ${files.join(', ')}`)
				}
				if (c.result.noteFlags.length) {
					const shown = c.result.noteFlags.slice(0, 5).map((f) => `\`${f.ref}\`: “${f.line.replaceAll('`', "'")}”`)
					const more = c.result.noteFlags.length > 5 ? ` (+${c.result.noteFlags.length - 5} more)` : ''
					holds.push(`${label} release notes flag an upgrade step:\n  - ${shown.join('\n  - ')}${more}`)
				}
			}
			if (!storeAutoMerge) holds.push('auto-merge is disabled for this run')
			else if (app.autoMerge === false) holds.push('auto-merge is disabled for this app (`autoMerge: false`)')

			// 4. Edit the package.
			let newCompose = oldCompose
			for (const c of changes) {
				const images = c.comp ? c.comp.images : app.images
				newCompose = pinImages(newCompose, images, c.result.resolvedImages, app.id)
			}
			let newManifest = oldManifest
			if (mainChange) {
				const oldBase = stripUmbrelSuffix(currentVersion)
				const lines = newCompose.split('\n')
				if (lines[0]?.startsWith('#') && lines[0].includes(oldBase)) {
					lines[0] = lines[0].replace(oldBase, mainChange.result.latest.version)
					newCompose = lines.join('\n')
				}
				newManifest = await updateAssetUrls(app, newManifest, oldBase, mainChange.result.latest)
			}
			let verMatched = 0
			newManifest = newManifest.replace(/^version:\s*["']?[^"'\n]+["']?\s*$/m, () => {
				verMatched++
				return `version: "${newVersion}"`
			})
			if (verMatched !== 1) throw new Error(`${app.id}: expected 1 version line in umbrel-app.yml, matched ${verMatched}`)

			const noteLines = changes.map((c) => {
				const url = c.result.releaseUrl ? ` See what changed upstream: ${c.result.releaseUrl}` : ''
				return c.comp
					? `Updates the bundled ${c.comp.name} to ${c.result.latest.version}.${url}`
					: `Updates ${app.name} to ${c.result.latest.version}.${url}`
			})
			// Replace releaseNotes whether it's `releaseNotes: ""` or a multi-paragraph `>-` block.
			// Never uses the /s flag, so it cannot eat subsequent top-level keys.
			let rnMatched = 0
			newManifest = newManifest.replace(/^releaseNotes:.*\n(?:(?:  .*)?\n)*/m, () => {
				rnMatched++
				return `releaseNotes: >-\n${noteLines.map((l) => `  ${l}`).join('\n\n')}\n`
			})
			if (rnMatched !== 1) throw new Error(`${app.id}: expected 1 releaseNotes field in umbrel-app.yml, matched ${rnMatched}`)

			if (JSON.stringify(topLevelKeys(newManifest)) !== JSON.stringify(topLevelKeys(oldManifest))) {
				throw new Error(`${app.id}: umbrel-app.yml top-level keys changed; aborting`)
			}
			if (JSON.stringify(composeServices(newCompose)) !== JSON.stringify(composeServices(oldCompose))) {
				throw new Error(`${app.id}: docker-compose.yml services changed; aborting`)
			}

			const changeText = changes.map((c) => `${trackLabel(app, c.comp)} ${c.from} → ${c.result.latest.version}`).join(', ')
			const fullTitle = `${title}${titleSuffix}`

			// 5. Skip work that is already done or was rejected.
			if (!opts.dryRun) {
				const rejected = rejectedPr(`update/${app.id}`, fullTitle)
				if (rejected) {
					console.log(`[SKIP] ${app.id}: ${changeText} was rejected in PR #${rejected.number}`)
					row(app.id, currentVersion, newVersion, `Rejected in #${rejected.number}`)
					continue
				}
				if (manualCommitsOn(`update/${app.id}`, app.id, opts.base)) {
					console.log(`::warning title=${app.id}::update/${app.id} has commits the updater did not write; leaving it alone`)
					row(app.id, currentVersion, newVersion, `Skipped: update/${app.id} has manual commits`)
					continue
				}
			}
			// A held PR that already carries this exact update only gets its
			// title and description refreshed; re-pushing would just churn it.
			const openPr = opts.dryRun ? '' : openPrNumber(`update/${app.id}`)
			const alreadyOpen = Boolean(holds.length && openPr && remoteBranchVersion(`update/${app.id}`, app.id) === newVersion)

			// 6. Validate with the store checker.
			fs.writeFileSync(composePath, newCompose)
			fs.writeFileSync(manifestPath, newManifest)
			const checkRes = opts.skipCheck ? {ok: true, output: '(check.sh skipped)'} : runStoreChecker(app.id, opts.base)
			if (opts.dryRun || !checkRes.ok) {
				fs.writeFileSync(composePath, oldCompose)
				fs.writeFileSync(manifestPath, oldManifest)
			}
			if (!checkRes.ok) {
				console.log(`::error title=${app.id} update check failed::check.sh failed for ${app.id} ${newVersion}:%0A${checkRes.output.replaceAll('\n', '%0A')}`)
				console.log(checkRes.output)
				hadFailure = true
				row(app.id, currentVersion, newVersion, 'check.sh failed')
				continue
			}
			const verdict = holds.length ? `hold: ${holds.join('; ')}` : 'auto-merge'
			if (opts.dryRun) {
				console.log(`[PLAN] ${app.id}: ${changeText} -> ${newVersion}${titleSuffix} [check.sh PASS] ${verdict}`)
				row(app.id, currentVersion, newVersion, holds.length ? `Would hold: ${holds.join('; ')}` : 'Would auto-merge')
				continue
			}

			// 7. Pull request, merged straight away unless held.
			const sections = changes.map((c) => {
				const link = c.result.releaseUrl ? `[${c.result.latest.ref}](${c.result.releaseUrl})` : `\`${c.result.latest.ref}\``
				return `Bumps **${trackLabel(app, c.comp)}** ${c.from} → ${link} (pinned image digest${c.result.resolvedImages.length > 1 ? 's' : ''}).`
			})
			sections.unshift(
				holds.length
					? `**Held for review:**\n${holds.map((h) => `- ${h}`).join('\n')}\n\nMerge it by hand once checked, or close it to skip this version.`
					: 'Plain version bump: merged automatically.',
			)
			for (const c of changes) {
				if (c.result.coolingDown) {
					sections.push(`Note: newer ${trackLabel(app, c.comp)} \`${c.result.coolingDown.candidate.version}\` is still soaking (${c.result.coolingDown.reason}).`)
				}
				const w = c.result.watched
				if (w.compareUrl) {
					sections.push(
						w.changed.length
							? `Watched upstream files changed ([compare](${w.compareUrl})):\n${w.changed.slice(0, 15).map((f) => `- \`${f}\``).join('\n')}`
							: `Upstream diff: ${w.compareUrl}`,
					)
				}
			}
			if (notes.length) sections.push(notes.join('\n\n'))
			if (app.reviewNotes) sections.push(`**Review checklist:** ${app.reviewNotes}`)
			sections.push(`Validated with \`check.sh ${app.id} --check-images --check-urls --base origin/master\`:\n\`\`\`text\n${checkRes.output.trim()}\n\`\`\``)

			if (alreadyOpen) {
				const edit = gh(['pr', 'edit', openPr, '--title', fullTitle, '--body', sections.join('\n\n')])
				if (edit.status !== 0) console.log(`::warning::Failed to update PR #${openPr}: ${edit.stderr}`)
				fs.writeFileSync(composePath, oldCompose)
				fs.writeFileSync(manifestPath, oldManifest)
				console.log(`[OPEN] ${app.id}: update/${app.id} already targets ${newVersion}; refreshed PR #${openPr} (held)`)
				row(app.id, currentVersion, newVersion, `Held, PR #${openPr} open: ${holds.join('; ')}`)
				continue
			}
			const pr = pushAndOpenPr({appId: app.id, title: fullTitle, body: sections.join('\n\n'), startRef, baseBranch})
			if (!holds.length && pr.prNum && (await mergePr({appId: app.id, ...pr}))) {
				console.log(`[DONE] ${app.id}: ${changeText} -> ${newVersion} merged`)
				row(app.id, currentVersion, newVersion, `Merged #${pr.prNum}`)
			} else {
				console.log(`[HOLD] ${app.id}: ${changeText} -> ${newVersion} ${verdict}`)
				row(app.id, currentVersion, newVersion, `PR #${pr.prNum || '?'} ${holds.length ? `held: ${holds.join('; ')}` : 'merge failed'}`)
			}
		} catch (err) {
			console.log(`::error title=${app.id}::${err.message}`)
			hadFailure = true
			row(app.id, currentVersion, '?', `Error: ${err.message}`)
			fs.writeFileSync(composePath, oldCompose)
			fs.writeFileSync(manifestPath, oldManifest)
		}
	}

	if (process.env.GITHUB_STEP_SUMMARY && summary.length) {
		fs.appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`## Store App Update Check\n\n| App | Current | Target | Status |\n| --- | --- | --- | --- |\n${summary.join('\n')}\n`,
		)
	}

	if (hadFailure) process.exit(1)
}

await main()
