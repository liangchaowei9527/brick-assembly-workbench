import { MousePointer2 } from 'lucide-react';
import { useState } from 'react';
import { palette, partNames, type BillRow, type Part } from './assembly';

type Props = {
  total: BillRow[];
  current: BillRow[];
  selected: Part | undefined;
  selectedStep: number | undefined;
};

export function Inventory({ total, current, selected, selectedStep }: Props) {
  const [currentOnly, setCurrentOnly] = useState(false);
  const rows = currentOnly ? current : total;
  const count = rows.reduce((sum, row) => sum + row.quantity, 0);
  return (
    <aside className="panel inventory" aria-labelledby="inventory-heading">
      <h2 id="inventory-heading">零件清单</h2>
      <div className="inventory-switch" role="group" aria-label="清单范围">
        <button type="button" aria-pressed={!currentOnly} onClick={() => setCurrentOnly(false)}>全部零件</button>
        <button type="button" aria-pressed={currentOnly} onClick={() => setCurrentOnly(true)}>当前步骤</button>
      </div>
      <div className="inventory-table">
        <table>
          <thead><tr><th scope="col">颜色</th><th scope="col">零件规格</th><th scope="col">数量</th></tr></thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.type + row.color}>
                <td><span className="swatch" style={{ background: palette[row.color].hex }} />{palette[row.color].name}</td>
                <td>{partNames[row.type]}</td>
                <td>{row.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="inventory-total">{currentOnly ? '本步新增' : '合计'} <strong>{count}</strong> 件</p>
      <section className="part-details" aria-label="选中零件" aria-live="polite">
        <h3>选中零件</h3>
        {selected ? (
          <dl>
            <div><dt>规格</dt><dd>{partNames[selected.type]}</dd></div>
            <div><dt>颜色</dt><dd><span className="swatch" style={{ background: palette[selected.color].hex }} />{palette[selected.color].name}</dd></div>
            <div><dt>加入步骤</dt><dd>第 {selectedStep} 步</dd></div>
          </dl>
        ) : (
          <p className="selection-hint"><MousePointer2 size={17} /> 点击 3D 模型中的零件查看详情。</p>
        )}
      </section>
    </aside>
  );
}
