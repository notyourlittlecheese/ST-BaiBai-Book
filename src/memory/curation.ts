import { getContext } from '@/st/context';
import { memory, recomputeDerived, saveMemory, flushLeavesNow } from './store';
import { getLeaf, leafValid } from './apply';
import { engineState, batchState } from './engine';
import { anchors, anchorEntries, manualEntry, saveAnchors, syncAnchors } from './anchors';
import { fingerprint, policy } from './anchors/model';
import { refreshInjection, buildHistoryInjectionText, buildStateInjectionText } from './inject';
import { anchorText } from './anchors';
import { scheduleVectorIndex } from './vector';
import { invalidateRecallCache } from './vector/cache';
import { clone, canonical, validateCuration, estimateTextTokens, type CurationFile, type CurationRow } from './curationFormat';
import type { StoredDelta } from './types';
const EXPORT = 'bbs_curation_export_v1';
const BACKUP = 'bbs_curation_backup_v1';
const sections = ['state', 'protagonist', 'items', 'plans', 'scenes', 'npcs', 'itemLog', 'lifeDetails', 'vars'] as const;
const labels: Record<string, string> = { state: '当前时间/地点/局势', protagonist: '主角档案', items: '物品', plans: '计划/悬念', scenes: '地点', npcs: 'NPC', itemLog: '物品变动', lifeDetails: '生活细节', vars: '自定义变量' };
function context() {
  const ctx = getContext();
  if (!ctx?.getCurrentChatId?.() || !ctx.chatMetadata) throw new Error('请先打开聊天');
  syncAnchors();
  if (engineState.running || batchState.running || anchors.running || anchors.pending.length) throw new Error('请先停止摘要/初始化并处理重点审核');
  return ctx;
}
function signature(): string {
  const ctx = getContext()!;
  return fingerprint(canonical({ chatId: ctx.getCurrentChatId?.(), chat: ctx.chat.map(m => ({ mes: m.mes, leaf: getLeaf(m) ?? null, omitted: !!m.extra?.bbs_omit })), summaries: memory.summaries, templates: memory.varTemplates, anchors: anchors.data }));
}
export function curationTokens(): number {
  return estimateTextTokens(buildHistoryInjectionText() + buildStateInjectionText() + anchorText());
}
function rowSignature(row: CurationRow): string {
  return fingerprint(canonical({ id: row.id, section: row.section, editable: row.editable, keep: row.keep, value: row.value }));
}
function conversationSignature(): string {
  return fingerprint(canonical(getContext()!.chat.map(m => ({ mes: m.mes, user: !!m.is_user, omitted: !!m.extra?.bbs_omit }))));
}
function currentFile(): CurationFile {
  const ctx = context(); recomputeDerived();
  const rows: CurationRow[] = [];
  ctx.chat.forEach((m, floor) => {
    const leaf = getLeaf(m); if (!leaf) return;
    rows.push({ id: 'leaf:' + leaf.id, section: 'leaf', label: `#${floor} 单楼摘要${m.extra?.bbs_omit ? '（番外）' : ''}`, keep: true, editable: leafValid(m), value: { text: leaf.text } });
  });
  memory.summaries.forEach(s => rows.push({ id: 'summary:' + s.id, section: 'summary', label: `L${s.level} 总结`, keep: true, editable: true, value: { text: s.text, childIds: s.childIds, level: s.level } }));
  for (const section of sections) {
    const data = clone(memory[section]);
    if (Array.isArray(data)) data.forEach((value: any, i) => rows.push({ id: `${section}:${value.id ?? i}`, section, label: `${labels[section]} · ${String(value.name ?? value.content ?? value.text ?? i).slice(0, 32)}`, keep: true, editable: true, value }));
    else rows.push({ id: section, section, label: labels[section], keep: true, editable: true, value: data });
  }
  anchorEntries().forEach(entry => rows.push({ id: 'anchor:' + entry.id, section: 'anchor', label: `重点 · ${entry.module} · ${entry.key || entry.date}`, keep: policy(anchors.data, entry).visible, editable: true, value: entry }));
  rows.push({ id: 'templates', section: 'templates', label: '变量模板（只读，含全局与角色共享配置）', keep: true, editable: false, value: clone(memory.varTemplates) });
  const file: CurationFile = { format: 'bbs-curation-v2', exportId: ctx.getCurrentChatId!()!, chatId: ctx.getCurrentChatId!()!, instructions: '请精简本文件的 value 文本，保留事实、时间顺序、重要因果与关系发展。保持所有记录、字段、ID、层级、引用和数据类型不变；不要新增或删除字段/记录。不要改姓名、编号、时间、数量、状态等事实。摘要和总结只能精简，不能清空；各级摘要同步保持事实一致。当前档案不再需要持续保留时将该条 keep 改为 false；重点 keep=false 表示隐藏。editable=false 的记录完全不改。keep=false 不删除历史正文或历史摘要。identity、conversation、originals 是回写校验信息，必须原样保留，不得修改。仅输出完整 JSON，不加解释。', rows: clone(rows) };
  file.identity = { user: ctx.name1 ?? '', character: ctx.name2 ?? '', avatar: ctx.characters?.[Number(ctx.characterId)]?.avatar ?? '', group: ctx.groupId ?? '' };
  file.conversation = conversationSignature();
  file.originals = Object.fromEntries(rows.map(row => [row.id, rowSignature(row)]));
  return file;
}
export function exportCuration(): CurationFile { return currentFile(); }
export function previewCuration(raw: string) {
  const ctx = context(); recomputeDerived();
  let file: CurationFile;
  try { file = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch (e) { throw new Error(`JSON 无法解析：${e instanceof Error ? e.message : String(e)}`); }
  const current = currentFile();
  const changes = validateCuration(current, file);
  const warnings: string[] = [];
  if (file.format === 'bbs-curation-v2') {
    if (canonical(file.identity) !== canonical(current.identity)) throw new Error('USER、角色卡或群聊身份与导出时不一致');
    if (file.conversation !== current.conversation) throw new Error('导出后的聊天正文或番外标记已变化，请核对聊天；刷新和重复导出不会触发此限制');
    if (!file.originals || canonical(Object.keys(file.originals).sort()) !== canonical(Object.keys(current.originals!).sort())) throw new Error('文件缺少完整的 originals 原值校验信息，请勿让 AI 修改此字段');
    const conflicts = current.rows.filter(r => file.originals![r.id] !== rowSignature(r));
    if (conflicts.length) throw new Error(`导出后有 ${conflicts.length} 条记忆已变化：${conflicts.slice(0, 6).map(r => `${r.label} (${r.id})`).join('、')}。请核对这些记录，避免覆盖新内容。`);
  } else {
    const legacy = ctx.chatMetadata![EXPORT] as { file: CurationFile; signature: string } | undefined;
    warnings.push(legacy && legacy.signature === signature()
      ? '旧版文件已按当前聊天和记录匹配；忽略导出批次 ID。'
      : '旧版文件没有可用的原值校验信息，无法判断导出后是否有新修改。请核对差异，确认用文件内容覆盖当前值；也可以取消并重新导出新版文件。');
  }
  const byId = new Map(file.rows.map(r => [r.id, r]));
  file.rows = current.rows.map(r => byId.get(r.id)!);
  return { file, changes, warnings, signature: signature(), beforeTokens: curationTokens() };
}
type Preview = ReturnType<typeof previewCuration>;
function capture() {
  const ctx = getContext()!;
  return { leaves: ctx.chat.map(m => clone(getLeaf(m) ?? null)), summaries: clone(memory.summaries), anchors: clone(anchors.data) };
}
function restore(snapshot: ReturnType<typeof capture>) {
  const ctx = getContext()!;
  ctx.chat.forEach((m, i) => {
    const extra = { ...(m.extra ?? {}) };
    if (snapshot.leaves[i]) extra.bbs_leaf = clone(snapshot.leaves[i])!;
    else delete extra.bbs_leaf;
    m.extra = extra;
  });
  memory.summaries.splice(0, memory.summaries.length, ...clone(snapshot.summaries));
  anchors.data = clone(snapshot.anchors); saveAnchors();
  finish();
}
function finish() {
  saveMemory(); recomputeDerived(); refreshInjection(); invalidateRecallCache(); scheduleVectorIndex(); flushLeavesNow();
}
export function applyCuration(preview: Preview): number {
  const ctx = context();
  // Revalidate at confirmation, including changes made after the preview.
  if (signature() !== preview.signature) throw new Error('预览后聊天或记忆已变化，请重新检查');
  const checked = previewCuration(JSON.stringify(preview.file));
  if (checked.signature !== preview.signature) throw new Error('预览已过期');
  if (!checked.changes.length) return curationTokens();
  const message = [...ctx.chat].reverse().find(m => leafValid(m) && !m.extra?.bbs_omit);
  const latest = message ? { leaf: getLeaf(message)! } : null;
  if (!latest) throw new Error('当前聊天没有有效摘要，不能写入整理后的档案');
  const before = capture();
  const beforeSignature = signature();
  ctx.chatMetadata![BACKUP] = { before, beforeSignature, afterSignature: '', chatId: ctx.getCurrentChatId!() };
  ctx.saveMetadataDebounced?.();
  try {
    const rows = checked.file.rows;
    const byId = new Map(rows.map(r => [r.id, r]));
    ctx.chat.forEach(m => {
      const leaf = getLeaf(m); if (!leaf) return;
      const row = byId.get('leaf:' + leaf.id)!;
      if (row.editable) leaf.text = row.value.text.trim();
    });
    memory.summaries.forEach(s => { s.text = byId.get('summary:' + s.id)!.value.text.trim(); });
    const current = {} as NonNullable<StoredDelta['curatedState']>;
    for (const section of sections) {
      const group = rows.filter(r => r.section === section);
      (current as any)[section] = Array.isArray(memory[section]) ? group.filter(r => r.keep).map(r => clone(r.value)) : group[0].keep ? clone(group[0].value) : section === 'state' ? { time: '', location: '', sceneFocus: null } : {};
    }
    // The confirmed snapshot already includes the last leaf's changes. Replay it once,
    // then allow subsequent normal/manual deltas to extend it without duplicating adds.
    const previous = latest.leaf.delta;
    latest.leaf.delta = { curatedState: current, curatedOffsets: {
      plans: (previous.curatedOffsets?.plans ?? 0) + (previous.plans?.add?.length ?? 0),
      lifeDetails: (previous.curatedOffsets?.lifeDetails ?? 0) + (previous.lifeDetails?.add?.length ?? 0),
    } };
    for (const row of rows.filter(r => r.section === 'anchor')) {
      manualEntry(clone(row.value));
      const existing = policy(anchors.data, row.value);
      anchors.data.policies[row.value.id] = { ...existing, visible: row.keep };
    }
    saveAnchors(); finish();
    (ctx.chatMetadata![BACKUP] as any).afterSignature = signature();
    delete ctx.chatMetadata![EXPORT];
    ctx.saveMetadataDebounced?.();
    return curationTokens();
  } catch (e) { restore(before); throw e; }
}
export function restoreCuration(): void {
  const ctx = context();
  const backup = ctx.chatMetadata![BACKUP] as { before: ReturnType<typeof capture>; afterSignature: string; chatId: string } | undefined;
  if (!backup || backup.chatId !== ctx.getCurrentChatId!()) throw new Error('当前聊天没有整理备份');
  if (!backup.afterSignature || backup.afterSignature !== signature()) throw new Error('整理后已有新变化，不能直接恢复旧备份覆盖它们');
  restore(backup.before);
  delete ctx.chatMetadata![BACKUP]; delete ctx.chatMetadata![EXPORT];
  ctx.saveMetadataDebounced?.();
}
export function downloadCurationBackup(): string {
  const ctx = context();
  const backup = ctx.chatMetadata![BACKUP];
  if (!backup) throw new Error('当前聊天没有整理备份');
  return JSON.stringify({ format: 'bbs-curation-recovery-v1', backup }, null, 2);
}
