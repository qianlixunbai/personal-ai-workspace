import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceClient } from '../bridge/client'
import { Port, status } from '../test/fixtures'
import { App } from './App'

afterEach(() => { cleanup(); vi.useRealTimers(); history.replaceState(null, '', '/') })

it('invalidates connection evidence on native changes and stops index checks without losing the query', async () => {
  vi.useFakeTimers()
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  history.replaceState(null, '', '#/settings')
  const port = new Port(), bridge = new WorkspaceClient(port)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const reply = (result: unknown) => act(async () => port.reply(port.sent.length - 1, result))
  const checks = () => port.sent.filter(item => item.method === 'knowledge.searchStatus').length
  port.session()
  const view = render(<App bridge={bridge} />)
  await reply(status)
  expect(screen.getByText('本机已连接')).toBeTruthy()
  click('连接与凭据')
  click('管理连接凭据…')
  await reply({ opened: true })
  expect(screen.queryByText('本机已连接')).toBeNull()
  let previous!: Promise<unknown>
  act(() => { previous = bridge.refreshStatus() })
  const stale = port.sent.length - 1
  act(() => {
    port.emit({ type: 'credential.changed', version: 1, sessionId: port.sent[0]!.sessionId })
    window.dispatchEvent(new Event('focus'))
  })
  expect(port.sent.slice(stale + 1).map(item => item.method)).toEqual(['shell.refreshStatus'])
  await reply({ ...status, credential: 'Invalid' })
  await act(async () => { port.reply(stale, status); await previous })
  expect(screen.getByText('凭据需要更新', { selector: 'dd' })).toBeTruthy()
  expect(screen.queryByText('本机已连接')).toBeNull()
  let startup!: Promise<unknown>
  act(() => { startup = bridge.storageStartupStatus() })
  const older = port.sent.length - 1
  act(() => { previous = bridge.refreshStatus() })
  await reply({ ...status, credential: 'Invalid' })
  await act(async () => {
    port.reply(older, { runtime: 'AVAILABLE', failure: 'NONE', configurationTrust: 'NOT_CHECKED', canQueryStorage: true,
      configurationAction: 'NATIVE_SETUP_AVAILABLE', confirmationRequired: true })
    await Promise.all([startup, previous])
  })
  expect(bridge.statusObservations.getSnapshot().startup.value).toBeNull()
  click('刷新状态')
  await reply(status)
  fireEvent.click(screen.getByRole('link', { name: '知识库' }))
  await reply({ items: [], page: 0, limit: 20, total: 0 })
  click('全文检索')
  const input = screen.getByLabelText('检索关键词') as HTMLInputElement
  fireEvent.change(input, { target: { value: 'synthetic query' } })
  await reply({ state: 'BUILDING', indexedDocuments: 0, indexedChunks: 0 })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  await reply({ state: 'FAILED', indexedDocuments: 0, indexedChunks: 0 })
  expect(screen.getByText('索引：重建失败')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(checks()).toBe(2)
  expect(screen.queryByText('本机已连接')).toBeNull()
  click('复查索引')
  await reply({ state: 'READY', indexedDocuments: 0, indexedChunks: 0 })
  expect(checks()).toBe(3)
  expect(input.value).toBe('synthetic query')
  view.unmount()
  bridge.dispose()
})
