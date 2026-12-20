import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSettings } from '@/api/settings';
import { beginInjection, recordSlots, finishInjection, registerInjectionSnapshot } from './injection';
import { refreshInjection } from '@/memory/inject';
import { injectionSnapshot } from '@/memory/inspection';

const handlers: Record<string, Function> = {};
const ctx = {
  name1: 'A', name2: 'B', characterId: 0, chat: [], chatMetadata: {},
  getCurrentChatId: () => 'chat', setExtensionPrompt: vi.fn(),
  eventTypes: { CHAT_CHANGED: 'change', GENERATION_STARTED: 'start' },
  eventSource: { on: (name: string, fn: Function) => { handlers[name] = fn; } },
};
const slots = { history: '历史', state: '状态', anchors: '重点', timePrompt: '时间' };
const read = () => globalThis.BaiBaiBook!.getInjectionSnapshot();
beforeAll(() => {
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  vi.stubGlobal('fetch', vi.fn());
  registerInjectionSnapshot();
});
beforeEach(() => {
  ctx.characterId = 0;
  ctx.getCurrentChatId = () => 'chat';
  apiSettings.enabled = apiSettings.vector.enabled = true;
  handlers.change();
});
function complete() {
  const id = beginInjection('normal');
  recordSlots(id, slots);
  finishInjection(id, '回忆');
  return id;
}
describe('public injection snapshots', () => {
  it('copies only text and metadata without making requests or writing prompts', () => {
    expect(read().generationId).toBeNull();
    const id = complete();
    const result = read();
    expect(result).toEqual({ ...slots, version: 1, enabled: true, generationId: id, chatId: 'chat',
      updatedAt: expect.any(Number), recall: '回忆', recallReady: true });
    result.history = '修改';
    expect(read().history).toBe(injectionSnapshot.history);
    expect(fetch).not.toHaveBeenCalled();
    expect(ctx.setExtensionPrompt).not.toHaveBeenCalled();
  });
  it('invalidates before interception and ignores a late completion or skipped recall', () => {
    const old = complete();
    handlers.start('quiet'); handlers.start('normal', {}, true);
    expect(read().generationId).toBe(old);
    handlers.start('normal');
    const next = read().generationId;
    expect(next).not.toBe(old);
    expect(read()).toMatchObject({ recallReady: false, recall: '', history: '' });
    const id = beginInjection('normal');
    expect(id).toBe(next);
    recordSlots(id, slots);
    finishInjection(old, '迟到');
    expect(read()).toMatchObject({ ...slots, recall: '', recallReady: false });
    finishInjection(id);
    expect(read().recallReady).toBe(false);
    const newer = beginInjection('normal');
    recordSlots(newer, slots); finishInjection(newer, '');
    expect(read()).toMatchObject({ recallReady: true, recall: '' });
  });
  it('discards old results on chat change, role change and disable/re-enable', () => {
    const old = complete();
    handlers.change(); finishInjection(old, '迟到');
    expect(read().history).toBe('');
    complete(); ctx.characterId = 1;
    expect(read().recall).toBe('');
    complete(); ctx.getCurrentChatId = () => 'new';
    expect(read()).toMatchObject({ chatId: 'new', history: '', generationId: null });
    complete(); apiSettings.enabled = false;
    expect(read()).toMatchObject({ enabled: false, history: '', recall: '' });
    apiSettings.enabled = true;
    expect(read().generationId).toBeNull();
  });
  it('matches actual prompt writes and respects the time switch', () => {
    apiSettings.autoSummaryEnabled = false;
    const id = beginInjection('continue');
    recordSlots(id, refreshInjection()); finishInjection(id);
    const s = read();
    expect(ctx.setExtensionPrompt.mock.calls.slice(-4).map(c => c[1])).toEqual([s.history, s.state, s.anchors, s.timePrompt]);
    expect(s.timePrompt).toBe('');
    expect(s.recallReady).toBe(false);
  });
});
