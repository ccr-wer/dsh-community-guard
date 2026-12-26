/**
 * Settings surface for dsh-community-guard (社区插件体检).
 * Plain ModuleLoader format — zero build step. React comes from the page's module table.
 */

window.__ModuleLoader__.load({
  id: 'dsh-community-guard',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'settings.communityGuard'
    const PACKAGE = 'dsh-community-guard'

    const dictionaries = {
      zh: {
        nav: '社区插件体检',
        title: '社区插件体检',
        blurb: '只针对 DSH 社区插件：装前花三秒看一眼会不会搞坏宿主，装完清爽管理。',
        modeBlock: '红线默认拦截',
        modeWarn: '只提醒不拦截',
        modeHint: '只改本插件页的安装按钮行为，不影响你在别处安装。',
        scopeNote: '只管社区插件；@deepseek-ai 官方插件和 xmarket / 跨 Agent 导入的不在这里检查。',
        tabPreview: '装前预览',
        tabInstalled: '已装管理',
        tabUsage: '闲置提醒',
        tabRollback: '快照回滚',
        inputPlaceholder: '输入社区插件名（如 dsh-mnemon）或 pkg@version',
        previewBtn: '开始预览',
        checking: '正在拉取并检查…',
        checkMore: '从社区索引找',
        searchBtn: '搜索',
        verdictOk: '可以安装',
        verdictWarn: '看一眼',
        verdictRed: '别装',
        installBtn: '安装这个插件',
        installing: '安装中…',
        forceBtn: '仍要安装（我已确认风险）',
        refresh: '重新扫描',
        enable: '启用',
        disable: '停用',
        backup: '立即备份快照',
        restore: '恢复此快照',
        emptyInstalled: '没有找到可管理的社区插件（官方与跨 Agent 导入的已排除）。',
        emptySnapshots: '还没有快照。通过本插件安装会自动保存一份，也可以点「立即备份快照」。',
        hintRollback: '恢复快照会把 profile 的 package.json 与 cordis.patch.yml 写回备份时的样子；重启 DSH 后完全生效。',
      },
      en: {
        nav: 'Community Guard',
        title: 'Community Plugin Guard',
        blurb: 'Pre-install preview for DSH community plugins. Keeps host config safe.',
        modeBlock: 'Block red lines',
        modeWarn: 'Warn only',
        modeHint: 'Only affects installs made from this page.',
        scopeNote: 'Community plugins only; official @deepseek-ai bundles and cross-agent imports are excluded.',
        tabPreview: 'Preview',
        tabInstalled: 'Installed',
        tabUsage: 'Idle',
        tabRollback: 'Rollback',
        inputPlaceholder: 'Package name (e.g. dsh-mnemon) or pkg@version',
        previewBtn: 'Preview',
        checking: 'Fetching and checking…',
        checkMore: 'From community index',
        searchBtn: 'Search',
        verdictOk: 'OK to install',
        verdictWarn: 'Review',
        verdictRed: 'Avoid',
        installBtn: 'Install',
        installing: 'Installing…',
        forceBtn: 'Install anyway',
        refresh: 'Refresh',
        enable: 'Enable',
        disable: 'Disable',
        backup: 'Backup snapshot now',
        restore: 'Restore',
        emptyInstalled: 'No community plugins to manage.',
        emptySnapshots: 'No snapshots yet.',
        hintRollback: 'Restores package.json and cordis.patch.yml. Restart DSH afterwards.',
      },
    }

    const LEVEL_STYLE = {
      ok: { labelKey: 'verdictOk', color: 'var(--dsw-alias-state-success-primary,#18a058)', bg: 'var(--dsw-alias-bg-module-platform)' },
      warn: { labelKey: 'verdictWarn', color: 'var(--dsw-alias-state-warn-label,#d48806)', bg: 'var(--dsw-alias-bg-module-platform)' },
      red: { labelKey: 'verdictRed', color: 'var(--dsw-alias-state-error-primary,#d03050)', bg: 'var(--dsw-alias-bg-module-platform)' },
      info: { labelKey: 'verdictOk', color: 'var(--dsw-alias-label-secondary)', bg: 'transparent' },
    }

    function createRpc(transport) {
      return async function call(endpoint, payload, signal) {
        const reply = await transport.call('/api', `community-guard/${endpoint}`, payload, signal)
        if (reply?.ok !== true) {
          const err = new Error(reply?.error?.message ?? '社区插件体检请求失败')
          err.code = reply?.error?.code
          err.extra = reply?.error?.details
          throw err
        }
        return reply.value
      }
    }

    function Button(props) {
      const { variant = 'secondary', busy = false, children, ...rest } = props
      return h('button', {
        type: 'button',
        className: `cg-btn cg-btn-${variant}`,
        ...rest,
        disabled: rest.disabled === true || busy,
      }, children)
    }

    function Card(props) {
      return h('section', { className: 'cg-card' }, [
        props.title ? h('div', { className: 'cg-card-head', key: 'head' }, [
          h('h2', { className: 'cg-card-title', key: 'title' }, props.title),
          props.actions ? h('div', { className: 'cg-card-actions', key: 'actions' }, props.actions) : null,
        ]) : null,
        props.children,
      ])
    }

    function Badge(props) {
      const style = LEVEL_STYLE[props.tone] || LEVEL_STYLE.info
      return h('span', {
        className: 'cg-badge',
        style: { color: style.color, background: style.bg },
      }, props.children)
    }

    function PreviewCard(props) {
      const { report, rpc, t, onChanged, busy, setBusy } = props
      const [error, setError] = React.useState('')
      if (!report) return null
      const style = LEVEL_STYLE[report.verdict] || LEVEL_STYLE.info

      async function doInstall(force) {
        setBusy('install')
        setError('')
        try {
          const res = await rpc('install', { spec: report.spec, name: report.meta?.name, version: report.meta?.version, preview: report, force })
          if (res.error) {
            setError(res.error.message || '安装未执行')
            if (res.error.details?.preview) {
              // Parent already holds the preview; surface the message.
            }
          } else {
            onChanged?.(res)
          }
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy('')
        }
      }

      const canInstall = report.verdict !== 'red' || props.mode === 'warn' || props.forceAllowed === true

      return h(Card, {
        title: `${report.meta?.name || ''}${report.meta?.version ? ' @ ' + report.meta.version : ''}`,
        actions: h(Badge, { tone: report.verdict }, t(style.labelKey)),
      }, [
        h('p', { className: 'cg-summary', key: 'summary', style: { color: style.color } }, report.summary || ''),
        report.meta?.description ? h('p', { className: 'cg-desc', key: 'desc' }, report.meta.description) : null,
        report.findings.length === 0
          ? h('div', { className: 'cg-empty-mini', key: 'none' }, '5 项宿主安全检查全部通过')
          : h('ul', { className: 'cg-findings', key: 'findings' }, report.findings.map((f, i) => h('li', { className: 'cg-finding', key: i }, [
            h('div', { className: 'cg-finding-head', key: 'h' }, [
              h('span', { className: `cg-dot cg-dot-${f.level}`, key: 'dot' }),
              h('span', { className: 'cg-finding-title', key: 't' }, f.title),
            ]),
            h('div', { className: 'cg-finding-detail', key: 'd' }, f.detail),
            f.evidence ? h('code', { className: 'cg-evidence', key: 'e' }, f.evidence) : null,
          ]))),
        h('div', { className: 'cg-meta', key: 'meta' },
          `来源：${report.source === 'market' ? 'DSH 社区索引' : report.source === 'local' ? '本地目录' : 'npm'} · 扫描 ${report.scannedFiles || 0} 个文件 · 未执行任何代码`),
        report.outOfScope ? null : h('div', { className: 'cg-actions-row', key: 'actions' }, [
          canInstall
            ? h(Button, { key: 'install', variant: 'primary', busy: busy === 'install', onClick: () => doInstall(false) },
                busy === 'install' ? t('installing') : t('installBtn'))
            : h(Button, { key: 'force', variant: 'danger', busy: busy === 'install', onClick: () => doInstall(true) }, t('forceBtn')),
        ]),
        error ? h('div', { className: 'cg-error', key: 'err' }, error) : null,
      ])
    }

    function GuardSection(props) {
      const { rpc, t } = props
      const [tab, setTab] = React.useState('preview')
      const [usage, setUsage] = React.useState(null)
      const [mode, setMode] = React.useState('block')
      const [input, setInput] = React.useState('')
      const [report, setReport] = React.useState(null)
      const [searchQuery, setSearchQuery] = React.useState('')
      const [searchResults, setSearchResults] = React.useState([])
      const [installed, setInstalled] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        rpc('status').then(res => { if (res?.preferences?.mode) setMode(res.preferences.mode) }).catch(() => {})
      }, [])

      function loadInstalled() {
        setError('')
        rpc('installed/list').then(setInstalled).catch(err => setError(err.message))
      }

      function loadUsage() {
        rpc('usage/list').then(setUsage).catch(() => {})
      }

      React.useEffect(() => { loadUsage() }, [])

      React.useEffect(() => {
        if (tab === 'installed') loadInstalled()
      }, [tab])

      function runPreview(overrides) {
        const payload = overrides || { spec: input.trim() }
        if (!payload.spec && !payload.name) return
        setBusy('preview')
        setError('')
        setReport(null)
        rpc('preview', payload)
          .then(setReport)
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function doSearch() {
        setBusy('search')
        setError('')
        rpc('market/search', { query: searchQuery.trim() })
          .then(res => setSearchResults(res.entries || []))
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function toggleItem(kind, id, enabled) {
        setBusy(`${kind}:${id}`)
        setError('')
        rpc('installed/toggle', { kind, id, enabled })
          .then(res => {
            setNotice(res.nextStep || (res.application === 'applied' ? '已生效' : `已保存（${res.application}）`))
            loadInstalled()
          })
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function makeSnapshot() {
        setBusy('snapshot')
        rpc('snapshots/create', { label: 'manual' })
          .then(() => { setNotice('已保存当前 profile 快照'); loadInstalled() })
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function toggleUsagePlugin(item, enabled) {
        if (item.kind !== 'bundle') return
        setBusy(`bundle:${item.name}`)
        rpc('installed/toggle', { kind: 'bundle', id: item.name, enabled })
          .then(res => {
            setNotice(`${item.name}：${res.nextStep || (enabled ? '已启用' : '已停用')}`)
            loadUsage()
          })
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function muteUsage(name, muted) {
        setBusy(`mute:${name}`)
        rpc('usage/mute', { name, muted })
          .then(() => loadUsage())
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function markUsed(name) {
        setBusy(`used:${name}`)
        rpc('usage/mark-used', { name })
          .then(() => loadUsage())
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      function restoreSnap(id) {
        setBusy(`restore:${id}`)
        rpc('snapshots/restore', { id })
          .then(res => setNotice(res.nextStep || '已恢复'))
          .catch(err => setError(err.message))
          .finally(() => setBusy(''))
      }

      return h('div', { className: 'cg-root' }, [
        h('div', { className: 'cg-header', key: 'header' }, [
          h('h1', { className: 'cg-title', key: 'title' }, t('title')),
          h('p', { className: 'cg-blurb', key: 'blurb' }, t('blurb')),
          h('p', { className: 'cg-scope', key: 'scope' }, t('scopeNote')),
        ]),
        h('div', { className: 'cg-toolbar', key: 'toolbar' }, [
          h('div', { className: 'cg-tabs', role: 'tablist' }, [
            ['preview', t('tabPreview')], ['installed', t('tabInstalled')],
            ['usage', `${t('tabUsage')}${usage?.staleCount > 0 ? ` (${usage.staleCount})` : ''}`],
            ['rollback', t('tabRollback')],
          ].map(([key, label]) => h('button', {
            key,
            type: 'button',
            role: 'tab',
            'aria-selected': tab === key,
            className: `cg-tab${tab === key ? ' is-active' : ''}`,
            onClick: () => { setTab(key); setNotice(''); setError('') },
          }, label))),
          h('div', { className: 'cg-mode', key: 'mode' }, [
            h('button', {
              type: 'button',
              className: `cg-chip${mode === 'block' ? ' is-on' : ''}`,
              onClick: () => { setMode('block'); rpc('config/update', { mode: 'block' }).catch(() => {}) },
            }, t('modeBlock')),
            h('button', {
              type: 'button',
              className: `cg-chip${mode === 'warn' ? ' is-on' : ''}`,
              onClick: () => { setMode('warn'); rpc('config/update', { mode: 'warn' }).catch(() => {}) },
            }, t('modeWarn')),
          ]),
        ]),
        notice ? h('div', { className: 'cg-notice', key: 'notice', role: 'status' }, notice) : null,
        error ? h('div', { className: 'cg-error', key: 'error' }, error) : null,
        tab !== 'usage' && usage?.staleCount > 0 ? h('div', { className: 'cg-idle-banner', key: 'idle-banner' }, [
          h('div', { className: 'cg-idle-banner-text', key: 't' }, [
            h('strong', null, `有 ${usage.staleCount} 个非原生插件超过 ${usage.thresholdDays || 7} 天未被使用`),
            h('span', { className: 'cg-idle-sub' }, '建议关闭不常用的插件以减轻启动与运行负担。'),
          ]),
          h('div', { className: 'cg-idle-banner-actions', key: 'a' }, usage.plugins.filter(p => p.stale).slice(0, 3).map(p => h('div', { className: 'cg-idle-mini', key: p.name }, [
            h('span', { className: 'cg-idle-name', key: 'n' }, p.name),
            p.kind === 'bundle'
              ? h(Button, { variant: 'danger', busy: busy === `bundle:${p.name}`, onClick: () => toggleUsagePlugin(p, false) }, '关闭')
              : null,
          ]))),
        ]) : null,

        tab === 'usage' ? h('div', { className: 'cg-tab-body', key: 'usage' }, [
          h(Card, {
            key: 'usage-card',
            title: '非原生插件使用情况',
            actions: h(Button, { busy: busy === 'usage-refresh', onClick: () => { setBusy('usage-refresh'); Promise.resolve(loadUsage()).finally(() => setBusy('')) } }, t('refresh')),
          }, [
            h('p', { className: 'cg-hint', key: 'u-hint' }, '统计所有非 @deepseek-ai 官方插件（含社区与跨 Agent 导入的插件）。统计口径：模型调用（按 provider）和工具执行（按工具归属）；纯界面皮肤/后台服务型插件若超过 7 天没触发上述事件，会提示你确认。不会自动关闭任何插件。'),
            !usage || usage.plugins.length === 0
              ? h('div', { className: 'cg-empty', key: 'u-empty' }, '未发现非原生插件。')
              : usage.plugins.map(item => h('div', { className: `cg-row-item${item.stale ? ' is-stale' : ''}`, key: item.name }, [
                h('div', { className: 'cg-row-main', key: 'm' }, [
                  h('div', { className: 'cg-row-name', key: 'n' }, [
                    item.name,
                    item.stale ? h('span', { className: 'cg-stale-tag', key: 'tag' }, `超 ${usage.thresholdDays} 天未使用`) : null,
                    !item.enabled ? h('span', { className: 'cg-muted-tag', key: 'off' }, '已停用') : null,
                  ]),
                  h('div', { className: 'cg-row-desc', key: 'd' }, item.muted
                    ? '已忽略闲置提醒'
                    : item.lastUsedAt
                      ? `最近使用：${new Date(item.lastUsedAt).toLocaleString()}（${item.daysIdle < 1 ? '不到 1' : Math.floor(item.daysIdle)} 天前）· 工具调用 ${item.toolCount} 次 · 模型调用 ${item.modelCount} 次`
                      : `近 ${usage.thresholdDays} 天内未观察到工具或模型调用记录（记录起点 ${new Date(item.firstSeenAt || Date.now()).toLocaleDateString()}）`),
                ]),
                h('div', { className: 'cg-actions-row', key: 'actions' }, [
                  item.stale ? h(Button, { key: 'used', busy: busy === `used:${item.name}`, onClick: () => markUsed(item.name) }, '我还在用') : null,
                  !item.muted ? h(Button, { key: 'mute', busy: busy === `mute:${item.name}`, onClick: () => muteUsage(item.name, true) }, '不再提醒') : null,
                  item.kind === 'bundle' && !item.readOnly
                    ? h(Button, {
                        key: 'toggle',
                        variant: item.enabled ? 'danger' : 'primary',
                        busy: busy === `bundle:${item.name}`,
                        onClick: () => toggleUsagePlugin(item, !item.enabled),
                      }, item.enabled ? '关闭插件' : '重新开启')
                    : null,
                ]),
              ])),
          ]),
        ]) : null,

        tab === 'preview' ? h('div', { className: 'cg-tab-body', key: 'preview' }, [
          h(Card, { key: 'input-card' }, [
            h('div', { className: 'cg-input-row', key: 'row' }, [
              h('input', {
                className: 'cg-input',
                value: input,
                placeholder: t('inputPlaceholder'),
                onChange: e => setInput(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter') runPreview() },
              }),
              h(Button, { variant: 'primary', busy: busy === 'preview', onClick: () => runPreview() },
                busy === 'preview' ? t('checking') : t('previewBtn')),
            ]),
            h('p', { className: 'cg-hint', key: 'hint' }, t('modeHint')),
          ]),
          h('details', { className: 'cg-details', key: 'search' }, [
            h('summary', { key: 's' }, t('checkMore')),
            h('div', { className: 'cg-input-row', key: 'sr' }, [
              h('input', {
                className: 'cg-input',
                value: searchQuery,
                placeholder: '在社区索引中搜索关键词…',
                onChange: e => setSearchQuery(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter') doSearch() },
              }),
              h(Button, { busy: busy === 'search', onClick: doSearch }, t('searchBtn')),
            ]),
            searchResults.length > 0 ? h('ul', { className: 'cg-search-list', key: 'list' }, searchResults.map(item => h('li', { className: 'cg-search-item', key: item.name }, [
              h('div', { className: 'cg-search-main', key: 'm' }, [
                h('div', { className: 'cg-search-name', key: 'n' }, `${item.name} @ ${item.version}`),
                h('div', { className: 'cg-search-desc', key: 'd' }, item.description),
              ]),
              h(Button, {
                key: 'b',
                busy: busy === 'preview',
                onClick: () => runPreview({ name: item.name, version: item.version, indexUrl: item.indexUrl }),
              }, t('previewBtn')),
            ]))) : null,
          ]),
          report ? h(PreviewCard, { key: 'report', report, rpc, t, busy, setBusy, mode, onChanged: (res) => {
            setNotice(`${res.nextStep || '安装流程结束'}（已自动保存快照 ${res.snapshot?.id || ''}）`)
            setReport(res.preview ? { ...report } : report)
          } }) : null,
        ]) : null,

        tab === 'installed' ? h('div', { className: 'cg-tab-body', key: 'installed' }, [
          h(Card, {
            key: 'bundles',
            title: `社区插件（${installed?.bundles?.length ?? 0}）`,
            actions: h(Button, { onClick: loadInstalled }, t('refresh')),
          }, [
            !installed || installed.bundles.length === 0
              ? h('div', { className: 'cg-empty', key: 'empty' }, t('emptyInstalled'))
              : installed.bundles.map(b => h('div', { className: 'cg-row-item', key: b.id }, [
                h('div', { className: 'cg-row-main', key: 'm' }, [
                  h('div', { className: 'cg-row-name', key: 'n' }, `${b.name}${b.version ? '  ' + b.version : ''}`),
                  h('div', { className: 'cg-row-desc', key: 'd' },
                    `${b.enabled ? '已启用' : '已停用'} · ${b.rowsCount} 个条目 · ${b.startedAtBoot ? '本次启动已加载' : '本次未加载'}${b.source ? ' · ' + b.source : ''}`),
                ]),
                h(Button, {
                  key: 'b',
                  disabled: b.readOnly,
                  busy: busy === `bundle:${b.id}`,
                  onClick: () => toggleItem('bundle', b.id, !b.enabled),
                }, b.enabled ? t('disable') : t('enable')),
              ])),
            installed?.plugins?.length > 0 ? h('div', { key: 'extra-title' }, [
              h('h3', { className: 'cg-subhead', key: 'h3' }, '单独插入的社区插件条目'),
              ...installed.plugins.map(p => h('div', { className: 'cg-row-item', key: p.id }, [
                h('div', { className: 'cg-row-main', key: 'm' }, [
                  h('div', { className: 'cg-row-name', key: 'n' }, `${p.name}（${p.patchId}）`),
                  h('div', { className: 'cg-row-desc', key: 'd' }, `状态：${p.fiberPhase}`),
                ]),
                h(Button, {
                  key: 'b',
                  disabled: p.readOnly,
                  busy: busy === `plugin:${p.id}`,
                  onClick: () => toggleItem('plugin', p.id, !p.enabled),
                }, p.enabled ? t('disable') : t('enable')),
              ])),
            ]) : null,
          ]),
        ]) : null,

        tab === 'rollback' ? h('div', { className: 'cg-tab-body', key: 'rollback' }, [
          h(Card, {
            key: 'snaps',
            title: '安装前快照',
            actions: h(Button, { variant: 'primary', busy: busy === 'snapshot', onClick: makeSnapshot }, t('backup')),
          }, [
            h('p', { className: 'cg-hint', key: 'hint' }, t('hintRollback')),
            !installed || installed.snapshots.length === 0
              ? h('div', { className: 'cg-empty', key: 'empty' }, t('emptySnapshots'))
              : installed.snapshots.map(s => h('div', { className: 'cg-row-item', key: s.id }, [
                h('div', { className: 'cg-row-main', key: 'm' }, [
                  h('div', { className: 'cg-row-name', key: 'n' }, s.label),
                  h('div', { className: 'cg-row-desc', key: 'd' }, `${new Date(s.createdAt).toLocaleString()} · 包含 ${(s.files || []).join(', ')}`),
                ]),
                h(Button, {
                  key: 'r',
                  variant: 'danger',
                  busy: busy === `restore:${s.id}`,
                  onClick: () => restoreSnap(s.id),
                }, t('restore')),
              ])),
          ]),
        ]) : null,
      ])
    }

    function IconMark() {
      return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true },
        h('path', { d: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z' }),
        h('path', { d: 'M9 12l2 2 4-4' }))
    }

    const STYLE = `
.cg-root{max-width:860px;display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary)}
.cg-title{margin:0 0 6px;font-size:20px;font-weight:600}
.cg-blurb{margin:0 0 4px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.cg-scope{margin:0;color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
.cg-toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.cg-tabs{display:inline-flex;gap:4px;padding:3px;border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
.cg-tab{border:none;background:transparent;padding:6px 14px;border-radius:8px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.cg-tab.is-active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.cg-mode{display:flex;gap:6px}
.cg-chip{border:1px solid var(--dsw-alias-border-l2);background:transparent;padding:4px 10px;border-radius:999px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.cg-chip.is-on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3)}
.cg-tab-body{display:flex;flex-direction:column;gap:12px}
.cg-card{padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:12px}
.cg-card-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
.cg-card-title{margin:0;font-size:14px;font-weight:600;overflow-wrap:anywhere}
.cg-badge{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.cg-summary{margin:0;font-size:14px;font-weight:600}
.cg-desc{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.cg-hint{margin:0;color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
.cg-input-row{display:flex;gap:8px;align-items:center;margin-bottom:8px}
.cg-input{flex:1;min-width:200px;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}
.cg-input:focus{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px;border-color:transparent}
.cg-btn{display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.cg-btn:disabled{opacity:.5;cursor:not-allowed}
.cg-btn-primary{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1);border-color:transparent}
.cg-btn-danger{color:var(--dsw-alias-state-error-primary,#d03050);border-color:var(--dsw-alias-state-error-primary,#d03050)}
.cg-findings{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.cg-finding{padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:4px}
.cg-finding-head{display:flex;align-items:center;gap:8px}
.cg-dot{width:8px;height:8px;border-radius:50%;display:inline-block}
.cg-dot-red{background:#d03050}
.cg-dot-warn{background:#d48806}
.cg-dot-info{background:#18a058}
.cg-finding-title{font-size:13px;font-weight:600}
.cg-finding-detail{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:18px}
.cg-evidence{font-size:11px;color:var(--dsw-alias-label-caption);font-family:var(--dsw-font-mono,ui-monospace,monospace)}
.cg-meta{font-size:11px;color:var(--dsw-alias-label-caption)}
.cg-actions-row{display:flex;gap:8px;flex-wrap:wrap}
.cg-empty-mini{padding:12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-size:12px;color:var(--dsw-alias-state-success-primary,#18a058)}
.cg-empty{padding:20px 12px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px}
.cg-details{padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.cg-details summary{cursor:pointer;margin-bottom:8px}
.cg-search-list{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.cg-search-item{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.cg-search-main{min-width:0;flex:1}
.cg-search-name{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.cg-search-desc{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cg-row-item{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.cg-row-item:last-child{border-bottom:none}
.cg-row-main{flex:1;min-width:0}
.cg-row-name{font-size:13px;font-weight:600;overflow-wrap:anywhere}
.cg-row-desc{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-top:2px;overflow-wrap:anywhere}
.cg-subhead{margin:6px 0 0;font-size:13px;font-weight:600}
.cg-notice{padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-state-success-primary,#18a058);font-size:12px;line-height:18px}
.cg-error{padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-state-error-primary,#d03050);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.cg-idle-banner{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:10px;border:1px solid var(--dsw-alias-state-warn-label,#d48806);background:var(--dsw-alias-bg-module-platform)}
.cg-idle-banner-text{display:flex;flex-direction:column;gap:3px;font-size:13px;color:var(--dsw-alias-label-primary)}
.cg-idle-sub{font-size:12px;color:var(--dsw-alias-label-secondary)}
.cg-idle-banner-actions{display:flex;gap:10px;flex-wrap:wrap}
.cg-idle-mini{display:inline-flex;align-items:center;gap:8px;padding:4px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2)}
.cg-idle-name{font-size:12px;font-family:var(--dsw-font-mono,ui-monospace,monospace)}
.cg-stale-tag{margin-left:8px;padding:2px 7px;border-radius:6px;background:rgba(208,48,80,.12);color:var(--dsw-alias-state-error-primary,#d03050);font-size:11px;font-weight:600}
.cg-muted-tag{margin-left:8px;padding:2px 7px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:11px}
.cg-row-item.is-stale{background:rgba(208,48,80,.03);border-radius:8px;padding:10px}
`

    const INJECT = ['slots', 'locale', 'connection']

    return {
      inject: INJECT,
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'community-guard: copy')
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = PACKAGE
          tag.textContent = STYLE
          document.head.append(tag)
          return () => tag.remove()
        }, 'community-guard: style')

        const rpc = createRpc(ctx.get('connection').rpc)
        const t = ctx.locale.bind(NS)
        const Section = p => h(GuardSection, { ...p, rpc, t })

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'community-guard',
          order: 17,
          label: () => t('nav'),
          locale: NS,
        }, Section))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'community-guard',
        }, IconMark))
      },
    }
  },
})
