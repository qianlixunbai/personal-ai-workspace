import { useSyncExternalStore } from 'react'
import type { WorkspaceClient } from '../bridge/client'
import { Icon } from './Icon'

export function ModelMenu({ bridge, connected, open }: { bridge: WorkspaceClient; connected: boolean; open: () => void }) {
  const { model } = useSyncExternalStore(bridge.statusObservations.subscribe, bridge.statusObservations.getSnapshot)
  const snapshot = connected ? model.value : null
  const state = snapshot?.status
  const label = !connected ? '请先在设置中核对本机连接' : model.phase === 'checking' ? '正在检查…'
    : model.phase === 'failed' ? model.reason : !snapshot ? '尚无最近一分钟的模型检查结果'
    : state?.uncertain ? '执行结果待确认，已暂停请求' : state?.switching ? '正在切换'
    : snapshot.error || state?.error || !snapshot.catalog ? '本次可用性待确认'
    : state?.ready && state.installed === 'TRUE' ? '检查时已通过验证' : '尚未就绪'
  return <>
    <button className="model-trigger" popoverTarget="model-menu"><Icon name="cube" />
      <span>{state?.activeModel ?? '本机模型'}</span><Icon name="down" /></button>
    <section id="model-menu" popover="auto" aria-label="本机模型状态">
      <h2>{state?.activeModel ?? state?.configuredModel ?? '本机模型'}</h2>
      <p role="status">{label}</p>
      <button onClick={open}>查看与切换模型<Icon name="chevron" /></button>
    </section>
  </>
}
