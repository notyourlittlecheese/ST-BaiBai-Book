export interface CurationRow { id: string; section: string; label: string; keep: boolean; editable: boolean; value: any }
export interface CurationFile { format: 'bbs-curation-v1'; exportId: string; chatId: string; instructions: string; rows: CurationRow[] }
export interface CurationChange { index: number; label: string; before: string; after: string; excluded: boolean }
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
const protectedKeys = new Set(['id', 'name', 'key', 'kind', 'module', 'ref', 'control', 'level', 'childIds', 'createdAt', 'updatedAt', 'resolvedAt', 'ageTime', 'status', 'outcome', 'timeStart', 'timeEnd', 'timeLabel', 'path', 'parentId', 'locationPath']);
function validateValue(before: any, after: any, path: string, free = false): void {
  if (before === null || typeof before !== 'object') {
    if (typeof before !== typeof after || (before === null && after !== null) || (typeof after === 'number' && !Number.isFinite(after))) throw new Error(`${path}：数据类型发生变化`);
    return;
  }
  if (!after || typeof after !== 'object' || Array.isArray(before) !== Array.isArray(after)) throw new Error(`${path}：结构发生变化`);
  if (Array.isArray(before)) {
    if (before.length !== after.length) throw new Error(`${path}：请保留数组长度，使用 keep=false 移出档案`);
    before.forEach((v, i) => validateValue(v, after[i], `${path}[${i}]`, free));
    return;
  }
  if (canonical(Object.keys(before).sort()) !== canonical(Object.keys(after).sort())) throw new Error(`${path}：字段缺失或新增`);
  for (const k of Object.keys(before)) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) throw new Error(`${path}：不支持的字段名`);
    if (!free && protectedKeys.has(k) && canonical(before[k]) !== canonical(after[k])) throw new Error(`${path}.${k}：编号、身份、引用或状态字段不可改动`);
    validateValue(before[k], after[k], `${path}.${k}`, free);
  }
}
export function validateCuration(base: CurationFile, incoming: unknown): CurationChange[] {
  const file = incoming as CurationFile;
  if (!file || file.format !== base.format || file.exportId !== base.exportId || file.chatId !== base.chatId || file.instructions !== base.instructions) throw new Error('文件不属于本次导出，或文件头已被修改');
  if (canonical(Object.keys(file).sort()) !== canonical(Object.keys(base).sort()) || !Array.isArray(file.rows) || file.rows.length !== base.rows.length) throw new Error('记录数量或文件结构变化，请保留全部记录');
  const changes: CurationChange[] = [];
  const rows = new Map(file.rows.map(r => [r.id, r]));
  if (rows.size !== base.rows.length) throw new Error('记录 ID 重复');
  base.rows.forEach((old, index) => {
    const row = rows.get(old.id);
    if (!row || row.section !== old.section || row.label !== old.label || row.editable !== old.editable || typeof row.keep !== 'boolean' || canonical(Object.keys(row).sort()) !== canonical(Object.keys(old).sort())) throw new Error(`${old.label}：记录结构或编号已改变`);
    if (!old.editable && canonical(row) !== canonical(old)) throw new Error(`${old.label}：此记录仅供参考`);
    if (['leaf', 'summary', 'templates'].includes(old.section) && row.keep !== old.keep) throw new Error(`${old.label}：请精简文本，不要删除历史或模板`);
    validateValue(old.value, row.value, old.label, old.section === 'vars');
    if (['leaf', 'summary'].includes(old.section) && !row.value.text.trim()) throw new Error(`${old.label}：摘要不能清空`);
    if (canonical(row) !== canonical(old)) changes.push({ index, label: old.label, before: JSON.stringify(old.value, null, 2), after: JSON.stringify(row.value, null, 2), excluded: !row.keep });
  });
  return changes;
}
export function estimateTextTokens(text: string): number {
  return Math.ceil([...text].reduce((n, c) => n + (c.charCodeAt(0) > 127 ? 1 : 0.25), 0));
}
