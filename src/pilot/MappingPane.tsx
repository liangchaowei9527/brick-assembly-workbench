import { useMemo, useState, type FormEvent } from 'react';
import { downloadFile, errorText } from './files';
import { matchCatalog, parseCatalog, sourceKey, type CatalogEntry, type PilotPart } from './model';
import { catalogCsv, catalogWorkbook, importCatalog } from './catalogExchange';
import { VirtualRows } from './VirtualRows';

type Props = {
  partsInScope: PilotPart[]; catalog: CatalogEntry[]; disabled: boolean; selected?: PilotPart;
  onLocate: (id: string) => void; onError: (message: string) => void;
  onSave: (catalog: CatalogEntry[]) => Promise<boolean>;
};
const entriesEmpty: CatalogEntry[] = [];
const statusText = { matched: '已匹配', ambiguous: '有歧义', unmapped: '未匹配' };
type Filter = keyof typeof statusText | '';

export function MappingPane({ partsInScope, catalog, disabled, selected, onLocate, onError, onSave }: Props) {
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('');
  const groups = useMemo(() => {
    const result = new Map<string, PilotPart[]>();
    for (const part of partsInScope) {
      const key = sourceKey(part);
      const group = result.get(key);
      if (group) group.push(part);
      else result.set(key, [part]);
    }
    return result;
  }, [partsInScope]);
  const mappings = useMemo(() => matchCatalog(catalog), [catalog]);
  const rows = useMemo(() => [...groups].flatMap(([key, parts]) => {
    const count = mappings.get(key)?.length ?? 0;
    const status: Exclude<Filter, ''> = count === 1 ? 'matched' : count ? 'ambiguous' : 'unmapped';
    return !filter || filter === status ? [{ key, parts, status }] : [];
  }), [groups, mappings, filter]);
  const selectedKey = selected ? sourceKey(selected) : choice;
  const row = rows.find(item => item.key === selectedKey) ?? rows[0];
  const key = row?.key ?? '';
  const parts = row?.parts ?? [];
  const entries = mappings.get(key) ?? entriesEmpty;

  async function exportXlsx(template: boolean) {
    setBusy(true);
    try {
      downloadFile(await catalogWorkbook(template ? [] : catalog),
        template ? '料号目录-模板.xlsx' : '料号目录.xlsx');
    } catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  return (
    <div className="pilot-fields">
      <div className="pilot-actions">
        <label className="pilot-file button">导入料号目录 JSON / CSV / Excel
          <input aria-label="导入料号目录 JSON" type="file" accept=".json,.csv,.xlsx" disabled={disabled || busy}
            onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              setBusy(true);
              onError('');
              try { await onSave(await importCatalog(file)); }
              catch (failure) { onError(errorText(failure)); }
              finally { setBusy(false); }
            }} />
        </label>
        <button type="button" className="button" disabled={busy} onClick={() => exportXlsx(true)}>下载目录模板</button>
        <button type="button" className="button" onClick={() =>
          downloadFile(new Blob([catalogCsv(catalog)], { type: 'text/csv;charset=utf-8' }), '料号目录.csv')}>导出目录 CSV</button>
        <button type="button" className="button" disabled={busy} onClick={() => exportXlsx(false)}>导出目录 Excel</button>
      </div>
      <p className="muted">导入会替换当前目录。上限 20,000 条，Excel 首张工作表的四列请用文本格式。</p>
      <label className="pilot-control">匹配状态<select value={filter} onChange={event => setFilter(event.target.value as Filter)}>
        <option value="">全部状态</option><option value="unmapped">未匹配</option><option value="ambiguous">有歧义</option>
        <option value="matched">已匹配</option>
      </select></label>
      <VirtualRows label="原始料号 / 颜色" className="instance-list" rows={rows} rowKey={item => item.key}
        activeIndex={rows.findIndex(item => item.key === key)} render={item => <button type="button" className="instance-pick"
          title={item.parts[0].sourcePart} aria-pressed={item.key === key} onClick={() => {
            setChoice(item.key);
            onLocate(item.parts[0].id);
          }}>{item.parts[0].sourcePart} / {item.parts[0].sourceColor} · {item.parts.length} 件 · {statusText[item.status]}</button>} />
      {!row ? <p className="muted">当前筛选范围内没有匹配记录。</p> : <>
      <p className="mapping-status">{entries.length === 1 ? '已匹配' : entries.length ? '有歧义，请选定正确映射' : '未匹配，请添加企业料号和色号'}</p>
      {entries.length > 1 && <ul className="instance-list">{entries.map(entry => (
        <li key={JSON.stringify(entry)}><span>{entry.companyPart} / {entry.companyColor}</span>
          <button type="button" className="text-button" disabled={disabled || busy} onClick={() =>
            onSave([...catalog.filter(candidate => sourceKey(candidate) !== key), entry])}>使用此映射</button></li>
      ))}</ul>}
      <form key={JSON.stringify([key, entries])} className="mapping-form" onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const { sourcePart, sourceColor } = parts[0];
        try {
          onSave(parseCatalog([...catalog.filter(entry => sourceKey(entry) !== key), {
            sourcePart, sourceColor, companyPart: String(form.get('companyPart')).trim(), companyColor: String(form.get('companyColor')).trim(),
          }]));
        } catch (failure) { onError(errorText(failure)); }
      }}>
        <label className="pilot-control">企业料号<input name="companyPart" maxLength={40} required defaultValue={entries.length === 1 ? entries[0].companyPart : ''} disabled={disabled || busy} /></label>
        <label className="pilot-control">企业色号<input name="companyColor" maxLength={40} required defaultValue={entries.length === 1 ? entries[0].companyColor : ''} disabled={disabled || busy} /></label>
        <button className="button primary" type="submit" disabled={disabled || busy}>保存映射</button>
      </form>
      <h3>关联实例</h3>
      <VirtualRows label="关联实例" className="instance-list" rows={parts} rowKey={part => part.id}
        activeIndex={parts.findIndex(part => part.id === selected?.id)} render={part =>
          <button type="button" className="instance-pick" aria-pressed={selected?.id === part.id} onClick={() => onLocate(part.id)}>{part.id}</button>} />
      </>}
    </div>
  );
}
