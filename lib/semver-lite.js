// Minimal semver helpers for `engines.dsh` checks without external dependencies.

export function parseVersion(input) {
  const match = String(input ?? '').trim().replace(/^v/u, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

export function compareVersion(a, b) {
  const pa = typeof a === 'string' ? parseVersion(a) : a
  const pb = typeof b === 'string' ? parseVersion(b) : b
  if (!pa || !pb) return 0
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1
  const len = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < len; i++) {
    const x = pa.prerelease[i]
    const y = pb.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const nx = /^\d+$/u.test(x) ? Number(x) : null
    const ny = /^\d+$/u.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) return nx < ny ? -1 : 1
    if (nx !== null) return -1
    if (ny !== null) return 1
    return x < y ? -1 : 1
  }
  return 0
}

function satisfiesComparator(version, cmp) {
  const raw = cmp.trim()
  if (raw === '' || raw === '*' || raw === 'latest') return true
  const m = raw.match(/^(>=|<=|>|<|=|\^|~)?\s*(.+)$/u)
  if (!m) return false
  const op = m[1] || '='
  const target = parseVersion(m[2])
  if (!target) return false
  const c = compareVersion(version, target)
  switch (op) {
    case '>=': return c >= 0
    case '<=': return c <= 0
    case '>': return c > 0
    case '<': return c < 0
    case '=': return c === 0
    case '^': {
      if (c < 0) return false
      const upper = target.major > 0
        ? { ...target, major: target.major + 1, minor: 0, patch: 0, prerelease: [] }
        : target.minor > 0
          ? { ...target, minor: target.minor + 1, patch: 0, prerelease: [] }
          : { ...target, patch: target.patch + 1, prerelease: [] }
      return compareVersion(version, upper) < 0
    }
    case '~': {
      if (c < 0) return false
      const upper = { ...target, minor: target.minor + 1, patch: 0, prerelease: [] }
      return compareVersion(version, upper) < 0
    }
    default: return false
  }
}

/** Support `||` unions and space-separated comparator sets. Hyphen ranges are not needed for engines.dsh. */
export function satisfiesRange(versionInput, rangeInput) {
  const version = typeof versionInput === 'string' ? parseVersion(versionInput) : versionInput
  if (!version) return true
  const range = String(rangeInput ?? '').trim()
  if (range === '' || range === '*' || range === 'latest') return true
  return range.split(/\s*\|\|\s*/u).some((clause) => {
    const parts = clause.trim().split(/\s+/u).filter(Boolean)
    if (parts.length === 0) return true
    return parts.every(part => satisfiesComparator(version, part))
  })
}
