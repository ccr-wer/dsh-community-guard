import { gunzipSync } from 'node:zlib'

const MAX_UNPACKED_BYTES = 32 * 1024 * 1024
const MAX_FILES = 2000

function safeRelPath(name) {
  const clean = String(name).replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (clean === '' || clean.startsWith('/') || /^[A-Za-z]:/u.test(clean)) return null
  const parts = clean.split('/')
  if (parts.some(part => part === '..' || part === '')) return null
  return parts.join('/')
}

/**
 * Read an in-memory `.tgz` archive into a Map of relative-path -> Buffer.
 * Pure memory operation: writes nothing to disk, executes nothing, strips
 * npm's top-level `package/` prefix, refuses path traversal and bombs.
 */
export function readTarGz(buffer) {
  const data = gunzipSync(buffer, { maxOutputLength: MAX_UNPACKED_BYTES })
  const files = new Map()
  let offset = 0
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512)
    if (header.every(b => b === 0)) break
    offset += 512

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/u, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/u, '')
    const fullName = prefix !== '' ? `${prefix}/${rawName}` : rawName
    const sizeText = header.subarray(124, 136).toString('utf8').replace(/\0.*$/u, '').trim()
    const size = sizeText === '' ? 0 : parseInt(sizeText, 8)
    if (!Number.isFinite(size) || size < 0) throw new Error('Invalid tar entry size')
    const type = header.subarray(156, 157).toString('utf8')

    // PAX extended header: read `path=` if present (only local headers).
    let effectiveName = fullName
    if (type === 'x') {
      const payload = data.subarray(offset, offset + size).toString('utf8')
      for (const line of payload.split('\n')) {
        const idx = line.indexOf(' ')
        if (idx > 0 && line.slice(idx + 1).startsWith('path=')) {
          effectiveName = line.slice(idx + 6).trim()
        }
      }
      offset += Math.ceil(size / 512) * 512
      continue
    }

    if (type === '0' || type === '\0' || type === '') {
      const rel = safeRelPath(effectiveName)
      if (rel === null) throw new Error(`Unsafe archive path: ${effectiveName}`)
      const parts = rel.split('/')
      // Strip npm's single top-level directory (`package/...` or `<name>-<version>/...`).
      const stripped = parts.length > 1 ? parts.slice(1).join('/') : ''
      if (stripped !== '') {
        if (files.size >= MAX_FILES) throw new Error('Archive has too many files')
        files.set(stripped, Buffer.from(data.subarray(offset, offset + size)))
      }
    }
    offset += Math.ceil(size / 512) * 512
  }
  return files
}
