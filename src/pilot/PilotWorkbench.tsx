import { Download, FileJson, FolderOpen, PackageOpen, Trash2, Upload } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { parseCatalog, parseModel } from './model';
import demoCatalog from './fixtures/demo-catalog.json';
import demoModel from './fixtures/mini-display.json';
import { PilotEditor } from './PilotEditor';
import { downloadFile, errorText, readJson, readProjectImport } from './files';
import { createProject, libraryKey, newProjectId, versionModel, type Project, type ProjectLibrary, type UpdateProject } from './project';
import { backupFileLimit, encodeBackup, mergeBackup, parseBackup } from './projectBackup';
import { archiveChannelName, commitArchive, loadLibrary, StaleLibraryError, type SavedArchive } from './projectStorage';
import { ProjectSyncPanel } from './ProjectSyncPanel';
import { checkSharedPublication, listShared, pullShared, sharedFile, writeShared, SyncError, type SharedSession } from './projectSyncClient';
import './pilot.css';

const loadingArchive: SavedArchive = { revision: null, raw: null, library: { projects: [] }, error: '' };

export function PilotWorkbench() {
  const [saved, setSaved] = useState(loadingArchive);
  const [loading, setLoading] = useState(true);
  const savedRef = useRef(saved);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const writingRef = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeState, setWriteState] = useState({ pending: false });
  const [session, setSession] = useState<SharedSession | null>(null);
  const syncing = useRef(false);
  const active = saved.library.projects.find(project => project.id === saved.library.activeId);
  const locked = loading || busy || writeState.pending;

  useLayoutEffect(() => {
    if (!writeState.pending) writingRef.current = false;
  }, [writeState]);

  useEffect(() => {
    let disposed = false;
    let readSequence = 0;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(archiveChannelName);
    channelRef.current = channel;
    async function refresh(sync: boolean) {
      const sequence = ++readSequence;
      const previous = savedRef.current;
      try {
        const latest = await loadLibrary(previous);
        if (disposed || sequence !== readSequence) return;
        if (previous !== savedRef.current) {
          void refresh(sync);
          return;
        }
        savedRef.current = latest;
        setSaved(latest);
        if (sync && latest.revision !== previous.revision) setFeedback('项目已与此浏览器的其他标签页同步。');
      } catch (failure) {
        if (!disposed && sequence === readSequence) setError(errorText(failure));
      } finally {
        if (!disposed && sequence === readSequence) setLoading(false);
      }
    }
    if (channel) channel.onmessage = () => { void refresh(true); };
    void refresh(false);
    return () => {
      disposed = true;
      channelRef.current = null;
      channel?.close();
    };
  }, []);

  async function commit(update: (library: ProjectLibrary) => ProjectLibrary,
    message: string | ((before: ProjectLibrary, after: ProjectLibrary) => string),
    { startDownload, recovering, expectedRevision = savedRef.current.revision }: {
      startDownload?: () => void; recovering?: boolean; expectedRevision?: string | null;
    } = {}) {
    if (writingRef.current) return false;
    writingRef.current = true;
    setWriteState({ pending: true });
    setFeedback('');
    try {
      const write = async () => {
        const before = savedRef.current;
        const next = await commitArchive(before, expectedRevision, update, { recovering, startDownload });
        if (savedRef.current.revision === before.revision) {
          savedRef.current = next;
          setSaved(next);
        }
        if (next.revision !== before.revision) channelRef.current?.postMessage(next.revision);
        setFeedback(typeof message === 'string' ? message : message(before.library, next.library));
        setError('');
      };
      if (navigator.locks) await navigator.locks.request(libraryKey, write);
      else await write();
      return true;
    } catch (failure) {
      if (failure instanceof StaleLibraryError) {
        const previous = savedRef.current;
        const latest = await loadLibrary(previous).catch(() => previous);
        if (savedRef.current === previous) {
          savedRef.current = latest;
          setSaved(latest);
        }
      }
      setError(failure instanceof DOMException ? '本地存储空间不足或访问受限，操作尚未保存。' : errorText(failure));
      return false;
    } finally {
      // Keep the guard until React commits the new snapshot and its event handlers.
      setWriteState({ pending: false });
    }
  }

  function add(project: Project) {
    return commit(library => ({ activeId: project.id, projects: [...library.projects, project] }), '项目已保存到此浏览器。');
  }

  async function syncAction(task: () => Promise<boolean>) {
    if (syncing.current || locked || saved.error) return false;
    syncing.current = true;
    setBusy(true);
    setError('');
    try { return await task(); }
    catch (failure) {
      setError(errorText(failure));
      if (failure instanceof SyncError && failure.status === 401) setSession(null);
      return false;
    } finally {
      syncing.current = false;
      setBusy(false);
    }
  }

  function cacheRemote(project: Project, expectedRevision: string | null, message: string, copy?: Project, startDownload?: () => void) {
    return commit(library => ({
      activeId: project.id,
      projects: [...library.projects.filter(item => item.id !== project.id), project, ...(copy ? [copy] : [])],
    }), message, { expectedRevision, startDownload });
  }

  function connect(token: string) {
    return syncAction(async () => {
      setSession(await listShared(token));
      setFeedback('已连接共享服务。');
      return true;
    });
  }

  function openShared(id: string, keepCopy = false) {
    if (!session) return;
    void syncAction(async () => {
      const existing = saved.library.projects.find(project => project.id === id);
      if (existing && (!existing.sync || existing.sync.pending) && !keepCopy) {
        throw new Error('此浏览器已有同编号项目或待上传改动。请保留副本后再刷新共享项目。');
      }
      const project = await pullShared(session, id);
      const copy = keepCopy && existing ? { ...existing, id: newProjectId(), kind: 'import' as const, sync: undefined } : undefined;
      return cacheRemote(project, saved.revision, copy ? `已保留本地副本 ${copy.id} 并刷新共享项目。` : '已读取服务端共享版本。', copy);
    });
  }

  function pushShared() {
    if (!active || session?.role !== 'design') return;
    void syncAction(async () => {
      const project = await writeShared(session, active, { type: 'edit' });
      const stored = await cacheRemote(project, saved.revision, '项目已上传到共享服务。');
      if (stored) {
        const summary = { id: project.id, name: versionModel(project).name, revision: project.sync!.revision, version: project.sync!.baseVersion };
        setSession({ ...session, projects: [summary, ...session.projects.filter(item => item.id !== project.id)] });
      }
      return stored;
    });
  }

  function archiveShared() {
    if (session?.role !== 'design' || !active?.sync || active.sync.pending) return;
    if (!window.confirm('归档共享项目？其他设备将无法再打开此共享项目，该浏览器会保留本地项目。')) return;
    void syncAction(async () => {
      await writeShared(session, active, { type: 'archive' });
      const stored = await cacheRemote({ ...active, sync: undefined }, saved.revision, '共享项目已归档，本地项目已保留。');
      if (stored) setSession({ ...session, projects: session.projects.filter(item => item.id !== active.id) });
      return stored;
    });
  }

  const updateActive: UpdateProject = (project, message, startDownload, operation) => {
    if (!active) return Promise.resolve(false);
    if (active.sync && operation) {
      if (active.sync.pending || !session) {
        setError('请先连接共享服务并上传本地改动，再操作共享版本。');
        return Promise.resolve(false);
      }
      return syncAction(async () => {
        const remote = await writeShared(session, active, operation);
        return cacheRemote(remote, saved.revision, message, undefined, startDownload);
      });
    }
    if (active.sync && (session?.role ?? active.sync.role) !== 'design') {
      setError('当前共享账号没有编辑权限。');
      return Promise.resolve(false);
    }
    const next = project !== active && active.sync ? { ...project, sync: { ...active.sync, pending: true as const } } : project;
    return commit(library => next === active ? library : {
      activeId: next.id, projects: library.projects.map(item => item.id === next.id ? next : item),
    }, message, { startDownload, expectedRevision: saved.revision });
  };

  async function importModel(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const imported = await readProjectImport(file);
      if (imported.kind === 'backup') await applyBackup(imported.library, true);
      else await add(createProject(imported.model, [], 'import'));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function openDemo() {
    await commit(library => {
      const existing = library.projects.find(project => project.kind === 'demo');
      if (existing) return library.activeId === existing.id ? library : { ...library, activeId: existing.id };
      const demo = createProject(parseModel(demoModel), parseCatalog(demoCatalog), 'demo');
      return { activeId: demo.id, projects: [...library.projects, demo] };
    }, (before, after) => before.projects.length === after.projects.length
      ? '已打开原创演示项目。' : '项目已保存到此浏览器。');
  }

  function deleteActiveProject() {
    if (!active || locked || saved.error) return;
    const name = versionModel(active).name;
    const label = `${name} · ${active.id.slice(0, 6)}`;
    if (!window.confirm(`删除项目「${label}」？\n该项目的全部版本、历史节点和复搭记录将从此浏览器移除。`)) return;
    void commit(library => ({ projects: library.projects.filter(project => project.id !== active.id) }),
      `已删除本地项目「${name}」。`, { expectedRevision: saved.revision });
  }

  function exportBackup() {
    try {
      const recovering = Boolean(saved.error);
      const data = recovering ? saved.raw! : encodeBackup(saved.library);
      const name = recovering ? '积木工作台-原始存档.json' : '积木工作台-项目备份.json';
      downloadFile(new Blob([data], { type: 'application/json' }), name);
      setError('');
      setFeedback(recovering ? '已发起原始存档下载。' : '已发起项目备份下载。');
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  async function applyBackup(backup: ProjectLibrary, openImported = false) {
    const firstId = backup.activeId ?? backup.projects[0]?.id;
    const latest = savedRef.current;
    if (latest.error && (latest.raw !== null || latest.revision !== null)) {
      if (!firstId) throw new Error('备份中没有可恢复的项目。');
      if (window.confirm('用该备份替换无法读取的存档？可先取消并下载原始存档。')) {
        await commit(() => ({ ...backup, activeId: firstId }),
          '已从项目备份恢复存档。', { recovering: true, expectedRevision: latest.revision });
      }
      return;
    }
    await commit(library => {
      const { library: merged } = mergeBackup(library, backup);
      return openImported && firstId && merged.activeId !== firstId ? { ...merged, activeId: firstId } : merged;
    }, (before, after) => {
      const count = after.projects.length - before.projects.length;
      return count ? `已从备份导入 ${count} 个项目。` : '备份中的项目已存在。';
    });
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setBusy(true);
    setFeedback('');
    setError('');
    try {
      await applyBackup(parseBackup(await readJson(file, backupFileLimit)));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function template() {
    const model = parseModel({ ...demoModel, name: '模型导入模板', sourceNote: '示例字段。请换成您自己的逐件数据。',
      parts: demoModel.parts.slice(0, 2) });
    downloadFile(new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' }), '模型导入模板.json');
  }

  return (
    <main className="site-shell pilot">
      <div className="intro">
        <h1>说明书工作台</h1>
        <p>导入逐件模型，生成与编辑步骤，导出同版本的说明书和物料清单。</p>
      </div>
      <section className="panel project-toolbar" aria-label="项目管理">
        <div className="pilot-actions">
          <label className="pilot-file button primary">
            <FileJson size={17} /> 导入模型 JSON / LDraw
            <input aria-label="导入模型 JSON / LDraw" type="file" accept=".json,.ldr,.mpd" onChange={importModel} disabled={locked || Boolean(saved.error)} />
          </label>
          <button type="button" className="button" onClick={openDemo} disabled={locked || Boolean(saved.error)}><PackageOpen size={17} /> 打开演示项目</button>
          <button type="button" className="button subtle" onClick={template}><Download size={17} /> 下载导入模板</button>
        </div>
        <div className="pilot-actions">
          <label className="project-picker"><FolderOpen size={17} /><span>本地项目</span>
            <select aria-label="本地项目" value={active?.id ?? ''} disabled={locked || Boolean(saved.error)} onChange={event => {
              const activeId = event.target.value || undefined;
              void commit(library => ({ ...library, activeId }), '已打开本地项目。', { expectedRevision: saved.revision });
            }}>
              <option value="">选择项目</option>
              {saved.library.projects.map(project => <option value={project.id} key={project.id}>{versionModel(project).name} · {project.id.slice(0, 6)}</option>)}
            </select>
          </label>
          <button type="button" className="button" onClick={deleteActiveProject} disabled={!active || locked || Boolean(saved.error)}>
            <Trash2 size={16} aria-hidden="true" /> 删除项目
          </button>
        </div>
      </section>
      <div className="pilot-actions backup-actions" role="group" aria-label="项目备份">
        <label className="pilot-file button subtle">
          <Upload size={16} /> 导入项目备份
          <input aria-label="导入项目备份" type="file" accept=".json,application/json" onChange={importBackup}
            disabled={locked || Boolean(saved.error && saved.raw === null && saved.revision === null)} />
        </label>
        {(saved.raw !== null || saved.revision !== null && !saved.error) && <button type="button" className="button subtle" onClick={exportBackup} disabled={locked}>
          <Download size={16} /> {saved.error ? '下载原始存档' : '下载项目备份'}
        </button>}
      </div>
      <ProjectSyncPanel active={active} session={session} disabled={locked || Boolean(saved.error)} onConnect={connect}
        onDisconnect={() => { setSession(null); setFeedback('已断开共享服务连接。'); }}
        onPull={openShared} onPush={pushShared} onArchive={archiveShared} />
      {(error || saved.error) && <p role="alert" className="feedback error">{error || saved.error}</p>}
      {(loading || feedback) && <p className="pilot-feedback" role="status">{loading ? '正在读取本地项目…' : feedback}</p>}
      {active ? (
        <PilotEditor key={active.id} project={active} saving={locked} onError={setError} onUpdate={updateActive}
          shared={active.sync ? { role: session?.role ?? active.sync.role, user: session?.name, ready: Boolean(session && !active.sync.pending),
            getFile: session ? (version, kind) => sharedFile(session, active.id, version, kind) : undefined,
            checkPublication: session ? version => checkSharedPublication(session, active.id, version) : undefined } : undefined} />
      ) : (
        <section className="panel pilot-empty">
          <PackageOpen size={34} strokeWidth={1.5} />
          <h2>打开一个模型开始</h2>
          <p>支持逐件数据 JSON，以及 LDraw 的 .ldr / .mpd 文件。你也可以打开原创演示项目体验从拆步到发布的流程。</p>
        </section>
      )}
    </main>
  );
}
