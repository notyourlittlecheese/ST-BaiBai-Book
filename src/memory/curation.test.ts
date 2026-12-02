import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/memory/vector', () => ({ scheduleVectorIndex: vi.fn() }));
import { exportCuration, previewCuration, applyCuration, restoreCuration } from './curation';
import { clone, validateCuration } from './curationFormat';
import { memory, recomputeDerived } from './store';
import { editPlan, appendOpToLatestLeaf } from './apply';
import { apiSettings } from '@/api/settings';
import { manualEntry, newEntry, anchorEntries, anchors } from './anchors';
import { policy } from './anchors/model';

function setup() {
  vi.useFakeTimers();
  const chat: any[] = [{ mes: '历史正文', is_user: false, extra: { bbs_leaf: {
    id: 'first', text: '曾经买过一本书，后来约定一起读书。', createdAt: 1, v: 1,
    delta: { location: '家', protagonist: { outfit: '蓝色外套' }, items: { add: [{ name: '书', desc: '厚厚的一本旧书' }] }, plans: { add: [{ content: '下周读书' }] } },
  } } }];
  const ctx = { chat, chatMetadata: {} as any, getCurrentChatId: () => 'curation', name1: '用户', name2: '角色', characters: [], saveChat: vi.fn(async () => {}), saveMetadataDebounced: vi.fn(), setExtensionPrompt: vi.fn() };
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  apiSettings.summaryOnlyMode = false; apiSettings.vector.enabled = false;
  memory.summaries = []; recomputeDerived();
  return ctx;
}
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('complete memory curation', () => {
  it('accepts earlier exports after re-export and reload without stored baseline', () => {
    const ctx = setup(); const file = exportCuration();
    file.rows[0].value.text = '精简内容';
    expect(exportCuration().exportId).toBe(file.exportId);
    ctx.chatMetadata = JSON.parse(JSON.stringify(ctx.chatMetadata));
    file.exportId = 'old-manually-edited-id';
    expect(previewCuration(JSON.stringify(file)).changes).toHaveLength(1);
  });
  it('supports old files without their original export ID, with explicit warning', () => {
    setup(); const file = exportCuration();
    file.format = 'bbs-curation-v1'; file.exportId = 'old-export';
    delete file.identity; delete file.conversation; delete file.originals;
    file.rows[0].value.text = '旧版整理成果';
    const preview = previewCuration(JSON.stringify(file));
    expect(preview.warnings.join()).toContain('无法判断');
    expect(preview.changes).toHaveLength(1);
    applyCuration(preview);
  });
  it('rejects another identity and reports actual changed records', () => {
    const ctx = setup(); const file = exportCuration();
    ctx.name1 = '另一个用户';
    expect(() => previewCuration(JSON.stringify(file))).toThrow('身份');
    ctx.name1 = '用户';
    ctx.chat[0].extra.bbs_leaf.text = '后来手改的摘要';
    expect(() => previewCuration(JSON.stringify(file))).toThrow('leaf:first');
  });
  it('names missing records and fields instead of generic structure errors', () => {
    setup(); const base = exportCuration(); const file = clone(base);
    file.rows.shift(); expect(() => validateCuration(base, file)).toThrow('leaf:first');
    const fields = clone(base); delete fields.rows[0].value.text;
    expect(() => validateCuration(base, fields)).toThrow('text');
  });
  it('round trips unchanged and rejects malformed structure, IDs and empty history', () => {
    setup(); const base = exportCuration();
    expect(validateCuration(base, clone(base))).toEqual([]);
    for (const mutate of [
      (f: any) => f.rows.pop(),
      (f: any) => f.rows[0].id = 'other',
      (f: any) => f.rows[0].value.text = '',
      (f: any) => f.rows[0].value.text = 4,
      (f: any) => f.rows[0].keep = false,
      (f: any) => f.rows.find((r: any) => r.section === 'items').value.id = 'renamed',
    ]) { const f = clone(base); mutate(f); expect(() => validateCuration(base, f)).toThrow(); }
  });
  it('persists curated dossier, accepts later changes and permits editing retained plans', () => {
    const ctx = setup(); const f = exportCuration();
    f.rows.find(r => r.section === 'items')!.keep = false;
    f.rows[0].value.text = '买书并约定共读。';
    f.rows.find(r => r.section === 'protagonist')!.value.outfit = '蓝外套';
    applyCuration(previewCuration(JSON.stringify(f)));
    recomputeDerived(); expect(memory.items).toEqual([]);
    expect(memory.protagonist.outfit).toBe('蓝外套');
    expect(ctx.chat[0].mes).toBe('历史正文');
    expect(editPlan(memory.plans[0].id, { content: '周末读书' })).toBe(true);
    expect(memory.plans[0].content).toBe('周末读书');
    appendOpToLatestLeaf({ plans: { add: [{ kind: 'plan', content: '买新书' }] } });
    expect(memory.plans).toHaveLength(2);
    expect(editPlan(memory.plans[1].id, { content: '买字典' })).toBe(true);
    expect(memory.plans[1].content).toBe('买字典');
    ctx.chat.push({ mes: '新正文', extra: { bbs_leaf: { id: 'next', text: '抵达学校', createdAt: 2, v: 1, delta: { location: '学校' } } } });
    recomputeDerived(); expect(memory.items).toEqual([]); expect(memory.state.location).toBe('学校');
    expect(() => restoreCuration()).toThrow('新变化');
  });
  it('restores source data and refuses stale exports and previews', () => {
    const ctx = setup(); const f = exportCuration();
    f.rows[0].value.text = '买书共读';
    const p = previewCuration(JSON.stringify(f));
    ctx.chat[0].mes += '修改'; expect(() => applyCuration(p)).toThrow('已变化');
    ctx.chat[0].mes = '历史正文'; applyCuration(p); restoreCuration();
    expect(ctx.chat[0].extra.bbs_leaf.text).toBe('曾经买过一本书，后来约定一起读书。');
    expect(memory.items).toHaveLength(1);
  });
  it('does not attach the snapshot to omitted trailing leaves', () => {
    const ctx = setup();
    ctx.chat.push({ mes: '番外', extra: { bbs_omit: true, bbs_leaf: { id: 'omit', text: '番外摘要', createdAt: 2, v: 1, delta: {} } } });
    const f = exportCuration(); f.rows.find(r => r.section === 'items')!.keep = false;
    applyCuration(previewCuration(JSON.stringify(f))); recomputeDerived();
    expect(memory.items).toEqual([]);
    expect(ctx.chat[1].extra.bbs_leaf.delta).toEqual({});
  });
  it('hides highlights without deleting them and preserves controls after source compression', () => {
    setup(); exportCuration();
    const entry = { ...newEntry('relation_facts'), value: '两人已经认识' };
    manualEntry(entry); anchors.data.policies[entry.id] = { control: 'LOCKED', visible: true };
    const f = exportCuration();
    f.rows[0].value.text = '买书共读';
    f.rows.find(r => r.id === 'anchor:' + entry.id)!.keep = false;
    applyCuration(previewCuration(JSON.stringify(f)));
    expect(anchorEntries().find(e => e.id === entry.id)?.value).toBe('两人已经认识');
    expect(policy(anchors.data, entry)).toEqual({ control: 'LOCKED', visible: false });
    restoreCuration(); expect(policy(anchors.data, entry).visible).toBe(true);
  });
  it('keeps add IDs unique across repeated curation and life-detail edits', () => {
    setup();
    appendOpToLatestLeaf({ lifeDetails: { add: [{ text: '喜欢书' }] } });
    for (let i = 0; i < 2; i++) {
      const f = exportCuration(); f.rows[0].value.text = `精简记录${i}`;
      applyCuration(previewCuration(JSON.stringify(f)));
      appendOpToLatestLeaf({ plans: { add: [{ kind: 'plan', content: `新计划${i}` }] }, lifeDetails: { add: [{ text: `新细节${i}` }] } });
    }
    expect(new Set(memory.plans.map(p => p.id)).size).toBe(3);
    expect(new Set(memory.lifeDetails.map(p => p.id)).size).toBe(3);
    const detail = memory.lifeDetails[0];
    appendOpToLatestLeaf({ lifeDetails: { remove: [detail.id] } });
    appendOpToLatestLeaf({ lifeDetails: { add: [{ text: detail.text }] } });
    expect(memory.lifeDetails.filter(d => d.id === detail.id)).toHaveLength(1);
  });
});
