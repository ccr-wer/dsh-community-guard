import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { summarizeUsage, collectThirdPartyPackages, attributeTools, DAY_MS } from '../lib/usage.js'

test('stale detection honors 7-day threshold, grace period and mute', () => {
  const now = 1_800_000_000_000
  const pkgs = new Map([
    ['dsh-old', { name: 'dsh-old', kind: 'bundle', enabled: true, tools: ['old_tool'] }],
    ['dsh-fresh', { name: 'dsh-fresh', kind: 'bundle', enabled: true, tools: [] }],
    ['dsh-active', { name: 'dsh-active', kind: 'bundle', enabled: true, tools: ['active_tool'] }],
    ['dsh-ignored', { name: 'dsh-ignored', kind: 'bundle', enabled: true, tools: [] }],
  ])
  const usageState = {
    'dsh-old': { firstSeenAt: now - 30 * DAY_MS, lastUsedAt: now - 8 * DAY_MS, toolCount: 2, modelCount: 0 },
    'dsh-fresh': { firstSeenAt: now - 1 * DAY_MS, lastUsedAt: null },
    'dsh-active': { firstSeenAt: now - 30 * DAY_MS, lastUsedAt: now - 2 * DAY_MS, toolCount: 10, modelCount: 0 },
    'dsh-ignored': { firstSeenAt: now - 20 * DAY_MS, lastUsedAt: now - 20 * DAY_MS, muted: true },
  }
  const summary = summarizeUsage(pkgs, usageState, now, 7)
  assert.equal(summary.staleCount, 1)
  assert.equal(summary.plugins.find(p => p.name === 'dsh-old').stale, true)
  assert.equal(summary.plugins.find(p => p.name === 'dsh-fresh').stale, false, 'fresh install must have grace period')
  assert.equal(summary.plugins.find(p => p.name === 'dsh-active').stale, false)
  assert.equal(summary.plugins.find(p => p.name === 'dsh-ignored').stale, false, 'muted plugin must not be flagged')
})

test('collectThirdPartyPackages excludes @deepseek-ai and locates node_modules dirs', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-usage-'))
  const profileDir = path.join(tmp, 'profile')
  await fs.mkdir(path.join(profileDir, 'node_modules', 'dsh-fake-plugin'), { recursive: true })
  await fs.writeFile(path.join(profileDir, 'node_modules', 'dsh-fake-plugin', 'package.json'), JSON.stringify({ name: 'dsh-fake-plugin', version: '1.2.3', main: 'index.js' }))
  await fs.writeFile(path.join(profileDir, 'node_modules', 'dsh-fake-plugin', 'index.js'), "export const tool = { name: 'fake_search', execute() {} }\n")
  await fs.writeFile(path.join(profileDir, 'package.json'), JSON.stringify({ dependencies: { 'dsh-fake-plugin': '1.2.3' } }))

  const fakePm = {
    async listBundles() {
      return [
        { name: '@deepseek-ai/dsh-base', enabled: true },
        { name: 'dsh-fake-plugin', version: '1.2.3', enabled: true, source: 'npm' },
        { name: 'dsh-community-guard', enabled: true },
      ]
    },
  }
  const pkgs = await collectThirdPartyPackages(profileDir, fakePm, [])
  assert.deepEqual([...pkgs.keys()], ['dsh-fake-plugin'])
  await attributeTools(pkgs, ['fake_search', 'pwsh'])
  assert.deepEqual(pkgs.get('dsh-fake-plugin').tools, ['fake_search'])
})
