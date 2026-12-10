import { useState } from 'react';
import type { ProjectCheckpoint } from './project';

type Props = {
  checkpoints: readonly ProjectCheckpoint[];
  canSave: boolean;
  busy: boolean;
  onSave: (name: string) => Promise<boolean>;
  onRestore: (checkpoint: ProjectCheckpoint) => void;
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

export function ProjectHistoryPane({ checkpoints, canSave, busy, onSave, onRestore }: Props) {
  const [name, setName] = useState('');
  return (
    <section className="panel release-panel project-history" aria-labelledby="project-history-heading">
      <div className="pilot-card-head">
        <h3 id="project-history-heading">项目历史</h3>
      </div>
      <form className="pilot-actions project-history-form" onSubmit={async event => {
        event.preventDefault();
        if (!canSave || busy || !name.trim()) return;
        if (await onSave(name)) setName('');
      }}>
        <label className="pilot-control">历史节点名称
          <input value={name} maxLength={60} onChange={event => setName(event.target.value)}
            disabled={busy || !canSave} placeholder="例如：第一次排步" />
        </label>
        <button className="button" type="submit" disabled={busy || !canSave || !name.trim()}>保存历史节点</button>
      </form>
      {checkpoints.length > 0 ? (
        <ul className="project-history-list">
          {[...checkpoints].reverse().map(checkpoint => (
            <li key={checkpoint.id}>
              <div>
                <strong>{checkpoint.name}</strong>
                <span className="muted">
                  V{String(checkpoint.version).padStart(3, '0')} ·{' '}
                  <time dateTime={checkpoint.createdAt}>{dateFormat.format(new Date(checkpoint.createdAt))}</time>
                </span>
              </div>
              <button className="button" type="button" disabled={busy} onClick={() => onRestore(checkpoint)}
                aria-label={`恢复${checkpoint.name}为新版本`}>恢复为新版本</button>
            </li>
          ))}
        </ul>
      ) : <p className="muted">暂无历史节点。</p>}
    </section>
  );
}
