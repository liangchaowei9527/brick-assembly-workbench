import { useMemo } from 'react';
import { bagFilter, definitionFilter, instanceFilter, unassignedBag } from './largeSet';
import type { PilotModel, SubmodelInstance } from './model';

type Range = { first: number; last: number; x: number; y: number; z: number; bags: Set<string> };
type Props = {
  model: PilotModel; bag: string; component: string; stepById: ReadonlyMap<string, number>;
  onChange: (bag: string, component: string) => void;
};

function buildTree(model: PilotModel, stepById: Props['stepById']) {
  const children = new Map<string, SubmodelInstance[]>();
  const ranges = new Map<string, Range>();
  for (const instance of model.submodelInstances ?? []) {
    const key = instance.parentId ?? '';
    const group = children.get(key) ?? [];
    group.push(instance);
    children.set(key, group);
  }
  function add(id: string, next: Range) {
    const old = ranges.get(id);
    ranges.set(id, old ? {
      first: Math.min(old.first, next.first), last: Math.max(old.last, next.last),
      x: Math.min(old.x, next.x), y: Math.min(old.y, next.y), z: Math.min(old.z, next.z), bags: new Set([...old.bags, ...next.bags]),
    } : next);
  }
  for (const part of model.parts) {
    if (!part.submodelInstanceId) continue;
    const index = stepById.get(part.id);
    add(part.submodelInstanceId, {
      first: index ?? Infinity, last: index ?? -1, x: part.x, y: part.y, z: part.z, bags: new Set([part.bagId ?? '']),
    });
  }
  const order = [...children.get('') ?? []];
  for (let index = 0; index < order.length; index++) {
    for (const child of children.get(order[index].id) ?? []) order.push(child);
  }
  for (const instance of order.reverse()) {
    const range = ranges.get(instance.id);
    if (instance.parentId && range) add(instance.parentId, range);
  }
  return { children, ranges };
}

export function AssemblyScope({ model, bag, component, stepById, onChange }: Props) {
  const { children, ranges } = useMemo(() => buildTree(model, stepById), [model, stepById]);
  const names = useMemo(() => new Map(model.submodels?.map(item => [item.id, item.name])), [model.submodels]);
  const bagNames = useMemo(() => new Map(model.bags?.map(item => [item.id, item.name])), [model.bags]);

  function describe(instance: SubmodelInstance) {
    const range = ranges.get(instance.id);
    if (!range) return '无零件实例';
    const bags = [...range.bags].map(id => bagNames.get(id) ?? '未分包').join('、');
    const step = range.first === Infinity ? '未分配步骤' : `第 ${range.first + 1}${range.last > range.first ? `–${range.last + 1}` : ''} 步`;
    return `${bags} · ${step} · 位置 (${[range.x, range.y, range.z].map(value => +value.toFixed(2)).join(', ')})`;
  }

  return <div className="assembly-scope">
    <div className="pilot-actions">
      <label className="pilot-control">分包筛选<select value={bag} onChange={event => onChange(event.target.value, component)}>
        <option value="">全部分包</option>
        {(model.bags ?? []).map(item => <option key={item.id} value={bagFilter(item.id)}>{item.name}</option>)}
        <option value={unassignedBag}>未分包</option>
      </select></label>
      {Boolean(model.submodels?.length) && <label className="pilot-control">子组件定义
        <select value={component.startsWith('instance:') ? '' : component} onChange={event => onChange(bag, event.target.value)}>
          <option value="">全部子组件</option>
          {model.submodels?.map(item => <option key={item.id} value={definitionFilter(item.id)}>{item.name}</option>)}
        </select>
      </label>}
      {component.startsWith('instance:') && <button className="button subtle" type="button" onClick={() => onChange(bag, '')}>清除实例筛选</button>}
    </div>
    {Boolean(children.get('')?.length) && <details className="component-tree">
      <summary>子组件实例树</summary>
      <InstanceBranch instances={children.get('')!} childrenById={children} names={names} describe={describe}
        selected={component} onSelect={id => onChange(bag, id)} />
    </details>}
  </div>;
}

function InstanceBranch({ instances, childrenById, names, describe, selected, onSelect }: {
  instances: SubmodelInstance[]; childrenById: Map<string, SubmodelInstance[]>; names: Map<string, string>;
  describe: (instance: SubmodelInstance) => string; selected: string; onSelect: (id: string) => void;
}) {
  return <ul>{instances.map(instance => <InstanceNode key={instance.id} instance={instance}
    childrenById={childrenById} names={names} describe={describe} selected={selected} onSelect={onSelect} />)}</ul>;
}

function InstanceNode({ instance, ...props }: Omit<Parameters<typeof InstanceBranch>[0], 'instances'> & { instance: SubmodelInstance }) {
  const descendants = props.childrenById.get(instance.id);
  const id = instanceFilter(instance.id);
  const button = <button type="button" className="instance-pick" aria-pressed={props.selected === id} onClick={() => props.onSelect(id)}>
    {props.names.get(instance.submodelId)} · {instance.id}
  </button>;
  return <li>
    {descendants ? <details>
      <summary>{button}</summary>
      <small>{props.describe(instance)}</small>
      <InstanceBranch {...props} instances={descendants} />
    </details> : <>{button}<small>{props.describe(instance)}</small></>}
  </li>;
}
