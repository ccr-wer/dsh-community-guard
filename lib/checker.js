import { parsePatchYaml } from './yaml-lite.js'
import { satisfiesRange } from './semver-lite.js'

/** Core DSH loader entry ids whose override/disable can break the host. */
export const CORE_ENTRY_IDS = new Set([
  'include', 'loader', 'hmr', 'plugin-manager', 'plugin-market', 'plugin-inventory',
  'webserver', 'web-runtime', 'web-startup', 'web-app', 'connection', 'modules', 'client-modules',
  'agent-loop', 'agent-preset-registry', 'tools', 'tool-executor-native', 'tool-executor-ptc',
  'llm', 'session', 'session-store', 'session-persistence', 'storage', 'storage-domain',
  'settings', 'config-editor', 'plugin-recommendations', 'api-gateway', 'typert', 'typert-gateway',
  'headless-runner', 'acp', 'sdk-jsonrpc-server', 'webserver-index',
])

/** Core official bundle package names that must never be overridden or disabled by a community plugin. */
export const CORE_BUNDLES = new Set([
  '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host',
  '@deepseek-ai/dsh', '@deepseek-ai/dsh-app-boot',
])

/** Known host service keys in DSH 0.3.x (supplemented at runtime with live services). */
export const KNOWN_SERVICES = new Set([
  'actionCards', 'agentDefaultModel', 'agentLoop', 'agentPresets', 'agents', 'agentTeams',
  'appCastOverlays', 'approval', 'attachments', 'authorization', 'browserUse', 'claudeCodeMods',
  'clientModules', 'cliAccounts', 'commands', 'compaction', 'computerUse', 'config', 'configEditor',
  'connection', 'connection.authentication', 'connectorAccounts', 'connectors', 'cotTranslation',
  'credentials', 'credentialsController', 'cuaAccess', 'deviceHub', 'directoryPicker', 'fs', 'goals',
  'hmr', 'inspector', 'jobs', 'jobController', 'llm', 'mcpManager', 'messageFeedback', 'modelController',
  'otel', 'permissionPresets', 'pluginManager', 'pluginMarket', 'pluginRecommendations', 'profileContext',
  'ptcRuntime', 'readAloud', 'remoteConfig', 'remoteConnection', 'sandbox', 'sandboxPolicy', 'schedule',
  'sessionAutoResume', 'sessionController', 'sessionData', 'sessionPersistence', 'sessions', 'settings',
  'settingsController', 'skills', 'storage', 'storageDomain', 'subagentModelSelection', 'subagents',
  'subprocess', 'systemPrompt', 'terminalController', 'terminals', 'timer', 'tokenMeter', 'tools',
  'userApproval', 'userQuestions', 'web', 'webApp', 'webServer', 'workflowEngine', 'workingDirectory',
  'workspaceChanges', 'workspaceController', 'workspaceFiles', 'workspaceRegistry', 'worktrees',
])

const INSTALL_SCRIPT_KEYS = ['preinstall', 'install', 'postinstall']

function findLine(source, needle) {
  const lines = String(source).split(/\r?\n/u)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) return i + 1
  }
  return null
}

function findPathInPatch(source, entryId, field) {
  if (entryId) {
    const byId = findLine(source, `id: ${entryId}`) ?? findLine(source, `id: '${entryId}'`) ?? findLine(source, `id: "${entryId}"`)
    if (byId !== null) {
      if (!field) return `cordis.patch.yml:${byId}`
      const line = findLine(source.split('\n').slice(byId).join('\n'), `${field}:`)
      return `cordis.patch.yml:${line !== null ? byId + line - 1 : byId}`
    }
  }
  if (field) {
    const l = findLine(source, field)
    if (l !== null) return `cordis.patch.yml:${l}`
  }
  return 'cordis.patch.yml'
}

function collectEntriesFromNode(node, out) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectEntriesFromNode(item, out)
    return
  }
  if (typeof node.id === 'string' || typeof node.name === 'string') {
    out.push(node)
  }
  if (node.group === true && Array.isArray(node.config)) {
    for (const child of node.config) collectEntriesFromNode(child, out)
  }
  if (Array.isArray(node.insert)) {
    for (const child of node.insert) collectEntriesFromNode(child, out)
  }
}

function isCoreTarget(target) {
  if (!target || typeof target !== 'string') return false
  return CORE_ENTRY_IDS.has(target) || CORE_BUNDLES.has(target) || target.startsWith('@deepseek-ai/')
}

/**
 * Evaluate a package's published files against the host-protection rules.
 *
 * @param input {{
 *   name: string,
 *   version: string,
 *   runtimeVersion: string,
 *   files: Map<string, Buffer>,
 *   compatibility?: { compatible: boolean, requirements?: Record<string, string> } | null,
 *   extraKnownServices?: Iterable<string>,
 * }}
 */
export function evaluatePackage(input) {
  const findings = []
  const { files, runtimeVersion } = input
  const pkgRaw = files.get('package.json')
  if (!pkgRaw) {
    return {
      verdict: 'red',
      summary: '包内没有 package.json',
      findings: [{ code: 'missing-package-json', level: 'red', title: '包内缺少 package.json', detail: '这不是一个可安装的 npm 包。', evidence: null }],
      meta: { name: input.name, version: input.version },
    }
  }
  let pkg
  try {
    pkg = JSON.parse(pkgRaw.toString('utf8'))
  } catch (error) {
    return {
      verdict: 'red',
      summary: 'package.json 不是合法 JSON',
      findings: [{ code: 'invalid-package-json', level: 'red', title: 'package.json 解析失败', detail: String(error.message ?? error), evidence: 'package.json' }],
      meta: { name: input.name, version: input.version },
    }
  }

  const name = String(pkg.name || input.name)
  const version = String(pkg.version || input.version)
  const dshRange = pkg.engines?.dsh

  // 1. DSH runtime compatibility.
  const marketCompat = input.compatibility
  if (marketCompat && marketCompat.compatible === false) {
    const req = marketCompat.requirements?.dsh ? `（要求 ${marketCompat.requirements.dsh}）` : ''
    findings.push({
      code: 'incompatible',
      level: 'red',
      title: '与当前 DSH 版本不兼容',
      detail: `当前 DSH 是 ${runtimeVersion}${req}，安装后可能直接加载失败。`,
      evidence: 'package.json#engines.dsh',
    })
  } else if (typeof dshRange === 'string' && dshRange.trim() !== '' && !satisfiesRange(runtimeVersion, dshRange)) {
    findings.push({
      code: 'incompatible',
      level: 'red',
      title: '与当前 DSH 版本不兼容',
      detail: `当前 DSH 是 ${runtimeVersion}，插件声明 engines.dsh 为 ${dshRange}。`,
      evidence: 'package.json#engines.dsh',
    })
  }

  // 2. Lifecycle install scripts.
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
  const declaredInstall = INSTALL_SCRIPT_KEYS.filter(key => typeof scripts[key] === 'string' && scripts[key].trim() !== '')
  if (declaredInstall.length > 0) {
    const evidence = declaredInstall.map(key => findLine(pkgRaw.toString('utf8'), `"${key}"`)).filter(Boolean).map(l => `package.json:${l}`)[0] ?? 'package.json#scripts'
    findings.push({
      code: 'install-script',
      level: 'red',
      title: '安装时会执行脚本',
      detail: `声明了 ${declaredInstall.join('、')}，pnpm 安装过程中就会运行这段代码。`,
      evidence,
    })
  }
  if (typeof scripts.prepare === 'string' && scripts.prepare.trim() !== '') {
    findings.push({
      code: 'prepare-script',
      level: 'warn',
      title: '声明了 prepare 脚本',
      detail: '从 Git 或本地源码安装时会运行 prepare；若走 npm 包通常不触发。',
      evidence: 'package.json#scripts.prepare',
    })
  }

  // 3. Bundle patch inspection (host tamper / YAML validity).
  const bundlePatchRel = pkg.dsh?.bundle?.patch
  const patchRel = typeof bundlePatchRel === 'string' && bundlePatchRel.trim() !== ''
    ? bundlePatchRel.trim().replace(/^\.\//u, '')
    : files.has('cordis.patch.yml') ? 'cordis.patch.yml' : null

  if (patchRel !== null) {
    const patchRaw = files.get(patchRel)
    if (!patchRaw) {
      findings.push({
        code: 'missing-patch-file',
        level: 'red',
        title: '声明的 cordis.patch.yml 不存在',
        detail: `package.json 声明了 dsh.bundle.patch = ${bundlePatchRel}，但压缩包里没有这个文件。`,
        evidence: 'package.json#dsh.bundle.patch',
      })
    } else {
      let patchList
      try {
        patchList = parsePatchYaml(patchRaw.toString('utf8'))
      } catch (error) {
        findings.push({
          code: 'patch-parse-error',
          level: 'red',
          title: 'cordis.patch.yml 解析失败',
          detail: String(error.message ?? error) + '（安装前请先让作者修复，否则可能中断 profile 加载。）',
          evidence: `${patchRel}${error.line ? ':' + error.line : ''}`,
        })
        patchList = null
      }
      if (Array.isArray(patchList)) {
        const touchedCore = []
        const disabledCore = []
        const nonCoreOverrides = []
        const topOverrides = patchList.filter(item => item && typeof item === 'object' && !Array.isArray(item) && !Array.isArray(item.insert))
        for (const item of topOverrides) {
          const targetId = typeof item.id === 'string' ? item.id : null
          const targetName = typeof item.name === 'string' ? item.name : null
          const targetCore = isCoreTarget(targetId) || isCoreTarget(targetName)
          if (targetCore) {
            touchedCore.push(targetId || targetName)
            if (item.disabled === true) disabledCore.push(targetId || targetName)
          } else if (targetId && targetId !== 'community-guard') {
            nonCoreOverrides.push(targetId)
          }
        }
        // Also catch insert items reusing a core id/name.
        const inserted = []
        for (const item of patchList) {
          if (item && typeof item === 'object' && Array.isArray(item.insert)) collectEntriesFromNode(item.insert, inserted)
        }
        for (const entry of inserted) {
          const targetId = typeof entry.id === 'string' ? entry.id : null
          const targetName = typeof entry.name === 'string' ? entry.name : null
          // Inserting an entry whose `name` points to a core package replaces/duplicates its module.
          if (CORE_BUNDLES.has(targetName) || (targetId && CORE_ENTRY_IDS.has(targetId))) {
            touchedCore.push(targetId || targetName)
          }
          if (entry.name === '@deepseek-ai/dsh-base' || entry.name === '@deepseek-ai/dsh-web-app') {
            touchedCore.push(targetName)
          }
        }
        if (disabledCore.length > 0) {
          const first = disabledCore[0]
          findings.push({
            code: 'core-disable',
            level: 'red',
            title: '会禁用 DSH 核心组件',
            detail: `patch 试图禁用 ${disabledCore.slice(0, 4).join('、')}，可能导致宿主界面或核心服务不可用。`,
            evidence: findPathInPatch(patchRaw.toString('utf8'), first, 'disabled'),
          })
        }
        const nonDisableCore = touchedCore.filter(t => !disabledCore.includes(t))
        if (nonDisableCore.length > 0) {
          const first = nonDisableCore[0]
          findings.push({
            code: 'core-override',
            level: 'red',
            title: '会覆盖 DSH 核心配置',
            detail: `patch 试图覆盖核心条目 ${[...new Set(nonDisableCore)].slice(0, 4).join('、')}。`,
            evidence: findPathInPatch(patchRaw.toString('utf8'), first, null),
          })
        }
        if (nonCoreOverrides.length > 0 && touchedCore.length === 0) {
          findings.push({
            code: 'other-override',
            level: 'warn',
            title: '会修改其他插件的配置',
            detail: `patch 覆盖了已有条目 id：${[...new Set(nonCoreOverrides)].slice(0, 4).join('、')}。`,
            evidence: findPathInPatch(patchRaw.toString('utf8'), nonCoreOverrides[0], null),
          })
        }
      }
    }
  }

  // 4. Entry point resolvability.
  const mainPath = typeof pkg.main === 'string' && pkg.main.trim() !== '' ? pkg.main.trim().replace(/^\.\//u, '') : 'index.js'
  const exportsDot = typeof pkg.exports === 'object' && pkg.exports !== null && !pkg.exports.default && typeof pkg.exports['.'] === 'object'
    ? pkg.exports['.'].import ?? pkg.exports['.'].default
    : typeof pkg.exports === 'string' ? pkg.exports
      : typeof pkg.exports?.['.'] === 'string' ? pkg.exports['.'] : null
  const entryRel = typeof exportsDot === 'string' && !exportsDot.startsWith('http') ? exportsDot.replace(/^\.\//u, '') : mainPath
  const entryCandidates = [entryRel, `${entryRel}.js`, `${entryRel}/index.js`]
  const hasEntry = entryCandidates.some(rel => files.has(rel))
  if (!hasEntry) {
    findings.push({
      code: 'missing-entry',
      level: 'red',
      title: '找不到插件入口文件',
      detail: `声明的入口是 ${entryRel}，但压缩包里没有对应文件（package.json files 字段可能漏发了构建产物）。`,
      evidence: 'package.json#main',
    })
  }

  // 5. Declared `inject` services — informational only (other community plugins may provide them).
  const knownServices = new Set(KNOWN_SERVICES)
  if (input.extraKnownServices) for (const s of input.extraKnownServices) knownServices.add(s)
  // A best-effort static scan of `export const inject = [...]` in small entry files.
  const entryBuf = files.get(entryRel) ?? files.get(`${entryRel}.js`)
  if (entryBuf) {
    const code = entryBuf.toString('utf8')
    const m = code.slice(0, 40000).match(/export\s+const\s+inject\s*=\s*\[([^\]]*)\]/u)
    if (m) {
      const services = [...m[1].matchAll(/['"]([^'"]+)['"]/gu)].map(x => x[1])
      const unknown = services.filter(s => !knownServices.has(s) && !s.startsWith('dsh-') && !s.startsWith('plugin'))
      if (unknown.length > 0) {
        findings.push({
          code: 'unknown-inject',
          level: 'warn',
          title: '依赖的服务需要确认来源',
          detail: `代码里 inject 了 ${unknown.slice(0, 3).join('、')}。若提供它的插件没装，条目会停在等待状态。`,
          evidence: entryRel,
        })
      }
    }
  }

  // Verdict rollup: red > warn > ok.
  const hasRed = findings.some(f => f.level === 'red')
  const hasWarn = findings.some(f => f.level === 'warn')
  const verdict = hasRed ? 'red' : hasWarn ? 'warn' : 'ok'
  const summary = verdict === 'red'
    ? findings.find(f => f.level === 'red').title
    : verdict === 'warn'
      ? '有少量提示，不碰宿主核心'
      : '未检出宿主核心风险，可以安装'

  return {
    verdict,
    summary,
    findings,
    meta: {
      name,
      version,
      description: typeof pkg.description === 'string' ? pkg.description : '',
      dshRange: typeof dshRange === 'string' ? dshRange : '',
      hasBundlePatch: patchRel !== null,
      hasClient: Boolean(pkg.dsh?.client),
    },
  }
}
