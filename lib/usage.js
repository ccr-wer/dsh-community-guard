import fs from 'node:fs/promises'
import path from 'node:path'

export const DAY_MS = 24 * 60 * 60 * 1000
export const STALE_DAYS = 7

/**
 * Non-official bundle packages and the root directories where their code lives.
 * Official `@deepseek-ai/*` bundles are never tracked.
 */
export async function collectThirdPartyPackages(profileDir, pluginManager, knownInstalledRoots) {
  const results = new Map()
  const pm = pluginManager
  if (!pm) return results
  const bundles = await pm.listBundles({}).catch(() => [])
  for (const b of bundles || []) {
    if (typeof b.name !== 'string') continue
    if (b.name.startsWith('@deepseek-ai/')) continue
    if (b.name === 'dsh-community-guard') continue
    results.set(b.name, {
      name: b.name,
      version: b.version || '',
      enabled: b.enabled === true,
      source: b.source || '',
      readOnly: Boolean(b.readOnlyReason),
      kind: 'bundle',
      dir: null,
      tools: [],
      providers: [],
    })
  }

  // Also non-bundle community plugins directly in profile package.json dependencies.
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(profileDir, 'package.json'), 'utf8'))
    const deps = { ...(pkg.dependencies || {}) }
    for (const [depName, spec] of Object.entries(deps)) {
      if (depName.startsWith('@deepseek-ai/') || depName === 'dsh-community-guard') continue
      if (results.has(depName)) continue
      results.set(depName, {
        name: depName,
        version: '',
        enabled: true,
        source: String(spec),
        readOnly: false,
        kind: 'dependency',
        dir: null,
        tools: [],
        providers: [],
      })
    }
  } catch { /* ignore */ }

  // Locate each package's actual directory in the profile node_modules (following pnpm symlinks).
  for (const entry of results.values()) {
    const candidates = [
      path.join(profileDir, 'node_modules', entry.name),
      ...knownInstalledRoots.map(r => path.join(r, entry.name)),
    ]
    for (const c of candidates) {
      try {
        const real = await fs.realpath(c)
        const pkgJsonPath = path.join(real, 'package.json')
        const pkg = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8'))
        if (pkg.name) entry.version = entry.version || pkg.version || ''
        entry.dir = real
        break
      } catch { /* next */ }
    }
  }
  return results
}

/**
 * Find which packages declare which tool names by reading their JS sources and
 * matching only the tool names that are ACTUALLY currently registered in `ctx.tools.getAll()`.
 * A name found in exactly one non-official package's source is attributed to it.
 */
export async function attributeTools(packages, activeToolNames) {
  const active = new Set(activeToolNames)
  const hitsByTool = new Map()
  for (const entry of packages.values()) {
    if (!entry.dir) continue
    const texts = []
    await collectSourceTexts(entry.dir, texts, 40, 1024 * 1024)
    const corpus = texts.join('\n')
    for (const toolName of active) {
      // Literal `name: 'tool_name'` or tool registration `{ name: "tool_name"` patterns.
      const re = new RegExp(`name:\\s*['"]${escapeRegExp(toolName)}['"]`, 'u')
      if (re.test(corpus) || corpus.includes(`'${toolName}'`) || corpus.includes(`"${toolName}"`)) {
        if (!hitsByTool.has(toolName)) hitsByTool.set(toolName, [])
        hitsByTool.get(toolName).push(entry.name)
      }
    }
  }
  for (const entry of packages.values()) {
    entry.tools = []
  }
  for (const [toolName, owners] of hitsByTool) {
    // Only attribute when there is a unique non-official candidate package (avoid collisions like `pwsh`).
    if (owners.length === 1) {
      const entry = packages.get(owners[0])
      if (entry) entry.tools.push(toolName)
    }
  }
}

async function collectSourceTexts(dir, out, maxFiles, maxBytes) {
  if (out.length >= maxFiles) return
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch { return }
  for (const item of entries) {
    if (out.length >= maxFiles) break
    if (item.name === 'node_modules' || item.name === '.git' || item.name === 'assets') continue
    const full = path.join(dir, item.name)
    try {
      if (item.isDirectory()) {
        await collectSourceTexts(full, out, maxFiles, maxBytes)
      } else if (/\.(mjs|cjs|js)$/iu.test(item.name)) {
        const stat = await fs.stat(full)
        if (stat.size <= maxBytes) out.push(await fs.readFile(full, 'utf8'))
      }
    } catch { /* skip unreadable */ }
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Pure computation of stale / active status for the UI.
 */
export function summarizeUsage(packages, usageState, now = Date.now(), thresholdDays = STALE_DAYS) {
  const list = []
  for (const pkg of packages.values()) {
    const u = usageState[pkg.name]
    const lastUsedAt = u?.lastUsedAt || null
    const toolCount = u?.toolCount || 0
    const modelCount = u?.modelCount || 0
    const manualAt = u?.manualUsedAt || null
    const lastEffective = Math.max(lastUsedAt || 0, manualAt || 0) || null
    const daysIdle = lastEffective ? (now - lastEffective) / DAY_MS : null
    const firstSeenAt = u?.firstSeenAt || null
    // Grace period: if we never observed a usage event, only flag when we have known
    // about it for more than `thresholdDays`. Never flag brand-new installs.
    const knownForMs = firstSeenAt ? now - firstSeenAt : 0
    const stale = pkg.enabled && !u?.muted && (
      lastEffective !== null
        ? daysIdle >= thresholdDays
        : knownForMs >= thresholdDays * DAY_MS
    )
    const tools = Array.isArray(pkg.tools) ? pkg.tools : []
    const providers = Array.isArray(pkg.providers) ? pkg.providers : []
    list.push({
      ...pkg,
      tools,
      providers,
      lastUsedAt: lastEffective,
      daysIdle: daysIdle === null ? null : Math.floor(daysIdle * 10) / 10,
      toolCount,
      modelCount,
      firstSeenAt,
      muted: Boolean(u?.muted),
      stale,
      attribution: tools.length > 0 || providers.length > 0
        ? 'observable'
        : 'unobservable',
    })
  }
  list.sort((a, b) => Number(b.stale) - Number(a.stale) || (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
  return {
    thresholdDays,
    staleCount: list.filter(item => item.stale).length,
    trackedCount: list.length,
    plugins: list,
  }
}
