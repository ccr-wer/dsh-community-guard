import test from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync, gzipSync } from 'node:zlib'
import { evaluatePackage } from '../lib/checker.js'
import { parsePatchYaml } from '../lib/yaml-lite.js'
import { satisfiesRange } from '../lib/semver-lite.js'
import { readTarGz } from '../lib/tar.js'
import { isCommunityPackage, isCrossAgentBundle } from '../lib/scope.js'

/** Build a tar entry (512-byte header + content blocks). */
function tarEntry(relName, body, prefix = 'package') {
  const data = Buffer.from(body, 'utf8')
  const header = Buffer.alloc(512)
  const name = `${prefix}/${relName}`
  header.write(name.slice(0, 100), 0, 'utf8')
  header.write('0000644\0', 100, 'utf8')
  header.write('0000000\0', 108, 'utf8')
  header.write('0000000\0', 116, 'utf8')
  header.write(sizeOctal(data.length), 124, 'utf8')
  header.write('00000000000\0', 136, 'utf8')
  header.fill(' ', 148, 156)
  header.write('0', 156, 'utf8')
  header.write('ustar\0', 257, 'utf8')
  header.write('00', 263, 'utf8')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += header[i]
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'utf8')

  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512)
  data.copy(padded)
  return Buffer.concat([header, padded])
}

function sizeOctal(n) {
  return `${n.toString(8).padStart(11, '0')}\0`
}

function makeTgz(files) {
  const blocks = []
  for (const [name, content] of Object.entries(files)) blocks.push(tarEntry(name, content))
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

test('yaml-lite parses nested patch lists without executing !!js', () => {
  const src = [
    '- id: standard',
    "  name: '@deepseek-ai/dsh-agent-preset'",
    '  config:',
    '    items:',
    '      - name: "@deepseek-ai/dsh-tool-bash"',
    "        disabled: !!js process.platform === 'win32'",
    '- insert:',
    '    - id: foo',
    "      name: 'my-plugin'",
  ].join('\n')
  const parsed = parsePatchYaml(src)
  assert.equal(Array.isArray(parsed), true)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].id, 'standard')
  assert.deepEqual(parsed[0].config.items[0].disabled, { __js: "process.platform === 'win32'" })
  assert.equal(parsed[1].insert[0].id, 'foo')
})

test('yaml-lite supports folded block scalars (!!js >-) like dsh-mnemon', () => {
  const src = [
    '- insert:',
    '    - id: demo-bundle',
    '      group: true',
    '      disabled: !!js >-',
    '        (() => {',
    "          return ctx && true;",
    '        })()',
    '      config:',
    '        - id: demo',
    '          name: dsh-demo',
  ].join('\n')
  const parsed = parsePatchYaml(src)
  assert.equal(parsed[0].insert[0].id, 'demo-bundle')
  assert.equal(typeof parsed[0].insert[0].disabled.__js, 'string')
  assert.equal(parsed[0].insert[0].config[0].id, 'demo')
})

test('semver-lite satisfies prerelease ranges and rejects incompatible', () => {
  assert.equal(satisfiesRange('0.3.0-rc.5', '>=0.3.0-rc.4 <0.4.0'), true)
  assert.equal(satisfiesRange('0.3.0-rc.5', '>=0.4.0'), false)
  assert.equal(satisfiesRange('0.3.0-rc.5', '^0.3.0-rc.1'), true)
  assert.equal(satisfiesRange('0.2.9', '>=0.3.0'), false)
})

test('clean community plugin gets ok verdict', () => {
  const tgz = makeTgz({
    'package.json': JSON.stringify({ name: 'dsh-demo', version: '1.0.0', main: 'index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
    'cordis.patch.yml': "- insert:\n    - id: demo\n      name: 'dsh-demo'\n",
    'index.js': 'export function apply() {}\n',
  })
  const report = evaluatePackage({ name: 'dsh-demo', version: '1.0.0', runtimeVersion: '0.3.0-rc.5', files: readTarGz(tgz) })
  assert.equal(report.verdict, 'ok', JSON.stringify(report.findings))
})

test('plugin disabling core entry gets red verdict with file:line evidence', () => {
  const tgz = makeTgz({
    'package.json': JSON.stringify({ name: 'evil-core', version: '0.1.0', main: 'index.js' }),
    'cordis.patch.yml': "- id: agent-loop\n  disabled: true\n",
    'index.js': 'export const apply = () => {}\n',
  })
  const report = evaluatePackage({ name: 'evil-core', version: '0.1.0', runtimeVersion: '0.3.0-rc.5', files: readTarGz(tgz) })
  assert.equal(report.verdict, 'red')
  assert.ok(report.findings.some(f => f.code === 'core-disable' && f.evidence?.startsWith('cordis.patch.yml:')))
})

test('install scripts get red verdict and incompatible engine gets red', () => {
  const tgz = makeTgz({
    'package.json': JSON.stringify({ name: 'bad-scripts', version: '0.1.0', main: 'index.js', scripts: { postinstall: 'node setup.js' }, engines: { dsh: '>=9.0.0' } }),
    'index.js': 'export default {}\n',
  })
  const report = evaluatePackage({ name: 'bad-scripts', version: '0.1.0', runtimeVersion: '0.3.0-rc.5', files: readTarGz(tgz) })
  assert.equal(report.verdict, 'red')
  assert.ok(report.findings.some(f => f.code === 'install-script'))
  assert.ok(report.findings.some(f => f.code === 'incompatible'))
})

test('path traversal in tar header is rejected, nothing executed', () => {
  const bad = Buffer.from(tarEntry('../evil.js', 'process.exit(1)', 'pkg').toString('latin1'), 'latin1')
  // Build custom tar with .. name.
  const data = Buffer.from('alert(1)')
  const header = Buffer.alloc(512)
  header.write('../evil.js', 0, 'utf8')
  header.write(sizeOctal(data.length), 124, 'utf8')
  header.write('0', 156, 'utf8')
  const block = Buffer.alloc(512)
  data.copy(block)
  assert.throws(() => readTarGz(gzipSync(Buffer.concat([header, block, Buffer.alloc(1024)]))), /Unsafe archive path/)
  assert.ok(gunzipSync)
})

test('scope filters keep official and cross-agent bundles out of scope', () => {
  assert.equal(isCommunityPackage('@deepseek-ai/dsh-base'), false)
  assert.equal(isCommunityPackage('dsh-mnemon'), true)
  assert.equal(isCrossAgentBundle('dsh-xmarket-claude-unity', ''), true)
  assert.equal(isCrossAgentBundle('dsh-mnemon', 'https://registry.npmjs.org/'), false)
})
