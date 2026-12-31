import { entryFor, person, planView } from './cognition';
import { cognitionMergeRule, moveThread, policy } from './index';
import { buildStateInjectionText } from '../inject';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/memory/vector', () => ({ scheduleVectorIndex: vi.fn() }));
import { anchors, syncAnchors, receiveAnchors, anchorEntries, settlePending, reviewBeforeGeneration, cancelAnchorReview, parseAnchorProposal, beginAnchorBatch, endAnchorBatch, setEntryPolicy, anchorText, anchorPrompt } from './index';
import { recomputeDerived, memory } from '../store';
import { deleteLeafAt } from '../apply';
import { setFloorOmit, setFloorsOmit, syncHiddenNow, initializeAnchors, handleGenerationIntercept, discardAnchorInitialization, anchorInitialization, stopAnchorInitialization } from '../engine';
import { apiSettings } from '@/api/settings';

function setup() {
  memory.summaries = [];
  const chat: any[] = [{ is_user: true, mes: '我很委屈。' }, { is_user: false, mes: '发生争执', extra: { bbs_leaf: { id: 'leaf1', text: '用户明确委屈', v: 1, createdAt: 1, delta: {} } } }];
  const ctx = { chat, chatMetadata: {} as Record<string, unknown>, getCurrentChatId: () => 'anchor-test', name1: 'U', name2: 'C', characters: [], saveChat: vi.fn(async () => {}), saveMetadataDebounced: vi.fn(), setExtensionPrompt: vi.fn(), generateRaw: vi.fn(async () => '') };
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  Object.assign(apiSettings, { enabled: true, autoSummaryEnabled: true, autoHideEnabled: false, summaryMaxRetries: 0, leafBatchThreshold: 0 });
  apiSettings.channels = []; apiSettings.assignments = { summary: '', resummary: '' }; apiSettings.assignmentPools = { summary: [], resummary: [] };
  syncAnchors(); anchors.data.enabled = true;
  return ctx;
}
const scene = (value = '谈话') => ({ sceneClosed: false, changes: [{ module: 'current_scene', key: 'CurrentActivity', value }] });
const relation = () => ({ changes: [
  { module: 'long_term_timeline', id: 'new1', value: '双方因晚归争执', evidence: '发生争执' },
  { module: 'relationship_status', key: 'UserToChar', value: '委屈', ref: 'new1', evidence: '我很委屈。', evidenceFloor: 0 },
] });
afterEach(() => { cancelAnchorReview(); endAnchorBatch(false); discardAnchorInitialization(); vi.unstubAllGlobals(); });
describe('character perspective and independent progress', () => {
  const change = { module: 'cognition', key: 'thread', actor: 'C', topic: '私密聚餐', mode: '未知', value: '错误泄漏', via: '私密渠道', date: '2026/3/7', sourceFloors: [1], evidence: '正文依据' };
  it('gates maintenance, body and consolidation separately and isolates chats', () => {
    const ctx = setup();
    const config = anchors.data.cognition!;
    expect(anchorPrompt([1])).not.toContain('cognition');
    expect(cognitionMergeRule()).toBe('');
    expect(parseAnchorProposal({ changes: [change] }, [1])).toEqual([]);
    config.enabled = true;
    config.people.push(person('NPC'));
    receiveAnchors({ changes: [change, { ...change, actor: 'NPC', mode: '部分', value: '只知道在国外' }] }, [1]);
    expect(anchors.pending).toHaveLength(2);
    expect(anchorText()).not.toContain('只知道在国外');
    settlePending(true);
    expect(anchorPrompt([2])).toContain(change.topic);
    expect(anchorText()).toContain('只知道在国外');
    expect(anchorText()).not.toMatch(/私密聚餐|私密渠道|错误泄漏|正文依据|cog:/);
    config.display = false;
    expect(anchorText()).toBe('');
    expect(cognitionMergeRule()).toContain('知情人');
    config.updating = false;
    expect(anchorPrompt([2])).not.toMatch(/私密聚餐|cognition/);
    config.display = true;
    expect(anchorText()).toContain('只知道在国外');
    ctx.chatMetadata = {}; syncAnchors();
    expect(anchorText()).toBe('');
  });
  it('requires tracked actor, source, evidence and permission, and replays progress', () => {
    setup(); const config = anchors.data.cognition!; config.enabled = true;
    const activity = { ...change, key: 'activity', value: '准备演讲' };
    config.people[0].progress = false;
    expect(parseAnchorProposal({ changes:[activity] }, [1])).toEqual([]);
    config.people[0].progress = true;
    for (const invalid of [{ actor:'A' }, { via:'' }, { evidence:'' }, { sourceFloors:[4] }]) {
      expect(parseAnchorProposal({ changes:[{ ...activity, ...invalid }] }, [1])).toEqual([]);
    }
    receiveAnchors({ changes:[activity] }, [1]);
    expect(anchors.pending).toHaveLength(0);
    expect(anchorText()).toContain('准备演讲');
    expect(anchorText()).not.toContain('私密聚餐');
    expect(parseAnchorProposal({ changes:[{ ...activity, date:'2026/3/11' }] }, [1])).toEqual([]);
    deleteLeafAt(1);
    expect(anchorText()).not.toContain('准备演讲');
  });
  it('maintains one private topic across historical review, mistaken belief and disclosure', () => {
    setup(); anchors.data.cognition!.enabled = true;
    receiveAnchors({changes:[{ ...change, mode:'误认', value:'去了波士顿' }]}, [1], true);
    expect(anchorText()).not.toContain('波士顿');
    settlePending(true);
    expect(anchorText()).toContain('本人相信');
    receiveAnchors({changes:[{ ...change, mode:'已知', value:'到了纽约', via:'当面告知' }]}, [1]);
    expect(anchorText()).toContain('波士顿');
    settlePending(true);
    expect(anchorEntries()).toHaveLength(1);
    expect(anchorText()).toContain('到了纽约');
    expect(anchorText()).not.toMatch(/私密聚餐|波士顿/);
  });
  it('moves a private topic with sources and permissions, rejecting conflicts', () => {
    setup(); const cfg = anchors.data.cognition!;
    cfg.enabled = true;
    cfg.people.push(person('NPC'), person('B'));
    receiveAnchors({changes:[change,{...change,actor:'B'}]}, [1]); settlePending(true);
    const old = anchorEntries().find(e => e.actor === 'C')!;
    setEntryPolicy(old, 'LOCKED', false);
    expect(() => moveThread(old.id,entryFor({...old,actor:'B'})!)).toThrow('同名');
    const next = entryFor({...old,actor:'NPC'})!;
    moveThread(old.id,next);
    expect(anchorEntries().map(e=>e.actor)).toEqual(['B','NPC']);
    expect(policy(anchors.data,next)).toEqual({visible:false,control:'LOCKED'});
    expect(anchors.data.events.at(-1)?.sources[0].floor).toBe(1);
    expect(anchorText()).not.toContain(change.topic);
  });
  it('keeps a locked thread private across a proposed disclosure', () => {
    setup(); anchors.data.cognition!.enabled = true;
    receiveAnchors({changes:[change]}, [1]); settlePending(true);
    setEntryPolicy(anchorEntries()[0], 'LOCKED', true);
    receiveAnchors({changes:[{...change,mode:'已知',value:'已获告知'}]}, [1]);
    expect(anchors.pending).toHaveLength(0);
    expect(anchorText()).not.toContain('已获告知');
  });
  it('ages scheduled events only in the body, preserving deadlines and manual choices', () => {
    setup(); const config = anchors.data.cognition!;
    const p = { id:'m', kind:'plan', status:'open', content:'参加部门会议', targetTime:'2026/3/8', createdAt:0 } as const;
    const now = '2026年3月11日';
    expect(planView(p, '2026/03/08 23:00')).toBe('active');
    expect(planView(p, now)).toBe('past');
    expect(planView({...p,content:'提交会议报告'},now)).toBe('active');
    expect(planView({...p,content:'开会前交材料'},now)).toBe('active');
    expect(planView({...p,targetTime:'2026/3/8-3/12'},now)).toBe('active');
    expect(planView({...p,targetTime:'2026-03-08 下午3点'},now)).toBe('past');
    expect(planView({...p,targetTime:'待定'},now)).toBe('background');
    expect(planView({...p,targetTime:'2026/3/8至2026/3/14'},now)).toBe('active');
    const previous = [memory.plans, memory.state.time, apiSettings.summaryOnlyMode] as const;
    try {
      apiSettings.summaryOnlyMode = false; memory.state.time = now;
      memory.plans = [p,{...p,id:'u',content:'学习法语',targetTime:undefined}];
      expect(buildStateInjectionText()).toContain(p.content);
      config.enabled = true;
      expect(buildStateInjectionText()).not.toContain(p.content);
      expect(buildStateInjectionText()).toContain('背景·无需催办〕学习法语');
      expect(memory.plans[0].status).toBe('open');
      config.plans.m = 'active';
      expect(buildStateInjectionText()).toContain(p.content);
    } finally { [memory.plans,memory.state.time,apiSettings.summaryOnlyMode] = previous; }
  });
});
describe('highlight validation, settlement and real source integration', () => {
  it('AUTO scene writes without pending evidence and deleting summary rolls it back', () => {
    const ctx = setup(); receiveAnchors(scene(), [1]);
    expect(anchorEntries()[0].value).toBe('谈话');
    expect(anchors.pending).toHaveLength(0);
    expect(JSON.stringify(ctx.chatMetadata)).not.toContain('evidence');
    deleteLeafAt(1);
    expect(anchorEntries()).toHaveLength(0);
  });
  it('long-term updates default to SUGGEST and cannot accept a dangling reference', () => {
    setup(); receiveAnchors(relation(), [1]);
    expect(anchorEntries()).toHaveLength(0);
    expect(anchors.pending).toHaveLength(2);
    anchors.pending.find(p => p.event.entry.module === 'long_term_timeline')!.selected = false;
    expect(() => settlePending(true)).toThrow('时间线');
    anchors.pending.forEach(p => p.selected = true); settlePending(true);
    expect(anchorEntries()).toHaveLength(2);
    expect(anchorText()).not.toContain('Ref:');
    expect(anchorEntries().find(e => e.key === 'UserToChar')?.ref).toMatch(/^evt_/);
  });
  it('rejects CHAR evidence pretending to be USER input', () => {
    setup(); const raw = relation(); raw.changes[1].evidenceFloor = 1;
    expect(() => parseAnchorProposal(raw, [1])).toThrow('USER');
    expect(anchorEntries()).toHaveLength(0);
  });
  it('historical initialization can use corrected summaries without claiming user-quote validation', () => {
    setup(); const raw = relation(); raw.changes[1].evidence = '摘要中用户委屈';
    expect(parseAnchorProposal(raw, [1], true)).toHaveLength(2);
  });
  it('locked empty state resists AI refill and source removal', () => {
    setup(); receiveAnchors(scene(), [1]);
    const e = { ...anchorEntries()[0], value: null };
    setEntryPolicy(e, 'LOCKED', true);
    receiveAnchors(scene('吃饭'), [1]);
    expect(anchorEntries()[0].value).toBeNull();
    deleteLeafAt(1);
    expect(anchorEntries()[0].value).toBeNull();
  });
  it('closing a scene clears previous progress even when model omits the old fields', () => {
    setup(); receiveAnchors(scene(), [1]);
    receiveAnchors({ sceneClosed: true, changes: [] }, [1]);
    expect(anchorText()).toBe('');
  });
  it('batch exposes no intermediate state and abort discards queued changes', () => {
    setup(); beginAnchorBatch(); receiveAnchors(scene(), [1]);
    expect(anchorEntries()).toHaveLength(0);
    endAnchorBatch(false); expect(anchorEntries()).toHaveLength(0);
    beginAnchorBatch(); receiveAnchors(scene(), [1]); endAnchorBatch(true);
    expect(anchorEntries()[0].value).toBe('谈话');
  });
  it('one invalid anchor block prevents publishing a partial final scene', () => {
    setup(); beginAnchorBatch(); receiveAnchors(scene('中间阶段'), [1]);
    receiveAnchors({ changes: 'invalid' }, [1]); endAnchorBatch(true);
    expect(anchorEntries()).toHaveLength(0); expect(anchors.error).toContain('提案');
  });
  it('cross-floor temporary references resolve to one stable plugin-generated timeline ID', () => {
    const ctx = setup();
    ctx.chat.push({ is_user: true, mes: '继续' }, { is_user: false, mes: '后来', extra: { bbs_leaf: { id: 'leaf3', text: '冷战', v: 1, createdAt: 2, delta: {} } } });
    beginAnchorBatch(); receiveAnchors({ changes: [relation().changes[0]] }, [1]);
    const prompt = anchorPrompt([3]);
    const id = prompt.match(/evt_[a-f0-9-]+/)?.[0]; expect(id).toBeTruthy();
    receiveAnchors({ changes: [{ module: 'relationship_status', key: 'Stage', value: '冷战', ref: 'new1', evidence: '后来双方冷战' }] }, [3]);
    endAnchorBatch(true);
    expect(anchors.error).toBe(''); expect(anchors.pending).toHaveLength(2);
    expect(anchors.pending.find(p => p.event.entry.key === 'Stage')?.event.entry.ref).toBe(id);
    settlePending(true);
    expect(anchorEntries().find(e => e.key === 'Stage')?.ref).toBe(id);
    expect(anchorText()).not.toContain(id!);
  });
  it('review holds generation until accepted or explicitly skipped', async () => {
    setup(); receiveAnchors(relation(), [1]); let returned = false;
    const wait = reviewBeforeGeneration().then(v => { returned = true; return v; });
    await Promise.resolve(); expect(returned).toBe(false);
    settlePending(false); expect(await wait).toBe(true); expect(anchorEntries()).toHaveLength(0);
  });
  it('cancelling review cancels body permission and preserves proposal for later', async () => {
    setup(); receiveAnchors(relation(), [1]); const wait = reviewBeforeGeneration();
    cancelAnchorReview(); expect(await wait).toBe(false); expect(anchors.pending).toHaveLength(2);
  });
  it('omission removes anchor contribution without hiding original or calling API, restore is reversible', async () => {
    const ctx = setup(); receiveAnchors(scene(), [1]);
    ctx.chat[1].is_system = false;
    await setFloorOmit(1, true);
    expect(ctx.chat[1].is_system).toBe(false); expect(anchorEntries()).toHaveLength(0);
    expect(ctx.generateRaw).not.toHaveBeenCalled();
    await setFloorOmit(1, false);
    expect(ctx.chat[1].is_system).toBe(false); expect(anchorEntries()).toHaveLength(1);
  });
  it('batch omission preserves visible and hidden floors and legacy restore never unhides', async () => {
    const ctx = setup();
    ctx.chat[0].is_system = false; ctx.chat[1].is_system = true;
    expect(await setFloorsOmit([0, 1], true)).toBe(2);
    expect(ctx.chat.map(m => m.is_system)).toEqual([false, true]);
    expect(ctx.chat[0].extra.bbs_omit_hidden).toBeUndefined();
    ctx.chat[1].extra.bbs_omit_hidden = true;
    expect(await setFloorsOmit([0, 1], false)).toBe(2);
    expect(ctx.chat.map(m => m.is_system)).toEqual([false, true]);
    expect(ctx.chat[1].extra.bbs_omit_hidden).toBeUndefined();
    ctx.chat[1].extra.bbs_omit = true; ctx.chat[1].extra.bbs_omit_hidden = true;
    await setFloorOmit(1, false);
    expect(ctx.chat[1].is_system).toBe(true);
    expect(ctx.generateRaw).not.toHaveBeenCalled();
  });
  it('hidden sync never forces an omitted floor hidden even when automatic management is on', async () => {
    const ctx = setup();
    await setFloorOmit(1, true);
    ctx.chat[1].is_system = false; // 用户或 hide 插件重新显示该楼。
    ctx.chat[1].extra.bbs_omit_hidden = true; // 兼容旧版本遗留标记。
    apiSettings.autoHideEnabled = true;
    await syncHiddenNow(true);
    expect(ctx.chat[1].is_system).toBe(false);
    expect(ctx.chat[1].extra.bbs_omit).toBe(true);
  });
  it('disabled automatic management preserves even previously BBS-hidden floors during forced sync', async () => {
    const ctx = setup();
    ctx.chat[0].is_system = true; ctx.chat[0].extra = { bbs_hidden: true };
    ctx.chat[1].is_system = false; ctx.chat[1].extra.bbs_omit = true;
    await syncHiddenNow(true);
    expect(ctx.chat.map(m => m.is_system)).toEqual([true, false]);
  });
  it('source edits invalidate pending evidence before it can be accepted', () => {
    const ctx = setup(); receiveAnchors(relation(), [1]);
    ctx.chat[1].extra.bbs_leaf.text = '纠正：未发生争执'; recomputeDerived();
    expect(anchors.pending).toHaveLength(0);
  });
  it('changing USER input invalidates its attitude without deleting unrelated timeline facts', () => {
    const ctx = setup(); receiveAnchors(relation(), [1]); settlePending(true);
    ctx.chat[0].mes = '我没有委屈。'; recomputeDerived();
    expect(anchorEntries().some(e => e.key === 'UserToChar')).toBe(false);
    expect(anchorEntries().some(e => e.module === 'long_term_timeline')).toBe(true);
  });
  it('initialization stages final proposals without saving intermediate scenes', async () => {
    const ctx = setup(); ctx.generateRaw.mockResolvedValue(JSON.stringify({ anchors: scene() }));
    await initializeAnchors(0, 1);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(anchorEntries()).toHaveLength(0); expect(anchors.pending).toHaveLength(1);
    settlePending(true); expect(anchorEntries()[0].value).toBe('谈话');
  });
  it('initialization sends the covering summary and tracks it as a rollback dependency', async () => {
    const ctx = setup();
    memory.summaries = [{ id: 'comp1', level: 1, childIds: ['leaf1'], text: '高层总结：谈话结束后离开', auto: true, createdAt: 1 }];
    ctx.generateRaw.mockResolvedValue(JSON.stringify({ anchors: scene('离开') }));
    await initializeAnchors(0, 1);
    const request = JSON.stringify(ctx.generateRaw.mock.calls);
    expect(request).toContain('高层总结：谈话结束后离开');
    expect(request).not.toContain('用户明确委屈');
    settlePending(true);
    expect(anchorEntries()[0].value).toBe('离开');
    memory.summaries[0].text = '修正总结：仍在谈话';
    recomputeDerived();
    expect(anchorEntries()).toHaveLength(0);
  });
  it('initialization failure in a later block leaves all live state untouched', async () => {
    const ctx = setup();
    for (let i = 2; i <= 26; i++) ctx.chat.push({ is_user: false, mes: '正文', extra: { bbs_leaf: { id: 'leaf' + i, text: '摘要' + i + '文'.repeat(1000), v: 1, createdAt: i, delta: {} } } });
    ctx.generateRaw.mockResolvedValueOnce(JSON.stringify({ anchors: scene('中间状态') })).mockResolvedValueOnce('bad json');
    await expect(initializeAnchors(0, 26)).rejects.toThrow();
    expect(anchorEntries()).toHaveLength(0); expect(anchors.pending).toHaveLength(0); expect(anchors.running).toBe(false);
    expect(anchorInitialization.done).toBe(1);
    expect(anchorInitialization.error).toContain('2/3');
    expect(anchorInitialization.raw).toBe('bad json');
    ctx.generateRaw.mockResolvedValue(JSON.stringify({ anchors: scene('最终状态') }));
    await initializeAnchors(0, 26);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(4); // 1 successful + 1 failed + only 2 remaining
    expect(anchors.pending.find(p => p.event.entry.key === 'CurrentActivity')?.event.entry.value).toBe('最终状态');
    expect(anchorInitialization.done).toBe(3);
  });
  it('aborted initialization discards a late host response', async () => {
    const ctx = setup(); let finish!: (text: string) => void;
    ctx.generateRaw.mockImplementation(() => new Promise(r => { finish = r; }));
    const ctrl = new AbortController(); const work = initializeAnchors(0, 1, ctrl.signal);
    await vi.waitFor(() => expect(ctx.generateRaw).toHaveBeenCalledTimes(1));
    ctrl.abort(); finish(JSON.stringify({ anchors: scene() }));
    await expect(work).rejects.toThrow();
    expect(anchorEntries()).toHaveLength(0); expect(anchors.pending).toHaveLength(0);
  });
  it('shared stop control cancels a task even without the original page controller', async () => {
    const ctx = setup(); let finish!: (text: string) => void;
    ctx.generateRaw.mockImplementation(() => new Promise(r => { finish = r; }));
    const work = initializeAnchors(0, 1);
    await vi.waitFor(() => expect(ctx.generateRaw).toHaveBeenCalledTimes(1));
    stopAnchorInitialization();
    await expect(work).rejects.toThrow('已停止');
    expect(anchorInitialization.canResume).toBe(true);
    finish(JSON.stringify({ anchors: scene() }));
    expect(anchors.pending).toHaveLength(0);
  });
  it('resume refuses changed sources before spending another API request', async () => {
    const ctx = setup(); ctx.generateRaw.mockResolvedValue('bad json');
    await expect(initializeAnchors(0, 1)).rejects.toThrow();
    ctx.chat[1].extra.bbs_leaf.text = '修订后的摘要';
    await expect(initializeAnchors(0, 1)).rejects.toThrow('来源摘要');
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
  });
  it('malformed optional anchor output does not repeat an otherwise successful summary request', async () => {
    const ctx = setup(); delete ctx.chat[1].extra.bbs_leaf;
    ctx.generateRaw.mockResolvedValue(JSON.stringify({ summary: '正确摘要', anchors: { changes: 'bad' } }));
    expect(await handleGenerationIntercept('normal', vi.fn())).toBe(false);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(ctx.chat[1].extra.bbs_leaf.text).toBe('正确摘要'); expect(anchors.error).toContain('提案');
  });
});
