import { useEffect, useRef, useState } from 'react'
import { BridgeError, WorkspaceClient } from '../bridge/client'
import type { SelectedMemory } from '../bridge/contracts'
import { isTitle, isDraftMessage } from '../bridge/conversations'
import type { ConversationAdmission, ConversationDetail, ConversationList, ConversationStatus, FailureCode, ConversationDraftFile } from '../bridge/conversations'
import { ConversationMemoryPreview } from '../components/ConversationMemoryPreview'
import { ConversationSearch } from '../components/ConversationSearch'
import { ConfirmationDialog } from '../components/ConfirmationDialog'
import { AnswerContent } from '../components/AnswerContent'
import { WorkspaceSearchDialog } from '../components/WorkspaceSearchDialog'
import type { ConversationSearchHit } from '../bridge/conversations'
import { ConversationExcerptMemory } from '../components/ConversationExcerptMemory'
import { Icon } from '../components/Icon'

const failureText: Record<FailureCode, string> = {
  EXECUTION_INTERRUPTED: 'Runtime 重启中断了执行。', PROVIDER_UNAVAILABLE: '本机 Ollama 不可用。', MODEL_UNAVAILABLE: '本机模型不可用。',
  QUEUE_FULL: '执行队列已满。', POLICY_DENIED: '执行策略拒绝了请求。', EXECUTION_FAILED: '执行失败。', STORAGE_UNAVAILABLE: '存储暂时不可用。',
}
const safeText = (problem: unknown) => problem instanceof BridgeError ? problem.message : '工作区暂时不可用，请刷新后检查。'
type Pending = { turnId: string; canCancel: boolean } | null

export function ConversationsPage({ bridge, enabled, visible, onMemoryDraft }: {
  bridge: WorkspaceClient; enabled: boolean; visible: boolean; onMemoryDraft?: (content: string, role: 'USER' | 'ASSISTANT') => void
}) {
  const [status, setStatus] = useState<ConversationStatus>('ACTIVE')
  const [pages, setPages] = useState({ ACTIVE: 0, ARCHIVED: 0 })
  const [list, setList] = useState<ConversationList | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [admission, setAdmission] = useState<ConversationAdmission | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [draft, setDraft] = useState('')
  const [draftReview, setDraftReview] = useState<{ file: ConversationDraftFile; original: string; generation: number } | null>(null)
  const [preparation, setPreparation] = useState<{ conversationId: string; title: string; draft: string; generation: number } | null>(null)
  const [memories, setMemories] = useState<SelectedMemory[]>([])
  const [retainMemories, setRetainMemories] = useState(false)
  const [previewTurn, setPreviewTurn] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [title, setTitle] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [listLoading, setListLoading] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [turnNumber, setTurnNumber] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pollingError, setPollingError] = useState(false)
  const [transition, setTransition] = useState<{ action: () => void; generation: number } | null>(null)
  const generation = useRef(0)
  const listGeneration = useRef(0)
  const detailQueue = useRef<Promise<void>>(Promise.resolve())
  const selectedRef = useRef<string | null>(null)
  const detailRef = useRef<ConversationDetail | null>(null)
  const historyView = useRef<HTMLDivElement>(null)
  const historyFocus = useRef<{ conversationId: string; sequence: number; generation: number } | null>(null)
  const statusRef = useRef(status); statusRef.current = status
  const pagesRef = useRef(pages); pagesRef.current = pages
  const composing = useRef(false)
  const actionLock = useRef(false)
  const discover = useRef(true)
  const editor = useRef<HTMLTextAreaElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const sendAllowed = enabled && !busy && !historyLoading && !pending && !pollingError && !stale && detail?.conversation.status === 'ACTIVE'
  const preparationCurrent = useRef({ draft, allowed: false })
  preparationCurrent.current = { draft, allowed: !!sendAllowed && visible && !transition }
  const bytes = new TextEncoder().encode(draft).length
  const invalid = !draft.trim() || draft.length > 3000 || bytes > 5632
  const validTurn = /^[1-9][0-9]{0,3}$/.test(turnNumber.trim()) && Number(turnNumber) <= (detail?.totalTurns ?? 0)
  const unsavedTitle = title !== null && title !== detail?.conversation.title
  const requestTransition = (action: () => void) => {
    if (!enabled || !visible || actionLock.current || transition) return
    if (draft.length || unsavedTitle) setTransition({ action, generation: generation.current })
    else action()
  }
  const saveMemoryDraft = (messageId: string) => {
    if (!enabled || !visible || actionLock.current || historyLoading) return
    const turn = detailRef.current?.turns.find(item => item.status !== 'PENDING'
      && (item.userMessage.messageId === messageId || item.assistantMessage?.messageId === messageId))
    const message = turn?.userMessage.messageId === messageId ? turn.userMessage : turn?.assistantMessage
    if (message) onMemoryDraft?.(message.content, message.role)
  }

  const loadList = async (filter = statusRef.current, page = pagesRef.current[filter]) => {
    const token = ++listGeneration.current
    setListLoading(true)
    try {
      const next = await bridge.listConversations(filter, page)
      if (token !== listGeneration.current) return
      if (page > 0 && page * 10 >= next.total) { setPages(previous => ({ ...previous, [filter]: Math.max(0, Math.ceil(next.total / 10) - 1) })); return }
      setList(next)
      if (discover.current) {
        discover.current = false
        if (next.items[0] && !selectedRef.current) await chooseConversation(next.items[0].id)
      }
    } catch (problem) { if (token === listGeneration.current) { setList(null); setError(safeText(problem)) } }
    finally { if (token === listGeneration.current) setListLoading(false) }
  }
  // Serial detail requests prevent overlapping polls/navigation. Only the current
  // page and a pending identity are retained; a latest-page probe is never appended.
  const loadDetail = (id: string, page?: number, observe = false, focus?: number | 'latest'): Promise<void> => {
    if (!observe) setPreviewTurn(null)
    const token = generation.current
    const work = async () => {
      if (token !== generation.current || selectedRef.current !== id) return
      if (!observe) setHistoryLoading(true)
      try {
        let next = await bridge.getConversation(id, page ?? (observe && detailRef.current ? Math.max(0, Math.ceil(detailRef.current.totalTurns / 10) - 1) : 0))
        if (token !== generation.current) return
        const last = Math.max(0, Math.ceil(next.totalTurns / 10) - 1)
        if (page === undefined && last !== next.page) next = await bridge.getConversation(id, last)
        if (token !== generation.current) return
        const previous = detailRef.current
        if (observe && previous && previous.page !== next.page) {
          const updated = { ...previous, conversation: next.conversation, totalTurns: next.totalTurns }
          detailRef.current = updated; setDetail(updated)
        } else {
          detailRef.current = next; setDetail(next)
          const sequence = focus === 'latest' ? next.totalTurns : focus
          if (sequence !== undefined && next.turns.some(turn => turn.sequence === sequence)) {
            historyFocus.current = { conversationId: id, sequence, generation: token }
            setTurnNumber(String(sequence)); setNotice(`已定位到第 ${sequence} 轮。`)
          }
        }
        // Older-page reads keep the latest pending identity; opening/refresh always
        // discovers latest durable truth, including after a new document/session.
        if (next.page === Math.max(0, Math.ceil(next.totalTurns / 10) - 1)) {
          const turn = next.turns.find(x => x.status === 'PENDING')
          setPending(turn ? { turnId: turn.turnId, canCancel: turn.canCancel } : null)
        }
        if (next.conversation.status === 'ARCHIVED') { setMemories([]); setRetainMemories(false); setStale(false) }
        setPollingError(false)
      } catch (problem) {
        if (token === generation.current) { setError(safeText(problem)); setPollingError(true) }
      } finally { if (token === generation.current) setHistoryLoading(false) }
    }
    const result = detailQueue.current.then(work)
    detailQueue.current = result.catch(() => {})
    return result
  }
  const chooseConversation = async (id: string | null, hit?: ConversationSearchHit): Promise<boolean> => {
    const old = selectedRef.current
    if (id !== null && id === old) return true
    const token = ++generation.current
    actionLock.current = true; setBusy(true); setHistoryLoading(!!id); setError(''); setNotice('')
    try {
      // Stage the destination before discarding any local work. A missing source,
      // failed latest-page read or stale search hit leaves the current editor intact.
      let next = id ? await bridge.getConversation(id, hit ? Math.floor((hit.sequence - 1) / 10) : 0) : null
      if (token !== generation.current) return false
      const last = next ? Math.max(0, Math.ceil(next.totalTurns / 10) - 1) : 0
      const latest = next && next.page !== last ? await bridge.getConversation(id!, last) : next
      if (token !== generation.current) return false
      if (hit && !next?.turns.some(turn => turn.turnId === hit.turnId && turn.sequence === hit.sequence
        && [turn.userMessage.messageId, turn.assistantMessage?.messageId].includes(hit.messageId))) {
        setError('该匹配消息已不可用，请重新查找。当前草稿已保留。'); return false
      }
      if (!hit) next = latest
      else if (next && latest) next = { ...next, conversation: latest.conversation, totalTurns: latest.totalTurns }
      try {
        if (old) await bridge.clearConversationMemories(old)
        if (token !== generation.current) return false
        if (id) await bridge.clearConversationMemories(id)
        if (token !== generation.current) return false
      } catch (problem) {
        // Some scopes may already be cleared. Do not show them as reusable selections.
        if (token === generation.current) { setMemories([]); setRetainMemories(false); setStale(false) }
        throw problem
      }
      selectedRef.current = id; detailRef.current = next; composing.current = false
      historyFocus.current = hit && id ? { conversationId: id, sequence: hit.sequence, generation: token } : null
      setTurnNumber(hit ? String(hit.sequence) : ''); setPreviewTurn(null)
      setSelected(id); setDetail(next); setAdmission(null); setDraft(''); setDraftReview(null); setMemories([]); setRetainMemories(false); setStale(false)
      const pendingTurn = latest?.turns.find(turn => turn.status === 'PENDING')
      setPending(pendingTurn ? { turnId: pendingTurn.turnId, canCancel: pendingTurn.canCancel } : null)
      setTitle(null); setDeleting(false); setPollingError(false)
      if (hit) setNotice(`已定位到第 ${hit.sequence} 轮。`)
      return true
    } catch (problem) {
      if (token === generation.current) setError(safeText(problem) + ' 当前会话和草稿已保留。')
      return false
    } finally {
      if (token === generation.current) { actionLock.current = false; setBusy(false); setHistoryLoading(false) }
    }
  }
  const openSearchResult = async (hit: ConversationSearchHit) => {
    if (!enabled || !visible || busy || historyLoading) return
    const id = hit.conversation.id
    const token = generation.current
    if (selectedRef.current !== id) {
      requestTransition(() => { void chooseConversation(id, hit) }); return
    }
    if (token !== generation.current || selectedRef.current !== id || detailRef.current?.conversation.id !== id) return
    await loadDetail(id, Math.floor((hit.sequence - 1) / 10), false, hit.sequence)
    if (token !== generation.current || selectedRef.current !== id) return
    const turn = detailRef.current?.turns.find(item => item.turnId === hit.turnId && item.sequence === hit.sequence)
    if (!turn || ![turn.userMessage.messageId, turn.assistantMessage?.messageId].includes(hit.messageId)) {
      setNotice(''); setError('该匹配消息已不可用，请重新查找。')
    }
  }
  useEffect(() => {
    // Admission is only a receipt in this view, never reconstructed from durable history.
    setAdmission(null); actionLock.current = false; setBusy(false); setNotice(''); setTransition(null)
    setPreviewTurn(null); setPreparation(null); setDraftReview(null)
    historyFocus.current = null; setTurnNumber('')
    const reset = () => {
      generation.current++; listGeneration.current++; selectedRef.current = null; detailRef.current = null
      historyFocus.current = null; setTurnNumber('')
      setPreviewTurn(null)
      actionLock.current = false; setStatus('ACTIVE'); setPages({ ACTIVE: 0, ARCHIVED: 0 }); setList(null)
      discover.current = true
      setSelected(null); setDetail(null); setAdmission(null); setPending(null); setDraft(''); setDraftReview(null); setMemories([]); setRetainMemories(false); setStale(false)
      setTitle(null); setDeleting(false); setTransition(null); setPreparation(null); setBusy(false); setHistoryLoading(false); setError(''); setNotice(''); setPollingError(false)
      composing.current = false
      if (visible && bridge.ready) void loadList('ACTIVE', 0)
    }
    const unsubscribe = bridge.onSession(reset)
    return () => { generation.current++; listGeneration.current++; unsubscribe() }
  }, [bridge, visible])
  useEffect(() => { if (!enabled || !visible) { setPreviewTurn(null); setTransition(null) } }, [enabled, visible])
  useEffect(() => { setPreparation(null); setDraftReview(null) }, [enabled, visible, selected])
  useEffect(() => {
    if ((enabled && visible) || !retainMemories) return
    // Leaving the active page revokes continued use, including an in-flight
    // admission whose response will be ignored by the view's generation guard.
    setRetainMemories(false); setMemories([]); setStale(false)
    if (selectedRef.current) void bridge.clearConversationMemories(selectedRef.current).catch(() => {})
  }, [bridge, enabled, visible, retainMemories])
  // When opening a thread or sending, show the newest question together with
  // its answer. A search hit or explicit jump always owns the scroll position.
  useEffect(() => {
    const view = historyView.current
    if (!view || !detail || historyFocus.current) return
    const last = view.lastElementChild
    view.scrollTop = last instanceof HTMLElement && (detail.page + 1) * 10 >= detail.totalTurns ? last.offsetTop : 0
  }, [detail?.conversation.id, detail?.page, detail?.turns.at(-1)?.turnId])
  useEffect(() => {
    const target = historyFocus.current
    if (!visible || !target || target.generation !== generation.current || target.conversationId !== detail?.conversation.id) return
    const article = historyView.current?.querySelector<HTMLElement>(`[data-turn-sequence="${target.sequence}"]`)
    if (article) {
      historyFocus.current = null
      article.focus({ preventScroll: true }); article.scrollIntoView({ block: 'nearest' })
    }
  }, [detail, visible])
  useEffect(() => { if (enabled && visible) { void loadList(); if (selectedRef.current) void loadDetail(selectedRef.current) } }, [enabled, visible, status, pages[status]])
  useEffect(() => {
    if (!visible || busy || !pending || !selected || pollingError) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      await loadDetail(selected, undefined, true)
      if (!disposed) timer = setTimeout(() => { void poll() }, 550)
    }
    timer = setTimeout(() => { void poll() }, 550)
    return () => { disposed = true; clearTimeout(timer) }
  }, [visible, busy, selected, pending?.turnId, pollingError])
  useEffect(() => {
    if (deleting && deleteDialog.current && !deleteDialog.current.open) { deleteDialog.current.showModal(); cancelDelete.current?.focus() }
    else if (!deleting && deleteDialog.current?.open) { deleteDialog.current.close(); deleteButton.current?.focus() }
  }, [deleting])
  useEffect(() => { if (title !== null) renameInput.current?.focus() }, [title === null])

  const run = async (work: (id: string, token: number) => Promise<void>) => {
    if (!selectedRef.current || actionLock.current) return
    const id = selectedRef.current, token = generation.current
    actionLock.current = true; setBusy(true); setError(''); setNotice('')
    try { await work(id, token) }
    catch (problem) { if (token === generation.current) setError(safeText(problem)) }
    finally { if (token === generation.current) { actionLock.current = false; setBusy(false); editor.current?.focus({ preventScroll: true }) } }
  }
  const send = () => {
    if (!sendAllowed || invalid || composing.current) return
    void run(async (id, token) => {
      setAdmission(null); setNotice('正在发送…')
      try {
        const accepted = await bridge.sendConversation(id, draft, memories.map(({ memoryId, revision, position }) => ({ memoryId, revision, position })), retainMemories)
        if (token !== generation.current) return
        setAdmission(accepted)
        setDraft(''); if (!retainMemories) setMemories([])
        setStale(false); setNotice('请求已受理。')
      } catch (problem) {
        if (token !== generation.current) return
        setRetainMemories(false)
        if (problem instanceof BridgeError && ['MemorySelectionStale', 'MEMORY_SELECTION_REQUIRED'].includes(problem.code)) setStale(true)
        else {
          setMemories([]); setStale(false)
          try { await bridge.clearConversationMemories(id) } catch { /* Host also consumes uncertain selections. */ }
        }
        if (token !== generation.current) return
        setError(safeText(problem)); setNotice('草稿已保留；请检查持久历史，不会自动重发。')
      }
      if (token === generation.current) { await loadDetail(id); await loadList() }
    })
  }
  const create = async () => {
    if (actionLock.current) return
    const token = generation.current
    actionLock.current = true; setBusy(true); setError('')
    try {
      const created = await bridge.createConversation()
      if (token !== generation.current) return
      const opening = chooseConversation(created.id), openingGeneration = generation.current
      const opened = await opening
      if (openingGeneration !== generation.current) return
      if (opened) {
        setStatus('ACTIVE'); setPages(previous => ({ ...previous, ACTIVE: 0 }))
        await loadList('ACTIVE', 0); editor.current?.focus()
      } else { setNotice('新会话已创建，但未能打开。当前草稿已保留；可刷新列表后打开，无需再次新建。'); await loadList() }
    } catch (problem) { if (token === generation.current) setError(safeText(problem)) }
    finally { if (token === generation.current) { actionLock.current = false; setBusy(false) } }
  }
  const restoreDraft = () => {
    const review = draftReview
    if (!review || !preparationCurrent.current.allowed || actionLock.current) return
    const current = () => review.generation === generation.current && selectedRef.current === review.file.conversationId
      && preparationCurrent.current.draft === review.original && detailRef.current?.conversation.status === 'ACTIVE'
      && Date.parse(detailRef.current.conversation.createdAt) === Date.parse(review.file.conversationCreatedAt)
    setDraftReview(null)
    if (!current()) { setError('会话或草稿已变化，未恢复文件内容。请重新打开并核对。'); return }
    void run(async (id, token) => {
      // Restored text never revives a prior picker authorization. Clear the current
      // selection before replacing the text, preserving the draft if this fails.
      try { await bridge.clearConversationMemories(id) }
      finally { if (token === generation.current) { setMemories([]); setRetainMemories(false); setStale(false) } }
      if (!current()) { if (token === generation.current) setError('草稿已变化，未覆盖后来内容。'); return }
      setDraft(review.file.message); setNotice('已从文件恢复到当前草稿，尚未发送。请检查历史，避免重复发送已处理的问题；需要的记忆请重新选择。')
    })
  }
  const changeStatus = (filter: ConversationStatus) => {
    if (filter === status) return
    requestTransition(() => { void (async () => {
      if (await chooseConversation(null)) {
        setStatus(filter); setList(null); document.getElementById(`conversation-tab-${filter}`)?.focus()
      }
    })() })
  }
  return <div className="conversations-layout">
    <section className="card conversation-list" aria-labelledby="conversation-list-title">
      <div className="card-heading"><h2 id="conversation-list-title">会话列表</h2><button ref={newButton} className="primary" disabled={!enabled || busy} onClick={() => requestTransition(() => { void create() })}><Icon name="plus" />新建对话</button></div>
      <ConversationSearch bridge={bridge} enabled={enabled && !busy && !historyLoading} visible={visible} onOpen={openSearchResult} />
      <div className="conversation-tabs" role="tablist" aria-label="会话状态">{(['ACTIVE', 'ARCHIVED'] as const).map(filter => <button key={filter} role="tab" aria-selected={status === filter}
        id={`conversation-tab-${filter}`} aria-controls="conversation-list-panel" disabled={busy} onClick={() => {
          changeStatus(filter)
        }} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault(); changeStatus(filter === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')
        } }} tabIndex={status === filter ? 0 : -1}>{filter === 'ACTIVE' ? '使用中' : '已归档'}</button>)}</div>
      <div id="conversation-list-panel" role="tabpanel" aria-labelledby={`conversation-tab-${status}`} aria-busy={listLoading}>
        {listLoading && <p role="status" className="hint">正在加载列表…</p>}
        <ul key={`${status}-${list?.page}`}>{list?.items.map(item => <li key={item.id}><button className="conversation-select" aria-pressed={item.id === selected} title={item.title} disabled={busy}
          onClick={() => { if (item.id !== selectedRef.current) requestTransition(() => { void chooseConversation(item.id) }) }}>
          <Icon name="conversations" /><bdi>{item.title}</bdi>
          <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</time></button></li>)}</ul>
        {!listLoading && list?.total === 0 && <p className="library-blank">{status === 'ACTIVE' ? '新建的对话会保存在这里' : '还没有归档的对话'}</p>}
      </div>
      {list && list.total > 10 && <div className="pagination"><button disabled={!enabled || busy || listLoading || pages[status] === 0} onClick={() => setPages(previous => ({ ...previous, [status]: previous[status] - 1 }))}>上一页</button>
        <span>{pages[status] + 1} / {Math.max(1, Math.ceil((list?.total ?? 0) / 10))}</span>
        <button disabled={!enabled || busy || listLoading || (pages[status] + 1) * 10 >= list.total} onClick={() => setPages(previous => ({ ...previous, [status]: previous[status] + 1 }))}>下一页</button></div>}
    </section>
    {transition && <ConfirmationDialog title="打开其他会话？" confirmText="清空草稿并打开" cancel={() => setTransition(null)} confirm={() => {
      const choice = transition; setTransition(null)
      if (enabled && visible && choice.generation === generation.current && !actionLock.current) choice.action()
    }}><p>继续将清空未发送的消息和未保存的会话标题。取消可保留草稿并继续编辑；读取目标失败时也会保留。</p></ConfirmationDialog>}
    <section className="card conversation-detail" aria-labelledby="conversation-detail-title" aria-busy={historyLoading}>
      <div className="card-heading"><h2 id="conversation-detail-title"><bdi>{detail?.conversation.title ?? '会话详情'}</bdi></h2>
        {detail && <span className="library-status">{detail.conversation.status === 'ACTIVE' ? '使用中' : '已归档'} · {detail.totalTurns} 轮</span>}
        <button className="library-refresh" disabled={!enabled || busy} onClick={() => { setError(''); void loadList(); if (selected) void loadDetail(selected) }}><Icon name="refresh" />刷新</button></div>
      {!detail && <div className="thread-welcome">
        <div className="thread-illustration" aria-hidden="true"><Icon name="conversations" /><Icon name="sparkles" /></div>
        {listLoading || historyLoading ? <p role="status">正在打开会话…</p> : <>
          <h3>{list?.total ? '选择一段对话，接着聊' : '开启一段连续对话'}</h3>
          <p>对话会保存在工作区，方便下次继续。<br />需要个人记忆时，由你选择要引用的内容。</p>
          <button disabled={!enabled || busy} onClick={() => requestTransition(() => { void create() })}><Icon name="plus" />开始新对话</button>
        </>}
      </div>}
      {detail && <>
        <details className="thread-management" key={detail.conversation.id}><summary>会话管理与导出</summary>
        <div className="conversation-actions">
          <button disabled={busy || title !== null} onClick={() => setTitle(detail.conversation.title)}><Icon name="edit" />重命名</button>
          <button disabled={!enabled || busy || historyLoading || !!pending} onClick={() => { void run(async (id, token) => {
            const result = await bridge.exportConversation(id)
            if (token === generation.current) setNotice(result.outcome === 'SAVED' ? '已导出完整会话笔记。' : '已取消导出。')
          }) }}>导出完整会话…</button>
          <button disabled={busy} onClick={() => { void run(async (id, token) => {
            const value = detail.conversation.status === 'ACTIVE' ? await bridge.archiveConversation(id) : await bridge.unarchiveConversation(id)
            if (token !== generation.current) return
            setMemories([]); setRetainMemories(false); setStale(false); setStatus(value.status); setPages(previous => ({ ...previous, [value.status]: 0 }))
            await loadDetail(id); await loadList(value.status, 0)
          }) }}>{detail.conversation.status === 'ACTIVE' ? '归档' : '恢复'}</button>
          <button ref={deleteButton} className="destructive" disabled={busy || !!pending} onClick={() => setDeleting(true)}>删除</button>
        </div>
        <p className="hint">导出所有已保存轮次为明文 Markdown（上限 4 MiB），不含未发送草稿。历史回复可能包含个人信息，导出的文件不能用于恢复。</p>
        </details>
        {title !== null && <form className="conversation-rename" onSubmit={event => { event.preventDefault(); if (!isTitle(title)) return; void run(async (id, token) => {
          await bridge.renameConversation(id, title); if (token !== generation.current) return
          setTitle(null); await loadDetail(id, detail.page); await loadList()
        }) }}><label htmlFor="conversation-title">会话标题（最多 160 个 Unicode 字符）</label><input ref={renameInput} id="conversation-title" autoComplete="off" value={title} disabled={busy} onChange={event => setTitle(event.target.value)} />
          <button type="submit" disabled={busy || !isTitle(title)}>保存标题</button><button type="button" disabled={busy} onClick={() => { setTitle(null); editor.current?.focus() }}>取消重命名</button></form>}
        {detail.totalTurns > 0 && <div className="thread-navigation">
        {detail.totalTurns > 10 && <div className="pagination"><button disabled={busy || historyLoading || detail.page === 0} onClick={() => { void loadDetail(detail.conversation.id, detail.page - 1) }}>更早</button>
          <span>第 {detail.page + 1} 页 / {Math.max(1, Math.ceil(detail.totalTurns / 10))} · {detail.totalTurns} 轮</span>
          <button disabled={busy || historyLoading || (detail.page + 1) * 10 >= detail.totalTurns} onClick={() => { void loadDetail(detail.conversation.id, detail.page + 1) }}>更新</button></div>}
        <form className="conversation-jump" onSubmit={event => {
          event.preventDefault()
          if (enabled && visible && !busy && !historyLoading && validTurn) {
            setError(''); setNotice('')
            void loadDetail(detail.conversation.id, Math.floor((Number(turnNumber) - 1) / 10), false, Number(turnNumber))
          }
        }}>
          <label htmlFor="conversation-turn-number">跳转到轮次</label>
          <input id="conversation-turn-number" inputMode="numeric" autoComplete="off" value={turnNumber} maxLength={4}
            aria-describedby="conversation-turn-range" aria-invalid={!!turnNumber && !validTurn}
            disabled={!enabled || busy || historyLoading} onChange={event => setTurnNumber(event.target.value)} />
          <span id="conversation-turn-range" className="hint">1–{detail.totalTurns}</span>
          <button type="submit" disabled={!enabled || busy || historyLoading || !validTurn}>跳转</button>
          <button type="button" disabled={!enabled || busy || historyLoading} onClick={() => {
            setError(''); setNotice(''); void loadDetail(detail.conversation.id, undefined, false, 'latest')
          }}>回到最新</button>
        </form></div>}
        <p className="hint thread-scope">模型按容量选取最近的已完成轮次，历史回复可能包含先前引用的记忆。</p>
        <div ref={historyView} className="conversation-history" tabIndex={0} aria-label="持久会话历史">{detail.turns.map(turn => <article key={turn.turnId} className="conversation-turn"
          tabIndex={-1} data-turn-sequence={turn.sequence} aria-labelledby={`conversation-turn-${turn.turnId}`}>
          <div className="thread-stamp"><h3 id={`conversation-turn-${turn.turnId}`} data-state={turn.status}>第 {turn.sequence} 轮 · {({ PENDING: '生成中', SUCCEEDED: '已完成', FAILED: '失败', CANCELLED: '已取消', TIMED_OUT: '超时' })[turn.status]}</h3>
            <time dateTime={turn.createdAt}>{new Date(turn.createdAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</time></div>
          {[turn.userMessage, turn.assistantMessage].map(message => message && <div key={message.messageId} className={message.role === 'USER' ? 'thread-question' : 'thread-answer'}>
            {message.role === 'USER' ? <><h4 className="sr-only">你</h4><pre dir="auto">{message.content}</pre></>
              : <><h4><Icon name="sparkles" />助手</h4><AnswerContent text={message.content} /></>}
            {onMemoryDraft && turn.status !== 'PENDING' && <div className="thread-collect">
              <button disabled={!enabled || busy || historyLoading} onClick={() => saveMemoryDraft(message.messageId)}><Icon name="memory" />保存为记忆草稿</button>
              <ConversationExcerptMemory bridge={bridge} conversation={detail.conversation} turn={turn} message={message}
                enabled={enabled && visible && !busy && !historyLoading} onDraft={onMemoryDraft} />
            </div>}
          </div>)}
          {turn.failureCode && <p className="error">{failureText[turn.failureCode]} · {turn.failureCode}</p>}
          {turn.status === 'PENDING' && <p>正在本机执行…</p>}
          <div className="thread-context">
          {admission?.conversationId === detail.conversation.id && admission.turnId === turn.turnId ? <div>
            <p>本次接纳上下文 · 历史 {admission.admittedSequences.length} 轮 · 所选记忆 {admission.memoryCount} 条</p>
            {admission.admittedSequences.length > 0 ? <details><summary>查看纳入的历史轮次</summary><p>第 {admission.admittedSequences.join('、')} 轮（每轮包含用户消息与助手回复）。</p></details> : <p className="hint">未纳入历史轮次。</p>}
            <p className="hint">这是请求接纳时的范围，不代表执行成功；仅临时保留最近一次接纳信息，离开或重载后不保留。</p>
          </div> : <p className="hint">当时接纳的上下文范围未记录。</p>}
          {turn.memoryReferences.length > 0 && <>
            <p>历史记录中选择了 {turn.memoryReferences.length} 条记忆，实际接纳情况以回执为准。</p>
            <button type="button" disabled={!enabled || busy || historyLoading} aria-expanded={previewTurn === turn.turnId}
              aria-controls={previewTurn === turn.turnId ? `conversation-memory-${turn.turnId}` : undefined}
              onClick={() => setPreviewTurn(current => current === turn.turnId ? null : turn.turnId)}>{previewTurn === turn.turnId ? '收起记忆引用' : '查看记忆引用'}</button>
            {previewTurn === turn.turnId && enabled && visible && !historyLoading && <ConversationMemoryPreview
              key={turn.turnId} bridge={bridge} turnId={turn.turnId} references={turn.memoryReferences} />}
          </>}
          </div>
        </article>)}{detail.totalTurns === 0 && <div className="thread-welcome">
          <Icon name="conversations" /><h3>{detail.conversation.status === 'ACTIVE' ? '从第一条消息开始' : '这段会话还没有消息'}</h3>
          <p>{detail.conversation.status === 'ACTIVE' ? '可以直接提问，也可以先准备参考或选择记忆。' : '在会话管理中恢复后即可继续提问。'}</p>
        </div>}</div>
        <div className="conversation-composer">
        <label className="sr-only" htmlFor="conversation-input">会话消息</label><textarea id="conversation-input" ref={editor} value={draft} readOnly={busy || detail.conversation.status !== 'ACTIVE'} autoComplete="off" spellCheck={false}
          placeholder={detail.conversation.status === 'ACTIVE' ? '输入消息，继续这段对话…' : '会话已归档，恢复后可以继续对话'}
          aria-describedby="conversation-input-help" onChange={event => setDraft(event.target.value)} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => { if (event.key === 'Enter' && event.ctrlKey && !composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); send() } }} />
        <div className="thread-composer-meta">
        <p id="conversation-input-help" className="hint">Enter 换行 · Ctrl+Enter 发送 · {draft.length} / 3000 字符</p>
        <details className="input-details"><summary>输入限制</summary><p className="hint">{draft.length} / 3000 UTF-16 · {bytes} / 5632 UTF-8 字节。拼音选词期间不会发送。</p></details>
        <details className="input-details"><summary>保存或恢复草稿文件</summary>
          <p className="hint">窗口内草稿不会自动保存到磁盘。需要中断工作时，可手动保存当前消息的明文副本；重开后先选择原会话，再打开文件、预览并确认恢复。</p>
          <p className="hint">文件只保留点击保存时的消息文字（含已插入的参考），不含未保存标题、未插入参考、历史或另选的记忆。后续编辑和发送不会更新或删除文件，请自行妥善保管或删除。仅支持最多 3000 字符的有效文字，不截断。</p>
          <div className="operation-actions"><button disabled={!enabled || !visible || busy || historyLoading || !isDraftMessage(draft)} onClick={() => { void run(async (id, token) => {
            try {
              const result = await bridge.saveConversationDraft(id, draft)
              if (token === generation.current) setNotice(result.outcome === 'SAVED' ? '已保存点击时的草稿副本。后续编辑需再次保存为新文件；当前消息尚未因此发送。' : '已取消保存，当前草稿仍保留。')
            } catch (problem) {
              if (token === generation.current) setError(problem instanceof BridgeError && ['OutcomeUnknown', 'ConversationDraftSaveUnknown'].includes(problem.code)
                ? '草稿文件保存结果未确认，请检查所选位置。不会自动重试或覆盖文件，当前草稿仍保留。' : safeText(problem))
            }
          }) }}>保存草稿为新文件…</button>
            <button disabled={!sendAllowed || !visible} onClick={() => { void run(async (id, token) => {
              const original = draft, result = await bridge.openConversationDraft(id)
              if (token !== generation.current) return
              if (result.outcome === 'CANCELLED') { setNotice('已取消打开，当前草稿保持不变。'); return }
              if (result.draft.conversationId !== id || Date.parse(result.draft.conversationCreatedAt) !== Date.parse(detailRef.current!.conversation.createdAt)) {
                setError('文件与当前会话身份不一致，草稿未改变。'); return
              }
              setDraftReview({ file: result.draft, original, generation: token })
            }) }}>打开草稿文件…</button></div>
        </details>
        </div>
        {draft.trim() && invalid && <p role="alert" className="error">内容过长，请缩短后再发送。原文不会被截断。</p>}
        <div className="conversation-composer-toolbar">
        <button disabled={!sendAllowed || !visible} onClick={() => {
          if (selectedRef.current && preparationCurrent.current.allowed && !actionLock.current)
            setPreparation({ conversationId: selectedRef.current, title: detail.conversation.title, draft, generation: generation.current })
        }}><Icon name="book" />准备会话参考…</button>
        <div className="memory-choice"><button disabled={!enabled || historyLoading || pollingError || busy || !!pending || detail.conversation.status !== 'ACTIVE'} onClick={() => { void run(async (id, token) => {
          const choice = await bridge.selectConversationMemories(id)
          if (token === generation.current && choice.changed) { setMemories(choice.selectedMemoryRefs); setRetainMemories(false); setStale(false) }
        }) }}><Icon name="memory" />{memories.length ? '更换记忆…' : '选择记忆…'}</button>
          {(memories.length > 0 || stale) && <button disabled={busy} onClick={() => { void run(async (id, token) => {
            await bridge.clearConversationMemories(id); if (token === generation.current) { setMemories([]); setRetainMemories(false); setStale(false) }
          }) }}>清除记忆</button>}<span>{memories.length ? `${retainMemories ? '连续使用' : '本次使用'} ${memories.length} 条` : '仅使用所选记忆'}</span>
          {memories.length > 0 && <>
            <ol>{memories.map(memory => <li key={memory.memoryId}><bdi>{memory.title}</bdi> · 版本 {memory.revision}</li>)}</ol>
            <label className="conversation-memory-retention"><input type="checkbox" checked={retainMemories} disabled={!sendAllowed}
              aria-describedby="conversation-memory-scope" onChange={event => setRetainMemories(event.target.checked)} />在当前会话连续使用这组记忆</label>
            <p id="conversation-memory-scope" className="hint">{retainMemories
              ? '每次发送都使用以上版本。切换会话、离开此页或重开窗口会清除；记忆变更须重新选择。'
              : '当前选择仅用于下一次发送；勾选后才会连续使用。'} 清除记忆会停止后续引用，已发送内容和历史不会被撤回。</p>
          </>}
          {stale && <p role="alert">记忆已变更，请重新选择或清除后再发送。</p>}</div>
        <div className="conversation-send">{!pending ? <button className="primary" disabled={!sendAllowed || invalid} onClick={send}>发送<Icon name="send" /></button>
          : <button disabled={!pending.canCancel || busy} onClick={() => { void run(async (id, token) => {
            try { await bridge.cancelConversationPending(id, pending!.turnId); if (token === generation.current) setNotice('已请求取消；等待持久终态。') }
            finally { if (token === generation.current) await loadDetail(id) }
          }) }}><Icon name="stop" />取消生成</button>}</div>
        </div>
        </div>
        <p className="conversation-execution" role="status" aria-live="polite">{pending ? '正在生成…' : ''}</p>
      </>}
      {error && <p className="error" role="alert">{error}</p>}<p role="status">{notice}</p>
    </section>
    {draftReview && enabled && visible && <ConfirmationDialog title="恢复文件中的会话草稿？" confirmText="替换当前消息草稿" cancel={() => setDraftReview(null)} confirm={restoreDraft}>
      <p>目标：<bdi>{detail?.conversation.title}</bdi> · 文件记录：<bdi>{draftReview.file.conversationTitle}</bdi></p>
      <p className="hint">保存于 {new Date(draftReview.file.savedAt).toLocaleString('zh-CN')}；保存时 {draftReview.file.totalTurns} 轮，当前 {detail?.totalTurns} 轮。文件信息可编辑，不证明来源真实或消息从未发送。</p>
      <p>确认将替换当前消息草稿并清除当前记忆选择。不会更改会话标题、保存记忆或发送消息；取消可保留原草稿。</p>
      <div className="conversation-draft-comparison"><section><h3>当前消息草稿</h3><pre dir="auto">{draft}</pre></section>
        <section><h3>文件中的消息</h3><pre dir="auto">{draftReview.file.message}</pre></section></div>
      <p className="hint">恢复后请先核对历史及参考原文。文件中的出处文字不会自动更新、读取或变成已验证引用。</p>
    </ConfirmationDialog>}
    {preparation && enabled && visible && selected === preparation.conversationId && <WorkspaceSearchDialog bridge={bridge}
      close={() => setPreparation(null)} preparation={{ ...preparation, apply: message => {
        if (generation.current !== preparation.generation || selectedRef.current !== preparation.conversationId
          || detailRef.current?.conversation.id !== preparation.conversationId || actionLock.current
          || !preparationCurrent.current.allowed || preparationCurrent.current.draft !== preparation.draft) return false
        setDraft(message); setPreparation(null); setNotice('参考已插入会话草稿，尚未发送。你可以继续编辑后手动发送。')
        return true
      } }} />}
    <dialog ref={deleteDialog} className="conversation-delete" aria-labelledby="conversation-delete-title" onCancel={event => { event.preventDefault(); if (!busy) setDeleting(false) }}>
      <h2 id="conversation-delete-title">永久删除会话</h2><p><bdi>{detail?.conversation.title}</bdi></p><p>删除后无法从当前 Workspace 恢复。</p>
      {(draft.length > 0 || unsavedTitle) && <p>未发送的消息和未保存的会话标题也将丢弃。</p>}
      <button ref={cancelDelete} disabled={busy} onClick={() => setDeleting(false)}>取消</button>
      <button className="destructive" disabled={busy} onClick={() => { void run(async (id, token) => {
        await bridge.deleteConversation(id); if (token !== generation.current) return
        selectedRef.current = null; await chooseConversation(null); await loadList(); newButton.current?.focus()
      }) }}>永久删除</button>
    </dialog>
  </div>
}
