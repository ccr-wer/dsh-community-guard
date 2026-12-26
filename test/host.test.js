import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { createSnapshot, restoreSnapshot, listSnapshots } from '../lib/snapshots.js'

function createMockCtx(options = {}) {
  const routes = new Map()
  const connection = {
    fetch: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  const bundleStore = [
    { name: 'dsh-mnemon', version: '1.0.6', description: 'Memory', enabled: true, source: 'npm', removable: true, rows: [{ rowId: 'mnemon' }] },
    { name: '@deepseek-ai/dsh-base', version: '0.3.0-rc.5', enabled: true, readOnlyReason: 'management-required' },
    { name: 'dsh-xmarket-claude-unity', version: '1.0.0', enabled: true, source: 'link:C:/Users/x/.dsh/xmarket/packages/claude-official-unity' },
    { name: 'dsh-community-guard', version: '0.1.0', enabled: true },
  ]
  const pluginManager = {
    async listBundles() { return bundleStore },
    async listPlugins() {
      return [
        { entryId: 'include:mnemon', moduleName: 'dsh-mnemon', patchId: 'mnemon', enabled: true, fiberPhase: 'active' },
        { entryId: 'include:llm', moduleName: '@deepseek-ai/dsh-llm', patchId: 'llm', enabled: true, fiberPhase: 'active' },
        { entryId: 'include:plugin-manager', moduleName: '@deepseek-ai/dsh-plugin-manager', patchId: 'plugin-manager', enabled: true, fiberPhase: 'active' },
        { entryId: 'include:community-pkg', moduleName: '@scope/community-pkg', patchId: 'community-pkg', enabled: true, fiberPhase: 'active' },
        { entryId: 'include:dsh-standalone-tool', moduleName: 'dsh-standalone-tool', patchId: 'dsh-standalone-tool', enabled: true, fiberPhase: 'active' },
      ]
    },
    async setBundleEnabled(id, enabled) {
      const b = bundleStore.find(x => x.name === id)
      if (b) b.enabled = enabled
      return { application: 'applied' }
    },
    async setPluginEnabled(id, enabled) {
      return { application: 'applied' }
    },
    async installBundle() { return { application: 'applied' } },
  }
  const registeredTools = new Map()
  const tools = {
    register(def) {
      registeredTools.set(def.name, def)
      return () => registeredTools.delete(def.name)
    },
  }
  const ctx = {
    logger: { info() {}, warn() {}, debug() {} },
    get(service) {
      if (service === 'pluginManager') return pluginManager
      if (service === 'profileContext') return { startedBundles: ['@deepseek-ai/dsh-base', 'dsh-mnemon'] }
      if (service === 'tools') return tools
      return undefined
    },
    inject(deps, cb) {
      if (deps.includes('tools')) cb({ tools, effect: fn => fn() })
      else cb({ effect: fn => fn(), connection })
    },
  }
  return { ctx, routes, registeredTools }
}

test('Host RPC routes: scope protection, toggles and snapshot restore', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-host-'))
  const profileDir = path.join(tmpRoot, 'profile')
  const storageDir = path.join(tmpRoot, 'storage')
  await fs.mkdir(profileDir, { recursive: true })
  await fs.writeFile(path.join(profileDir, 'package.json'), '{"name":"test-profile"}\n')
  await fs.writeFile(path.join(profileDir, 'cordis.patch.yml'), '[]\n')

  const prevProfileDir = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = profileDir
  t.after(() => {
    if (prevProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfileDir
  })

  const { ctx, routes, registeredTools } = createMockCtx()
  apply(ctx, { storageDir })

  assert.equal(registeredTools.has('community_guard_check'), true, 'model check tool registered')
  assert.equal(registeredTools.has('community_guard_install'), true, 'model install tool registered')
  const checkRes = JSON.parse(await registeredTools.get('community_guard_check').execute({ dir: profileDir }, {}))
  assert.equal(typeof checkRes.verdict, 'string', 'local dir check returns verdict')

  async function call(endpoint, payload = {}) {
    const route = routes.get(`/api/community-guard/${endpoint}`)
    assert.ok(route, `missing route for ${endpoint}`)
    const res = await route.fetch(new Request('http://localhost/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method: `community-guard/${endpoint}`, rpcId: 'r1', payload }),
    }))
    return res.json()
  }

  const list = await call('installed/list')
  assert.equal(list.result.ok, true)
  const names = list.result.value.bundles.map(b => b.name)
  assert.deepEqual(names, ['dsh-mnemon'], 'only pure DSH community bundles should be listed')
  assert.deepEqual(
    list.result.value.plugins.map(p => p.name).sort(),
    ['@scope/community-pkg', 'dsh-standalone-tool'],
    'official @deepseek-ai rows and bundle-owned rows must never appear as standalone community plugins',
  )

  const blockSelf = await call('installed/toggle', { kind: 'bundle', id: 'dsh-community-guard', enabled: false })
  assert.equal(blockSelf.result.ok, false, 'self-toggle must be rejected')

  const blockOfficial = await call('installed/toggle', { kind: 'bundle', id: '@deepseek-ai/dsh-base', enabled: false })
  assert.equal(blockOfficial.result.ok, false, 'official bundle toggle must be rejected')

  const snap = await createSnapshot(profileDir, storageDir, 'test')
  await fs.writeFile(path.join(profileDir, 'cordis.patch.yml'), '- id: broken\n  disabled: true\n')
  const snapsBeforeRestore = await listSnapshots(storageDir)
  assert.equal(snapsBeforeRestore.length, 1)

  const restored = await call('snapshots/restore', { id: snap.id })
  assert.equal(restored.result.ok, true)
  const content = await fs.readFile(path.join(profileDir, 'cordis.patch.yml'), 'utf8')
  assert.equal(content, '[]\n')
  void restoreSnapshot
})
