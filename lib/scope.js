// Classify packages by provenance so the guard only touches what the user asked:
// DSH community plugins. Official bundles and cross-Agent imports (xmarket,
// plugin-bridge) belong to their own mechanisms.

export const OFFICIAL_SCOPE = '@deepseek-ai/'

export function isOfficialPackage(name) {
  return typeof name === 'string' && name.startsWith(OFFICIAL_SCOPE)
}

/** A package is a DSH community plugin candidate (not official, not imported cross-agent bundle). */
export function isCommunityPackage(name) {
  if (typeof name !== 'string' || name.trim() === '') return false
  if (isOfficialPackage(name)) return false
  return true
}

/** Cross-agent converted bundles produced by xmarket / plugin-bridge (already governed by their own tools). */
export function isCrossAgentBundle(name, source) {
  if (typeof name === 'string' && (name.startsWith('dsh-xmarket-') || name.startsWith('dsh-plugin-bridge-'))) return true
  const s = String(source ?? '')
  return s.includes('/xmarket/packages/') || s.includes('\\xmarket\\packages\\') || s.includes('xmarket/packages') || s.includes('plugin-bridge')
}
