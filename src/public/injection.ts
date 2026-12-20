import { watch } from 'vue';
import { apiSettings, engineActiveHere } from '@/api/settings';
import { getContext } from '@/st/context';
import { injectionSnapshot } from '@/memory/inspection';

type Slots = Pick<typeof injectionSnapshot, 'history' | 'state' | 'anchors' | 'timePrompt'>;
const empty: Slots = { history: '', state: '', anchors: '', timePrompt: '' };

function scope() {
  const ctx = getContext();
  const chatId = ctx?.getCurrentChatId?.() ?? '';
  const key = JSON.stringify([chatId, ctx?.groupId, ctx?.characterId, ctx?.name1, ctx?.name2,
    ctx?.characters?.[Number(ctx.characterId)]?.avatar]);
  return { chatId, key, enabled: !!chatId && engineActiveHere() };
}

let sequence = 0;
let current: { id: number; key: string; started: boolean; slots?: Slots; at: number;
  complete: boolean; recallReady: boolean } | undefined;
function reset() { current = undefined; }
function valid() {
  const s = scope();
  if (!s.enabled || current?.key !== s.key) reset();
  return s;
}
function start() {
  const s = scope();
  current = s.enabled ? { id: ++sequence, key: s.key, started: false, at: 0, complete: false, recallReady: false } : undefined;
}
export function bodyGeneration(type?: string) {
  return type !== 'quiet' && type !== 'impersonate';
}
export function beginInjection(type?: string) {
  if (!bodyGeneration(type)) return;
  valid();
  if (!current || current.started) start();
  if (!current) return;
  current.started = true;
  return current.id;
}
export function recordSlots(id: number | undefined, slots?: Slots) {
  valid();
  if (!current || current.id !== id || !slots) return;
  current.slots = slots;
  current.at = Date.now();
}
export function finishInjection(id: number | undefined, recall?: string) {
  const s = valid();
  if (!current || current.id !== id || !current.slots) return;
  const ready = apiSettings.vector.enabled && recall !== undefined;
  Object.assign(injectionSnapshot, current.slots, { chatId: s.chatId, at: Date.now(), recall: ready ? recall : '' });
  current.complete = true;
  current.recallReady = ready;
}
export function getInjectionSnapshot() {
  const { enabled, chatId } = valid();
  const done = current?.complete && injectionSnapshot.chatId === chatId;
  const slots = done ? injectionSnapshot : current?.slots ?? empty;
  const recallReady = !!(done && current?.recallReady && apiSettings.vector.enabled);
  return {
    version: 1 as const, enabled, chatId, generationId: current?.id ?? null,
    updatedAt: done ? injectionSnapshot.at : current?.at ?? 0,
    history: slots.history, state: slots.state, anchors: slots.anchors,
    timePrompt: slots.timePrompt, recall: recallReady ? injectionSnapshot.recall : '', recallReady,
  };
}
export function registerInjectionSnapshot() {
  const ctx = getContext();
  if (!ctx) return;
  const es = ctx.eventSource;
  const et = ctx.eventTypes ?? ctx.event_types;
  if (et?.CHAT_CHANGED) es?.on(et.CHAT_CHANGED, reset);
  if (et?.GENERATION_STARTED) es?.on(et.GENERATION_STARTED, (type, _options, dryRun) => {
    if (!dryRun && bodyGeneration(type)) start();
  });
  watch(() => engineActiveHere(), active => { if (!active) reset(); }, { flush: 'sync' });
  watch(() => apiSettings.vector.enabled, enabled => {
    if (!enabled && current) current.recallReady = false;
  }, { flush: 'sync' });
  globalThis.BaiBaiBook = Object.freeze({ getInjectionSnapshot });
}
