import { isFinanceAnnual, analyticsYear, type FinanceAnnual } from './financeAnalytics'
import { isConversationMemoryUsagePage, usageRevision, type ConversationMemoryUsagePage } from './conversationMemoryUsage'
import { isFinanceDashboard, type FinanceDashboard } from './financeDashboard'
import { batchId, isImportQuery, isImportPage, isImportSegment, type FinanceImportPage, type FinanceImportSegment } from './financeImports'
import { isFinanceHistoryQuery, isFinanceHistoryPage, isFinanceHistoryDetail, isFinanceHistoryTimeline, type FinanceHistoryQuery, type FinanceHistoryPage, type FinanceHistoryDetail, type FinanceHistoryTimeline } from './financeHistory'
import { isFinancePortfolio, type FinancePortfolio } from './financePortfolio'
import { isFinanceMarketStatus, type FinanceMarketStatus } from './financeMarketData'
import { businessMethods, conversationMethods, memoryMethods, exactFields, isId, isMemoryChoice, isObject, isOperation, isSafeError, isStatus, nativeMethods } from './contracts'
import { knowledgeMethods, isKnowledgeDocument, isKnowledgeDetail, isKnowledgeList, isKnowledgePreview, isKnowledgeImport, isKnowledgeJob, isKnowledgeFileSelection, validKnowledgeDocumentQuery } from './knowledge'
import type { KnowledgeDocument, KnowledgeDetail, KnowledgeList, KnowledgePreview, KnowledgeImport, KnowledgeJob, KnowledgeFileSelection } from './knowledge'
import { isKnowledgeSearchResult, isKnowledgeSearchStatus } from './knowledgeSearch'
import type { KnowledgeSearchResult, KnowledgeSearchStatus } from './knowledgeSearch'
import type { KnowledgeScope } from './knowledgeScope'
import { isKnowledgeWorksetOpen, validWorksetInput, type KnowledgeWorksetOpen } from './knowledgeWorkset'
import { isKnowledgeAnswerTask, isKnowledgeAnswerHistoryPage, isKnowledgeAnswerHistoryEntry, isKnowledgeAnswerSearchPage, isKnowledgeAnswerSearchQuery } from './knowledgeAnswer'
import type { KnowledgeAnswerTask, KnowledgeAnswerHistoryPage, KnowledgeAnswerHistoryEntry, KnowledgeAnswerSearchPage } from './knowledgeAnswer'
import { webFetchMethods, isWebFetchOperation, isWebFetchSubmission } from './webFetch'
import type { WebFetchOperation, WebFetchSubmission } from './webFetch'
import { modelMethods, isModelRequest, isModelSnapshot, isModelOutcome, isModelExecutionInspection } from './models'
import { visionMethods, isVisionReadiness, isVisionPick, isVisionTask, isVisionValidation } from './vision'
import type { VisionReadiness, VisionPick, VisionTask, VisionValidation } from './vision'
import type { ModelSnapshot, ModelOutcome, ModelRequest, ModelExecutionInspection } from './models'
import { isStorageStatus, isStorageStartupStatus } from './storage'
import type { StorageStatus, StorageStartupStatus } from './storage'
import { isFinanceOverview, isFinanceAccount, isFinanceAccountPage, isFinanceQuery, financeId, isFinanceBudgetAvailability } from './finance'
import type { FinanceOverview, FinanceAccount, FinanceAccountPage, FinanceQuery, FinanceBudgetAvailability } from './finance'
import { isFinanceTransaction, isFinanceTransactionPage, isFinanceTransactionQuery } from './financeTransactions'
import type { FinanceTransaction, FinanceTransactionPage, FinanceTransactionQuery } from './financeTransactions'
import { isFinanceAsset, isFinanceAssetPage, isFinanceAssetQuery } from './financeAssets'
import type { FinanceAsset, FinanceAssetPage, FinanceAssetQuery } from './financeAssets'
import { isFinancePositionQuery, isFinancePositionPage, isFinancePositionDetail } from './financeInvestments'
import type { FinancePositionQuery, FinancePositionPage, FinancePositionDetail } from './financeInvestments'
import { isMemoryItem, isMemoryList, isMemoryRelated } from './memory'
import type { MemoryDraft, MemoryItem, MemoryList, MemoryQuery, MemoryRelated, MemoryType } from './memory'
import { conversationResponseBytes, isAdmission, isConversation, isConversationDetail, isConversationList, isConversationSearchPage, isConversationSearchQuery, isConversationDraftOpen } from './conversations'
import type { Conversation, ConversationAdmission, ConversationDetail, ConversationList, ConversationStatus, ConversationSearchPage, ConversationSearchScope, ConversationDraftOpen } from './conversations'
import type { MemoryRef } from './contracts'
import type { AssistantSubmit, MemoryChoice, Method, NativeMethod, OperationView, ShellStatus, WebViewPort } from './contracts'
import { StatusObservations, type Observation } from './statusObservations'

export class BridgeError extends Error { constructor(public code: string, message: string) { super(message) } }
// WorkspaceBridge admits at most 4096 unique IDs per document. A fresh native session is the only reset.
const sessionLimit = 4096
const reopen = '请先保留草稿并核对未完成操作，再关闭并从托盘重新打开工作区。'
const submission = (method: Method) => method === 'assistant.submit' || method === 'assistant.proposeMemory' || method === 'translate.submit' || method === 'conversations.send' || method === 'knowledge.answerSubmit'
const memoryMutation = (method: Method) => ['memory.create', 'memory.update', 'memory.archive', 'memory.restore', 'memory.delete'].includes(method)
const knowledgeMutation = (method: Method) => ['knowledge.import', 'knowledge.importSelected', 'knowledge.archive', 'knowledge.restore', 'knowledge.delete', 'knowledge.answerHistoryDelete'].includes(method)
const uncertain = (method: Method) => submission(method) || memoryMutation(method) || knowledgeMutation(method) || method === 'knowledge.answerExport' || method === 'knowledge.researchExport' || method === 'knowledge.saveSearchWorkset' || method === 'conversations.export' || method === 'conversations.saveDraft' || method === 'web.fetchSubmit' || method === 'web.saveKnowledge' || method === 'models.mutate' || method === 'vision.submit' || method === 'vision.validate'
const unknownOutcome = () => new BridgeError('OutcomeUnknown', 'Outcome unknown：可能已提交成功。请检查 Runtime；不会自动重发。')

interface Pending { method: Method; searchQuery?: string; searchScope?: string; year?: number; transactionPage?: number; accountImpactPage?: number; historyQuery?: FinanceHistoryQuery; positionQuery?: FinancePositionQuery; assetQuery?: FinanceAssetQuery; transactionQuery?: FinanceTransactionQuery; kind?: string; id?: string; accountId?: string; size?: number; sort?: string; taskId?: string; documentId?: string; requestId?: string; sourceRevision?: string; expectedMetadataVersion?: string; offset?: number; operationId?: string; conversationId?: string; memoryCount?: number; memoryId?: string; expectedRevision?: string; type?: string | null; page?: number; status?: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
interface Pending { usageRevision?: string | null; shell: Observation<ShellStatus> }
export class WorkspaceClient {
  readonly statusObservations = new StatusObservations()
  private session: string | null = null
  private sent = 0
  private waitingForCredentialWindow = false
  private pending = new Map<string, Pending>()
  private listeners = new Set<() => void>()
  private visionListeners = new Set<(handle: string) => void>()
  private storageListeners = new Set<(status: StorageStartupStatus) => void>()
  constructor(private port: WebViewPort | undefined) { port?.addEventListener('message', this.receive) }
  get available() { return !!this.port }
  get ready() { return this.session !== null }
  onSession(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  onVisionClear(listener: (handle: string) => void) { this.visionListeners.add(listener); return () => { this.visionListeners.delete(listener) } }
  onStorageStartup(listener: (status: StorageStartupStatus) => void) { this.storageListeners.add(listener); return () => { this.storageListeners.delete(listener) } }
  bootstrap() { return this.statusObservations.track('shell', () => this.request('shell.bootstrap') as Promise<ShellStatus>) }
  refreshStatus() { return this.statusObservations.track('shell', () => this.request('shell.refreshStatus') as Promise<ShellStatus>) }
  storageStatus() { return this.statusObservations.track('storage', () => this.request('storage.status') as Promise<StorageStatus>) }
  storageStartupStatus() { return this.statusObservations.track('startup', () => this.request('storage.startupStatus') as Promise<StorageStartupStatus>) }
  financeImports(page = 0, size = 10) {
    if (!isImportQuery(page, size)) return Promise.reject(new BridgeError('InvalidRequest', '导入历史分页无效。'))
    return this.request('finance.imports', { page, size }) as Promise<FinanceImportPage>
  }
  financeImportReceipt(id: string, transactionPage = 0, accountImpactPage = 0) {
    if (!batchId(id) || ![transactionPage, accountImpactPage].every(p => Number.isInteger(p) && p >= 0 && p <= 499))
      return Promise.reject(new BridgeError('InvalidRequest', '批次或回执分段参数无效。'))
    return this.request('finance.importReceipt', { id, transactionPage, accountImpactPage }) as Promise<FinanceImportSegment>
  }
  financeHistory(query: FinanceHistoryQuery) {
    if (!isFinanceHistoryQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '投资历史查询参数无效。'))
    return this.request('finance.history', query) as Promise<FinanceHistoryPage>
  }
  financeHistoryDetail(id: string) {
    if (!financeId(id)) return Promise.reject(new BridgeError('InvalidRequest', '逻辑交易 ID 无效。'))
    return this.request('finance.historyDetail', { id }) as Promise<FinanceHistoryDetail>
  }
  financeHistoryTimeline(id: string) {
    if (!financeId(id)) return Promise.reject(new BridgeError('InvalidRequest', '逻辑交易 ID 无效。'))
    return this.request('finance.historyTimeline', { id }) as Promise<FinanceHistoryTimeline>
  }
  financeAnnual(year = 0) {
    if (year !== 0 && !analyticsYear(year)) return Promise.reject(new BridgeError('InvalidRequest', '年份范围为 1900–2199。'))
    return this.request('finance.annual', { year }) as Promise<FinanceAnnual>
  }
  financeDashboard() { return this.request('finance.dashboard') as Promise<FinanceDashboard> }
  financePortfolio() { return this.request('finance.portfolio') as Promise<FinancePortfolio> }
  financeMarketData() { return this.request('finance.marketData') as Promise<FinanceMarketStatus> }
  financeMarketReference(referenceSymbol: 'AAPL' | 'SPY') {
    return this.request('finance.marketRefresh', { referenceSymbol }) as Promise<FinanceMarketStatus>
  }
  financeMarketRefresh(positionId = '') {
    if (positionId !== '' && !financeId(positionId)) return Promise.reject(new BridgeError('InvalidRequest', '持仓 ID 无效。'))
    return this.request('finance.marketRefresh', { positionId }) as Promise<FinanceMarketStatus>
  }
  financeOverview() { return this.request('finance.overview') as Promise<FinanceOverview> }
  financeBudgets() { return this.request('finance.budgets') as Promise<FinanceBudgetAvailability> }
  financeAccounts(query: FinanceQuery) {
    if (!isFinanceQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '账户分页参数无效。'))
    return this.request('finance.list', query) as Promise<FinanceAccountPage>
  }
  financeAccount(accountId: string) {
    if (!financeId(accountId)) return Promise.reject(new BridgeError('InvalidRequest', '账户标识无效。'))
    return this.request('finance.get', { accountId }) as Promise<FinanceAccount>
  }
  financeTransactions(query: FinanceTransactionQuery) {
    if (!isFinanceTransactionQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '交易筛选参数无效，请核对账户 ID 和日期范围。'))
    return this.request('finance.transactions', query) as Promise<FinanceTransactionPage>
  }
  financeTransaction(kind: FinanceTransaction['kind'], id: string) {
    if (!['TRANSACTION', 'TRANSFER'].includes(kind) || !financeId(id)) return Promise.reject(new BridgeError('InvalidRequest', '交易标识无效。'))
    return this.request('finance.transaction', { kind, id }) as Promise<FinanceTransaction>
  }
  financeAssets(query: FinanceAssetQuery) {
    if (!isFinanceAssetQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '资产查询参数无效。'))
    return this.request('finance.assets', query) as Promise<FinanceAssetPage>
  }
  financeAsset(id: string) {
    if (!financeId(id)) return Promise.reject(new BridgeError('InvalidRequest', '资产标识无效。'))
    return this.request('finance.asset', { id }) as Promise<FinanceAsset>
  }
  financePositions(query: FinancePositionQuery) {
    if (!isFinancePositionQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '持仓查询参数无效。'))
    return this.request('finance.positions', query) as Promise<FinancePositionPage>
  }
  financePosition(id: string) {
    if (!financeId(id)) return Promise.reject(new BridgeError('InvalidRequest', '持仓 ID 无效。'))
    return this.request('finance.position', { id }) as Promise<FinancePositionDetail>
  }
  visionReadiness() { return this.request('vision.readiness') as Promise<VisionReadiness> }
  pickVision() { return this.request('vision.pick') as Promise<VisionPick> }
  validateVision() { return this.request('vision.validate') as Promise<VisionValidation> }
  submitVision(handle: string, question: string) { return this.request('vision.submit', { handle, question }) as Promise<VisionTask> }
  visionTask(taskId: string, cancel = false) { return this.request(cancel ? 'vision.cancel' : 'vision.get', { taskId }) as Promise<VisionTask> }
  currentVisionTask() { return this.request('vision.get') as Promise<VisionTask> }
  clearVision() { return this.request('vision.clear') as Promise<{ cleared: true }> }
  inspectModels() { return this.statusObservations.track('model', () => this.request('models.inspect') as Promise<ModelSnapshot>) }
  inspectModelExecutions() {
    this.statusObservations.invalidate(['model'], '执行记录检查不能证明当前模型可用，请显式只读检查模型状态。')
    return this.request('models.inspectRecovery') as Promise<ModelExecutionInspection>
  }
  mutateModel(payload: ModelRequest) {
    if (!isModelRequest(payload)) return Promise.reject(new BridgeError('InvalidRequest', '模型意图无效，请刷新。'))
    const session = this.session
    const reset = () => {
      if (session === this.session) this.statusObservations.invalidate(['model'], '模型操作后的状态需要显式只读检查。')
    }
    reset()
    return (this.request('models.mutate', payload) as Promise<ModelOutcome>).finally(reset)
  }
  open(method: NativeMethod) {
    const session = this.session
    const database = method === 'native.openDatabaseSettings'
    if (method === 'native.openCredentialFlow') this.waitingForCredentialWindow = true
    if (database || method === 'native.openCredentialFlow') this.statusObservations.disconnect('原生设置可能已变化，请重新检查。')
    return (this.request(method) as Promise<{ opened: true }>).finally(() => {
      if (session === this.session && database) this.statusObservations.disconnect('数据库设置可能已变化，请重新检查。')
    })
  }
  // CredentialFlow opens the non-modal Quick Assistant. Its receipt only means "opened".
  onWorkspaceFocus = () => {
    this.statusObservations.expire()
    if (this.waitingForCredentialWindow) this.refreshCredential()
  }
  private refreshCredential() {
    this.waitingForCredentialWindow = false
    this.statusObservations.disconnect('原生凭据可能已变化，请重新检查。')
    void this.refreshStatus().catch(() => { /* The failed observation keeps the connection unconfirmed. */ })
  }
  selectMemories() { return this.request('assistant.selectMemories') as Promise<MemoryChoice> }
  submitAssistant(payload: AssistantSubmit) { return this.request('assistant.submit', payload) as Promise<OperationView> }
  proposeMemory(text: string) { return this.request('assistant.proposeMemory', { text }) as Promise<OperationView> }
  submitTranslate(text: string, targetLanguage: string) { return this.request('translate.submit', { text, targetLanguage }) as Promise<OperationView> }
  getOperation(operationId: string) { return this.request('operations.get', { operationId }) as Promise<OperationView> }
  submitWebFetch(url: string) {
    if (typeof url !== 'string' || !url.length || url.length > 2048) return Promise.reject(new BridgeError('InvalidRequest', 'URL 超出 bridge 输入预算。'))
    return this.request('web.fetchSubmit', { url }) as Promise<WebFetchSubmission>
  }
  getWebFetch(operationId: string) { return this.request('web.fetchGet', { operationId }) as Promise<WebFetchOperation> }
  cancelWebFetch(operationId: string) { return this.request('web.fetchCancel', { operationId }) as Promise<WebFetchOperation> }
  saveWebKnowledge(operationId: string) { return this.request('web.saveKnowledge', { operationId }) as Promise<KnowledgeImport> }
  webKnowledgeState(operationId: string) { return this.request('web.knowledgeState', { operationId }) as Promise<KnowledgeImport> }
  cancelOperation(operationId: string) { return this.request('operations.cancel', { operationId }) as Promise<{ requested: true }> }
  copyResult(operationId: string) { return this.request('operations.copyResult', { operationId }) as Promise<{ copied: true }> }
  listConversations(status: ConversationStatus, page: number) { return this.request('conversations.list', { status, page }) as Promise<ConversationList> }
  getConversationMemoryUsage(memoryId: string, revision: string | null, page: number) {
    if (!isId(memoryId) || revision !== null && !usageRevision(revision) || !Number.isInteger(page) || page < 0 || page > 99999)
      return Promise.reject(new BridgeError('ConversationInvalid', '记忆使用记录的查询范围无效。'))
    return this.request('conversations.memoryUsage', { memoryId, revision, page }) as Promise<ConversationMemoryUsagePage>
  }
  searchConversations(query: string, scope: ConversationSearchScope, page: number) {
    if (!isConversationSearchQuery(query) || !['ALL', 'ACTIVE', 'ARCHIVED'].includes(scope) || !Number.isInteger(page) || page < 0 || page > 199999)
      return Promise.reject(new BridgeError('ConversationInvalid', '请输入最多 100 个字的原文关键词。'))
    return this.request('conversations.search', { query, scope, page }) as Promise<ConversationSearchPage>
  }
  getConversation(conversationId: string, page: number) { return this.request('conversations.get', { conversationId, page }) as Promise<ConversationDetail> }
  createConversation() { return this.request('conversations.create') as Promise<Conversation> }
  renameConversation(conversationId: string, title: string) { return this.request('conversations.rename', { conversationId, title }) as Promise<Conversation> }
  archiveConversation(conversationId: string) { return this.request('conversations.archive', { conversationId }) as Promise<Conversation> }
  unarchiveConversation(conversationId: string) { return this.request('conversations.unarchive', { conversationId }) as Promise<Conversation> }
  deleteConversation(conversationId: string) { return this.request('conversations.delete', { conversationId }) as Promise<{ deleted: true }> }
  exportConversation(conversationId: string) { return this.request('conversations.export', { conversationId }) as Promise<{ outcome: 'SAVED' | 'CANCELLED' }> }
  saveConversationDraft(conversationId: string, message: string) { return this.request('conversations.saveDraft', { conversationId, message }) as Promise<{ outcome: 'SAVED' | 'CANCELLED' }> }
  openConversationDraft(conversationId: string) { return this.request('conversations.openDraft', { conversationId }) as Promise<ConversationDraftOpen> }
  selectConversationMemories(conversationId: string) { return this.request('conversations.selectMemories', { conversationId }) as Promise<MemoryChoice> }
  clearConversationMemories(conversationId: string) { return this.request('conversations.clearMemories', { conversationId }) as Promise<{ cleared: true }> }
  sendConversation(conversationId: string, message: string, selectedMemoryRefs: MemoryRef[], retainMemories = false) {
    return this.request('conversations.send', { conversationId, message, selectedMemoryRefs, ...(retainMemories ? { retainMemories: true } : {}) }) as Promise<ConversationAdmission>
  }
  cancelConversationPending(conversationId: string, turnId: string) { return this.request('conversations.cancelPending', { conversationId, turnId }) as Promise<{ requested: true }> }
  listMemory(query: MemoryQuery) { return this.request('memory.list', query) as Promise<MemoryList> }
  recallMemory(query: string, type: MemoryType | null) { return this.request('memory.recall', { query, type }) as Promise<MemoryRelated> }
  getMemory(memoryId: string) { return this.request('memory.get', { memoryId }) as Promise<MemoryItem> }
  createMemory(draft: MemoryDraft) { return this.request('memory.create', draft) as Promise<MemoryItem> }
  updateMemory(memoryId: string, expectedRevision: string, draft: MemoryDraft) { return this.request('memory.update', { memoryId, expectedRevision, ...draft }) as Promise<MemoryItem> }
  archiveMemory(memoryId: string, expectedRevision: string) { return this.request('memory.archive', { memoryId, expectedRevision }) as Promise<MemoryItem> }
  restoreMemory(memoryId: string, expectedRevision: string) { return this.request('memory.restore', { memoryId, expectedRevision }) as Promise<MemoryItem> }
  deleteMemory(memoryId: string, expectedRevision: string) { return this.request('memory.delete', { memoryId, expectedRevision }) as Promise<{ deleted: true }> }
  memoryEditorState(dirty: boolean) { return this.request('memory.editorState', { dirty }) as Promise<{ acknowledged: true }> }
  listKnowledge(status: 'ACTIVE' | 'ARCHIVED', page: number, query = '') {
    if (!validKnowledgeDocumentQuery(query)) return Promise.reject(new BridgeError('InvalidRequest', '文档名称关键词须为不含控制字符的 0–128 个 Unicode 字符。'))
    return this.request('knowledge.list', query ? { status, page, query } : { status, page }) as Promise<KnowledgeList>
  }
  submitKnowledgeAnswer(question: string, query: string, scope: KnowledgeScope | null = null) { return this.request('knowledge.answerSubmit', scope ? { question, query, scope } : { question, query }) as Promise<KnowledgeAnswerTask> }
  getKnowledgeAnswer(taskId: string) { return this.request('knowledge.answerGet', { taskId }) as Promise<KnowledgeAnswerTask> }
  cancelKnowledgeAnswer(taskId: string) { return this.request('knowledge.answerCancel', { taskId }) as Promise<KnowledgeAnswerTask> }
  knowledgeAnswerHistory(page = 0) { return this.request('knowledge.answerHistory', { page }) as Promise<KnowledgeAnswerHistoryPage> }
  searchKnowledgeAnswers(query: string, page = 0) {
    if (!isKnowledgeAnswerSearchQuery(query) || !Number.isInteger(page) || page < 0 || page >= 50)
      return Promise.reject(new BridgeError('InvalidRequest', '问答查找需要 1–128 个有效字符和有效页码。'))
    return this.request('knowledge.answerHistorySearch', { query, page }) as Promise<KnowledgeAnswerSearchPage>
  }
  getKnowledgeAnswerHistory(taskId: string) { return this.request('knowledge.answerHistoryGet', { taskId }) as Promise<KnowledgeAnswerHistoryEntry> }
  deleteKnowledgeAnswerHistory(taskId: string) { return this.request('knowledge.answerHistoryDelete', { taskId }) as Promise<{ deleted: true }> }
  exportKnowledgeAnswer(taskId: string) { return this.request('knowledge.answerExport', { taskId }) as Promise<{ outcome: 'SAVED' | 'CANCELLED' }> }
  exportKnowledgeResearch(taskIds: string[]) {
    if (taskIds.length < 1 || taskIds.length > 10 || !taskIds.every(isId) || new Set(taskIds).size !== taskIds.length) return Promise.reject(new BridgeError('InvalidRequest', '请选择 1–10 条不同的已完成问答。'))
    return this.request('knowledge.researchExport', { taskIds }) as Promise<{ outcome: 'SAVED' | 'CANCELLED' }>
  }
  searchKnowledge(query: string, scope: KnowledgeScope | null = null) { return this.request('knowledge.search', scope ? { query, limit: 10, scope } : { query, limit: 10 }) as Promise<KnowledgeSearchResult> }
  saveKnowledgeSearchWorkset(query: string, sources: KnowledgeScope[]) {
    if (!validWorksetInput(query, sources)) return Promise.reject(new BridgeError('KnowledgeWorksetInvalid', '请选择 1–10 份明确版本，并检查关键词长度。'))
    return this.request('knowledge.saveSearchWorkset', { query, sources }) as Promise<{ outcome: 'SAVED' | 'CANCELLED' }>
  }
  openKnowledgeSearchWorkset() { return this.request('knowledge.openSearchWorkset') as Promise<KnowledgeWorksetOpen> }
  knowledgeSearchStatus() { return this.statusObservations.track('index', () => this.request('knowledge.searchStatus') as Promise<KnowledgeSearchStatus>) }
  rebuildKnowledgeSearch() { return this.statusObservations.track('index', () => this.request('knowledge.rebuildSearchIndex') as Promise<KnowledgeSearchStatus>) }
  getKnowledge(documentId: string) { return this.request('knowledge.get', { documentId }) as Promise<KnowledgeDetail> }
  importKnowledge(documentId: string | null = null, expectedMetadataVersion: string | null = null) { return this.request('knowledge.import', { documentId, expectedMetadataVersion }) as Promise<KnowledgeImport> }
  selectKnowledgeFiles() { return this.request('knowledge.selectFiles', {}) as Promise<KnowledgeFileSelection> }
  importSelectedKnowledge(requestId: string) { return this.request('knowledge.importSelected', { requestId }) as Promise<KnowledgeImport> }
  discardSelectedKnowledgeFiles() { return this.request('knowledge.discardSelectedFiles', {}) as Promise<{ cleared: true }> }
  knowledgeImportState(requestId: string) { return this.request('knowledge.importState', { requestId }) as Promise<KnowledgeJob> }
  cancelKnowledgeImport(documentId: string, requestId: string) { return this.request('knowledge.cancelImport', { documentId, requestId }) as Promise<KnowledgeJob> }
  archiveKnowledge(documentId: string, expectedMetadataVersion: string) { return this.request('knowledge.archive', { documentId, expectedMetadataVersion }) as Promise<KnowledgeDocument> }
  restoreKnowledge(documentId: string, expectedMetadataVersion: string) { return this.request('knowledge.restore', { documentId, expectedMetadataVersion }) as Promise<KnowledgeDocument> }
  deleteKnowledge(documentId: string, expectedMetadataVersion: string) { return this.request('knowledge.delete', { documentId, expectedMetadataVersion }) as Promise<{ deleted: true }> }
  previewKnowledge(documentId: string, sourceRevision: string, offset: number) { return this.request('knowledge.preview', { documentId, sourceRevision, offset }) as Promise<KnowledgePreview> }
  previewKnowledgeBefore(documentId: string, sourceRevision: string, offset: number) { return this.request('knowledge.previewBefore', { documentId, sourceRevision, offset }) as Promise<KnowledgePreview> }
  private request(method: Method, payload: unknown = {}): Promise<unknown> {
    if (!this.port || !this.session) return Promise.reject(new Error('工作区尚未连接。请从原生窗口重新打开。'))
    if (this.sent >= sessionLimit) return Promise.reject(new BridgeError('SessionLimit', '当前会话请求已用完，未发送本次请求。' + reopen))
    if (!['finance.marketData', 'finance.marketRefresh', 'shell.bootstrap', 'shell.refreshStatus', 'storage.status', 'storage.startupStatus', 'finance.imports', 'finance.importReceipt', 'finance.overview', 'finance.annual', 'finance.dashboard', 'finance.budgets', 'finance.portfolio', 'finance.list', 'finance.get', 'finance.transactions', 'finance.transaction', 'finance.assets', 'finance.asset', 'finance.positions', 'finance.position', 'finance.history', 'finance.historyDetail', 'finance.historyTimeline', ...nativeMethods, ...businessMethods, ...conversationMethods, ...memoryMethods, ...knowledgeMethods, ...webFetchMethods, ...modelMethods, ...visionMethods].includes(method) || this.pending.size >= 8)
      return Promise.reject(new Error('操作暂时不可用，请稍后重试。'))
    const requestId = crypto.randomUUID()
    const request = { version: 1, sessionId: this.session, requestId, method, payload }
    if (new TextEncoder().encode(JSON.stringify(request)).length > 32 * 1024)
      return Promise.reject(new BridgeError('InvalidRequest', '输入超出 bridge 传输预算，请缩短文本。'))
    if (submission(method) || method === 'vision.submit' || method === 'vision.validate')
      this.statusObservations.invalidate(['model'], '模型相关请求使旧观察失效；请显式检查当前模型状态，任务结束以原任务回执为准。')
    if ((knowledgeMutation(method) && method !== 'knowledge.answerHistoryDelete') || method === 'web.saveKnowledge')
      this.statusObservations.invalidate(['index'], '资料可能已变化，请重新检查索引。')
    const { shell } = this.statusObservations.getSnapshot()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId)
        if (!method.startsWith('native.') && shell === this.statusObservations.getSnapshot().shell)
          this.statusObservations.disconnect('通信超时，请重新检查连接。')
        reject(uncertain(method) ? unknownOutcome()
        : new BridgeError('ClientTimeout', '操作等待超时，请检查原生窗口。')) }, method.startsWith('finance.') ? 40_000 : method.startsWith('storage.') ? 30_000 : method === 'vision.validate' ? 230_000 : method === 'vision.submit' ? 50_000 : method === 'vision.pick' ? 300_000 : method.startsWith('models.') ? 400_000 : method === 'web.fetchSubmit' ? 80_000 : method.startsWith('native.') || method.endsWith('.selectMemories') || method === 'knowledge.import' || method === 'knowledge.selectFiles' || method === 'knowledge.importSelected' || method === 'knowledge.answerExport' || method === 'knowledge.researchExport' || method === 'knowledge.saveSearchWorkset' || method === 'knowledge.openSearchWorkset' || method === 'conversations.export' || method === 'conversations.saveDraft' || method === 'conversations.openDraft' ? 300_000 : 15_000)
      this.pending.set(requestId, { method, shell, ...(isObject(payload) ? {
        ...(method === 'conversations.search' ? { searchQuery: payload.query as string, searchScope: payload.scope as string } : {}),
        ...(method === 'conversations.memoryUsage' ? { usageRevision: payload.revision as string | null } : {}),
        ...(method === 'knowledge.answerHistorySearch' ? { searchQuery: payload.query as string } : {}),
        ...(method === 'finance.annual' ? { year: payload.year as number } : {}),
        ...(method === 'finance.transactions' ? { transactionQuery: payload as unknown as FinanceTransactionQuery } : {}),
        ...(method === 'finance.history' ? { historyQuery: payload as unknown as FinanceHistoryQuery } : {}),
        ...(method === 'finance.positions' ? { positionQuery: payload as unknown as FinancePositionQuery } : {}),
        ...(method === 'finance.assets' ? { assetQuery: payload as unknown as FinanceAssetQuery } : {}),
        ...(method === 'finance.importReceipt' ? { transactionPage: payload.transactionPage as number, accountImpactPage: payload.accountImpactPage as number } : {}),
        ...(typeof payload.kind === 'string' ? { kind: payload.kind } : {}),
        ...(typeof payload.id === 'string' ? { id: payload.id } : {}),
        ...(typeof payload.accountId === 'string' ? { accountId: payload.accountId } : {}),
        ...(typeof payload.size === 'number' ? { size: payload.size } : {}),
        ...(typeof payload.sort === 'string' ? { sort: payload.sort } : {}),
        ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}),
        ...(typeof payload.documentId === 'string' ? { documentId: payload.documentId } : {}),
        ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
        ...(typeof payload.sourceRevision === 'string' ? { sourceRevision: payload.sourceRevision } : {}),
        ...(typeof payload.expectedMetadataVersion === 'string' ? { expectedMetadataVersion: payload.expectedMetadataVersion } : {}),
        ...(typeof payload.offset === 'number' ? { offset: payload.offset } : {}),
        ...(typeof payload.operationId === 'string' ? { operationId: payload.operationId } : {}),
        ...(typeof payload.conversationId === 'string' ? { conversationId: payload.conversationId } : {}),
        ...(method === 'conversations.send' && Array.isArray(payload.selectedMemoryRefs) ? { memoryCount: payload.selectedMemoryRefs.length } : {}),
        ...(typeof payload.memoryId === 'string' ? { memoryId: payload.memoryId } : {}),
        ...(typeof payload.expectedRevision === 'string' ? { expectedRevision: payload.expectedRevision } : {}),
        ...(typeof payload.type === 'string' || payload.type === null ? { type: payload.type } : {}),
        ...(typeof payload.page === 'number' ? { page: payload.page } : {}),
        ...(typeof payload.status === 'string' ? { status: payload.status } : {}),
      } : {}), resolve, reject, timer })
      try {
        this.port!.postMessage(request)
        this.sent++
        if (this.sent === sessionLimit - 128) this.statusObservations.warnSession('当前会话请求即将用完。' + reopen)
        if (this.sent === sessionLimit) {
          this.statusObservations.warnSession('当前会话请求已用完。' + reopen)
          this.statusObservations.disconnect('当前会话无法继续检查。')
        }
      }
      catch { clearTimeout(timer); this.pending.delete(requestId); this.statusObservations.disconnect('工作区通信不可用。'); reject(uncertain(method) ? unknownOutcome() : new BridgeError('RuntimeUnavailable', '工作区通信不可用。')) }
    })
  }
  private receive = ({ data }: { data: unknown }) => {
    if (!isObject(data)) return
    const bytes = new TextEncoder().encode(JSON.stringify(data)).length
    if (bytes > conversationResponseBytes) return
    if (data.type === 'credential.changed') {
      if (exactFields(data, ['type', 'version', 'sessionId']) && data.version === 1 && this.session !== null && data.sessionId === this.session)
        this.refreshCredential()
      return
    }
    if (data.type === 'storage.lifecycle') {
      if (bytes <= 64 * 1024 && exactFields(data, ['type', 'version', 'sessionId', 'result']) && data.version === 1 && this.session !== null
        && data.sessionId === this.session && isStorageStartupStatus(data.result)) {
        this.statusObservations.lifecycle(data.result)
        this.storageListeners.forEach(listener => listener(data.result as StorageStartupStatus))
      }
      return
    }
    if (data.type === 'vision.cleared') {
      if (bytes <= 64 * 1024 && exactFields(data, ['type', 'version', 'sessionId', 'handle']) && data.version === 1 && data.sessionId === this.session && isId(data.handle))
        this.visionListeners.forEach(listener => listener(data.handle as string))
      return
    }
    if (data.type === 'shell.session') {
      if (!exactFields(data, ['type', 'version', 'sessionId']) || data.version !== 1 || !isId(data.sessionId)) return
      if (data.sessionId === this.session) return
      this.rejectPending('工作区已重新加载，请显式重试。')
      this.session = data.sessionId
      this.sent = 0
      this.waitingForCredentialWindow = false
      this.statusObservations.reset()
      this.listeners.forEach(listener => listener())
      return
    }
    if (data.version !== 1 || data.sessionId !== this.session || !isId(data.requestId)) return
    const pending = this.pending.get(data.requestId)
    if (!pending) return
    if (bytes > (pending.method === 'conversations.get' ? conversationResponseBytes : pending.method === 'knowledge.answerHistoryGet' ? 128 * 1024 : 64 * 1024)) return
    clearTimeout(pending.timer); this.pending.delete(data.requestId)
    if (data.ok === true && exactFields(data, ['version', 'sessionId', 'requestId', 'ok', 'result'])) {
      const valid = pending.method.startsWith('shell.') ? isStatus(data.result)
        : pending.method === 'finance.imports' ? isImportPage(data.result) && data.result.page === pending.page && data.result.size === pending.size
        : pending.method === 'finance.importReceipt' ? isImportSegment(data.result) && data.result.receipt.importBatchId === pending.id && data.result.transactionPage === pending.transactionPage && data.result.accountImpactPage === pending.accountImpactPage
        : pending.method === 'finance.budgets' ? isFinanceBudgetAvailability(data.result)
        : pending.method === 'finance.history' ? pending.historyQuery && isFinanceHistoryPage(data.result, pending.historyQuery)
        : pending.method === 'finance.historyDetail' ? isFinanceHistoryDetail(data.result) && data.result.logicalTransactionId === pending.id
        : pending.method === 'finance.historyTimeline' ? isFinanceHistoryTimeline(data.result) && data.result.logicalTransactionId === pending.id
        : pending.method === 'finance.annual' ? isFinanceAnnual(data.result, pending.year)
        : pending.method === 'finance.dashboard' ? isFinanceDashboard(data.result)
        : pending.method === 'finance.portfolio' ? isFinancePortfolio(data.result)
        : pending.method === 'finance.marketData' || pending.method === 'finance.marketRefresh' ? isFinanceMarketStatus(data.result)
        : pending.method === 'finance.position' ? isFinancePositionDetail(data.result) && data.result.positionId === pending.id
        : pending.method === 'finance.positions' ? pending.positionQuery && isFinancePositionPage(data.result, pending.positionQuery)
        : pending.method === 'finance.asset' ? isFinanceAsset(data.result) && data.result.id === pending.id
        : pending.method === 'finance.assets' ? isFinanceAssetPage(data.result) && data.result.page === pending.assetQuery?.page && data.result.size === pending.assetQuery?.size && data.result.type === pending.assetQuery?.type && data.result.sort === pending.assetQuery?.sort
        : pending.method === 'finance.overview' ? isFinanceOverview(data.result)
        : pending.method === 'finance.get' ? isFinanceAccount(data.result) && data.result.id === pending.accountId
        : pending.method === 'finance.list' ? isFinanceAccountPage(data.result) && data.result.page === pending.page && data.result.size === pending.size && data.result.sort === pending.sort && data.result.status === pending.status
        : pending.method === 'finance.transaction' ? isFinanceTransaction(data.result) && data.result.kind === pending.kind && data.result.id === pending.id
        : pending.method === 'finance.transactions' ? isFinanceTransactionPage(data.result) && data.result.page === pending.transactionQuery?.page && data.result.size === pending.transactionQuery?.size && data.result.accountId === pending.transactionQuery?.accountId && data.result.startDate === pending.transactionQuery?.startDate && data.result.endDate === pending.transactionQuery?.endDate && data.result.type === pending.transactionQuery?.type && (data.result.cashFlowMonth ?? '') === (pending.transactionQuery?.cashFlowMonth ?? '') && (data.result.cashFlowAsOf ?? '') === (pending.transactionQuery?.cashFlowAsOf ?? '') && (data.result.query ?? '') === (pending.transactionQuery?.query ?? '')
        : pending.method === 'storage.status' ? isStorageStatus(data.result)
        : pending.method === 'storage.startupStatus' ? isStorageStartupStatus(data.result)
        : pending.method === 'vision.readiness' ? isVisionReadiness(data.result)
        : pending.method === 'vision.pick' ? isVisionPick(data.result)
        : pending.method === 'vision.validate' ? isVisionValidation(data.result)
        : ['vision.submit', 'vision.get', 'vision.cancel'].includes(pending.method) ? isVisionTask(data.result) && (!pending.taskId || data.result.taskId === pending.taskId)
        : pending.method === 'vision.clear' ? isObject(data.result) && exactFields(data.result, ['cleared']) && data.result.cleared === true
        : pending.method === 'models.mutate' ? isModelOutcome(data.result)
        : pending.method === 'models.inspect' ? isModelSnapshot(data.result)
        : pending.method === 'models.inspectRecovery' ? isModelExecutionInspection(data.result)
        : pending.method === 'web.fetchSubmit' ? isWebFetchSubmission(data.result)
        : pending.method === 'web.saveKnowledge' || pending.method === 'web.knowledgeState' ? isKnowledgeImport(data.result) && data.result.outcome !== 'CANCELLED'
        : pending.method === 'web.fetchGet' || pending.method === 'web.fetchCancel' ? isWebFetchOperation(data.result) && data.result.operationId === pending.operationId
        : ['knowledge.answerSubmit', 'knowledge.answerGet', 'knowledge.answerCancel'].includes(pending.method) ? isKnowledgeAnswerTask(data.result) && (!pending.taskId || data.result.taskId === pending.taskId)
        : pending.method === 'knowledge.answerHistory' ? isKnowledgeAnswerHistoryPage(data.result) && data.result.page === pending.page
        : pending.method === 'knowledge.answerHistorySearch' ? isKnowledgeAnswerSearchPage(data.result) && data.result.query === pending.searchQuery && data.result.results.page === pending.page
        : pending.method === 'knowledge.answerHistoryGet' ? isKnowledgeAnswerHistoryEntry(data.result) && data.result.task.taskId === pending.taskId
        : pending.method === 'knowledge.answerHistoryDelete' ? isObject(data.result) && exactFields(data.result, ['deleted']) && data.result.deleted === true
        : pending.method === 'knowledge.answerExport' || pending.method === 'knowledge.researchExport' || pending.method === 'knowledge.saveSearchWorkset' || pending.method === 'conversations.export' || pending.method === 'conversations.saveDraft' ? isObject(data.result) && exactFields(data.result, ['outcome']) && ['SAVED', 'CANCELLED'].includes(data.result.outcome as string)
        : pending.method === 'knowledge.openSearchWorkset' ? isKnowledgeWorksetOpen(data.result)
        : pending.method === 'conversations.openDraft' ? isConversationDraftOpen(data.result) && (data.result.outcome === 'CANCELLED' || data.result.draft.conversationId === pending.conversationId)
        : pending.method === 'knowledge.search' ? isKnowledgeSearchResult(data.result)
        : pending.method === 'knowledge.searchStatus' || pending.method === 'knowledge.rebuildSearchIndex' ? isKnowledgeSearchStatus(data.result)
        : pending.method === 'knowledge.list' ? isKnowledgeList(data.result) && data.result.page === pending.page && data.result.items.every(d => d.status === pending.status)
        : pending.method === 'knowledge.get' ? isKnowledgeDetail(data.result) && data.result.document.documentId === pending.documentId
        : pending.method === 'knowledge.preview' ? isKnowledgePreview(data.result) && data.result.documentId === pending.documentId && data.result.sourceRevision === pending.sourceRevision && data.result.offset === pending.offset
        : pending.method === 'knowledge.previewBefore' ? isKnowledgePreview(data.result) && data.result.documentId === pending.documentId && data.result.sourceRevision === pending.sourceRevision && data.result.text.length > 0 && data.result.locators.length === 1 && data.result.offset + data.result.text.length === pending.offset
        : pending.method === 'knowledge.selectFiles' ? isKnowledgeFileSelection(data.result)
        : pending.method === 'knowledge.discardSelectedFiles' ? isObject(data.result) && exactFields(data.result, ['cleared']) && data.result.cleared === true
        : pending.method === 'knowledge.importSelected' ? isKnowledgeImport(data.result) && data.result.outcome !== 'CANCELLED' && data.result.requestId === pending.requestId
        : pending.method === 'knowledge.import' ? isKnowledgeImport(data.result) && (!pending.documentId || data.result.job === null || data.result.job.documentId === pending.documentId)
        : pending.method === 'knowledge.importState' || pending.method === 'knowledge.cancelImport' ? isKnowledgeJob(data.result) && data.result.requestId === pending.requestId && (!pending.documentId || data.result.documentId === pending.documentId)
        : pending.method === 'knowledge.archive' || pending.method === 'knowledge.restore' ? isKnowledgeDocument(data.result) && data.result.documentId === pending.documentId && BigInt(data.result.metadataVersion) > BigInt(pending.expectedMetadataVersion!) && data.result.status === (pending.method === 'knowledge.archive' ? 'ARCHIVED' : 'ACTIVE')
        : pending.method === 'knowledge.delete' ? isObject(data.result) && exactFields(data.result, ['deleted']) && data.result.deleted === true
        : pending.method === 'memory.list' ? isMemoryList(data.result) && data.result.page === pending.page && data.result.items.every(x => x.status === pending.status && (pending.type === null || x.type === pending.type))
        : pending.method === 'memory.recall' ? isMemoryRelated(data.result) && data.result.items.every(x => pending.type === null || x.type === pending.type)
        : ['memory.get', 'memory.create', 'memory.update', 'memory.archive', 'memory.restore'].includes(pending.method) ? isMemoryItem(data.result)
          && (!pending.memoryId || data.result.id === pending.memoryId)
          && (!pending.expectedRevision || BigInt(data.result.revision) > BigInt(pending.expectedRevision))
          && (pending.method === 'memory.create' || pending.method === 'memory.restore' ? data.result.status === 'ACTIVE' : pending.method === 'memory.archive' ? data.result.status === 'ARCHIVED' : true)
        : pending.method === 'memory.delete' ? isObject(data.result) && exactFields(data.result, ['deleted']) && data.result.deleted === true
        : pending.method === 'memory.editorState' ? isObject(data.result) && exactFields(data.result, ['acknowledged']) && data.result.acknowledged === true
        : pending.method === 'conversations.search' ? isConversationSearchPage(data.result) && data.result.page === pending.page && data.result.query === pending.searchQuery && data.result.scope === pending.searchScope
        : pending.method === 'conversations.memoryUsage' ? isConversationMemoryUsagePage(data.result) && data.result.page === pending.page && data.result.memoryId === pending.memoryId && data.result.revision === pending.usageRevision
        : pending.method === 'conversations.list' ? isConversationList(data.result) && data.result.page === pending.page && data.result.items.every(x => x.status === pending.status)
        : pending.method === 'conversations.get' ? isConversationDetail(data.result) && data.result.conversation.id === pending.conversationId && data.result.page === pending.page
        : pending.method === 'conversations.send' ? isAdmission(data.result) && data.result.conversationId === pending.conversationId && data.result.memoryCount === pending.memoryCount
        : ['conversations.create', 'conversations.rename', 'conversations.archive', 'conversations.unarchive'].includes(pending.method) ? isConversation(data.result)
          && (!pending.conversationId || data.result.id === pending.conversationId)
          && (pending.method === 'conversations.archive' ? data.result.status === 'ARCHIVED' : pending.method === 'conversations.unarchive' || pending.method === 'conversations.create' ? data.result.status === 'ACTIVE' : true)
        : pending.method.endsWith('.selectMemories') ? isMemoryChoice(data.result)
        : pending.method === 'conversations.delete' ? isObject(data.result) && exactFields(data.result, ['deleted']) && data.result.deleted === true
        : pending.method === 'conversations.clearMemories' ? isObject(data.result) && exactFields(data.result, ['cleared']) && data.result.cleared === true
        : submission(pending.method) || pending.method === 'operations.get' ? isOperation(data.result) && (!pending.operationId || data.result.operationId === pending.operationId)
        : pending.method === 'operations.cancel' || pending.method === 'conversations.cancelPending' ? isObject(data.result) && exactFields(data.result, ['requested']) && data.result.requested === true
        : pending.method === 'operations.copyResult' ? isObject(data.result) && exactFields(data.result, ['copied']) && data.result.copied === true
        : isObject(data.result) && exactFields(data.result, ['opened']) && data.result.opened === true
      if (valid) {
        pending.resolve(data.result); return
      }
    } else if (data.ok === false && exactFields(data, ['version', 'sessionId', 'requestId', 'ok', 'error'])
      && isSafeError(data.error)) {
      if (pending.shell === this.statusObservations.getSnapshot().shell
        && ['RuntimeUnavailable', 'Unauthorized', 'CredentialMissing', 'CredentialInvalid', 'CredentialStorage', 'ClientTimeout'].includes(data.error.code))
        this.statusObservations.disconnect('Runtime 或原生认证需要重新检查。')
      if (data.error.code.startsWith('KnowledgeIndex')) this.statusObservations.invalidate(['index'], '索引状态需要重新检查。')
      pending.reject((pending.method === 'knowledge.answerSubmit' || pending.method === 'knowledge.saveSearchWorkset' || memoryMutation(pending.method) || knowledgeMutation(pending.method)) && ['RuntimeUnavailable', 'ClientTimeout', 'InvalidResponse'].includes(data.error.code) ? unknownOutcome() : new BridgeError(data.error.code, data.error.message)); return
    }
    pending.reject(uncertain(pending.method) ? unknownOutcome() : new BridgeError('InvalidResponse', '工作区返回了无效响应，请重新打开。'))
  }
  private rejectPending(message: string) {
    this.pending.forEach(pending => { clearTimeout(pending.timer); pending.reject(uncertain(pending.method) ? unknownOutcome() : new Error(message)) })
    this.pending.clear()
  }
  dispose() {
    this.port?.removeEventListener('message', this.receive)
    this.statusObservations.reset()
    this.rejectPending('工作区已关闭。'); this.listeners.clear(); this.visionListeners.clear(); this.storageListeners.clear(); this.session = null
  }
}
