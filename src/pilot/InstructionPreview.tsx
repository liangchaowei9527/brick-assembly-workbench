import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { errorText } from './files';
import type { InstructionDocument } from './instructionDocument';
import type { Project, Version } from './project';

export function InstructionPreview({ project, version, close }: { project: Project; version: Version; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ project: Project; version: Version; document: InstructionDocument } | null>(null);
  const document = loaded?.project === project && loaded.version === version ? loaded.document : null;
  const [index, setIndex] = useState(0);
  const [gray, setGray] = useState(false);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [renderAttempt, setRenderAttempt] = useState(0);

  useEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let canceled = false;
    let result: InstructionDocument | undefined;
    setError('');
    import('./instructionDocument').then(({ makeInstructionDocument }) =>
      canceled ? undefined : makeInstructionDocument(project, version)).then(next => {
      if (!next) return;
      if (canceled) {
        next.dispose();
        return;
      }
      result = next;
      setIndex(0);
      setLoaded({ project, version, document: next });
    }).catch(failure => { if (!canceled) setError(errorText(failure)); });
    return () => { canceled = true; result?.dispose(); };
  }, [project, version, loadAttempt]);

  useEffect(() => {
    if (!document) return;
    let canvas: HTMLCanvasElement | undefined;
    const frame = requestAnimationFrame(() => {
      try {
        canvas = document.render(index);
        paper.current!.replaceChildren(canvas);
        scroll.current?.scrollTo({ top: 0 });
        setError('');
      } catch (failure) {
        setError(errorText(failure));
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      if (canvas) {
        canvas.remove();
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [document, index, renderAttempt]);

  const count = document?.summaries.length ?? 0;
  return <dialog ref={dialog} aria-labelledby="instruction-preview-title" className="instruction-preview"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="instruction-preview-head">
      <h3 id="instruction-preview-title">A4 说明书预览</h3>
      <button className="button" type="button" aria-label="关闭预览" onClick={close}><X size={19} /></button>
    </div>
    <div className="instruction-preview-nav">
      <div className="pilot-actions">
        <button className="button" type="button" disabled={!count || !index} onClick={() => setIndex(value => Math.max(0, value - 1))}><ChevronLeft size={17} /> 上一页</button>
        <button className="button" type="button" disabled={index + 1 >= count} onClick={() => setIndex(value => Math.min(count - 1, value + 1))}>下一页 <ChevronRight size={17} /></button>
        <span aria-live="polite">{count ? `${index + 1} / ${count} 页` : error ? '预览失败' : '正在生成预览'}</span>
        {count > 0 && <strong>{document!.summaries[index]}</strong>}
        {count > 12 && <form className="pilot-actions" onSubmit={event => {
          event.preventDefault();
          const value = Number(new FormData(event.currentTarget).get('page'));
          if (Number.isInteger(value) && value >= 1 && value <= count) setIndex(value - 1);
        }}>
          <input type="number" aria-label="跳转页码" name="page" min={1} max={count} required />
          <button className="button" type="submit">跳转</button>
        </form>}
      </div>
      <label className="layout-checkbox"><input type="checkbox" checked={gray} onChange={event => setGray(event.target.checked)} /> 灰度预览</label>
    </div>
    {error && <div className="feedback error" role="alert">
      {error}{' '}
      <button className="button" type="button" onClick={() => {
        setError('');
        if (document) setRenderAttempt(attempt => attempt + 1);
        else setLoadAttempt(attempt => attempt + 1);
      }}>重试预览</button>
    </div>}
    <div ref={scroll} className="instruction-preview-scroll">
      <div ref={paper} className={gray ? 'print-sheet gray' : 'print-sheet'} role="img"
        aria-label={count > 0 ? document!.summaries[index] + ' A4 页面图像' : 'A4 页面图像'} />
    </div>
  </dialog>;
}
