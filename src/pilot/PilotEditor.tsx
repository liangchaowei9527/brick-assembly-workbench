import { AlertTriangle, ArrowDown, ArrowUp, Box, ChevronLeft, ChevronRight, Download, FileDown, FileSearch, RotateCcw } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { BrickViewport, type ViewportActions } from '../BrickViewport';
import { indexSteps, palette, partNames } from '../assembly';
import { downloadFile, errorText, readModel } from './files';
import { bomCsv } from './bomCsv';
import { bill, editSteps, generateSteps, inspect, parseModel, previewAssembly, type Issue, type Steps } from './model';
import {
  currentVersion, exportStatus, markExported, restoreCheckpoint, revise, saveCheckpoint, upgradeInstruction,
  versionLabel, versionModel, type Project, type ProjectCheckpoint, type SharedRole, type UpdateProject, type Version,
} from './project';
import { MappingPane } from './MappingPane';
import { ReviewPane } from './ReviewPane';
import { StepLayoutEditor } from './StepLayoutEditor';
import { InstructionPreview } from './InstructionPreview';
import { ProjectHistoryPane } from './ProjectHistoryPane';
import { saveStepSettings, stepKey, stepSettings, type StepSettings } from './instructionSettings';
import { AssemblyScope } from './AssemblyScope';
import { assignBag, bagFilter, clusteredSteps, moveBatch, scopedParts, unassignedBag } from './largeSet';
import { VirtualRows } from './VirtualRows';
import { SyncError } from './projectSyncClient';

type Props = {
  project: Project; saving: boolean; onUpdate: UpdateProject; onError: (message: string) => void;
  shared?: { role: SharedRole; user?: string; ready: boolean; getFile?: (version: number, kind: 'pdf' | 'csv') => Promise<Blob>;
    checkPublication?: (version: number) => Promise<void> };
};
type Pane = 'steps' | 'catalog' | 'issues' | 'layout';
const emptyStep: string[] = [];
const connectionIssue = (issue: Issue) => ['support', 'order', 'path'].includes(issue.code);

export function PilotEditor({ project, saving, onUpdate, onError, shared }: Props) {
  const [viewNumber, setViewNumber] = useState<number | null>(null);
  const [step, setStep] = useState(0);
  const [showComplete, setShowComplete] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>('steps');
  const [scope, setScope] = useState({ bag: '', component: '' });
  const [blockingOnly, setBlockingOnly] = useState(false);
  const [connectionsOnly, setConnectionsOnly] = useState(false);
  const [multi, setMulti] = useState<string[]>([]);
  const [plan, setPlan] = useState<{ version: Version; steps: Steps; added: Issue[]; unsafe: boolean } | null>(null);
  const workingRef = useRef(false);
  const [workState, setWorkState] = useState({ pending: false });
  const [pdfProgress, setPdfProgress] = useState<string | null>(null);
  const busy = workState.pending || saving;
  const [showInstruction, setShowInstruction] = useState(false);
  const viewport = useRef<ViewportActions>(null);
  const preview = useRef<HTMLElement>(null);
  const latest = currentVersion(project);
  const version = project.versions.find(item => item.number === viewNumber) ?? latest;
  const archived = version !== latest;
  const canEdit = !archived && (!shared || shared.role === 'design');
  const model = versionModel(project, version);
  const label = versionLabel(project, version);
  const assembly = useMemo(() => previewAssembly(model, version.steps), [model, version.steps]);
  const stepById = useMemo(() => indexSteps(assembly), [assembly]);
  const issues = useMemo(() => inspect(model, version.steps, version.catalog), [model, version.steps, version.catalog]);
  const current = Math.min(step, Math.max(0, version.steps.length - 1));
  const displayedStep = showComplete ? Math.max(0, version.steps.length - 1) : current;
  const ids = version.steps[current] ?? emptyStep;
  const byId = useMemo(() => new Map(model.parts.map(part => [part.id, part])), [model.parts]);
  const selected = selectedId && (stepById.get(selectedId) ?? Infinity) <= displayedStep ? byId.get(selectedId) : undefined;
  const activeParts = useMemo(() => ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []), [ids, byId]);
  const stepMeta = assembly.steps[current];
  const stepGroups = [
    ...(model.bags ?? []).filter(bag => stepMeta?.bagIds?.includes(bag.id)).map(bag => bag.name),
    ...(model.submodels ?? []).filter(submodel => stepMeta?.submodelIds?.includes(submodel.id)).map(submodel => submodel.name),
  ];
  const currentBill = useMemo(() => bill(activeParts, version.catalog), [activeParts, version.catalog]);
  const mappedCount = useMemo(() => bill(model.parts, version.catalog)
    .reduce((total, row) => total + (row.status === 'matched' ? row.ids.length : 0), 0), [model.parts, version.catalog]);
  const placeholders = useMemo(() => model.parts.filter(part => part.type === 'placeholder' && !part.mesh).length, [model.parts]);
  const connectionBlocks = useMemo(() => issues.filter(issue => issue.severity === 'block' && connectionIssue(issue)), [issues]);
  const blocked = issues.filter(issue => issue.severity === 'block').length;
  const instruction = version.instruction;
  const scoped = useMemo(() => scopedParts(model, scope.bag, scope.component), [model, scope]);
  const hasScope = Boolean(scope.bag || scope.component);
  const scopeIds = useMemo(() => new Set(scoped.map(part => part.id)), [scoped]);
  const visibleSteps = useMemo(() => version.steps.flatMap((group, index) => {
    const count = group.filter(id => scopeIds.has(id)).length;
    return count ? [{ index, count, total: group.length }] : [];
  }), [version.steps, scopeIds]);
  const scopedActive = useMemo(() => activeParts.filter(part => scopeIds.has(part.id)), [activeParts, scopeIds]);
  const multiIds = useMemo(() => new Set(multi.filter(id => scopeIds.has(id) && (stepById.get(id) ?? Infinity) <= current)),
    [multi, scopeIds, stepById, current]);
  const pickedIds = multiIds.size ? [...multiIds] : selected && scopeIds.has(selected.id) ? [selected.id] : [];
  const visibleIssues = issues.filter(issue => (!blockingOnly || issue.severity === 'block')
    && (!connectionsOnly || connectionIssue(issue)) && (!hasScope || scopeIds.has(issue.partId)));
  const proposed = plan?.version === version ? plan : null;

  useLayoutEffect(() => {
    if (!workState.pending) workingRef.current = false;
  }, [workState]);

  function beginWork() {
    if (workingRef.current || saving) return false;
    workingRef.current = true;
    setWorkState({ pending: true });
    onError('');
    return true;
  }

  function changeLayout(value: StepSettings | null, pendingIndex: number | null) {
    if (!canEdit || !instruction) return;
    const edited = value ? saveStepSettings(instruction, ids, value) : instruction;
    const pending = pendingIndex === null ? edited.pending : edited.pending.filter((_, index) => index !== pendingIndex);
    onUpdate(revise(project, { instruction: { ...edited, pending } }), '本步说明书版面已保存。');
  }

  async function changeSteps(steps: Steps, next: number, focusId: string | null = null) {
    if (await onUpdate(revise(project, { steps }), '步骤已保存，检查结果已更新。')) {
      setStep(next);
      setSelectedId(focusId);
      setMulti([]);
      setPlan(null);
    }
  }

  function changeScope(bag: string, component: string) {
    const parts = scopedParts(model, bag, component);
    const relevant = new Set(parts.map(part => part.id));
    const next = version.steps.findIndex(group => group.some(id => relevant.has(id)));
    setScope({ bag, component });
    if (!ids.some(id => relevant.has(id)) && next >= 0) setStep(next);
    if (selectedId && !relevant.has(selectedId)) setSelectedId(null);
    setMulti([]);
  }

  function pick(id: string | null) {
    setSelectedId(id && scopeIds.has(id) ? id : null);
    setMulti([]);
  }

  function multiPick(picked: string[], toggle: boolean) {
    const eligible = picked.filter(id => scopeIds.has(id) && (stepById.get(id) ?? Infinity) <= current);
    if (!eligible.length) return;
    const next = new Set(toggle ? (multiIds.size ? multiIds : selected ? [selected.id] : []) : []);
    for (const id of eligible) {
      if (toggle && next.has(id)) next.delete(id);
      else next.add(id);
    }
    setMulti([...next]);
    setSelectedId(next.values().next().value ?? null);
  }

  async function saveBag(name: string, existing: string) {
    try {
      const id = existing || crypto.randomUUID();
      const bags = existing ? (model.bags ?? []).map(bag => bag.id === id ? { id, name } : bag) : [...model.bags ?? [], { id, name }];
      const next = parseModel({ ...model, bags });
      if (await onUpdate(revise(project, { model: next }), '分包已保存。')) return true;
    } catch (error) { onError(errorText(error)); }
    return false;
  }

  function locate(issue: Issue) {
    if (!scopeIds.has(issue.partId)) setScope({ bag: '', component: '' });
    setShowComplete(false);
    setStep(issue.step ?? 0);
    setSelectedId(issue.partId);
    if (connectionIssue(issue)) viewport.current?.focus(issue.partId);
    setMulti([]);
    if (window.matchMedia('(max-width: 850px)').matches) preview.current?.scrollIntoView({ block: 'start' });
  }

  async function replaceModel(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !beginWork()) return;
    try {
      const next = await readModel(file);
      if (await onUpdate(revise(project, { model: next, steps: generateSteps(next) }), '新模型已保存，步骤已重新生成。')) {
        setStep(0);
        setSelectedId(null);
        setScope({ bag: '', component: '' });
        setMulti([]);
      }
    } catch (failure) {
      onError(errorText(failure));
    } finally {
      setWorkState({ pending: false });
    }
  }

  async function download(format: 'pdf' | 'csv', released = false) {
    if (released && !version.publishedAt) return;
    if (!beginWork()) return;
    if (format === 'pdf') setPdfProgress('正在准备 PDF…');
    try {
      if (shared && released) {
        if (!shared.checkPublication) throw new Error('请连接共享服务以验证该版本的发布状态。');
        await shared.checkPublication(version.number);
      }
      if (shared && !released) {
        if (!shared.getFile) throw new Error('请先连接共享服务以下载该版本的文件。');
        try {
          const file = await shared.getFile(version.number, format);
          downloadFile(file, `试拼稿-${label}.${format}`);
          return;
        } catch (error) {
          if (!(error instanceof SyncError && error.status === 404) || !canEdit || !shared.ready || version.publishedAt) throw error;
        }
      }
      const file = format === 'pdf' ? await (await import('./export')).instructionPdf(project, version,
        (completed, total) => setPdfProgress(`正在生成 PDF · ${completed} / ${total} 页`))
        : new Blob([bomCsv(project, version)], { type: 'text/csv;charset=utf-8' });
      const status = exportStatus(version);
      const startDownload = () => downloadFile(file, `${status}-${label}.${format}`);
      if (archived || released) startDownload();
      else await onUpdate(markExported(project, format, new Date().toISOString()), `已生成 ${label} ${status}。`, startDownload,
        { type: 'export', kind: format, file });
    } catch (failure) {
      onError(errorText(failure));
    } finally {
      setWorkState({ pending: false });
      setPdfProgress(null);
    }
  }

  async function restoreHistory(checkpoint: ProjectCheckpoint) {
    if (await onUpdate(restoreCheckpoint(project, checkpoint), `已将「${checkpoint.name}」恢复为新草稿。`)) {
      setViewNumber(null);
      setStep(0);
      setSelectedId(null);
      setScope({ bag: '', component: '' });
      setMulti([]);
    }
  }

  return (
    <>
      <div className="project-title">
        <div>
          <h2>{model.name}</h2>
          <p>{model.sourceNote || (project.kind === 'demo' ? '原创合成演示' : '用户导入模型')}</p>
        </div>
        <div className="project-stats">
          <span><strong>{model.parts.length}</strong> 件</span>
          <span><strong>{version.steps.length}</strong> 步</span>
          <span><strong>{mappedCount}/{model.parts.length}</strong> 已匹配</span>
          <span className={blocked ? 'issue-badge block' : 'issue-badge clear'}>{blocked ? `${blocked} 项阻断` : '无阻断'}</span>
        </div>
      </div>
      <div className="pilot-grid">
        <section className="panel pilot-preview" ref={preview} aria-label="3D 分步预览">
          <div className="pilot-card-head">
            <h3><Box size={18} /> 3D 分步预览</h3>
            <div className="pilot-actions">
              <button type="button" className="button" aria-pressed={showComplete} onClick={() => { setShowComplete(value => !value); setMulti([]); }}>查看成品</button>
              <button type="button" className="button" onClick={() => viewport.current?.reset()}><RotateCcw size={15} /> 重置视角</button>
            </div>
          </div>
          <BrickViewport ref={viewport} model={assembly} step={displayedStep} highlight={!showComplete} selected={selected?.id ?? null} onPick={pick}
            selectedGroup={multiIds} onMultiPick={showComplete ? undefined : multiPick} />
          <div className="pilot-seek">
            <button aria-label="上一步" type="button" className="button" disabled={current === 0} onClick={() => { setShowComplete(false); setStep(current - 1); }}><ChevronLeft size={19} /></button>
            <label>第 {current + 1} / {version.steps.length} 步
              <input aria-label="试点搭建进度" type="range" min={0} max={version.steps.length - 1} value={current} onChange={event => { setShowComplete(false); setStep(Number(event.target.value)); }} />
            </label>
            <button aria-label="下一步" type="button" className="button" disabled={current === version.steps.length - 1} onClick={() => { setShowComplete(false); setStep(current + 1); }}><ChevronRight size={19} /></button>
          </div>
          {(placeholders > 0 || connectionBlocks.length > 0) && <div className="pilot-actions">
            {placeholders > 0 && <span className="muted">{placeholders} 件缺少几何，显示为半透明占位</span>}
            {connectionBlocks.length > 0 && <button type="button" className="button" onClick={() => {
              setPane('issues'); setConnectionsOnly(true); setBlockingOnly(true); locate(connectionBlocks[0]);
            }}>定位装配问题（{connectionBlocks.length}）</button>}
          </div>}
          <div className="pilot-preview-details">
            <section aria-label="本步新增">
              <h3>本步新增 {ids.length} 件</h3>
              {stepGroups.length > 0 && <p className="muted">{stepGroups.join(' · ')}</p>}
              <ul className="pilot-bill">
                {currentBill.map(row => <li key={JSON.stringify([row.companyPart, row.companyColor, row.sourcePart, row.sourceColor])}>
                  <span>{row.companyPart || row.sourcePart} / {row.companyColor || row.sourceColor}</span><strong>×{row.ids.length}</strong>
                </li>)}
              </ul>
            </section>
            <section aria-label="选中零件" aria-live="polite">
              <h3>选中零件</h3>
              {multiIds.size > 0 && <p>已多选 {multiIds.size} 件</p>}
              {selected ? <div className="pilot-part-details">
                <strong>{selected.id}</strong>
                <p>{selected.mesh ? '特殊件' : partNames[selected.type]} · {palette[selected.color].name} · 第 {(stepById.get(selected.id) ?? 0) + 1} 步</p>
                <p>原始料号 {selected.sourcePart} / {selected.sourceColor}</p>
                <p>坐标 ({[selected.x, selected.y, selected.z].map(value => +value.toFixed(3)).join(', ')}) · {selected.matrix ? '3D 矩阵朝向' : `朝向 ${selected.rotation}°`}</p>
              </div> : <p className="muted">点击实例。Shift 点击可多选，Shift 拖动按中心位置框选，包含框内被遮挡的已显示件。</p>}
            </section>
          </div>
        </section>
        <section className="panel pilot-controls" aria-label="编辑与检查">
          <div className="pilot-tabs" role="group" aria-label="编辑面板">
            <button type="button" aria-pressed={pane === 'steps'} onClick={() => setPane('steps')}>步骤</button>
            <button type="button" aria-pressed={pane === 'catalog'} onClick={() => setPane('catalog')}>料号目录</button>
            <button type="button" aria-pressed={pane === 'issues'} onClick={() => setPane('issues')}>检查问题 ({issues.length})</button>
            <button type="button" aria-pressed={pane === 'layout'} onClick={() => setPane('layout')}>版面{instruction?.pending.length ? ` (${instruction.pending.length})` : ''}</button>
          </div>
          <AssemblyScope model={model} bag={scope.bag} component={scope.component} stepById={stepById} onChange={changeScope} />
          {pane === 'steps' && (
            <div className="pilot-fields">
              <fieldset className="pilot-actions" disabled={!canEdit || busy}>
                <button type="button" className="button" onClick={() => {
                  const steps = clusteredSteps(model);
                  const known = new Set(issues.map(issue => issue.id));
                  const checked = inspect(model, steps, version.catalog);
                  const added = checked.filter(issue => !known.has(issue.id));
                  setPlan({ version, steps, added, unsafe: added.some(issue => issue.severity === 'block')
                    || checked.some(issue => issue.code === 'order' || issue.code === 'path' && issue.severity === 'block') });
                }}>重新生成步骤</button>
                <label className="pilot-file button">替换当前模型<input aria-label="替换当前模型" type="file" accept=".json,.ldr,.mpd" onChange={replaceModel} /></label>
                {project.kind === 'demo' && !version.model && version.steps.length > 1 && <button type="button" className="button subtle" onClick={() => {
                  const plan = generateSteps(model);
                  changeSteps(editSteps(plan, { type: 'reorder', from: 0, to: 1 }), 0);
                }}>载入演示顺序错误</button>}
              </fieldset>
              {proposed && <div className="pilot-fields" aria-label="空间排步预览">
                <p>空间排步预计从 {version.steps.length} 步调整为 {proposed.steps.length} 步，新增 {proposed.added.length} 项检查问题。</p>
                {proposed.unsafe && <p className="feedback error">此排步存在装配顺序或路径阻断，请保留现有排步并手动处理。</p>}
                {!proposed.unsafe && <p className="muted">前 3 步依次取件 {proposed.steps.slice(0, 3).map(group => `${group.length} 件`).join('、')}。</p>}
                {proposed.added.slice(0, 5).map(issue => <p key={issue.id}>第 {(issue.step ?? 0) + 1} 步 · {issue.partId} · {issue.message}</p>)}
                <div className="pilot-actions">
                  <button className="button primary" type="button" disabled={proposed.unsafe || !canEdit || busy}
                    onClick={() => changeSteps(proposed.steps, 0)}>应用空间排步</button>
                  <button className="button" type="button" onClick={() => setPlan(null)}>取消排步</button>
                </div>
              </div>}
              <details>
                <summary>管理分包</summary>
                <form className="pilot-actions" onSubmit={async event => {
                  event.preventDefault();
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  if (await saveBag(String(data.get('bagName')).trim(), String(data.get('existingBag')))) form.reset();
                }}>
                  <label className="pilot-control">分包对象<select name="existingBag" disabled={!canEdit || busy}>
                    <option value="">新建分包</option>
                    {(model.bags ?? []).map(bag => <option key={bag.id} value={bag.id}>{bag.name}</option>)}
                  </select></label>
                  <label className="pilot-control">分包名称<input name="bagName" required maxLength={60} disabled={!canEdit || busy} /></label>
                  <button className="button" type="submit" disabled={!canEdit || busy}>保存分包</button>
                </form>
              </details>
              {!visibleSteps.length && <p className="muted">当前筛选范围内没有步骤。</p>}
              <VirtualRows label="步骤列表" className="step-list" ordered rows={visibleSteps} rowKey={row => row.index}
                activeIndex={visibleSteps.findIndex(row => row.index === current)} render={({ index, count, total }) =>
                  <button type="button" aria-current={current === index ? 'step' : undefined} onClick={() => { setShowComplete(false); setStep(index); pick(null); }}>
                    <span>第 {index + 1} 步</span><span>{count === total ? count : `${count}/${total}`} 件</span>
                  </button>} />
              <fieldset className="pilot-actions step-actions" aria-label="当前步骤操作" disabled={!canEdit || busy || !scopedActive.length}>
                <button type="button" className="button" aria-label="当前步骤上移" disabled={current <= 0} onClick={() => changeSteps(editSteps(version.steps, { type: 'reorder', from: current, to: current - 1 }), current - 1, selectedId)}><ArrowUp size={15} /> 上移</button>
                <button type="button" className="button" aria-label="当前步骤下移" disabled={current >= version.steps.length - 1} onClick={() => changeSteps(editSteps(version.steps, { type: 'reorder', from: current, to: current + 1 }), current + 1, selectedId)}><ArrowDown size={15} /> 下移</button>
                <button type="button" className="button" disabled={ids.length < 2} onClick={() => changeSteps(editSteps(version.steps, { type: 'split', step: current }), current)}>拆成两步</button>
                <button type="button" className="button" disabled={current >= version.steps.length - 1} onClick={() => changeSteps(editSteps(version.steps, { type: 'merge', step: current }), current)}>与下一步合并</button>
              </fieldset>
              <VirtualRows label="本步实例" className="instance-list" rows={scopedActive} rowKey={part => part.id}
                activeIndex={scopedActive.findIndex(part => part.id === selectedId)} render={part => <>
                  <button className="instance-pick" type="button" aria-pressed={part.id === selectedId || multiIds.has(part.id)}
                    onClick={event => event.shiftKey ? multiPick([part.id], true) : pick(part.id)}>
                    <span className="swatch" style={{ background: palette[part.color].hex }} />{part.id}
                  </button>
                  <select aria-label={`移动 ${part.id} 到另一步`} value="" disabled={!canEdit || busy || version.steps.length < 2} onChange={event => {
                    const to = Number(event.target.value);
                    const next = editSteps(version.steps, { type: 'move', id: part.id, from: current, to });
                    changeSteps(next, next.findIndex(group => group.includes(part.id)), part.id);
                  }}>
                    <option value="" disabled>移动到…</option>
                    {version.steps.map((_, index) => index === current ? null : <option key={index} value={index}>第 {index + 1} 步</option>)}
                  </select>
                </>} />
              {canEdit && !!pickedIds.length && <fieldset className="pilot-actions" disabled={busy}>
                <label className="pilot-control">批量归入步骤<select value="" onChange={event => {
                  try {
                    const next = moveBatch(model, version.steps, pickedIds, Number(event.target.value), version.catalog);
                    if (next !== version.steps) void changeSteps(next, next.findIndex(group => group.includes(pickedIds[0])), pickedIds[0]);
                  } catch (error) { onError(errorText(error)); }
                }}>
                  <option value="" disabled>选择目标步骤</option>
                  {visibleSteps.map(({ index }) => <option key={index} value={index}>第 {index + 1} 步</option>)}
                </select></label>
                {Boolean(model.bags?.length) && <label className="pilot-control">分配所选零件到<select value="" onChange={event => {
                  const target = event.target.value;
                  const next = assignBag(model, pickedIds, target === unassignedBag ? undefined : target.slice(4));
                  void onUpdate(revise(project, { model: next }), `已为 ${pickedIds.length} 件零件更新分包。`).then(stored => {
                    if (stored) pick(null);
                  });
                }}>
                  <option value="" disabled>选择目标分包</option>
                  {model.bags?.map(bag => <option key={bag.id} value={bagFilter(bag.id)}>{bag.name}</option>)}
                  <option value={unassignedBag}>未分包</option>
                </select></label>}
              </fieldset>}
            </div>
          )}
          {pane === 'catalog' && <MappingPane partsInScope={scoped} catalog={version.catalog} disabled={!canEdit || busy} selected={selected}
            onLocate={id => { setStep(stepById.get(id) ?? current); pick(id); }} onError={onError}
            onSave={catalog => onUpdate(revise(project, { catalog }), '料号目录已保存，匹配已更新。')} />}
          {pane === 'issues' && <div className="pilot-fields">
            <p className="muted">检查逐件分配、几何占位、凸点接触、装配顺序和垂直装入。实体稳定性与拼装难度由复搭确认。</p>
            <label><input type="checkbox" checked={blockingOnly} onChange={event => setBlockingOnly(event.target.checked)} /> 仅看阻断项</label>
            <label><input type="checkbox" checked={connectionsOnly} onChange={event => setConnectionsOnly(event.target.checked)} /> 仅看装配问题</label>
            {!visibleIssues.length && <p className="issue-empty">{issues.length ? '当前筛选范围内没有问题。' : '当前步骤和料号通过软件检查。'}</p>}
            <ul className="issue-list">
              {visibleIssues.map(issue => <li key={issue.id}>
                <button className="issue-item" type="button" onClick={() => locate(issue)}>
                  <AlertTriangle size={16} /><span>
                    <strong>{issue.severity === 'block' ? '阻断' : '需人工确认'} · {issue.step === undefined ? '未分配步骤' : `第 ${issue.step + 1} 步`} · {issue.partId}</strong>
                    <span>{issue.message}</span>
                  </span>
                </button>
                {['unmapped', 'ambiguous'].includes(issue.code) && <button type="button" className="text-button" onClick={() => { locate(issue); setPane('catalog'); }}>查看映射</button>}
              </li>)}
            </ul>
          </div>}
          {pane === 'layout' && (instruction
            ? <StepLayoutEditor key={JSON.stringify([version.number, stepKey(ids), stepSettings(instruction, ids), instruction.pending])}
                instruction={instruction} ids={ids} step={current} manual={activeParts.some(part => part.insertion === 'manual')}
                disabled={!canEdit || busy} onSave={changeLayout} onDiscard={index => changeLayout(null, index)} />
            : <div className="pilot-fields">
                <strong>第二版模板</strong>
                {canEdit && <div className="pilot-actions"><button type="button" className="button" disabled={busy}
                  onClick={() => onUpdate(upgradeInstruction(project), '已生成使用第三版模板的新草稿。')}>生成第三版草稿</button></div>}
              </div>)}
        </section>
      </div>
      <section className="panel release-panel" aria-label="版本与复搭">
        <div className="pilot-card-head release-head">
          <div><h3>版本与复搭</h3><p className="muted">{label} · {version.publishedAt ? '已发布' : version.instructionExportedAt ? '试拼稿已导出' : version.exportedAt ? 'BOM 已导出' : '未导出草稿'}</p></div>
          <div className="pilot-actions">
            <label className="version-picker">查看版本
              <select aria-label="查看版本" value={version.number} disabled={busy} onChange={event => {
                const number = Number(event.target.value);
                setViewNumber(number === latest.number ? null : number);
                setStep(0);
                setSelectedId(null);
                setScope({ bag: '', component: '' });
                setMulti([]);
              }}>{[...project.versions].reverse().map(item => <option key={item.number} value={item.number}>V{String(item.number).padStart(3, '0')}{item === latest ? ' · 当前' : ' · 历史'}</option>)}</select>
            </label>
            <button className="button" type="button" disabled={busy} onClick={() => setShowInstruction(true)}><FileSearch size={17} /> A4 预览</button>
            <button className="button primary" type="button" disabled={busy || Boolean(shared && !shared.getFile)} onClick={() => download('pdf')}>
              <FileDown size={17} /> {shared ? canEdit && !version.publishedAt ? '导出或下载共享试拼稿 PDF' : '下载共享试拼稿 PDF'
                : `导出 ${version.publishedAt ? '发布版' : '试拼稿'} PDF`}
            </button>
            <button className="button" type="button" disabled={busy || Boolean(shared && !shared.getFile)} onClick={() => download('csv')}>
              <Download size={17} /> {shared ? canEdit && !version.publishedAt ? '导出或下载共享 BOM CSV' : '下载共享 BOM CSV' : '导出 BOM CSV'}
            </button>
            {shared && version.publishedAt && <>
              <button className="button" type="button" disabled={busy || !shared.checkPublication} onClick={() => download('pdf', true)}>导出发布版 PDF</button>
              <button className="button" type="button" disabled={busy || !shared.checkPublication} onClick={() => download('csv', true)}>导出发布版 BOM CSV</button>
            </>}
          </div>
        </div>
        {pdfProgress && <p className="export-progress" role="status">{pdfProgress}</p>}
        <ReviewPane key={version.number} project={project} version={version} label={label} archived={archived}
          busy={busy} issues={issues} onUpdate={onUpdate} shared={shared} />
      </section>
      <ProjectHistoryPane checkpoints={project.checkpoints ?? []} canSave={canEdit} busy={busy || Boolean(shared && shared.role !== 'design')}
        onSave={name => onUpdate(saveCheckpoint(project, name, new Date().toISOString()), '历史节点已保存。')}
        onRestore={restoreHistory} />
      {showInstruction && <InstructionPreview key={version.number} project={project} version={version} close={() => setShowInstruction(false)} />}
    </>
  );
}
