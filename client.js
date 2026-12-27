/**
 * Bulk plugin updates, browser half.
 *
 * Adds an "Updates" tab to the Plugins page. The tab asks the Host's plugin
 * manager which installed registry bundles have a newer compatible version and
 * updates them one after another through the same `pluginManager.updateBundle`
 * Remote that a single bundle's update dialog uses.
 *
 * The run lives in a module-level store, not in the component: the Plugins page
 * renders only the selected tab, so leaving the tab unmounts the section while
 * the batch keeps installing.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-batch-updater',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'pluginUpdateAll'
    const SLOT = 'plugins.tab'
    const TAB_ID = 'plugin-update-all'
    const SELF_NAME = 'dsh-plugin-batch-updater'
    /** Installs run through pnpm; four registry checks in flight keep the wait honest without a burst. */
    const CHECK_CONCURRENCY = 4

    /** DSH 0.3 declared one `options` parameter for `listBundles`; 0.2 declared none, and the
     *  Remote gateway checks the argument count against the declaration. Probe both forms once
     *  per page and remember the one that answered, so later checks never retry past a real error. */
    let listBundlesArgs
    async function fetchBundles(pluginManager) {
      const forms = listBundlesArgs === undefined ? [[], [{}]] : [listBundlesArgs]
      let lastError
      for (const args of forms) {
        try {
          const listing = await pluginManager.listBundles(...args)
          listBundlesArgs = args
          return listing
        } catch (error) {
          lastError = error
        }
      }
      throw lastError
    }

    const en = {
      tab: 'Updates',
      checking: 'Checking installed plugins…',
      checkingProgress: 'Checking plugin {done}/{total}…',
      available: '{count} plugin update(s) available',
      upToDate: 'Everything is up to date',
      upToDateDetail: 'Every plugin that can update from its registry already has its latest compatible version.',
      checkFailed: '{count} version check(s) failed',
      checksAllFailed: 'Could not check for plugin updates',
      checksAllFailedDetail: 'The plugin registry did not answer. Check again, or read the Plugins list for details.',
      checksPartialFailed: 'Checked updates; {count} version check(s) failed',
      checksPartialFailedDetail: 'Every other plugin that can update from its registry already has its latest compatible version.',
      checkFailedDetails: 'View failed check details ({count})',
      recheck: 'Check again',
      updateAll: 'Update all ({count})',
      updateSelected: 'Update selected ({count})',
      selectAll: 'Select all',
      deselectAll: 'Deselect all',
      selectRow: 'Select {name} for update',
      runningSummary: 'Updating {index}/{total}',
      updating: 'Installing {name}; this can take a minute…',
      stop: 'Stop',
      stopping: 'Stopping…',
      retry: 'Retry',
      done: 'Finished: {ok} updated, {restart} need a restart, {fail} failed',
      stopped: 'Stopped: {ok} updated, {restart} need a restart, {fail} failed',
      restartNote: 'These updates change host code; restart DSH to apply them.',
      statusPending: 'Pending',
      statusRunning: 'Updating',
      statusDone: 'Updated',
      statusRestart: 'Restart needed',
      statusFailed: 'Failed',
      restored: '(the previous version was restored)',
      cancelled: 'The update was cancelled',
      failedGeneric: 'The update failed',
      gitNote: 'Plugins installed from Git or a local directory are not part of a bulk update.',
      gitNoteWithCount: '{count} plugin(s) installed from Git or a local directory are not part of a bulk update.',
    }

    const zh = {
      tab: '可更新',
      checking: '正在检查已安装插件…',
      checkingProgress: '正在检查第 {done}/{total} 个插件…',
      available: '有 {count} 个插件可更新',
      upToDate: '所有插件都是最新的',
      upToDateDetail: '所有能从注册表更新的插件都已经是可用的最新兼容版本。',
      checkFailed: '{count} 个插件的版本检查失败',
      checksAllFailed: '无法检查插件更新',
      checksAllFailedDetail: '注册表没有给出结果。可以重新检查，或到「已安装」列表查看具体报错。',
      checksPartialFailed: '已完成检查，{count} 个插件的版本检查失败',
      checksPartialFailedDetail: '其余能从注册表更新的插件都已经是可用的最新兼容版本。',
      checkFailedDetails: '查看失败详情（{count}）',
      recheck: '重新检查',
      updateAll: '全部更新（{count}）',
      updateSelected: '更新所选（{count}）',
      selectAll: '全选',
      deselectAll: '取消全选',
      selectRow: '选择更新 {name}',
      runningSummary: '正在更新 {index}/{total}',
      updating: '正在安装 {name}，这一步可能要一会儿…',
      stop: '停止',
      stopping: '正在停止…',
      retry: '重试',
      done: '更新完成：成功 {ok}，需重启 {restart}，失败 {fail}',
      stopped: '已停止：成功 {ok}，需重启 {restart}，失败 {fail}',
      restartNote: '这些更新改的是宿主侧代码，重启 DSH 后生效。',
      statusPending: '待更新',
      statusRunning: '更新中',
      statusDone: '已更新',
      statusRestart: '需重启',
      statusFailed: '失败',
      restored: '（已恢复旧版本）',
      cancelled: '更新已取消',
      failedGeneric: '更新失败',
      gitNote: '从 Git 或本地目录安装的插件不参与批量更新。',
      gitNoteWithCount: '另有 {count} 个从 Git 或本地目录安装的插件不参与批量更新。',
    }

    const CSS = `
      .upd-root { display: flex; flex-direction: column; gap: 16px; }
      .upd-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .upd-summary { flex: 1; min-width: 200px; margin: 0; font-size: 12px; line-height: 18px;
        color: var(--dsw-alias-label-tertiary); }
      .upd-summary[data-tone='info'] { color: var(--dsw-alias-state-business-primary); }
      .upd-summary[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      .upd-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .upd-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 28px;
        padding: 0 12px; border-radius: 8px; border: 0.5px solid var(--dsw-alias-border-l2);
        background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px;
        cursor: pointer; white-space: nowrap; }
      .upd-btn[data-kind='primary'] { border-color: transparent;
        background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-bg-base); font-weight: 500; }
      @media (hover: hover) {
        .upd-btn[data-kind='primary']:hover { background: var(--dsw-alias-button-primary-hover); }
      }
      .upd-btn[data-size='sm'] { height: 24px; padding: 0 9px; font-size: 12px; }
      .upd-btn:disabled { opacity: 0.45; cursor: default; }
      .upd-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid
        var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
      .upd-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .upd-list { display: flex; flex-direction: column; gap: 0; margin: 0; padding: 0; list-style: none; }
      .upd-row { display: flex; align-items: center; gap: 12px; margin: 0; padding: 8px;
        border-radius: 12px; }
      @media (hover: hover) { .upd-row:hover { background: var(--dsw-alias-interactive-bg-hover); } }
      .upd-check { width: 15px; height: 15px; margin: 0; flex: none;
        accent-color: var(--dsw-alias-button-primary-fill); cursor: pointer; }
      .upd-check:disabled { opacity: 0.45; cursor: default; }
      .upd-check:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid
        var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
      .upd-row-main { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }
      .upd-row-title { overflow: hidden; font-size: 14px; line-height: 20px; font-weight: 500;
        color: var(--dsw-alias-label-primary); text-overflow: ellipsis; white-space: nowrap; }
      .upd-row-name { overflow: hidden; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);
        text-overflow: ellipsis; white-space: nowrap; }
      .upd-row-error { margin: 2px 0 0; font-size: 12px; line-height: 18px;
        color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
      .upd-versions { display: inline-flex; flex: none; align-items: center; gap: 6px; font-size: 12px;
        line-height: 18px; font-family: var(--ds-font-family-code, ui-monospace, monospace);
        color: var(--dsw-alias-label-tertiary); }
      .upd-versions strong { font-weight: 500; color: var(--dsw-alias-label-primary); }
      .upd-chip { display: inline-flex; flex: none; align-items: center; gap: 4px; height: 18px;
        padding: 0 7px; border-radius: 9px; border: 0.5px solid var(--dsw-alias-border-l2);
        font-size: 10px; line-height: 1; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .upd-chip[data-status='running'] { border-color: transparent; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-state-business-primary); }
      .upd-chip[data-status='done'] { border-color: transparent; color: var(--dsw-alias-state-success-primary); }
      .upd-chip[data-status='restart'] { border-color: transparent; color: var(--dsw-alias-state-warn-primary); }
      .upd-chip[data-status='failed'] { border-color: transparent; color: var(--dsw-alias-state-error-primary); }
      .upd-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%;
        background: var(--dsw-alias-state-business-primary); animation: upd-pulse 1.1s ease-in-out infinite; }
      @keyframes upd-pulse { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { .upd-dot { animation: none; opacity: 0.8; } }
      .upd-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 56px 0;
        text-align: center; }
      .upd-empty-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 500;
        color: var(--dsw-alias-label-primary); }
      .upd-empty-text { margin: 0; max-width: 420px; font-size: 13px; line-height: 20px;
        color: var(--dsw-alias-label-secondary); }
      .upd-details { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .upd-details summary { cursor: pointer; color: var(--dsw-alias-state-error-primary); user-select: none; }
      .upd-details summary:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid
        var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px;
        border-radius: 4px; }
      .upd-details-list { margin: 6px 0 0; padding: 0 0 0 18px; display: flex; flex-direction: column; gap: 4px; }
      .upd-details-item { overflow-wrap: anywhere; }
      .upd-details-name { font-family: var(--ds-font-family-code, ui-monospace, monospace);
        color: var(--dsw-alias-label-primary); }
      .upd-footer { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
    `

    /** One value plus its listeners; reads stay cheap for the section's render. */
    function createStore(initial) {
      let snapshot = initial
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set: (next) => {
          snapshot = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    /** The newer version the Host can install: a bundle that accepts this runtime, not deprecated, not a prerelease. */
    function candidate(versions, currentVersion) {
      if (!Array.isArray(versions)) return undefined
      return versions.find(version => version.bundle === true
        && typeof version.version === 'string'
        && version.version !== currentVersion
        && version.incompatible === undefined
        && version.deprecated === undefined
        && version.prerelease !== true)
    }

    /** Map with at most `limit` calls in flight, preserving input order. */
    async function mapLimit(items, limit, run) {
      const results = new Array(items.length)
      let next = 0
      const worker = async () => {
        while (next < items.length) {
          const index = next
          next += 1
          results[index] = await run(items[index])
        }
      }
      await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
      return results
    }

    function titleOf(ctx, bundle) {
      const title = bundle.meta && bundle.meta.title
      if (title === undefined) return bundle.name
      try {
        return ctx.locale.resolveText(title)
      } catch {
        return bundle.name
      }
    }

    function diagnostic(error) {
      if (!error || typeof error !== 'object') return ''
      if (typeof error.diagnostic === 'string' && error.diagnostic !== '') return error.diagnostic
      if (typeof error.code === 'string') return error.code
      return ''
    }

    /** How one settled update reads: applied, waiting for a restart, or refused and why. */
    function classify(update, t) {
      const result = update && typeof update === 'object' ? update.result || {} : {}
      if (update && update.step === 'check') return { status: 'failed', error: diagnostic(result.error) }
      if (result.application === 'applied' || result.application === 'overridden') return { status: 'done', error: '' }
      if (result.application === 'restart-required') return { status: 'restart', error: '' }
      const restored = update && update.restore
      const restoredText = restored && restored.application === 'applied' ? t('restored') : ''
      const reason = diagnostic(result.error)
        || (result.application === 'cancelled' ? t('cancelled') : t('failedGeneric'))
      return { status: 'failed', error: [reason, restoredText].filter(Boolean).join(' ') }
    }

    function makeSection(ctx, t, store) {
      /** The batch and its stop flag live here, so a tab switch cannot cut a run short. */
      let running = false
      let stopRequested = false

      const load = async () => {
        if (running || store.getSnapshot().phase === 'checking') return
        store.set({
          phase: 'checking', rows: [], failedCheckItems: [], totalTargets: 0, nonRegistryCount: 0,
          problem: '', active: '', done: null, progress: null, checkProgress: { done: 0, total: 0 }, stopping: false,
        })
        try {
          const listing = await fetchBundles(ctx.remote.pluginManager)
          if (!listing.ok) throw new Error(listing.error.message)
          const profileBundles = listing.value.filter(bundle => bundle.installed === true
            && bundle.availability === 'profile'
            && bundle.removable === true)
          const targets = profileBundles.filter(bundle => bundle.update === 'registry'
            && typeof bundle.version === 'string')
          const nonRegistryCount = profileBundles.filter(bundle => bundle.update !== 'registry').length
          store.set({
            ...store.getSnapshot(),
            totalTargets: targets.length,
            nonRegistryCount,
            checkProgress: { done: 0, total: targets.length },
          })
          const checks = await mapLimit(targets, CHECK_CONCURRENCY, async (bundle) => {
            let answer
            try {
              answer = await ctx.remote.pluginManager.listVersions(bundle.name, {})
            } catch (error) {
              answer = { ok: false, error: { message: String(error && error.message ? error.message : error) } }
            }
            const state = store.getSnapshot()
            const done = state.checkProgress === null ? 0 : state.checkProgress.done + 1
            store.set({ ...state, checkProgress: { done, total: targets.length } })
            return { bundle, answer }
          })
          const rows = []
          const failedCheckItems = []
          for (const { bundle, answer } of checks) {
            if (!answer || !answer.ok) {
              const errMsg = answer && answer.error && answer.error.message
                ? String(answer.error.message)
                : t('failedGeneric')
              failedCheckItems.push({ name: bundle.name, title: titleOf(ctx, bundle), error: errMsg })
              continue
            }
            if (!answer.value || answer.value.status !== 'listed') {
              const value = answer.value && typeof answer.value === 'object' ? answer.value : {}
              const textOfValue = field => (typeof value[field] === 'string' && value[field].trim() !== '' ? value[field] : '')
              const statusMsg = textOfValue('reason')
                || textOfValue('problem')
                || textOfValue('status')
                || t('failedGeneric')
              failedCheckItems.push({ name: bundle.name, title: titleOf(ctx, bundle), error: statusMsg })
              continue
            }
            const next = candidate(answer.value.versions, bundle.version)
            if (next === undefined) continue
            rows.push({
              name: bundle.name, title: titleOf(ctx, bundle), from: bundle.version,
              to: next.version, registry: answer.value.registry, status: 'pending', error: '', selected: true,
            })
          }
          // Run self-update last so updating this bundle does not interrupt remaining queue items.
          rows.sort((a, b) => (a.name === SELF_NAME ? 1 : 0) - (b.name === SELF_NAME ? 1 : 0))
          store.set({
            phase: 'ready', rows, failedCheckItems, totalTargets: targets.length, nonRegistryCount,
            problem: '', active: '', done: null, progress: null, checkProgress: null, stopping: false,
          })
        } catch (error) {
          store.set({
            phase: 'ready', rows: [], failedCheckItems: [], totalTargets: 0, nonRegistryCount: 0,
            stopping: false, checkProgress: null,
            problem: String(error && error.message ? error.message : error),
            active: '', done: null, progress: null,
          })
        }
      }

      const toggleRow = (name) => {
        if (running) return
        const state = store.getSnapshot()
        const rows = state.rows.map(row => (row.name === name && row.status === 'pending'
          ? { ...row, selected: !row.selected }
          : row))
        store.set({ ...state, rows })
      }

      const toggleAll = () => {
        if (running) return
        const state = store.getSnapshot()
        const pending = state.rows.filter(row => row.status === 'pending')
        if (pending.length === 0) return
        const nextSelected = !pending.every(row => row.selected)
        const rows = state.rows.map(row => (row.status === 'pending'
          ? { ...row, selected: nextSelected }
          : row))
        store.set({ ...state, rows })
      }

      const run = async (only) => {
        if (running) return
        const state = store.getSnapshot()
        const queue = state.rows
          .map((row, index) => ({ row, index }))
          .filter(entry => (only === undefined
            ? entry.row.status === 'pending' && entry.row.selected
            : only.includes(entry.row.name)))
        if (queue.length === 0) return
        running = true
        stopRequested = false
        const rows = state.rows.slice()
        for (const { index } of queue) rows[index] = { ...rows[index], status: 'pending', error: '', selected: true }
        store.set({ ...state, phase: 'running', rows: rows.slice(), done: null, active: '', stopping: false })
        let ok = 0
        let restart = 0
        let failed = 0
        let stopped = false
        for (let step = 0; step < queue.length; step += 1) {
          if (stopRequested) { stopped = true; break }
          const { index } = queue[step]
          const row = rows[index]
          rows[index] = { ...row, status: 'running', error: '' }
          store.set({
            ...store.getSnapshot(), rows: rows.slice(), active: row.title,
            progress: { index: step + 1, total: queue.length },
          })
          let outcomeOfRow
          try {
            const answer = await ctx.remote.pluginManager.updateBundle(row.name, row.to, { registry: row.registry })
            outcomeOfRow = answer.ok
              ? classify(answer.value, t)
              : { status: 'failed', error: answer.error.message }
          } catch (error) {
            outcomeOfRow = { status: 'failed', error: String(error && error.message ? error.message : error) }
          }
          rows[index] = { ...row, status: outcomeOfRow.status, error: outcomeOfRow.error }
          if (outcomeOfRow.status === 'failed') failed += 1
          else if (outcomeOfRow.status === 'restart') restart += 1
          else ok += 1
          store.set({ ...store.getSnapshot(), rows: rows.slice() })
        }
        running = false
        stopRequested = false
        store.set({
          ...store.getSnapshot(), phase: 'ready', active: '', progress: null, stopping: false,
          done: { ok, restart, failed, stopped },
        })
      }

      const stop = () => {
        if (!running) return
        stopRequested = true
        store.set({ ...store.getSnapshot(), stopping: true })
      }

      return function UpdateAllSection() {
        const [state, setState] = React.useState(store.getSnapshot())
        React.useEffect(() => {
          setState(store.getSnapshot())
          return store.subscribe(() => { setState(store.getSnapshot()) })
        }, [])
        React.useEffect(() => {
          // The store outlives this component, so a tab switch never re-checks or restarts anything.
          if (store.getSnapshot().phase === 'idle') void load()
        }, [])

        const snapshot = state.phase === 'idle' ? { ...state, phase: 'checking' } : state
        const {
          phase, rows, failedCheckItems, totalTargets, nonRegistryCount,
          problem, active, done, progress, stopping,
        } = snapshot
        const checkProgress = snapshot.checkProgress
        const pendingRows = rows.filter(row => row.status === 'pending')
        const pendingCount = pendingRows.length
        const selectedCount = pendingRows.filter(row => row.selected).length
        const allPendingSelected = pendingCount > 0 && selectedCount === pendingCount
        const failedChecks = failedCheckItems.length
        const allChecksFailed = failedChecks > 0 && totalTargets > 0 && failedChecks === totalTargets
        const hasRestart = rows.some(row => row.status === 'restart')
        const busy = phase === 'checking' || phase === 'running'

        let statusText
        let tone
        if (problem !== '') {
          statusText = problem
          tone = 'error'
        } else if (phase === 'running') {
          statusText = progress === null ? t('runningSummary', { index: '1', total: '1' })
            : t('runningSummary', { index: String(progress.index), total: String(progress.total) })
          tone = 'info'
        } else if (phase === 'checking') {
          statusText = checkProgress !== null && checkProgress.total > 0
            ? t('checkingProgress', { done: String(checkProgress.done), total: String(checkProgress.total) })
            : t('checking')
          tone = undefined
        } else if (done !== null) {
          statusText = t(done.stopped ? 'stopped' : 'done', {
            ok: String(done.ok), restart: String(done.restart), fail: String(done.failed),
          })
          tone = done.failed > 0 ? 'error' : undefined
        } else if (rows.length > 0) {
          statusText = t('available', { count: String(rows.length) })
          tone = 'info'
        } else if (allChecksFailed) {
          statusText = t('checksAllFailed')
          tone = 'error'
        } else if (failedChecks > 0) {
          statusText = t('checksPartialFailed', { count: String(failedChecks) })
          tone = 'error'
        } else {
          statusText = t('upToDate')
          tone = undefined
        }

        const children = []
        if (phase === 'ready' && rows.length === 0) {
          const isAllFailure = problem !== '' || allChecksFailed
          children.push(h('div', { key: 'empty', className: 'upd-empty' },
            h('p', { className: 'upd-empty-title' },
              isAllFailure ? t('checksAllFailed')
                : failedChecks > 0 ? t('checksPartialFailed', { count: String(failedChecks) })
                  : t('upToDate')),
            h('p', { className: 'upd-empty-text' },
              isAllFailure ? t('checksAllFailedDetail')
                : failedChecks > 0 ? t('checksPartialFailedDetail')
                  : t('upToDateDetail')),
            h('button', {
              type: 'button', className: 'upd-btn', 'data-size': 'sm', disabled: busy,
              onClick: () => { void load() },
            }, t('recheck')),
          ))
        }
        if (rows.length > 0) {
          children.push(h('ul', { key: 'list', className: 'upd-list' }, rows.map(row => h('li', {
            key: row.name, className: 'upd-row', 'data-status': row.status,
          },
          row.status === 'pending'
            ? h('input', {
              type: 'checkbox',
              className: 'upd-check',
              checked: row.selected,
              disabled: busy,
              'aria-label': t('selectRow', { name: row.title }),
              onChange: () => { toggleRow(row.name) },
            })
            : null,
          h('div', { className: 'upd-row-main' },
            h('div', { className: 'upd-row-title', title: row.title }, row.title),
            h('div', { className: 'upd-row-name' }, row.name),
            row.error === '' ? null : h('p', { className: 'upd-row-error' }, row.error),
          ),
          h('span', { className: 'upd-versions' },
            h('span', null, row.from), h('span', null, '→'), h('strong', null, row.to),
          ),
          h('span', { className: 'upd-chip', 'data-status': row.status },
            row.status === 'running' ? h('span', { className: 'upd-dot', 'aria-hidden': true }) : null,
            t('status' + row.status.charAt(0).toUpperCase() + row.status.slice(1)),
          ),
          row.status === 'failed' && phase === 'ready'
            ? h('button', {
              type: 'button', className: 'upd-btn', 'data-size': 'sm',
              onClick: () => { void run([row.name]) },
            }, t('retry'))
            : null,
          ))))
        }
        if (phase === 'running') {
          children.push(h('p', { key: 'running', className: 'upd-note' },
            active === '' ? t('runningSummary', { index: '1', total: '1' }) : t('updating', { name: active })))
        } else if (hasRestart) {
          children.push(h('p', { key: 'restart', className: 'upd-note' }, t('restartNote')))
        }
        if (phase === 'ready' && failedChecks > 0) {
          children.push(h('details', { key: 'failed-details', className: 'upd-details' },
            h('summary', null, t('checkFailedDetails', { count: String(failedChecks) })),
            h('ul', { className: 'upd-details-list' }, failedCheckItems.map(item => h('li', {
              key: item.name, className: 'upd-details-item',
            },
            h('span', { className: 'upd-details-name' },
              item.title !== item.name ? `${item.title} (${item.name})` : item.name),
            `: ${item.error}`,
            ))),
          ))
        }
        children.push(h('p', { key: 'git', className: 'upd-footer' },
          nonRegistryCount > 0 ? t('gitNoteWithCount', { count: String(nonRegistryCount) }) : t('gitNote')))

        const primaryLabel = allPendingSelected || pendingCount === 0
          ? t('updateAll', { count: String(pendingCount) })
          : t('updateSelected', { count: String(selectedCount) })

        return h('section', { className: 'upd-root', 'aria-busy': busy ? 'true' : 'false' },
          h('style', null, CSS),
          h('div', { className: 'upd-toolbar' },
            h('p', { className: 'upd-summary', 'data-tone': tone, role: 'status', 'aria-live': 'polite' }, statusText),
            h('div', { className: 'upd-actions' },
              pendingCount > 1
                ? h('button', {
                  type: 'button', className: 'upd-btn', disabled: busy,
                  onClick: () => { toggleAll() },
                }, allPendingSelected ? t('deselectAll') : t('selectAll'))
                : null,
              h('button', {
                type: 'button', className: 'upd-btn', disabled: busy,
                onClick: () => { void load() },
              }, t('recheck')),
              phase === 'running'
                ? h('button', {
                  type: 'button', className: 'upd-btn', disabled: stopping,
                  onClick: () => { stop() },
                }, stopping ? t('stopping') : t('stop'))
                : h('button', {
                  type: 'button', className: 'upd-btn', 'data-kind': 'primary',
                  disabled: busy || selectedCount === 0,
                  onClick: () => { void run() },
                }, primaryLabel),
            ),
          ),
          children,
        )
      }
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote:pluginManager'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'plugin-update-all: dictionaries')
        const t = ctx.locale.bind(NS)
        const store = createStore({
          phase: 'idle', rows: [], failedCheckItems: [], totalTargets: 0, nonRegistryCount: 0,
          problem: '', active: '', done: null, progress: null, checkProgress: null, stopping: false,
        })
        const Section = makeSection(ctx, t, store)
        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          id: TAB_ID,
          order: 10,
          locale: NS,
          label: () => t('tab'),
        }, Section))
      },
    }
  },
})
