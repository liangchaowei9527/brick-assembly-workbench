import { useEffect, useId, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { isRecord } from './photoApi';

type HistoryItem = {
  id: number;
  name: string;
  createdAt: string;
  partCount: number;
  stepCount: number;
};

type HistoryPage = { items: HistoryItem[]; hasMore: boolean };
type Props = {
  disabled: boolean;
  warning: boolean;
  onOpen: (id: number) => Promise<void>;
};

const pageSize = 8;
const historyDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function isHistoryPage(value: unknown): value is HistoryPage {
  return isRecord(value) && typeof value.hasMore === 'boolean' && Array.isArray(value.items)
    && value.items.every(item => isRecord(item) && Number.isSafeInteger(item.id) && Number(item.id) > 0
      && typeof item.name === 'string' && typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
      && Number.isSafeInteger(item.stepCount) && Number(item.stepCount) > 0
      && Number.isSafeInteger(item.partCount) && Number(item.partCount) > 0);
}

export function PhotoHistory({ disabled, warning, onOpen }: Props) {
  const headingId = useId();
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState('');
  const busy = disabled || removing;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    async function readPage() {
      try {
        const response = await fetch(`/api/history?limit=${pageSize}&offset=${offset}`, { signal: controller.signal });
        if (!response.ok) throw new Error('History request failed');
        const data: unknown = await response.json();
        if (!isHistoryPage(data)) throw new Error('History response is invalid');
        if (!controller.signal.aborted) setPage(data);
      } catch {
        if (!controller.signal.aborted) {
          setPage(null);
          setLoadError(true);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void readPage();
    return () => controller.abort();
  }, [offset, revision]);

  async function openItem(id: number) {
    setActionError('');
    try {
      await onOpen(id);
    } catch {
      setActionError('无法打开这条记录，请刷新历史后重试。');
    }
  }

  async function removeItem(item: HistoryItem) {
    if (!window.confirm(`删除「${item.name}」的生成记录？`)) return;
    setRemoving(true);
    setActionError('');
    try {
      const response = await fetch(`/api/history/${item.id}`, { method: 'DELETE' });
      if (!response.ok && response.status !== 404) throw new Error('History delete failed');
      if (page?.items.length === 1 && offset > 0) setOffset(offset - pageSize);
      setRevision(value => value + 1);
    } catch {
      setActionError('暂时无法删除这条记录，请重试。');
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section className="samples photo-history" aria-labelledby={headingId}>
      <div className="history-header">
        <h3 id={headingId}>生成历史</h3>
        <button className="button" type="button" disabled={busy || loading} onClick={() => {
          setActionError('');
          setRevision(value => value + 1);
        }}>刷新</button>
      </div>
      {warning && <p className="feedback" role="status">模型已生成，本次历史记录保存失败。</p>}
      {actionError && <p className="feedback error" role="status">{actionError}</p>}
      {loading && <p className="history-note muted" role="status">正在读取历史记录…</p>}
      {!loading && loadError && <p className="history-note muted" role="status">暂时无法读取历史记录，请检查应用后端。</p>}
      {!loading && !loadError && page?.items.length === 0 && <p className="history-note muted">暂无生成记录</p>}
      {!loading && !!page?.items.length && (
        <ul className="history-list">
          {page.items.map(item => (
            <li key={item.id}>
              <button className="history-record" type="button" disabled={busy} aria-label={`打开${item.name}`}
                onClick={() => void openItem(item.id)}>
                <strong>{item.name}</strong>
                <span><time dateTime={item.createdAt}>{historyDate.format(new Date(item.createdAt))}</time>
                  {' · '}{item.partCount} 件 · {item.stepCount - 1} 步 + 底板</span>
              </button>
              <button className="button history-delete" type="button" disabled={busy} aria-label={`删除${item.name}`}
                title="删除记录" onClick={() => void removeItem(item)}>
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(offset > 0 || page?.hasMore) && (
        <div className="history-pages">
          <button className="button" type="button" disabled={busy || loading || offset === 0}
            onClick={() => setOffset(offset - pageSize)}>上一页</button>
          <button className="button" type="button" disabled={busy || loading || !page?.hasMore}
            onClick={() => setOffset(offset + pageSize)}>下一页</button>
        </div>
      )}
    </section>
  );
}
