import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/memory/vector', () => ({ scheduleVectorIndex: vi.fn() }));
import { handleGenerationIntercept, cancelCurrentSummary, omitHiddenTail, batchBackfill } from './engine';
import { apiSettings } from '@/api/settings';
import { memory, recomputeDerived } from './store';
import { getLeaf } from './apply';
import { buildMessages } from './vector/rewrite';
import { restrictRecallBodies } from './vector/recall';
import { buildHistoryInjectionText } from './inject';
import { anchors, syncAnchors } from './anchors';
import { apiActivity } from '@/api/activity';

function setup(mode = 'strict') {
  const chat: any[] = [
    { is_user: false, mes: '我在家。', extra: { bbs_leaf: { id: 'old', text: '在家', delta: { location: '家' }, createdAt: 1, v: 1 } } },
    { is_user: true, mes: '去图书馆。' },
    { is_user: false, mes: '抵达图书馆，换上蓝色外套。' },
    { is_user: true, mes: '继续。' },
  ];
  const ctx = {
    chat, chatMetadata: { bbs_summary_policy: { mode, count: 2, start: 1, end: 2 } },
    getCurrentChatId: () => 'pipeline', name1: '主角', name2: '角色', characters: [],
    saveChat: vi.fn(async () => {}), saveMetadataDebounced: vi.fn(), setExtensionPrompt: vi.fn(),
    generateRaw: vi.fn(async () => JSON.stringify({ summary: '抵达图书馆。', location: '图书馆', protagonist: { outfit: '蓝色外套' } })),
  };
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  Object.assign(apiSettings, { enabled: true, autoSummaryEnabled: true, autoHideEnabled: false, summaryOnlyMode: true, summaryMaxRetries: 0, leafBatchThreshold: 0 });
  apiSettings.channels = [];
  apiSettings.assignmentPools = { summary: [], resummary: [] };
  apiSettings.assignments = { summary: '', resummary: '' };
  apiSettings.vector.enabled = false;
  memory.summaries = [];
  recomputeDerived();
  return ctx;
}
afterEach(() => { cancelCurrentSummary(); vi.unstubAllGlobals(); });

describe('real automatic summary pipeline', () => {
  it('updates the latest location before returning permission for body generation', async () => {
    const ctx = setup();
    const abort = vi.fn();
    expect(await handleGenerationIntercept('normal', abort)).toBe(false);
    expect(abort).not.toHaveBeenCalled();
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(memory.state.location).toBe('图书馆');
    expect(memory.protagonist.outfit).toBe('蓝色外套');
    expect(getLeaf(ctx.chat[2])?.text).toBe('抵达图书馆。');
  });
  it('invalid JSON blocks generation and leaves the floor pending', async () => {
    const ctx = setup();
    apiSettings.summaryMaxRetries = 3;
    ctx.generateRaw.mockResolvedValue('not JSON');
    const abort = vi.fn();
    expect(await handleGenerationIntercept('normal', abort)).toBe(true);
    expect(abort).toHaveBeenCalledWith(true);
    expect(getLeaf(ctx.chat[2])).toBeUndefined();
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(apiActivity[0].status).toBe('失败');
    expect(apiActivity[0].outcome).toContain('解析失败');
  });
  it.each(['strict','range'])('isolates #887 from hidden and omitted side stories (%s)', async mode => {
    const ctx = setup(mode);
    syncAnchors();
    anchors.data.enabled = true;
    const chat = ctx.chat;
    chat.length = 1;
    for (let i = 1; i <= 885; i++) chat.push({ mes:'old-story-' + i, is_user:false, is_system:true, extra:{bbs_omit:true} });
    chat[827] = { is_user:true, is_system:true, mes:'old-request-827' };
    chat[884] = { is_user:true, is_system:true, mes:'old-request-884' };
    chat[885] = { is_user:false, mes:'old-reply-885', extra:{bbs_omit:true} };
    chat.push({is_user:true,mes:'current-user'}, {is_user:false,mes:'current-reply'}, {is_user:true,mes:'next-turn'});
    if (mode === 'range') ctx.generateRaw.mockResolvedValue(JSON.stringify({floors:[{summary:'本轮'}]}));
    expect(await handleGenerationIntercept('normal',vi.fn())).toBe(false);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    const payload = JSON.stringify(ctx.generateRaw.mock.calls[0]);
    expect(payload).not.toMatch(/old-request|old-reply|old-story|next-turn/);
    expect(payload.match(/current-user/g)).toHaveLength(1);
    expect(payload).toContain('current-reply');
    expect(payload).toContain('#887');
    expect(payload).toContain('当前任务实际来源楼号：[887]');
    expect(apiActivity[0].sources).toContain('目标 #887 · 关联用户楼 #886');
  });
  it('stops even at an omitted reply following a visible user request', async () => {
    const ctx = setup();
    ctx.chat.splice(1,0,{ is_user:true,mes:'unrelated' },{ is_user:false,mes:'old',extra:{bbs_omit:true} });
    await handleGenerationIntercept('normal', vi.fn());
    expect(JSON.stringify(ctx.generateRaw.mock.calls)).not.toContain('unrelated');
  });
  it('excludes a hidden user message adjacent to the target; keeps BBS-managed context', async () => {
    const ctx = setup();
    ctx.chat[1].is_system = true;
    ctx.chat.splice(2,0,{is_user:true,mes:'managed',is_system:true,extra:{bbs_hidden:true}});
    await handleGenerationIntercept('normal', vi.fn());
    const body = JSON.stringify(ctx.generateRaw.mock.calls);
    expect(body).not.toContain('去图书馆。');
    expect(body).toContain('managed');
  });
  it('does not backfill hidden holes, but preserves their existing history and excludes raw vector text', async () => {
    const ctx = setup();
    ctx.chat[0].is_system = true;
    ctx.chat[1].is_system = true;
    ctx.chat[2].is_system = true;
    ctx.chat.push({is_user:false, mes:'可见楼',extra:{bbs_leaf:{id:'now',text:'可见摘要',delta:{},createdAt:2,v:1}}});
    expect(await handleGenerationIntercept('normal',vi.fn())).toBe(false);
    await batchBackfill({floors:[2]});
    expect(ctx.generateRaw).not.toHaveBeenCalled();
    expect(buildHistoryInjectionText()).toContain('在家');
    expect(JSON.stringify(buildMessages(ctx.chat))).not.toMatch(/我在家。|去图书馆。|蓝色外套/);
    const hit = {leafId:'old', scope:'self', mesFull:'我在家。', document:'在家', msgIndex:0, storyTime:null, similarity:1, queryIndex:0};
    expect(restrictRecallBodies(ctx.chat,[hit],'self')[0]).toMatchObject({mesFull:null,document:'在家'});
    ctx.chat[0].extra.bbs_hidden=true;
    expect(restrictRecallBodies(ctx.chat,[hit],'self')[0].mesFull).toBe('我在家。');
  });
  it('does not commit a late response after the source is hidden', async () => {
    const ctx = setup();
    ctx.generateRaw.mockImplementation(async () => {
      ctx.chat[2].is_system = true;
      return JSON.stringify({summary:'不可写入'});
    });
    expect(await handleGenerationIntercept('normal', vi.fn())).toBe(true);
    expect(getLeaf(ctx.chat[2])).toBeUndefined();
    expect(apiActivity[0].status).toBe('已取消');
  });
  it('does not retry a request once the associated user input is hidden', async () => {
    const ctx = setup();
    apiSettings.summaryMaxRetries = 2;
    ctx.generateRaw.mockImplementation(async () => { ctx.chat[1].is_system = true; throw Error('timeout'); });
    expect(await handleGenerationIntercept('normal',vi.fn())).toBe(true);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(getLeaf(ctx.chat[2])).toBeUndefined();
  });
  it('hidden unsummarized tail is omitted without removing valid history', async () => {
    const ctx = setup();
    ctx.chat[0].is_system = true;
    ctx.chat[2].is_system = true;
    omitHiddenTail(ctx.chat);
    expect(ctx.chat[2].extra.bbs_omit).toBe(true);
    expect(ctx.chat[0].extra.bbs_omit).toBeUndefined();
    ctx.chat[2].is_system = false;
    expect(await handleGenerationIntercept('normal', vi.fn())).toBe(false);
    expect(ctx.generateRaw).not.toHaveBeenCalled();
  });
  it('batch parse failure stops without paid single-floor fallback', async () => {
    const ctx = setup();
    apiSettings.summaryMaxRetries = 2;
    ctx.generateRaw.mockResolvedValue('not JSON');
    const result = await batchBackfill({ floors: [2] });
    expect(result.done).toBe(0);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(apiActivity[0].status).toBe('失败');
  });
  it('range batch writes full per-floor states in one request', async () => {
    const ctx = setup('range');
    ctx.generateRaw.mockResolvedValue(JSON.stringify({ floors: [{ summary: '已到图书馆', location: '图书馆', protagonist: { outfit: '蓝色外套' } }] }));
    expect(await handleGenerationIntercept('normal', vi.fn())).toBe(false);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(1);
    expect(memory.state.location).toBe('图书馆');
    expect(memory.protagonist.outfit).toBe('蓝色外套');
    expect(apiActivity[0].task).toBe('摘要');
  });
  it('late host responses after stop cannot write a leaf', async () => {
    const ctx = setup();
    let finish!: (text: string) => void;
    ctx.generateRaw.mockImplementation(() => new Promise<string>(r => { finish = r; }));
    const abort = vi.fn();
    const pending = handleGenerationIntercept('normal', abort);
    await vi.waitFor(() => expect(ctx.generateRaw).toHaveBeenCalledTimes(1));
    cancelCurrentSummary();
    expect(await pending).toBe(true);
    finish(JSON.stringify({ summary: '不应保存', location: '旧地点' }));
    await new Promise(r => setTimeout(r, 10));
    expect(getLeaf(ctx.chat[2])).toBeUndefined();
    expect(abort).toHaveBeenCalled();
  });
});
