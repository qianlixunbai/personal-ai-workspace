import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceClient } from '../bridge/client'
import type { NativeMethod, ShellStatus } from '../bridge/contracts'
import { pages, pageFromHash } from './navigation'
import { readTheme, saveTheme } from './theme'
import { SettingsPage, type SettingsSection } from '../pages/SettingsPage'
import { MemoryPage } from '../pages/MemoryPage'
import type { MemoryDraftReceiver, MemoryLeaveGuard } from '../pages/MemoryPage'
import { emptyMemory } from '../bridge/memory'
import type { MemoryDraftSource } from '../bridge/memory'
import { OperationPage } from '../pages/OperationPage'
import { ConversationsPage } from '../pages/ConversationsPage'
import { FinancePage } from '../pages/FinancePage'
import { KnowledgePage } from '../pages/KnowledgePage'
import { Icon } from '../components/Icon'
import { FlightMark } from '../components/FlightMark'
import { ModelMenu } from '../components/ModelMenu'
import { WorkspaceSearchDialog } from '../components/WorkspaceSearchDialog'

export function App({ bridge }: { bridge: WorkspaceClient }) {
  const [page, setPage] = useState(() => pageFromHash(location.hash))
  const [theme, setTheme] = useState(readTheme)
  const [status, setStatus] = useState<ShellStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('正在连接工作区…')
  const [searchOpen, setSearchOpen] = useState(false)
  const generation = useRef(0)
  const statusRequest = useRef(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const pageRef = useRef(page); pageRef.current = page
  const leaveMemory = useRef<MemoryLeaveGuard>(leave => leave())
  const receiveMemoryDraft = useRef<MemoryDraftReceiver>(() => false)
  const [collapsed, setCollapsed] = useState(false)
  const [section, setSection] = useState<SettingsSection>('workspace-status-title')
  const registerLeave = useCallback((guard: MemoryLeaveGuard) => { leaveMemory.current = guard; return () => { leaveMemory.current = leave => leave() } }, [])
  const registerDraft = useCallback((receive: MemoryDraftReceiver) => { receiveMemoryDraft.current = receive; return () => { receiveMemoryDraft.current = () => false } }, [])
  const draftFromSource = (content: string, role: MemoryDraftSource) => {
    const token = generation.current
    if (!receiveMemoryDraft.current({ ...emptyMemory(), content }, () => {
      if (token === generation.current) navigate('memory')
    }, role)) setNotice('请先完成记忆编辑器中的操作，再重试。')
  }
  const navigate = (next: typeof page, target?: SettingsSection) => {
    const commit = () => {
      setSearchOpen(false)
      if (next === 'settings') setSection(target ?? 'workspace-status-title')
      history.replaceState(null, '', `#/${next}`)
      setPage(next)
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    }
    if (next === pageRef.current && !target) return
    if (pageRef.current === 'memory') leaveMemory.current(commit); else commit()
  }
  useEffect(() => {
    let disposed = false
    const bootstrap = () => {
      const current = ++generation.current
      const request = ++statusRequest.current
      setSearchOpen(false); setStatus(null); setBusy(true); setError(''); setNotice('正在检查本机状态…')
      void bridge.bootstrap().then(result => { if (!disposed && current === generation.current && request === statusRequest.current) { setStatus(result); setNotice('') } })
        .catch(() => { if (!disposed && current === generation.current) { setError('工作区连接失败。请从原生窗口关闭后重新打开。'); setNotice('') } })
        .finally(() => { if (!disposed && current === generation.current) setBusy(false) })
    }
    const unsubscribe = bridge.onSession(bootstrap)
    const unsubscribeLifecycle = bridge.onStorageStartup(() => {
      const current = generation.current, request = ++statusRequest.current
      setStatus(previous => previous ? { ...previous, runtime: 'Unavailable', credential: 'Unavailable' } : previous)
      void bridge.refreshStatus().then(result => {
        if (!disposed && current === generation.current && request === statusRequest.current) setStatus(result)
      }).catch(() => {
        if (!disposed && current === generation.current && request === statusRequest.current)
          setStatus(previous => previous ? { ...previous, runtime: 'Unavailable', credential: 'Unavailable' } : previous)
      })
    })
    if (bridge.ready) bootstrap()
    const timer = setTimeout(() => { if (!disposed && !bridge.ready) { setBusy(false); setError('无法连接工作区，请从托盘打开 Quick Assistant，或关闭后重新打开工作区。'); setNotice('') } }, 12_000)
    if (!bridge.available) { setBusy(false); setError('请通过桌面 Main Workspace 打开此页面。'); setNotice('') }
    return () => { disposed = true; generation.current++; unsubscribe(); unsubscribeLifecycle(); clearTimeout(timer) }
  }, [bridge])
  useEffect(() => {
    const route = () => {
      const next = pageFromHash(location.hash)
      if (next === pageRef.current) return
      if (pageRef.current === 'memory') history.replaceState(null, '', '#/memory')
      navigate(next)
    }
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    const search = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !event.ctrlKey ||
        event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k' || !status || busy || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setSearchOpen(true)
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [status, busy])
  useEffect(() => {
    if (!notice || busy) return
    const timer = setTimeout(() => setNotice(''), 4000)
    return () => clearTimeout(timer)
  }, [notice, busy])
  const run = async (method?: NativeMethod) => {
    const current = generation.current
    const request = method ? statusRequest.current : ++statusRequest.current
    setBusy(true); setError(''); setNotice(method ? '请在原生窗口中继续。' : '正在刷新本机状态…')
    if (!method) setStatus(previous => previous ? { ...previous, runtime: 'Unavailable', credential: 'Unavailable' } : previous)
    try {
      if (method) await bridge.open(method)
      else { const result = await bridge.refreshStatus(); if (current === generation.current && request === statusRequest.current) setStatus(result) }
      if (current === generation.current) setNotice(method ? '原生入口已打开' : '状态已刷新')
    } catch (problem) { if (current === generation.current) { setError(problem instanceof Error ? problem.message : '操作暂时不可用。'); setNotice('') } }
    finally { if (current === generation.current) { setBusy(false); if (method) heading.current?.focus({ preventScroll: true }) } }
  }
  const invalidateRuntimeObservation = (runtimeReachable: boolean) => {
    statusRequest.current++
    setStatus(previous => previous ? { ...previous, runtime: runtimeReachable ? previous.runtime : 'Unavailable',
      credential: previous.credential === 'Ready' ? 'Unavailable' : previous.credential } : previous)
  }
  const current = pages.find(item => item.id === page)!
  const runtimeConfirmed = status?.runtime === 'Available' && status.credential === 'Ready'
  const runtimeLabel = status ? runtimeConfirmed ? '本机已连接' : '连接待确认' : busy ? '正在连接' : '连接不可用'
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    saveTheme(next)
    setTheme(next)
  }
  return <div className={`workspace workspace-${page}`} data-collapsed={collapsed}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus() }}>跳到页面内容</a>
    <aside className="sidebar">
      <div className="brand" aria-label="Personal AI Workspace"><FlightMark /><div>Personal AI<span>Workspace</span></div></div>
      <button className="workspace-search-entry" title="查找工作区 (Ctrl+K)" aria-label="查找工作区" aria-keyshortcuts="Control+k"
        disabled={!status || busy} onClick={() => setSearchOpen(true)}><Icon name="search" /><span className="nav-copy">查找工作区</span><kbd>Ctrl K</kbd></button>
      <nav className="workspace-navigation" aria-label="工作区页面">{(['工作', '资料', '业务'] as const).map(group => <div className="nav-group" key={group}>
        <p className="nav-group-label">{{ 工作: '工作区', 资料: '个人资料', 业务: '应用' }[group]}</p>
        {pages.filter(item => item.group === group).map(item => <a key={item.id} href={`#/${item.id}`} title={item.label} aria-label={item.label}
          onClick={event => { event.preventDefault(); navigate(item.id) }} aria-current={item.id === page ? 'page' : undefined}>
          <Icon name={item.id} /><span className="nav-copy">{item.label}</span></a>)}</div>)}</nav>
      <label className="workspace-picker"><span className="sr-only">工作区页面</span><select value={page} onChange={event => navigate(event.target.value as typeof page)}>{pages.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <div className="sidebar-bottom">
        <div className="rail-actions">
          <a className="settings-link" href="#/settings" title="设置" aria-label="设置" aria-current={page === 'settings' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('settings') }}><Icon name="settings" /><span className="nav-copy">设置</span></a>
          <button className="theme-button" title={`切换到${theme === 'light' ? '深色' : '浅色'}主题`} onClick={toggleTheme}><Icon name={theme === 'light' ? 'moon' : 'sun'} /></button>
        </div>
        <button className="runtime-link" title={`${runtimeLabel}，查看本机运行状态`} aria-label={`${runtimeLabel}，查看本机运行状态`} onClick={() => navigate('settings', 'workspace-status-title')}>
          <span className={`dot ${runtimeConfirmed ? 'online' : ''}`} /><span className="nav-copy">{runtimeLabel}</span><span className="development-label">开发版</span>
        </button>
      </div>
    </aside>
    <main id="main-content" tabIndex={-1}>
      <header className="page-header">
        <button className="rail-toggle" title={collapsed ? '展开侧边栏' : '收起侧边栏'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><Icon name="panel" /></button>
        <h1 ref={heading} tabIndex={-1}>{current.label}<span lang="en">{current.name}</span></h1>
        {(page === 'assistant' || page === 'translate') &&
          <ModelMenu key={page} bridge={bridge} connected={runtimeConfirmed} open={() => navigate('settings', 'models-title')} />}
        {page === 'finance' && <span className="readonly-label"><Icon name="shield" />只读</span>}
      </header>
      <div className="page-content" aria-busy={busy}>
        {(['assistant', 'translate'] as const).map(kind => <div key={kind} hidden={page !== kind}>
          <OperationPage kind={kind} bridge={bridge} enabled={!!status && !busy} visible={page === kind} navigate={navigate} /></div>)}
        <div hidden={page !== 'conversations'}><ConversationsPage bridge={bridge} enabled={!!status && !busy} visible={page === 'conversations'} onMemoryDraft={draftFromSource} /></div>
        <div hidden={page !== 'memory'}><MemoryPage bridge={bridge} enabled={!!status && !busy} visible={page === 'memory'} registerLeave={registerLeave} registerDraft={registerDraft} openBackup={() => { void run('native.openMemoryBackup') }} /></div>
        <div hidden={page !== 'knowledge'}><KnowledgePage bridge={bridge} enabled={!!status && !busy} visible={page === 'knowledge'} onMemoryDraft={draftFromSource} /></div>
        {page === 'finance' && <FinancePage bridge={bridge} enabled={!!status && !busy} openSettings={() => navigate('settings', 'settings-finance-title')} />}
        {page === 'settings' && <SettingsPage section={section} select={setSection} bridge={bridge} status={status} busy={busy} open={method => { void run(method) }} refresh={() => { void run() }} onRuntimeUnconfirmed={invalidateRuntimeObservation} navigate={navigate} />}
        {error && <div role="alert" className="toast error">{error}<button title="关闭提示" onClick={() => setError('')}><Icon name="close" /></button></div>}
        {notice && <div role="status" className="toast">{busy ? <span className="spinner" /> : <Icon name="check" />}{notice}</div>}
      </div>
    </main>
    {searchOpen && !!status && !busy && <WorkspaceSearchDialog bridge={bridge} close={() => setSearchOpen(false)} />}
  </div>
}
