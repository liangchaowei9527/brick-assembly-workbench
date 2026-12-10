import { useState, type FormEvent } from 'react';
import type { Project } from './project';
import type { SharedSession } from './projectSyncClient';

const roles = { design: '设计', review: '复搭审核', publish: '发布' };
type Props = {
  active?: Project; session: SharedSession | null; disabled: boolean;
  onConnect: (token: string) => Promise<boolean>; onDisconnect: () => void;
  onPull: (id: string, keepCopy?: boolean) => void; onPush: () => void; onArchive: () => void;
};

export function ProjectSyncPanel({ active, session, disabled, onConnect, onDisconnect, onPull, onPush, onArchive }: Props) {
  const [choice, setChoice] = useState('');
  const selected = session?.projects.some(project => project.id === choice) ? choice : session?.projects[0]?.id ?? '';
  const link = active?.sync;

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const token = String(new FormData(form).get('token')).trim();
    if (await onConnect(token)) form.reset();
  }

  return <details className="panel project-toolbar project-sync">
    <summary>项目同步{link ? link.pending ? ' · 有待上传改动' : ` · 服务端修订 ${link.revision}` : ''}</summary>
    <div className="pilot-fields">
      {!session ? <form className="pilot-actions" onSubmit={connect}>
        <label className="pilot-control">项目访问密钥<input name="token" type="password" required minLength={32}
          autoComplete="off" disabled={disabled} /></label>
        <button className="button" type="submit" disabled={disabled}>连接共享服务</button>
      </form> : <>
        <div className="pilot-actions">
          <span>{session.name} · {roles[session.role]}</span>
          <button className="button subtle" type="button" disabled={disabled} onClick={() => onConnect(session.token)}>刷新共享列表</button>
          <button className="button subtle" type="button" disabled={disabled} onClick={onDisconnect}>断开连接</button>
        </div>
        <div className="pilot-actions">
          <label className="pilot-control">共享项目<select value={selected} onChange={event => setChoice(event.target.value)}>
            {!selected && <option value="">暂无可读项目</option>}
            {session.projects.map(project => <option key={project.id} value={project.id}>{project.name} · {project.id.slice(0, 6)} · V{project.version}</option>)}
          </select></label>
          <button className="button" type="button" disabled={disabled || !selected} onClick={() => onPull(selected)}>打开共享项目</button>
          {active?.sync && <button className="button" type="button" disabled={disabled} onClick={() => onPull(active.id)}>刷新当前项目</button>}
        </div>
        {active && <div className="pilot-actions">
          {session.role === 'design' && <button className="button primary" type="button" disabled={disabled || Boolean(link && !link.pending)}
            onClick={onPush}>{link ? '上传草稿改动' : '将当前项目加入同步'}</button>}
          {(link?.pending || !link && session.projects.some(project => project.id === active.id)) && <button className="button" type="button" disabled={disabled}
            onClick={() => onPull(active.id, true)}>保留本地副本并刷新</button>}
          {link && session.role === 'design' && <button className="button subtle" type="button" disabled={disabled || Boolean(link.pending)}
            onClick={onArchive}>归档共享项目</button>}
        </div>}
      </>}
      {link?.pending && <p className="muted">改动已保存在此浏览器。上传后可导出共享文件或交给其他设备复搭。</p>}
    </div>
  </details>;
}
