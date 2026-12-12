import { Icon } from './Icon'

export function FinanceHeading({ title, id, openSettings, refreshLabel, disabled, refresh }: {
  title: string; id?: string; openSettings: () => void; refreshLabel: string; disabled: boolean; refresh: () => void
}) {
  return <div className="card-heading">
    <h2 id={id}>{title}</h2>
    <div className="dashboard-actions">
      <button className="text-button" aria-label="财务连接与身份绑定" onClick={openSettings}><Icon name="settings" />财务连接</button>
      <button className="secondary" disabled={disabled} onClick={refresh}><Icon name="refresh" />{refreshLabel}</button>
    </div>
  </div>
}
