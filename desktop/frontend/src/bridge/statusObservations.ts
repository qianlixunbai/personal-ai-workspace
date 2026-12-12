import type { ShellStatus } from './contracts'
import type { KnowledgeSearchStatus } from './knowledgeSearch'
import type { ModelSnapshot } from './models'
import type { StorageStartupStatus, StorageStatus } from './storage'

export interface Observation<T> {
  phase: 'unseen' | 'checking' | 'observed' | 'failed' | 'invalidated'
  value: T | null
  receivedAt: number | null
  reason: string | null
}
interface Results { shell: ShellStatus; startup: StorageStartupStatus; storage: StorageStatus; model: ModelSnapshot; index: KnowledgeSearchStatus }
export type WorkspaceObservations = { [K in keyof Results]: Observation<Results[K]> } & { sessionWarning: string }
const empty = <T>(): Observation<T> => ({ phase: 'unseen', value: null, receivedAt: null, reason: null })
const initial = (): WorkspaceObservations => ({ shell: empty(), startup: empty(), storage: empty(), model: empty(), index: empty(), sessionWarning: '' })
const observationFreshMs = 60_000

/** Display-only observations of existing validated bridge calls. Never polls or authorizes an operation. */
export class StatusObservations {
  private state = initial()
  private revisions = { shell: 0, startup: 0, storage: 0, model: 0, index: 0 }
  private expiry: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish() { this.listeners.forEach(listener => listener()) }
  private set<K extends keyof Results>(key: K, observation: Observation<Results[K]>) {
    this.state = { ...this.state, [key]: observation }
    if (observation.phase === 'observed') this.expire()
    this.publish()
  }
  // One presentation deadline across all views. Expiry never probes or changes a session.
  expire = () => {
    clearTimeout(this.expiry)
    const now = Date.now()
    let next = Infinity
    for (const key of Object.keys(this.revisions) as (keyof Results)[]) {
      const observation = this.state[key]
      if (observation.phase !== 'observed' || observation.receivedAt === null) continue
      const source = key === 'storage' && this.state.storage.value ? Date.parse(this.state.storage.value.checkedAt) : observation.receivedAt
      const deadline = Math.min(source, observation.receivedAt) + observationFreshMs
      if (!Number.isFinite(source) || source > now || observation.receivedAt > now || deadline <= now)
        this.invalidate([key], '检查时间异常或结果已过期，请重新检查。')
      else next = Math.min(next, deadline)
    }
    if (next < Infinity) this.expiry = setTimeout(this.expire, next - now)
  }
  warnSession(sessionWarning: string) {
    this.state = { ...this.state, sessionWarning }
    this.publish()
  }
  reset() {
    clearTimeout(this.expiry)
    for (const key of Object.keys(this.revisions) as (keyof Results)[]) this.revisions[key]++
    this.state = initial()
    this.publish()
  }
  invalidate(keys: (keyof Results)[], reason: string) {
    for (const key of keys) {
      this.revisions[key]++
      if (this.state[key].phase !== 'unseen')
        this.state = { ...this.state, [key]: { ...this.state[key], phase: 'invalidated', value: null, reason } }
    }
    this.publish()
  }
  disconnect(reason: string) {
    this.invalidate(['shell', 'startup', 'storage', 'model', 'index'], reason)
  }
  lifecycle(value: StorageStartupStatus) {
    this.disconnect('Runtime 生命周期已变化，请重新检查。')
    this.set('startup', { phase: 'observed', value, receivedAt: Date.now(), reason: null })
  }
  async track<K extends keyof Results>(key: K, request: () => Promise<Results[K]>): Promise<Results[K]> {
    if (key === 'shell') this.invalidate(['storage', 'model', 'index'], '连接正在重新检查，请随后核对各项状态。')
    if (key === 'startup') this.invalidate(['storage'], '正在重新检查 Runtime 启动观察。')
    const revision = ++this.revisions[key]
    this.set(key, { phase: 'checking', value: null, receivedAt: null, reason: null })
    try {
      const value = await request()
      if (revision === this.revisions[key]) {
        this.set(key, { phase: 'observed', value, receivedAt: Date.now(), reason: null })
        if (key === 'shell' && ((value as ShellStatus).runtime !== 'Available' || (value as ShellStatus).credential !== 'Ready')) {
          if (this.state.startup.phase === 'checking' || this.state.startup.value?.canQueryStorage) this.invalidate(['startup'], '连接检查未通过，启动观察需要重新核对。')
          this.invalidate(['storage', 'model', 'index'], 'Runtime 或原生认证尚未确认，请先核对连接。')
        }
        if (key === 'startup' && !(value as StorageStartupStatus).canQueryStorage)
          this.invalidate(['shell', 'storage', 'model', 'index'], '启动检查未确认 Runtime 与原生认证，请重新检查。')
      }
      return value
    } catch (problem) {
      if (revision === this.revisions[key]) {
        this.set(key, { phase: 'failed', value: null, receivedAt: Date.now(), reason: problem instanceof Error ? problem.message : '本次检查失败。' })
        if (key === 'shell' || key === 'startup') this.invalidate([key === 'startup' ? 'shell' : 'startup', 'storage', 'model', 'index'], '连接检查未完成，请先核对连接。')
      }
      throw problem
    }
  }
}
