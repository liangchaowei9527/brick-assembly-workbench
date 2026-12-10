import { Check, Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BrickViewport, type ViewportActions } from './BrickViewport';
import { Inventory } from './Inventory';
import { PhotoHistory } from './PhotoHistory';
import { SourcePanel } from './SourcePanel';
import { indexSteps, partsForStep, type Assembly } from './assembly';
import { isPhotoAssembly, isRecord } from './photoApi';
import fixtureData from './samples.json';

const samples = fixtureData as Assembly[];
const playbackInterval = 1120;

type PlayerState = { model: Assembly; step: number; highlight: boolean; fromHistory?: boolean };

export default function PhotoWorkspace() {
  const [{ model, step, highlight, fromHistory }, setPlayer] = useState<PlayerState>(() => ({
    model: samples[0], step: samples[0].steps.length - 1, highlight: false,
  }));
  const [photo, setPhoto] = useState<File | null>(null);
  const [generatedFor, setGeneratedFor] = useState<File | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [operation, setOperation] = useState<'generate' | 'history' | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [historyWarning, setHistoryWarning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flatAvailable, setFlatAvailable] = useState(false);
  const request = useRef<AbortController | null>(null);
  const viewport = useRef<ViewportActions>(null);
  const last = model.steps.length - 1;
  const stepById = useMemo(() => indexSteps(model), [model]);
  const selectedStep = selectedId ? stepById.get(selectedId) : undefined;
  const selected = selectedStep !== undefined && selectedStep <= step
    ? model.parts.find(part => part.id === selectedId) : undefined;
  const currentBill = useMemo(() => partsForStep(model, step), [model, step]);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!playing) return;
    const next = Math.min(last, step + 1);
    const timer = window.setTimeout(() => {
      setPlayer(state => ({ ...state, step: next, highlight: true }));
      if (next === last) setPlaying(false);
    }, playbackInterval);
    return () => window.clearTimeout(timer);
  }, [playing, step, last]);

  function seek(next: number) {
    setPlaying(false);
    if (selectedStep !== undefined && selectedStep > next) setSelectedId(null);
    setPlayer(state => ({ ...state, step: next, highlight: true }));
  }

  function playPause() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (step === last) seek(0);
    setPlaying(true);
  }

  function load(next: Assembly, initialStep: number, fromHistory = false) {
    setPlaying(false);
    setSelectedId(null);
    setPlayer({ model: next, step: initialStep, highlight: false, fromHistory });
  }

  async function generate(mode: 'auto' | 'upright' | 'flat' = 'auto') {
    if (!photo || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOperation('generate');
    setError(null);
    setFlatAvailable(false);
    const body = new FormData();
    body.set('image', photo);
    try {
      const query = { auto: '', upright: '?upright=true', flat: '?allow_flat=true' }[mode];
      const path = '/api/generate' + query;
      const response = await fetch(path, { method: 'POST', body, signal: controller.signal });
      const data: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(isRecord(data) && typeof data.message === 'string' ? data.message
          : '无法完成生成。请检查本机应用后端是否已启动，再重试。');
        setFlatAvailable(isRecord(data) && data.code === 'flat_outline_available');
        return;
      }
      if (!isPhotoAssembly(data)) {
        setError('本机服务返回的模型数据无效，请重试。');
        return;
      }
      setGeneratedFor(photo);
      load(data, 0);
      setHistoryWarning(response.headers.get('X-Photo-History') === 'unavailable');
      setHistoryRevision(value => value + 1);
    } catch {
      if (!controller.signal.aborted) setError('无法连接应用后端，请确认本机后端已启动后重试。');
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setOperation(null);
    }
  }

  async function openHistory(id: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOperation('history');
    try {
      const response = await fetch(`/api/history/${id}`, { signal: controller.signal });
      if (!response.ok) throw new Error('History record unavailable');
      const data: unknown = await response.json();
      if (!isPhotoAssembly(data)) throw new Error('History assembly is invalid');
      if (!controller.signal.aborted) {
        setError(null);
        setFlatAvailable(false);
        load(data, 0, true);
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setOperation(null);
    }
  }

  return (
      <main className="site-shell">
        <div className="intro">
          <h1>积木搭建工作台</h1>
          <p>从照片生成创意草案，或打开样例逐步查看。</p>
        </div>
        <div className="workspace">
          <SourcePanel photo={photo} busy={operation === 'generate'} disabled={operation !== null}
            error={error} flatAvailable={flatAvailable} active={model} samples={samples}
            onChoose={file => { setPhoto(file); setError(null); setFlatAvailable(false); }}
            onError={message => { setError(message); setFlatAvailable(false); }}
            onGenerate={generate} onSample={sample => {
              setError(null);
              setFlatAvailable(false);
              load(sample, sample.steps.length - 1);
            }}
          >
            <PhotoHistory key={historyRevision} disabled={operation !== null} warning={historyWarning} onOpen={openHistory} />
          </SourcePanel>
          <section className="panel viewer-panel" aria-labelledby="model-heading">
            <div className="viewer-header">
              <div className="model-title">
                <h2 id="model-heading">{model.name}</h2>
                <span className="source-label">{model.source === 'sample' ? '内置样例' : '本机 AI 生成'}</span>
                {model.source === 'ai' && <span className="source-label">创意草案</span>}
              </div>
              <button className="button reset-button" type="button" onClick={() => viewport.current?.reset()}>
                <RotateCcw size={16} /> 重置视角
              </button>
            </div>
            {fromHistory && <p className="past-result">已从生成历史打开此模型。</p>}
            {!fromHistory && model.source === 'ai' && generatedFor !== photo &&
              <p className="past-result">视口显示的是上一次生成的模型。</p>}
            <BrickViewport ref={viewport} model={model} step={step} highlight={highlight}
              selected={selected?.id ?? null} onPick={setSelectedId} />
            <div className="player">
              <div className="timeline">
                <label htmlFor="assembly-progress">搭建步骤</label>
                <output htmlFor="assembly-progress">第 {step} / {last} 步</output>
                <input id="assembly-progress" type="range" min={0} max={last} step={1} value={step}
                  aria-label="搭建进度" aria-valuetext={`第 ${step} 步，共 ${last} 步，另含第 0 步底板`}
                  style={{ '--progress': `${last ? 100 * step / last : 0}%` } as CSSProperties}
                  onChange={event => seek(Number(event.target.value))}
                />
              </div>
              <div className="transport" aria-label="步骤播放控制">
                <button type="button" className="button" disabled={step <= 0} onClick={() => seek(step - 1)}>
                  <SkipBack size={17} /> 上一步
                </button>
                <button type="button" className="button primary play-button" onClick={playPause}>
                  {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                  {playing ? '暂停' : '播放'}
                </button>
                <button type="button" className="button" disabled={step >= last} onClick={() => seek(step + 1)}>
                  <SkipForward size={17} /> 下一步
                </button>
              </div>
              <p className="checks"><Check size={15} /> 已通过网格支撑检查 <span>·</span> 实体稳定性以复搭为准</p>
            </div>
          </section>
          <Inventory total={model.billOfMaterials} current={currentBill} selected={selected} selectedStep={selectedStep} />
        </div>
      </main>
  );
}
