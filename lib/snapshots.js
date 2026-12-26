import fs from 'node:fs/promises'
import path from 'node:path'

const PROFILE_FILES = ['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml']
const MAX_KEEP = 10

function safeTag(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/gu, '-').slice(0, 40)
}

export async function createSnapshot(profileDir, storageDir, label = 'before-install') {
  const stamp = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${safeTag(label)}`
  const dir = path.join(storageDir, 'snapshots', stamp)
  await fs.mkdir(dir, { recursive: true })
  const saved = []
  for (const file of PROFILE_FILES) {
    try {
      const content = await fs.readFile(path.join(profileDir, file))
      await fs.writeFile(path.join(dir, file), content)
      saved.push(file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const manifest = { id: stamp, createdAt: Date.now(), label, files: saved }
  await fs.writeFile(path.join(dir, 'snapshot.json'), JSON.stringify(manifest, null, 2))

  // Prune old snapshots so disk usage stays bounded.
  const root = path.join(storageDir, 'snapshots')
  const entries = (await fs.readdir(root, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort()
  while (entries.length > MAX_KEEP) {
    const oldest = entries.shift()
    await fs.rm(path.join(root, oldest), { recursive: true, force: true }).catch(() => {})
  }
  return manifest
}

export async function listSnapshots(storageDir) {
  const root = path.join(storageDir, 'snapshots')
  try {
    const entries = (await fs.readdir(root, { withFileTypes: true })).filter(d => d.isDirectory())
    const out = []
    for (const entry of entries) {
      try {
        const raw = JSON.parse(await fs.readFile(path.join(root, entry.name, 'snapshot.json'), 'utf8'))
        out.push(raw)
      } catch { /* skip incomplete */ }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

/**
 * Restore a snapshot. Refuses any id that does not exist under storageDir/snapshots.
 * Restores only profile files that were saved in that snapshot.
 */
export async function restoreSnapshot(profileDir, storageDir, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(id)) throw new Error('非法的快照 id')
  const dir = path.join(storageDir, 'snapshots', id)
  const resolvedRoot = path.resolve(path.join(storageDir, 'snapshots'))
  if (!path.resolve(dir).startsWith(resolvedRoot + path.sep)) throw new Error('非法的快照路径')
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'snapshot.json'), 'utf8'))
  for (const file of manifest.files) {
    if (!PROFILE_FILES.includes(file)) throw new Error(`快照包含不允许恢复的文件：${file}`)
    const content = await fs.readFile(path.join(dir, file))
    await fs.writeFile(path.join(profileDir, file), content)
  }
  return manifest
}
