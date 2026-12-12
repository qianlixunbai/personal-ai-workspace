import type { NativeMethod, ShellStatus } from '../bridge/contracts'
import { StatusPanel } from '../components/StatusPanel'
import { StorageSettings } from '../components/StorageSettings'
import { useEffect, useRef, useState } from 'react'
import { FinanceAccounts } from '../components/FinanceAccounts'
import type { WorkspaceClient } from '../bridge/client'
import type { ModelAction, ModelFact, ModelSnapshot, ModelExecutionInspection } from '../bridge/models'
import { ModelExecutionRecords } from '../components/ModelExecutionRecords'
import { Icon } from '../components/Icon'
import type { Page } from '../app/navigation'
const maintenance: { method: NativeMethod; title: string; description: string }[] = [
  { method: 'native.openMemoryBackup', title: '记忆备份', description: '导出或恢复手动保存的记忆。' },
  { method: 'native.openWorkspaceBackup', title: '工作区备份', description: '包含记忆与对话；知识库需单独备份。' },
  { method: 'native.openKnowledgeBackup', title: '知识库备份', description: '导出或恢复文档与源版本。' },
]
const sections = [
  ['workspace-status-title', 'status', '系统状态'],
  ['models-title', 'cube', '模型管理'],
  ['settings-status-title', 'shield', '连接与凭据'],
  ['storage-title', 'memory', '数据与存储'],
  ['maintenance-title', 'history', '备份与恢复'],
  ['settings-finance-title', 'finance', '财务连接'],
  ['shortcuts-title', 'keyboard', '快捷键'],
  ['settings-privacy-title', 'book', '隐私说明'],
] as const
export type SettingsSection = typeof sections[number][0]

export function SettingsPage({ bridge, status, busy, open, refresh, onRuntimeUnconfirmed, navigate, section, select }: {
  section: SettingsSection; select: (target: SettingsSection) => void
  bridge: WorkspaceClient; status: ShellStatus | null; busy: boolean; open: (method: NativeMethod) => void; refresh: () => void
  onRuntimeUnconfirmed: (runtimeReachable: boolean) => void
  navigate?: (page: Page) => void
}) {
  useEffect(() => {
    window.scrollTo(0, 0)
    document.getElementById(section)?.focus({ preventScroll: true })
  }, [section])
  // Keep every panel mounted: changing categories must not discard an in-flight native receipt.
  return <div className="settings-page">
    <nav aria-label="设置分类" className="settings-nav">
      {sections.map(([target, icon, label]) => <button key={target} onClick={() => select(target)}
        aria-current={section === target ? 'page' : undefined}><Icon name={icon} />{label}</button>)}
    </nav>
    <div className="settings-content">
    <div hidden={section !== 'workspace-status-title'}><StatusPanel bridge={bridge} status={status} jumpTo={select} {...(navigate ? { navigate } : {})} /></div>
    <div hidden={section !== 'shortcuts-title'}><section className="card" aria-labelledby="shortcuts-title"><h2 id="shortcuts-title" tabIndex={-1}>快捷键</h2>
      <div className="shortcut-row"><span>在工作区内查找资料、记忆和历史消息</span><kbd>Ctrl + K</kbd></div>
      <div className="shortcut-row"><span>发送问题、摘要或翻译</span><kbd>Ctrl + Enter</kbd></div>
      <h3>快速助手</h3>
      <div className="shortcut-row"><span>选中文字后选择翻译、总结或解释</span><kbd>Ctrl + Alt + Shift + Q</kbd></div>
      <div className="shortcut-row"><span>直接翻译选中的文字</span><kbd>Ctrl + Alt + Shift + T</kbd></div>
      <p className="hint">也可从托盘打开。Esc 关闭浮窗并清除本次内容；结果需要手动复制。</p></section></div>
    <div id="settings-connection" hidden={section !== 'settings-status-title'}>
      <section className="card"><div className="card-heading"><h2 id="settings-status-title" tabIndex={-1}>本机运行状态</h2><button className="secondary" onClick={refresh} disabled={busy || !status}><Icon name="refresh" />刷新状态</button></div>
        <p className="hint">{!status || status.runtime !== 'Available' ? '下一步：刷新状态；若仍无法确认，请到“数据与存储”重新检查启动状态，并参照 docs/DEVELOPMENT.md 的启动与故障处理说明。'
          : status.credential !== 'Ready' ? '下一步：在原生窗口核对连接凭据；认证未通过前，模型与数据库可用性保持未知。'
          : '本机服务已响应并通过原生认证。请分别检查数据库和模型是否就绪。'}</p>
        <dl className="status-list">
          <div><dt>本机服务</dt><dd>{!status ? '等待连接' : status.runtime === 'Available' ? '本次检查可访问' : '待确认'}</dd></div>
          <div><dt>连接认证</dt><dd>{status ? { Ready: '本次认证通过', Missing: '未配置', Invalid: '凭据需要更新', Unavailable: '待确认' }[status.credential] : '等待连接'}</dd></div>
        </dl>
        <div className="operation-actions"><button disabled={busy || !status?.nativeEntries.includes('native.openCredentialFlow')} onClick={() => open('native.openCredentialFlow')}>管理连接凭据…</button><button disabled={busy || !status?.nativeEntries.includes('native.openBrowserPairing')} onClick={() => open('native.openBrowserPairing')}>浏览器翻译配对…</button></div>
        <details className="input-details"><summary>连接诊断</summary><dl className="status-list"><div><dt>运行中 Desktop 应用版本</dt><dd>{status?.applicationVersion && status.applicationVersion !== 'Unknown' ? status.applicationVersion : '未取得'}</dd></div><div><dt>运行中 Desktop 构建身份</dt><dd>{status?.applicationBuild ?? '未取得可靠构建身份'}</dd></div><div><dt>WebView2</dt><dd>{status?.webView ?? '等待检查'}</dd></div></dl><p className="hint">构建身份来自运行程序集内嵌信息，不代表当前源码、候选包或历史实机证据包相同，也不证明 Runtime 或模型就绪。</p></details></section>
    </div>
    <div hidden={section !== 'storage-title'}>
      <StorageSettings bridge={bridge} enabled={!!status && !busy} onRuntimeUnconfirmed={onRuntimeUnconfirmed} />
    </div>
    <div hidden={section !== 'models-title'}><ModelManagement bridge={bridge} enabled={!!status && !busy && status.runtime === 'Available' && status.credential === 'Ready'} /></div>
    <div id="settings-finance-title" tabIndex={-1} hidden={section !== 'settings-finance-title'}>
      <FinanceAccounts bridge={bridge} enabled={!!status && !busy} />
    </div>
    <section hidden={section !== 'maintenance-title'} className="card" aria-labelledby="maintenance-title"><h2 id="maintenance-title" tabIndex={-1}>备份与恢复</h2>
      <h3>开发工作区 · Profile</h3>
      <p>切换工作区请使用系统托盘。要创建加密备份或恢复到独立的新工作区，请先退出工作区，再通过开发版选择器进入“备份与恢复维护”。</p>
      <h3>按内容导出或恢复</h3><p className="hint backup-warning">备份包含明文个人内容，请妥善保管。恢复前请在原生窗口核对范围和目标位置。</p><div className="maintenance-list">{maintenance.map(entry => <article className="maintenance-row" key={entry.method}>
      <div><h3>{entry.title}</h3><p>{entry.description}</p></div><button className="secondary" onClick={() => open(entry.method)} disabled={busy || !status?.nativeEntries.includes(entry.method)}>打开<span className="sr-only"> {entry.title}</span></button>
    </article>)}</div></section>
    <section className="card settings-notices" hidden={section !== 'settings-privacy-title'}><h2 id="settings-privacy-title" tabIndex={-1}>隐私与高级说明</h2>
      <h3>本机存储</h3>
      <p>工作区默认使用 SQLite，也可单独配置 PostgreSQL。当前本机服务负责管理知识库源文件与数据目录。</p>
      <p>数据库与 Memory / Workspace 备份包含明文个人内容，请像个人文档一样保护备份。OS 账户与文件权限提供访问边界；当前不提供数据库加密、磁盘取证级擦除或同账户进程隔离。</p>
      <h3>草稿与授权</h3>
      <p>编辑草稿和搜索只保留在内存中。关闭或重新加载前，系统会保护未保存的记忆修改。凭据、配对信息、文件路径和备份内容由原生窗口处理。</p>
      <p>浏览器扩展只支持翻译。记忆需要你主动保存，在助手和对话中按次选择使用。</p>
      <h3>退出与后台进程</h3>
      <p>关闭 Main Workspace 只关闭此窗口，Desktop 托盘仍可使用。从托盘退出 Desktop 时会结束它直接启动并持有的开发 Runtime；必要时会终止进程，不保证所有退出均优雅完成。外部 Runtime、PostgreSQL 与 Ollama 不由本界面接管或停止；Ollama 中的模型驻留或外部执行不保证立即结束。</p>
    </section>
    </div>
  </div>
}

function ModelManagement({ bridge, enabled }: { bridge: WorkspaceClient; enabled: boolean }) {
  const [modelSnapshot, setSnapshot] = useState<ModelSnapshot | null>(null)
  const snapshot = enabled ? modelSnapshot : null
  const [handle, setHandle] = useState('')
  const [executions, setExecutions] = useState<ModelExecutionInspection | null>(null)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const generation = useRef(0)
  const inFlight = useRef(false)
  useEffect(() => {
    const reset = () => { generation.current++; inFlight.current = false; setWorking(false); setSnapshot(null); setExecutions(null); setHandle(''); setMessage(''); setError('') }
    const unsubscribe = bridge.onSession(reset)
    const unsubscribeLifecycle = bridge.onStorageStartup(reset)
    return () => { generation.current++; unsubscribe(); unsubscribeLifecycle() }
  }, [bridge])
  useEffect(() => {
    if (!enabled) { generation.current++; inFlight.current = false; setWorking(false); setSnapshot(null); setExecutions(null); setHandle(''); setMessage(''); setError('') }
  }, [enabled])
  const inspect = async () => {
    if (inFlight.current || !enabled) return
    inFlight.current = true; const current = ++generation.current; setWorking(true); setSnapshot(null); setExecutions(null); setHandle(''); setError(''); setMessage('正在只读核对模型状态…')
    try {
      const next = await bridge.inspectModels()
      if (current === generation.current) { setSnapshot(next); setHandle(''); setMessage('状态已更新，未加载模型。') }
    } catch (problem) { if (current === generation.current) { setSnapshot(null); setError(problem instanceof Error ? problem.message : '模型状态不可用。'); setMessage('') } }
    finally { if (current === generation.current) { inFlight.current = false; setWorking(false) } }
  }
  const inspectExecutions = async () => {
    if (inFlight.current || !enabled) return
    inFlight.current = true; const current = ++generation.current; setWorking(true); setSnapshot(null); setExecutions(null); setHandle(''); setError(''); setMessage('正在读取本地执行记录…')
    try {
      const next = await bridge.inspectModelExecutions()
      if (current === generation.current) { setExecutions(next); setMessage('本地记录已读取；未联系 Ollama，也未修改执行状态。') }
    } catch (problem) {
      if (current === generation.current) { setError(problem instanceof Error ? problem.message : '执行记录暂时无法读取。'); setMessage('') }
    } finally { if (current === generation.current) { inFlight.current = false; setWorking(false) } }
  }
  const mutate = async (action: ModelAction, target: string) => {
    if (inFlight.current || !enabled || !snapshot || !target) return
    inFlight.current = true; const current = ++generation.current; setWorking(true); setExecutions(null); setError(''); setMessage('请在原生确认窗口核对精确操作。')
    const request = { action, handle: target, expectedSelectionRevision: snapshot.status.selectionRevision,
      recoveryGeneration: action === 'RECOVER' ? snapshot.status.recoveryGeneration : null }
    try {
      const result = await bridge.mutateModel(request)
      if (current !== generation.current) return
      if (result.outcome !== 'CANCELLED') { setSnapshot(result.snapshot); setHandle('') }
      setMessage(result.outcome === 'CANCELLED' ? '已拒绝或确认过期；未提交操作。' : result.outcome === 'UNKNOWN'
        ? '提交结果未知。仅核对当前状态，不自动重发；请只读刷新后人工核对 revision。' : '操作已完成；请刷新列表后继续。')
    } catch (problem) { if (current === generation.current) { setSnapshot(null); setHandle(''); setError(problem instanceof Error ? problem.message : '模型操作被拒绝。'); setMessage('') } }
    finally { if (current === generation.current) { inFlight.current = false; setWorking(false) } }
  }
  const s = snapshot?.status
  const selected = snapshot?.catalog?.models.find(model => model.handle === handle)
  const configured = snapshot?.catalog?.models.find(model => model.model === s?.configuredModel && (!s.configuredDigest || model.digest === s.configuredDigest))
  const idle = !!s && s.reserved + s.queued + s.executing + s.draining === 0 && !s.switching
  const disabled = !enabled || working
  const fact = (value: ModelFact | undefined, yes: string, no: string) => value === 'TRUE' ? yes : value === 'FALSE' ? no : '尚未确认'
  const readyLabel = !s ? '尚未确认' : s.ready ? snapshot?.catalog && !snapshot.error && !s.error ? '本次报告 Ready' : '已有验证记录；本次可用性待确认' : '尚未就绪'
  const nextStep = !enabled ? '先在“连接与凭据”中刷新本机状态。Runtime 未确认可访问并通过原生认证时，Ollama 与模型状态未知。'
    : !s ? '点击“只读刷新模型”查看已安装的模型和验证状态。失败后可手动重试。'
    : s.uncertain ? '原执行缺少可核验的结束证明，恢复暂不可用。可只读刷新状态；重启或人工确认不能解除阻断。'
    : snapshot?.error?.code === 'ProviderUnavailable' ? '请检查本机 Ollama 服务是否可以访问，再点“只读刷新模型”。'
    : snapshot?.error || s.error || s.installed === 'UNKNOWN' ? '请核对 Ollama 服务和模型来源，再点“只读刷新模型”。'
    : s.installed === 'FALSE' ? '当前配置模型未确认安装；在外部 Ollama 核对已安装模型，再刷新并在此选择受支持模型。'
    : s.switching ? '等待本次切换结束后显式刷新，不重复提交。'
    : !snapshot?.catalog ? '显式只读刷新以核对本次模型可用性；已有验证记录不代表当前仍可用。'
    : !s.ready ? '在此核对模型选择；需要验证时使用高级模型操作中的验证加载，并在原生窗口明确确认。'
    : '可继续发起文本任务；本次 Ready 只表示 Runtime 的准入结果，不保证后续执行成功。'
  return <section className="card models-panel" aria-labelledby="models-title" aria-busy={working}>
    <div className="card-heading"><h2 id="models-title" tabIndex={-1}>本机模型</h2><button className="secondary" disabled={disabled} onClick={() => { void inspect() }}><Icon name="refresh" />只读刷新模型</button></div>
    <div className="model-overview"><div><span className="quiet-label">本机服务记录的模型</span><strong>{s?.activeModel ?? (s?.configuredModel ? `${s.configuredModel}（配置选择）` : working ? '正在读取…' : '未取得模型名称')}</strong></div><span className={`model-state ${s?.uncertain || s?.error ? 'needs-attention' : ''}`}>{s?.uncertain ? '执行结果待确认' : s?.switching ? '正在切换' : readyLabel}</span></div>
    {s && <dl className="model-facts">
      <div><dt>安装状态</dt><dd>{fact(s.installed, '已安装', '未安装')}</dd></div>
      <div><dt>当前驻留</dt><dd>{fact(s.loaded, '已加载', '未加载')}</dd></div>
      <div><dt>本机执行 / 排队</dt><dd>{s.executing} / {s.queued}</dd></div>
    </dl>}
    <p className="hint">{nextStep}</p>
    {!s && <p className="hint">只读检查不会启动或切换模型。</p>}
    {s?.uncertain && <p role="alert" className="error">上一次模型执行是否完成尚未确认。AI 请求、切换和释放已暂停。请先核对外部服务；刷新不会清除此状态。<small>MODEL_EXECUTION_UNCERTAIN</small></p>}
    {s?.error && !s.uncertain && !snapshot?.error && <p role="alert" className="error">模型状态需要处理：{s.error}</p>}
    {snapshot?.error && <p role="alert" className="error">{snapshot.error.code === 'ProviderUnavailable' ? '暂时无法连接本机 Ollama，模型可用性尚未确认。' : snapshot.error.message}</p>}
    <details className="input-details"><summary>模型诊断</summary>
    <dl className="status-list">
      {s?.error && <div><dt>模型状态代码</dt><dd>{s.error}</dd></div>}
      {snapshot?.error && <div><dt>服务响应</dt><dd>{snapshot.error.message}</dd></div>}
      <div><dt>Ollama 可访问性</dt><dd>{snapshot?.catalog ? '本次目录查询可访问（Runtime 代查）' : '尚未确认；不代表 Ollama 未启动'}</dd></div>
      <div><dt>Runtime 验证记录</dt><dd>{s?.activeModel ?? '尚未取得'}</dd></div>
      <div><dt>配置选择</dt><dd>{s?.configuredModel ?? '尚未确认'} · 版本 {s?.selectionRevision ?? '未知'}</dd></div>
      <div><dt>安装 / 驻留 / 验证 Ready</dt><dd>{fact(s?.installed, '已安装', '未安装')} / {fact(s?.loaded, '已加载', '未加载')} / {readyLabel}</dd></div>
      <div><dt>本地执行 / 排队 / draining</dt><dd>{s ? `${s.executing} / ${s.queued} / ${s.draining}（reservation ${s.reserved}）` : 'Unknown'}</dd></div>
      <div><dt>远端执行</dt><dd>{s?.uncertain ? '完成未知；AI、切换与释放 STOP' : s ? '无 unresolved guard；不证明其他客户端空闲' : 'Unknown'}</dd></div>
      <div><dt>Recovery generation</dt><dd>{s?.recoveryGeneration ?? '尚未核对'}</dd></div>
    </dl><p className="hint">Ollama 可访问、模型已安装、驻留、验证 Ready 与正在执行是不同事实。驻留和历史验证记录不代表当前有模型执行；本地计数不证明其他客户端空闲。只读刷新不会加载、验证或恢复模型。</p></details>
    {!!snapshot?.catalog?.models.length && <><div className="model-controls"><label className="model-picker">本地模型 <select value={handle} disabled={disabled || !snapshot?.catalog} onChange={event => setHandle(event.target.value)}>
      <option value="">选择已安装的模型</option>{snapshot?.catalog?.models.map(model => <option key={model.handle} value={model.handle}>{model.model} · {model.runner}</option>)}
    </select></label>
      <button className="primary" disabled={disabled || !selected || !idle || s?.uncertain} onClick={() => { void mutate('SWITCH', handle) }}>切换模型…</button>
    </div>
    {selected && <details className="input-details"><summary>所选模型详情</summary><p className="hint">本地来源已核验 · 上下文 {selected.contextLimit} · 图片能力尚未验收</p><p className="hint">{selected.runner} · {selected.digest}</p></details>}
    <p className="hint">加载可能影响其他共享客户端的模型驻留，每次操作都需要原生窗口确认。</p></>}
    {snapshot?.catalog?.models.length === 0 && <p className="hint">没有通过当前安全检查的本地模型。</p>}
    <details className="advanced-section"><summary>高级模型操作与恢复</summary>
    <div className="card-heading">
      <button className="secondary" disabled={disabled || !selected || !idle || s?.uncertain || !s?.activeModel || s.activeModel === selected.model && s.activeRunner === selected.runner && s.activeDigest === selected.digest} onClick={() => { void mutate('RELEASE_OLD_THEN_SWITCH', handle) }}>释放旧模型后切换…</button>
      <button className="secondary" disabled={disabled || !selected || !idle || s?.uncertain} onClick={() => { void mutate('RELEASE', handle) }}>释放所选模型…</button>
    </div>
    <div className="card-heading">
      <button className="secondary" disabled={disabled || !configured || !idle || s?.uncertain} onClick={() => { if (configured) void mutate('VALIDATE', configured.handle) }}>确认原选择的验证加载</button>
      <button className="secondary" disabled={disabled} onClick={() => { void inspectExecutions() }}>查看阻断请求（只读）</button>
      <button className="secondary" disabled title="缺少原执行的所有权与结束证明">恢复暂不可用</button>
    </div>
    <p className="hint">普通切换不会主动释放旧模型。加载仍可能触发 Ollama 自动驱逐旧模型或其他客户端驻留模型；失败不自动恢复旧显存状态。每次操作均须原生确认。</p>
    <p className="hint">恢复需要原执行的所有权与结束证明。当前外部 Ollama 路径尚不能提供这项证明，因此保留未知执行记录并暂停恢复；人工勾选、模型驻留列表和本地任务数不能替代它。</p>
    {executions && <ModelExecutionRecords inspection={executions} />}
    <p className="hint">只支持已安装且通过审核的本地 metadata 子集；外部 local-only 配置未验证。Provider 声明 Vision 不表示 Workspace 支持图片处理。</p>
    </details>
    {error && <p role="alert" className="error">{error}</p>}{message && <p role="status">{message}</p>}
  </section>
}
