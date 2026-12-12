import type { KnowledgeDocument } from '../bridge/knowledge'
import type { KnowledgeScope } from '../bridge/knowledgeScope'

export function KnowledgeScopePicker({ scope, title, current, disabled, change }: {
  scope: KnowledgeScope | null; title: string; current?: KnowledgeDocument | undefined; disabled: boolean;
  change: (scope: KnowledgeScope | null, title: string) => void
}) {
  const available = current?.status === 'ACTIVE' && current.currentReadyRevision !== null
  return <div role="group" aria-label="资料范围" className="knowledge-scope">
    <p>资料范围：{scope ? `${title || scope.documentId} · 源版本 ${scope.sourceRevision}` : '全部可用资料'}</p>
    <button type="button" disabled={disabled || !available} onClick={() => {
      if (current && current.currentReadyRevision) change({ documentId: current.documentId, sourceRevision: current.currentReadyRevision }, current.title)
    }}>限定为当前文档</button>
    <button type="button" disabled={disabled || scope === null} onClick={() => change(null, '')}>使用全部资料</button>
    <p className="hint">{available ? <>当前文档为 <bdi>{current.title}</bdi>，限定时使用已发布版本 {current.currentReadyRevision}。</> : '从文档列表选择一份使用中且有可用版本的资料，即可限定范围。'}限定后固定版本，资料变动时需重新选择。</p>
  </div>
}
