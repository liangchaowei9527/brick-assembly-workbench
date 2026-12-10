import { palette, partNames, type Assembly } from './assembly';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBrickStyle(value: Record<string, unknown>) {
  return typeof value.type === 'string' && Object.hasOwn(partNames, value.type)
    && typeof value.color === 'string' && Object.hasOwn(palette, value.color);
}

function brickKey(part: Record<string, unknown>) {
  return `${part.type}:${part.color}`;
}

export function isPhotoAssembly(value: unknown): value is Assembly {
  if (!isRecord(value) || value.source !== 'ai' || typeof value.name !== 'string' || !value.name.trim()
    || !Array.isArray(value.parts) || !value.parts.length || !Array.isArray(value.steps) || !value.steps.length
    || !Array.isArray(value.billOfMaterials)) return false;

  const remaining = new Set<string>();
  const counts = new Map<string, number>();
  for (const part of value.parts) {
    if (!isRecord(part) || !isBrickStyle(part) || typeof part.id !== 'string' || !part.id || remaining.has(part.id)
      || ![part.x, part.y, part.z].every(Number.isSafeInteger)
      || typeof part.rotation !== 'number' || ![0, 90, 180, 270].includes(part.rotation)) return false;
    remaining.add(part.id);
    const key = brickKey(part);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [index, step] of value.steps.entries()) {
    if (!isRecord(step) || step.index !== index || !Array.isArray(step.partIds) || !step.partIds.length
      || !step.partIds.every(id => typeof id === 'string' && remaining.delete(id))) return false;
  }
  for (const row of value.billOfMaterials) {
    if (!isRecord(row) || !isBrickStyle(row)) return false;
    const key = brickKey(row);
    if (!counts.has(key) || counts.get(key) !== row.quantity) return false;
    counts.delete(key);
  }
  return remaining.size === 0 && counts.size === 0;
}
