import { useState } from 'react';
import {
  localOptions, stepKey, stepSettings, tipLimit, views, type InstructionSettings, type StepSettings,
} from './instructionSettings';
import { withRecordKeys } from './recordKeys';

type Props = {
  instruction: InstructionSettings; ids: string[]; step: number; manual: boolean; disabled: boolean;
  onSave: (settings: StepSettings, pendingIndex: number | null) => void;
  onDiscard: (pendingIndex: number) => void;
};

export function StepLayoutEditor({ instruction, ids, step, manual, disabled, onSave, onDiscard }: Props) {
  const [draft, setDraft] = useState(() => stepSettings(instruction, ids));
  const [pendingIndex, setPendingIndex] = useState<number | null>(null);
  const pending = withRecordKeys(instruction.pending, item => JSON.stringify([stepKey(item.ids), item.local, item.tip]));
  return <fieldset disabled={disabled} className="pilot-fields">
    <legend className="layout-legend">第 {step + 1} 步版面</legend>
    <div className="mapping-form">
      <label className="pilot-control">主图视角
        <select value={draft.view} onChange={event => setDraft({ ...draft, view: event.target.value as StepSettings['view'] })}>
          {Object.entries(views).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className="pilot-control">局部俯视图
        <select value={draft.local} onChange={event => setDraft({ ...draft, local: event.target.value as StepSettings['local'] })}>
          {Object.entries(localOptions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
    </div>
    <label className="layout-checkbox"><input type="checkbox" checked={draft.solo}
      onChange={event => setDraft({ ...draft, solo: event.target.checked })} /> 本步独占一页</label>
    {manual && <p className="layout-review">本步有人工装入件。在提示中填写确认后的装入方式。</p>}
    <label className="pilot-control">本步提示
      <textarea rows={3} maxLength={tipLimit} placeholder="例：只压住靠外的一颗凸点。"
        value={draft.tip} onChange={event => setDraft({ ...draft, tip: event.target.value })} />
    </label>
    {pendingIndex !== null && <p className="layout-review">保存本步版面将确认所选旧标注。</p>}
    <div className="pilot-actions">
      <button type="button" className="button" onClick={() => onSave(draft, pendingIndex)}>保存本步版面</button>
    </div>
    {!!instruction.pending.length && <div className="layout-review">
      <strong>{instruction.pending.length} 条说明书标注待重新确认</strong>
      <ul>{pending.map(({ record: item, key }, index) => <li key={key}>
        <p>{item.ids.join('、')}</p>
        {item.local !== 'auto' && <p>局部俯视图 · {localOptions[item.local]}</p>}
        {item.tip && <p className="old-tip">{item.tip}</p>}
        <div className="pilot-actions">
          <button type="button" className="button" onClick={() => {
            setDraft(value => ({ ...value, local: item.local, tip: item.tip }));
            setPendingIndex(index);
          }}>带入本步编辑</button>
          <button type="button" className="button" onClick={() => onDiscard(index)}>放弃旧标注</button>
        </div>
      </li>)}</ul>
    </div>}
  </fieldset>;
}
