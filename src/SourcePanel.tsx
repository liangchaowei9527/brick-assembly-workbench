import { useEffect, useId, useState, type ReactNode } from 'react';
import { ChevronRight, LoaderCircle, Sparkles, Upload } from 'lucide-react';
import type { Assembly } from './assembly';
import houseImage from './assets/house.webp';
import duckImage from './assets/duck.webp';
import robotImage from './assets/robot.webp';

const sampleImages = [houseImage, duckImage, robotImage];
const maxSize = 8 * 1024 ** 2;

type Props = {
  photo: File | null;
  busy: boolean;
  disabled: boolean;
  error: string | null;
  flatAvailable: boolean;
  samples: Assembly[];
  active: Assembly;
  onChoose: (file: File) => void;
  onError: (message: string) => void;
  onGenerate: (mode?: 'auto' | 'upright' | 'flat') => void;
  onSample: (sample: Assembly) => void;
  children: ReactNode;
};

export function SourcePanel({ photo, busy, disabled, error, flatAvailable, samples, active, onChoose, onError, onGenerate, onSample, children }: Props) {
  const inputId = useId();
  const [preview, setPreview] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [direction, setDirection] = useState<'auto' | 'upright'>('auto');
  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function choose(files: FileList | null) {
    if (disabled || !files?.length) return;
    if (files.length !== 1) {
      onError('每次请选择一张积木照片。');
      return;
    }
    const file = files[0];
    if (!['image/jpeg', 'image/png'].includes(file.type) && !/\.(jpe?g|png)$/i.test(file.name)) {
      onError('请选择 JPEG 或 PNG 格式的照片。');
      return;
    }
    if (file.size > maxSize) {
      onError('图片超过 8 MiB，请压缩后重新选择。');
      return;
    }
    onChoose(file);
  }

  return (
    <section className="panel source-panel" aria-labelledby="source-heading">
      <h2 id="source-heading">原图与样例</h2>
      <input className="file-input" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" id={inputId}
        disabled={disabled} onChange={event => {
          choose(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <label className={`dropzone ${dragging ? 'dragging' : ''} ${preview ? 'has-photo' : ''}`} htmlFor={inputId}
        onDragOver={event => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          choose(event.dataTransfer.files);
        }}
      >
        {preview && photo ? (
          <>
            <img src={preview} alt="所选积木照片" />
            <span className="replace-photo"><Upload size={15} /> 更换照片</span>
          </>
        ) : (
          <>
            <Upload size={34} strokeWidth={1.7} />
            <strong>选择积木照片</strong>
            <span className="muted">JPEG / PNG · 最大 8 MiB</span>
          </>
        )}
      </label>
      {photo && <p className="photo-name" title={photo.name}>{photo.name}</p>}
      {photo && <label className="photo-orientation">草案方向
        <select value={direction} disabled={disabled} onChange={event =>
          setDirection(event.target.value === 'upright' ? 'upright' : 'auto')}>
          <option value="auto">自动判断</option>
          <option value="upright">竖直轮廓</option>
        </select>
      </label>}
      <button className="button primary generate" type="button" disabled={!photo || disabled} onClick={() => onGenerate(direction)}>
        {busy ? <LoaderCircle className="spinner" size={17} /> : <Sparkles size={17} />}
        {busy ? '正在本机生成…' : '生成搭建步骤'}
      </button>
      {busy && <p className="feedback" role="status">正在用本机模型读取照片。首次加载可能需要更久。</p>}
      {error && <p className="feedback error" role="alert">{error}</p>}
      {flatAvailable && (
        <button className="button generate" type="button" disabled={disabled} onClick={() => onGenerate('flat')}>
          生成单层轮廓草案
        </button>
      )}

      <div className="samples">
        <h3>内置样例</h3>
        <div className="sample-list">
          {samples.map((sample, index) => (
              <button className="sample-button" type="button" key={sample.name}
                aria-pressed={active === sample} disabled={disabled} onClick={() => onSample(sample)}>
                <img className="sample-thumbnail" src={sampleImages[index]} alt="" width={53} height={53} />
                <span>{sample.name}</span>
                <ChevronRight className="sample-arrow" size={17} />
              </button>
          ))}
        </div>
      </div>
      {children}
    </section>
  );
}
