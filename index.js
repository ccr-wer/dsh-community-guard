/**
 * dsh-community-guard — 社区插件体检
 *
 * Scope: DSH community plugins only (not `@deepseek-ai/*`, not cross-Agent
 * imports converted by xmarket / plugin-bridge — those have their own guard).
 *
 * What it does:
 *   1. Pre-install preview: downloads only the published tarball in memory
 *      (never writes it to disk, never runs scripts), checks 5 host-safety rules.
 *   2. Simple management: enable/disable community bundles or plugin rows, with
 *      a hard guard refusing to touch official bundles or itself.
 *   3. Snapshots & rollback: saves profile package.json / cordis.patch.yml /
 *      pnpm-lock.yaml before every install made through this plugin.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readTarGz } from './lib/tar.js'
import { evaluatePackage } from './lib/checker.js'
import { isCommunityPackage, isOfficialPackage, isCrossAgentBundle } from './lib/scope.js'
import { createSnapshot, listSnapshots, restoreSnapshot } from './lib/snapshots.js'
import { collectThirdPartyPackages, attributeTools, summarizeUsage } from './lib/usage.js'

export const name = 'dsh-community-guard'
export const inject = []

const CHANNEL = 'community-guard'
const MAX_TGZ_BYTES = 32 * 1024 * 1024
const PREVIEW_TTL_MS = 5 * 60 * 1000
const SELF_NAMES = new Set(['dsh-community-guard', 'community-guard'])
const RPC_ENDPOINTS = Object.freeze([
  'status',
  'installed/list',
  'installed/toggle',
  'snapshots/list',
  'snapshots/create',
  'snapshots/restore',
  'usage/list',
  'usage/mute',
  'usage/mark-used',
])

const success = value => ({ ok: true, value })
const failure = (code, message, extra = {}) => ({ ok: false, error: { code, message, details: extra } })
const messageOf = error => (error instanceof Error && error.message !== '' ? error.message : String(error))

function findProfileDir(ctx) {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR
  const profileName = process.env.DSH_PROFILE || 'desktop'
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  void ctx
  return path.join(home, 'profiles', profileName)
}

async function readRuntimeVersion() {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) candidates.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  try {
    const { createRequire } = await import('node:module')
    const req = createRequire(import.meta.url)
    candidates.push(path.join(path.dirname(req.resolve('@deepseek-ai/dsh/package.json')), 'package.json'))
  } catch { /* not resolvable from here */ }
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(await fs.readFile(candidate, 'utf8'))
      if (typeof pkg.version === 'string') return pkg.version
    } catch { /* next */ }
  }
  return '0.3.0-rc.5'
}

async function collectLiveServices(ctx) {
  try {
    if (typeof ctx.get === 'function') {
      // Cordis exposes registered service names on reflect.store under symbols.
      const store = ctx.reflect?.store
      if (store) return Object.getOwnPropertySymbols(store).map(sym => store[sym]?.name).filter(Boolean)
    }
  } catch { /* optional */ }
  return []
}

export function apply(ctx, config = {}) {
  const profileDir = findProfileDir(ctx)
  const storageDir = typeof config.storageDir === 'string' && config.storageDir !== ''
    ? config.storageDir
    : path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'community-guard')
  const configFile = path.join(storageDir, 'config.json')
  const usageFile = path.join(storageDir, 'usage.json')
  let prefs = { mode: config.mode === 'warn' ? 'warn' : 'block' }
  let usageState = {}
  let usageWriteTimer = null
  const previewCache = new Map()

  const log = (level, ...args) => {
    try { ctx.logger?.[level]?.('[community-guard]', ...args) } catch { /* never break on log */ }
  }

  const configReady = fs.mkdir(storageDir, { recursive: true })
    .then(() => fs.readFile(configFile, 'utf8'))
    .then((raw) => {
      const saved = JSON.parse(raw)
      if (saved.mode === 'block' || saved.mode === 'warn') prefs.mode = saved.mode
    })
    .catch(() => {})

  async function savePrefs() {
    await fs.mkdir(storageDir, { recursive: true })
    await fs.writeFile(configFile, JSON.stringify(prefs, null, 2))
  }

  const usageReady = fs.mkdir(storageDir, { recursive: true })
    .then(() => fs.readFile(usageFile, 'utf8'))
    .then(raw => { usageState = JSON.parse(raw) || {} })
    .catch(() => { usageState = {} })

  function scheduleUsageSave() {
    if (usageWriteTimer) return
    usageWriteTimer = setTimeout(() => {
      usageWriteTimer = null
      fs.writeFile(usageFile, JSON.stringify(usageState, null, 2)).catch(() => {})
    }, 1500)
    usageWriteTimer.unref?.()
  }

  function recordUsage(nameKey, field) {
    if (!nameKey) return
    const now = Date.now()
    const cur = usageState[nameKey] || { firstSeenAt: now, toolCount: 0, modelCount: 0, lastUsedAt: null }
    cur.lastUsedAt = now
    if (field === 'tool') cur.toolCount = (cur.toolCount || 0) + 1
    if (field === 'model') cur.modelCount = (cur.modelCount || 0) + 1
    usageState[nameKey] = cur
    scheduleUsageSave()
  }

  // Provider attribution cache: providerId -> owning non-official package name.
  let providerOwners = {}
  async function refreshProviderOwners() {
    try {
      const llm = ctx.get('llm')
      if (!llm || typeof llm.listProviders !== 'function') return
      const providers = (llm.listProviders() || []).map(p => p.id || p)
      const pkgs = await collectThirdPartyPackages(profileDir, ctx.get('pluginManager'), [path.join(profileDir, 'node_modules')])
      const textsByPkg = new Map()
      for (const pkg of pkgs.values()) {
        if (!pkg.dir) continue
        const buf = await readSmallIndexFiles(pkg.dir)
        textsByPkg.set(pkg.name, buf)
      }
      for (const providerId of providers) {
        for (const [pkgName, text] of textsByPkg) {
          if (text.includes(`'${providerId}'`) || text.includes(`"${providerId}"`)) {
            // Prefer a package whose name (or stripped prefix) matches the provider id.
            const short = pkgName.replace(/^dsh-/, '')
            if (short === providerId || short.startsWith(providerId + '-') || providerOwners[providerId] === undefined) {
              providerOwners[providerId] = pkgName
            }
          }
        }
      }
    } catch { /* optional */ }
  }

  const toolOwnerCache = new Map()
  const listenerDisposers = []
  const ctxOn = typeof ctx.on === 'function' ? ctx.on.bind(ctx) : null
  const ctxEffect = typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : (fn) => { listenerDisposers.push(fn()) }

  if (ctxOn) {
    ctxEffect(() => ctxOn('llm/stream', (options, next) => {
      try {
        const pid = options?.provider
        if (pid) {
          const owner = providerOwners[pid]
          if (owner && !SELF_NAMES.has(owner)) recordUsage(owner, 'model')
        }
      } catch { /* never block model calls */ }
      return next()
    }), 'community-guard: llm usage observer')

    ctxEffect(() => ctxOn('tools/post-execute', (exec, _result, next) => {
      try {
        const toolName = exec?.name
        if (toolName && toolOwnerCache.has(toolName)) {
          const owner = toolOwnerCache.get(toolName)
          if (owner && !SELF_NAMES.has(owner)) recordUsage(owner, 'tool')
        }
      } catch { /* never block tool calls */ }
      return next()
    }), 'community-guard: tool usage observer')
  }

  async function fetchJson(url, timeoutMs = 10_000, signal) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
        redirect: 'follow',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`)
      return await res.json()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async function fetchBuffer(url, maxBytes, timeoutMs = 15_000, signal) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' })
      if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`)
      const declared = Number(res.headers.get('content-length') || 0)
      if (declared > maxBytes) throw new Error('压缩包超过 32 MB 上限，拒绝下载')
      const chunks = []
      let total = 0
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          controller.abort()
          throw new Error('压缩包超过 32 MB 上限，已中止下载')
        }
        chunks.push(Buffer.from(value))
      }
      return Buffer.concat(chunks)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  function registryFor(installTarget, explicitRegistry) {
    const reg = String(explicitRegistry || installTarget?.registry || 'https://registry.npmjs.org/').trim()
    return reg.endsWith('/') ? reg : `${reg}/`
  }

  async function resolveFromMarket(nameInput, versionInput, indexUrlInput) {
    const market = ctx.get('pluginMarket')
    if (!market) return null
    try {
      const indexes = await market.listIndexes()
      const urls = indexUrlInput
        ? [indexUrlInput, ...indexes.map(i => i.url).filter(u => u !== indexUrlInput)]
        : indexes.map(i => i.url)
      for (const url of urls) {
        try {
          const entry = await market.entry(url, nameInput)
          if (!entry) continue
          const versions = entry.versions || []
          const chosen = versionInput
            ? versions.find(v => v.version === versionInput)
            : versions.find(v => v.version === entry.defaultVersion) || versions[0]
          if (!chosen) continue
          return {
            indexUrl: url,
            title: entry.title,
            description: typeof entry.description === 'string' ? entry.description : '',
            version: chosen.version,
            spec: chosen.install?.spec || `${entry.name}@${chosen.version}`,
            registry: chosen.install?.registry || null,
            compatibility: chosen.compatibility || null,
            installation: entry.installation || { status: 'not-installed' },
          }
        } catch (error) {
          log('debug', `market entry lookup failed on ${url}:`, messageOf(error))
        }
      }
    } catch (error) {
      log('warn', 'market lookup failed:', messageOf(error))
    }
    return null
  }

  async function previewLocalDir(dirPath, signal) {
    const files = new Map()
    async function walk(dir, prefix) {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(full, rel)
        else if (entry.isFile()) files.set(rel, await fs.readFile(full))
      }
    }
    await walk(dirPath, '')
    const runtimeVersion = await readRuntimeVersion()
    const extraKnownServices = await collectLiveServices(ctx)
    const pkg = JSON.parse(files.get('package.json')?.toString('utf8') || '{}')
    const report = evaluatePackage({
      name: pkg.name || path.basename(dirPath),
      version: pkg.version || '0.0.0',
      runtimeVersion,
      files,
      compatibility: null,
      extraKnownServices,
    })
    return {
      ...report,
      spec: dirPath,
      source: 'local',
      registry: null,
      tarball: null,
      compatibility: null,
      installation: { status: 'not-installed' },
      scannedFiles: files.size,
      runtimeVersion,
      mode: prefs.mode,
      signal: signal?.aborted ? 'aborted' : undefined,
    }
  }

  async function runPreview(payload = {}, signal) {
    await configReady
    const localDir = typeof payload.dir === 'string' ? payload.dir.trim() : ''
    const rawSpec = typeof payload.spec === 'string' ? payload.spec.trim() : ''
    if (localDir !== '' || (rawSpec !== '' && (path.isAbsolute(rawSpec) || rawSpec.startsWith('.')))) {
      const dir = localDir || path.resolve(rawSpec)
      const stat = await fs.stat(dir).catch(() => null)
      if (!stat?.isDirectory()) throw new Error(`目录不存在：${dir}`)
      return previewLocalDir(dir, signal)
    }

    let nameInput = typeof payload.name === 'string' ? payload.name.trim() : ''
    let versionInput = typeof payload.version === 'string' ? payload.version.trim() : ''
    if (nameInput === '' && rawSpec !== '') {
      // Parse `pkg@version` including scoped names.
      const at = rawSpec.lastIndexOf('@')
      if (at > 0) {
        nameInput = rawSpec.slice(0, at)
        versionInput = versionInput || rawSpec.slice(at + 1)
      } else {
        nameInput = rawSpec
      }
    }
    if (nameInput === '') throw new Error('请填写社区插件的包名（例如 dsh-mnemon）')

    if (isOfficialPackage(nameInput)) {
      return {
        outOfScope: true,
        verdict: 'ok',
        summary: '这是官方插件（@deepseek-ai/*），不在社区体检范围内',
        findings: [{ code: 'official-scope', level: 'info', title: '官方插件不在检查范围', detail: '官方 bundle 由 DSH 自带的插件管理器负责。', evidence: null }],
        meta: { name: nameInput, version: versionInput || '' },
        mode: prefs.mode,
      }
    }

    const marketHit = await resolveFromMarket(nameInput, versionInput || null, payload.indexUrl || null)
    const registry = registryFor(marketHit, payload.registry || null)
    const effectiveVersion = versionInput || marketHit?.version || ''
    const cacheKey = `${nameInput}@${effectiveVersion || 'latest'}@${registry}`
    const cached = previewCache.get(cacheKey)
    if (cached && Date.now() - cached.at < PREVIEW_TTL_MS) {
      return { ...cached.data, mode: prefs.mode, fromCache: true }
    }

    const encoded = nameInput.split('/').map(encodeURIComponent).join('/')
    const metaUrl = `${registry}${encoded}/${effectiveVersion ? encodeURIComponent(effectiveVersion) : 'latest'}`
    let meta
    try {
      meta = await fetchJson(metaUrl, 10_000, signal)
    } catch (error) {
      throw new Error(`在 npm registry 找不到「${nameInput}${effectiveVersion ? '@' + effectiveVersion : ''}」：${messageOf(error)}`)
    }
    const tarballUrl = meta?.dist?.tarball
    if (typeof tarballUrl !== 'string') throw new Error('registry 没有返回 tarball 下载地址')
    if (meta.dist?.unpackedSize && meta.dist.unpackedSize > 64 * 1024 * 1024) {
      throw new Error('包解压后体积过大（>64MB），出于安全考虑跳过预检')
    }
    const tgz = await fetchBuffer(tarballUrl, MAX_TGZ_BYTES, 35_000, signal)
    const files = readTarGz(tgz)
    const runtimeVersion = await readRuntimeVersion()
    const extraKnownServices = await collectLiveServices(ctx)
    const report = evaluatePackage({
      name: meta.name || nameInput,
      version: meta.version || versionInput || '',
      runtimeVersion,
      files,
      compatibility: marketHit?.compatibility || null,
      extraKnownServices,
    })
    const data = {
      ...report,
      spec: marketHit?.spec || `${nameInput}@${meta.version || effectiveVersion || 'latest'}`,
      source: marketHit ? 'market' : 'npm',
      indexUrl: marketHit?.indexUrl || null,
      registry,
      compatibility: marketHit?.compatibility || null,
      installation: marketHit?.installation || { status: 'not-installed' },
      scannedFiles: files.size,
      runtimeVersion,
      mode: prefs.mode,
    }
    previewCache.set(cacheKey, { at: Date.now(), data })
    if (previewCache.size > 50) {
      const oldestKey = previewCache.keys().next().value
      previewCache.delete(oldestKey)
    }
    return data
  }

  async function searchMarket(payload = {}) {
    const market = ctx.get('pluginMarket')
    const query = String(payload.query ?? '').trim()
    if (!market) return { entries: [], note: '当前环境未启用插件市场服务' }
    const indexes = await market.listIndexes()
    const out = []
    for (const idx of indexes) {
      try {
        const result = await market.search(idx.url, {
          text: query || undefined,
          sort: { kind: 'index' },
          offset: 0,
          limit: 12,
        })
        for (const entry of result.entries) {
          if (!isCommunityPackage(entry.name)) continue
          const version = entry.defaultVersion || entry.versions?.[0]?.version || ''
          const compat = (entry.versions || []).find(v => v.version === version)?.compatibility
          out.push({
            name: entry.name,
            title: entry.title || entry.name,
            description: typeof entry.description === 'string' ? entry.description : '',
            version,
            compatibility: compat?.compatible === false ? 'incompatible' : 'compatible',
            installation: entry.installation?.status || 'not-installed',
            indexUrl: idx.url,
          })
        }
      } catch (error) {
        log('warn', `market search failed (${idx.url}):`, messageOf(error))
      }
    }
    return { entries: out }
  }

  function bundleToManaged(b, startedBundles) {
    const source = b.source || b.spec || ''
    if (!isCommunityPackage(b.name)) return null
    if (isCrossAgentBundle(b.name, source)) return null
    if (SELF_NAMES.has(b.name)) return null
    const startedAtBoot = Array.isArray(startedBundles) ? startedBundles.includes(b.name) : true
    return {
      kind: 'bundle',
      id: b.name,
      name: b.name,
      version: b.version || '',
      description: b.description || '',
      enabled: b.enabled === true,
      source,
      readOnly: b.readOnlyReason === 'management-required' || b.removable === false,
      removable: b.removable === true,
      startedAtBoot,
      rowsCount: Array.isArray(b.rows) ? b.rows.length : 0,
      statusLabel: !startedAtBoot && b.enabled === false ? '重启后生效' : b.enabled === true ? '运行中' : '已停用',
    }
  }

  async function listInstalled() {
    const manager = ctx.get('pluginManager')
    const pc = ctx.get('profileContext')
    const startedBundles = pc?.startedBundles || []
    if (!manager) return { bundles: [], plugins: [], snapshots: await listSnapshots(storageDir) }
    const [bundles, plugins, snaps] = await Promise.all([
      manager.listBundles(),
      manager.listPlugins(),
      listSnapshots(storageDir),
    ])
    const managedBundles = (bundles || []).map(b => bundleToManaged(b, startedBundles)).filter(Boolean)
    const managedBundleNames = new Set(managedBundles.map(b => b.name))

    // Also list non-bundle community plugins registered in the profile (dependencies without bundle patch).
    // Exclude rows already owned by a bundle (e.g. rows of @deepseek-ai/dsh-base).
    const bundledRowIds = new Set()
    for (const b of bundles || []) {
      for (const row of b.rows || []) {
        if (row.rowId) bundledRowIds.add(row.rowId)
        if (row.entryId) bundledRowIds.add(row.entryId)
      }
    }
    const managedPlugins = []
    for (const p of plugins || []) {
      if (p.readOnlyReason || p.patchId == null) continue
      const mod = String(p.moduleName || '')
      if (bundledRowIds.has(p.patchId) || bundledRowIds.has(p.entryId)) continue
      // Keep full scope for @scope/pkg names — splitting on '/' alone would yield '@deepseek-ai'.
      const short = mod.startsWith('@')
        ? mod.split('/').slice(0, 2).join('/')
        : (mod.split('/')[0] || mod)
      if (!isCommunityPackage(short) || isOfficialPackage(short)) continue
      if (SELF_NAMES.has(short) || isCrossAgentBundle(short, mod)) continue
      if (mod.startsWith('cordis:') || mod.startsWith('@deepseek-ai/')) continue
      managedPlugins.push({
        kind: 'plugin',
        id: p.entryId,
        patchId: p.patchId,
        name: mod,
        enabled: p.enabled === true,
        fiberPhase: p.fiberPhase || 'unknown',
        readOnly: Boolean(p.readOnlyReason),
      })
    }
    return {
      bundles: managedBundles,
      plugins: managedPlugins,
      coveredBundles: [...managedBundleNames],
      snapshots: snaps,
    }
  }

  async function toggleManaged(payload = {}) {
    const manager = ctx.get('pluginManager')
    if (!manager) throw new Error('当前环境未启用插件管理器')
    const kind = payload.kind
    const id = String(payload.id ?? '')
    const enabled = payload.enabled === true
    if (SELF_NAMES.has(id)) throw new Error('不能在体检插件里关闭它自己')
    if (isOfficialPackage(id)) throw new Error('不能在这里开关官方核心插件')

    const startedBundles = ctx.get('profileContext')?.startedBundles || []
    const result = kind === 'bundle'
      ? await manager.setBundleEnabled(id, enabled)
      : await manager.setPluginEnabled(id, enabled)
    const stillInBootTable = startedBundles.includes(id)
    return {
      ok: result?.application !== 'failed',
      application: result?.application || 'unknown',
      nextStep: result?.application === 'restart-required' || (kind === 'bundle' && stillInBootTable)
        ? '已保存选择；如果列表里仍有该插件，重启 DSH 后才会彻底退出。'
        : result?.application === 'applied' ? '已生效' : '',
      raw: result,
    }
  }

  async function installViaGuard(payload = {}) {
    const manager = ctx.get('pluginManager')
    if (!manager) throw new Error('当前环境未启用插件管理器')
    const spec = String(payload.spec ?? '').trim()
    if (spec === '') throw new Error('缺少安装 spec')
    const force = payload.force === true

    const preview = payload.preview || await runPreview({ spec, name: payload.name, version: payload.version })
    if (preview.outOfScope) throw new Error(preview.summary)
    if (preview.verdict === 'red' && prefs.mode === 'block' && !force) {
      return failure('red-line-blocked', '命中高风险项，默认阻止安装。若你确认要冒险，可点「仍要安装」。', { preview })
    }

    const snapshot = await createSnapshot(profileDir, storageDir, preview.meta?.name || 'plugin')
    const installSpec = spec || preview.spec
    const result = await manager.installBundle(installSpec, {
      enabled: true,
      expected: preview.meta?.name ? { name: preview.meta.name, version: preview.meta.version } : undefined,
    })
    const failed = result?.application === 'failed' || result?.application === 'cancelled'
    return success({
      installed: !failed,
      application: result?.application || 'unknown',
      nextStep: result?.application === 'restart-required'
        ? '已安装，需要重启 DSH 后生效。'
        : failed
          ? `安装未成功：${result?.error?.message || result?.error?.code || result?.application || '未知原因'}`
          : '已安装并启用。',
      snapshot,
      preview: {
        name: preview.meta?.name,
        version: preview.meta?.version,
        verdict: preview.verdict,
      },
    })
  }

  async function handle(endpoint, payload, signal) {
    switch (endpoint) {
      case 'status':
        await configReady
        return success({ preferences: prefs, runtimeVersion: await readRuntimeVersion(), profileDir })
      case 'installed/list':
        return success(await listInstalled())
      case 'installed/toggle': {
        try {
          return success(await toggleManaged(payload))
        } catch (error) {
          return failure('toggle-failed', messageOf(error))
        }
      }
      case 'snapshots/list':
        return success({ snapshots: await listSnapshots(storageDir) })
      case 'snapshots/create':
        return success({ snapshot: await createSnapshot(profileDir, storageDir, payload?.label || 'manual') })
      case 'snapshots/restore': {
        try {
          const restored = await restoreSnapshot(profileDir, storageDir, payload?.id)
          return success({ restored, nextStep: '已恢复配置快照，请重启 DSH 使其完全生效。' })
        } catch (error) {
          return failure('restore-failed', messageOf(error))
        }
      }
      case 'usage/list':
        return success(await buildUsageSummary())
      case 'usage/mute': {
        await usageReady
        const key = String(payload?.name ?? '')
        if (!key) return failure('invalid-input', '缺少插件名')
        usageState[key] = { ...(usageState[key] || { firstSeenAt: Date.now(), toolCount: 0, modelCount: 0 }), muted: payload.muted === true }
        scheduleUsageSave()
        return success({ ok: true })
      }
      case 'usage/mark-used': {
        await usageReady
        const key = String(payload?.name ?? '')
        if (!key) return failure('invalid-input', '缺少插件名')
        recordUsage(key, 'manual')
        usageState[key].manualUsedAt = Date.now()
        scheduleUsageSave()
        return success({ ok: true })
      }
      default:
        return failure('not-found', `未知端点：${endpoint}`)
    }
  }

  async function readSmallIndexFiles(dir) {
    // Read main entry files only — provider ids are string literals near registerAdapter calls.
    const out = []
    const roots = ['', 'lib', 'dist']
    for (const sub of roots) {
      try {
        const full = path.join(dir, sub)
        const entries = await fs.readdir(full)
        for (const f of entries) {
          if (!/\.(mjs|cjs|js)$/iu.test(f)) continue
          const p = path.join(full, f)
          const st = await fs.stat(p)
          if (st.isFile() && st.size < 600000) out.push(await fs.readFile(p, 'utf8'))
        }
      } catch { /* next */ }
    }
    return out.join('\n')
  }

  let lastUsageScanAt = 0
  async function buildUsageSummary() {
    await usageReady
    const now = Date.now()
    if (now - lastUsageScanAt < 15_000) {
      const manager = ctx.get('pluginManager')
      const cachedPkgs = await collectThirdPartyPackages(profileDir, manager, [path.join(profileDir, 'node_modules')])
      return summarizeUsage(cachedPkgs, usageState, now, 7)
    }
    lastUsageScanAt = now
    await refreshProviderOwners()
    const manager = ctx.get('pluginManager')
    const pkgs = await collectThirdPartyPackages(profileDir, manager, [path.join(profileDir, 'node_modules')])
    let activeTools = []
    try {
      activeTools = (ctx.get('tools')?.getAll?.() || []).map(t => t.name).filter(Boolean)
    } catch { /* tools registry may be scoped */ }
    await attributeTools(pkgs, activeTools)
    toolOwnerCache.clear()
    for (const pkg of pkgs.values()) {
      for (const t of pkg.tools) toolOwnerCache.set(t, pkg.name)
      // Provider mappings from static scan.
      for (const [pid, owner] of Object.entries(providerOwners)) {
        if (owner === pkg.name) pkg.providers.push(pid)
      }
    }
    // Ensure every known non-official package has a firstSeenAt entry.
    for (const pkg of pkgs.values()) {
      if (!usageState[pkg.name]) usageState[pkg.name] = { firstSeenAt: Date.now(), toolCount: 0, modelCount: 0, lastUsedAt: null }
    }
    scheduleUsageSave()
    return summarizeUsage(pkgs, usageState, Date.now(), 7)
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scoped) => {
      scoped.effect(() => registerTransport(scoped.connection, (endpoint, payload, signal) => handle(endpoint, payload, signal)), 'community-guard: settings RPC')
    })

    // Model-facing pre-install check & guarded install tools (replaces the UI preview tab).
    ctx.inject(['tools'], (scoped) => {
      const toolCtx = scoped.tools || scoped
      if (!toolCtx || typeof toolCtx.register !== 'function') return
      const OUTPUT_TEXT = {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      }
      scoped.effect(() => {
        const disposers = []
        disposers.push(toolCtx.register({
          name: 'community_guard_check',
          description:
            'Pre-install safety check for DSH community plugins before installing them. Downloads the npm tarball (or reads a local directory) in memory WITHOUT executing any code, checks 5 host-safety rules (core entry tampering, install scripts, engines.dsh compatibility, entry/cordis.patch.yml validity, non-core overrides). Returns verdict ok/warn/red with file:line evidence and the resolved install spec. Also supports keyword search against configured DSH community plugin indexes.',
          parameters: {
            type: 'object',
            properties: {
              spec: { type: 'string', description: 'Package name (e.g. dsh-mnemon), pkg@version, or an absolute local directory path to inspect.' },
              query: { type: 'string', description: 'Keyword to search the configured DSH community plugin indexes instead of checking a specific package.' },
              dir: { type: 'string', description: 'Absolute local plugin directory to check.' },
            },
            additionalProperties: false,
          },
          output: OUTPUT_TEXT,
          async execute(args, exec) {
            try {
              const q = String(args?.query ?? '').trim()
              if (q !== '') {
                const res = await searchMarket({ query: q })
                return JSON.stringify(res, null, 2)
              }
              const report = await runPreview({ spec: args?.spec, dir: args?.dir }, exec?.signal)
              return JSON.stringify({
                name: report.meta?.name,
                version: report.meta?.version,
                verdict: report.verdict,
                outOfScope: report.outOfScope === true,
                summary: report.summary,
                spec: report.spec,
                source: report.source,
                runtimeVersion: report.runtimeVersion,
                scannedFiles: report.scannedFiles,
                findings: (report.findings || []).map(f => ({ level: f.level, title: f.title, detail: f.detail, evidence: f.evidence })),
              }, null, 2)
            } catch (err) {
              return `community_guard_check failed: ${messageOf(err)}`
            }
          },
        }))
        disposers.push(toolCtx.register({
          name: 'community_guard_install',
          description:
            'Install a DSH community plugin safely: always runs community_guard_check first in memory, blocks verdict=red by default (unless force=true after explicit user consent), creates a configuration snapshot for rollback, then installs and enables the bundle via pluginManager. Never use for official @deepseek-ai packages.',
          parameters: {
            type: 'object',
            properties: {
              spec: { type: 'string', description: 'Package spec such as dsh-mnemon or dsh-mnemon@1.2.3, or a local plugin directory path.' },
              force: { type: 'boolean', description: 'Only set true if the user explicitly approved installing a plugin that hit red-line checks.' },
            },
            required: ['spec'],
            additionalProperties: false,
          },
          output: OUTPUT_TEXT,
          async execute(args, exec) {
            try {
              exec?.signal?.throwIfAborted?.()
              const result = await installViaGuard({ spec: args?.spec, force: args?.force === true })
              return JSON.stringify(result.ok ? result.value : { error: result.error }, null, 2)
            } catch (err) {
              return `community_guard_install failed: ${messageOf(err)}`
            }
          },
        }))
        return () => { for (const d of disposers) { try { d?.() } catch { /* ignore */ } } }
      }, 'community-guard: model safety tools')
    })
  }

  log('info', `mounted (profile ${profileDir}, mode ${prefs.mode})`)
}

/**
 * Same authenticated RPC bridge used by DSH settings surfaces.
 */
function registerTransport(connection, handler) {
  const disposers = []
  try {
    for (const endpoint of RPC_ENDPOINTS) {
      const method = `${CHANNEL}/${endpoint}`
      disposers.push(connection.fetch.register({
        path: `/api/${method}`,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
          if (type !== 'application/json') return new Response('content type must be application/json', { status: 415 })
          let body
          try {
            body = await request.json()
          } catch {
            return new Response('invalid JSON', { status: 400 })
          }
          if (body?.type !== 'client-request' || body.method !== method || typeof body.rpcId !== 'string') {
            return new Response('invalid RPC envelope', { status: 400 })
          }
          let result
          try {
            result = await handler(endpoint, body.payload, request.signal)
          } catch (error) {
            if (request.signal.aborted) throw error
            result = failure('internal', messageOf(error))
          }
          return Response.json({ type: 'server-response', rpcId: body.rpcId, result })
        },
      }))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
