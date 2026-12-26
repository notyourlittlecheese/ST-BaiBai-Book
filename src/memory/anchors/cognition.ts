import type { Data, Entry } from './model';
import type { MemPlan } from '../types';

export const keys = {
  activity: '最后出场与个人进度', contact: '最近联络', location: '最后获知的 USER 位置',
  news: '最后获知的 USER 近况', plans: '最后获知的 USER 安排', thread: '长期信息差',
};
export const modes = ['未知', '部分', '误认', '已知'] as const;
export const defaults = {
  boundary: '全局摘要、状态和回忆是叙述者资料，各人记录互不共享。切换视角时重新核对知情范围，不必固定视角。按每个行动者分别限知，仅用其亲历或有渠道获知的信息。最后消息不代表现状，误认按其信念写。无依据就略过，勿借否定、精准猜测、假设、梦境或巧合泄露真相，勿凭秘密引发怀疑或串联身份。允许基于已知线索猜错。调查须有动机，发起不等于得到结果，结果受渠道和时间限制，不自动共享。',
  life: '各人有独立生活，按自身目标与时间自然行动，无消息也不必等待、反应或每轮出场。旧安排不当新任务，日期已过不代表已执行或延期，结果由正文交代。',
  extract: '只检查本段实际变化，不规划角色行动。按人物独立记录最后出场地点与活动、联络、从明确渠道获知的 USER 消息，各用实际发生或获知时间。旁白、他人经历和时间流逝不算知情或进展。调查只记正文已写的动作或实际获得的结果，不推断成功或共享。仅对影响后续判断的重要身份、关系、隐秘事件维护长期信息差，同一事件沿用同一私有主题，关联细节分别核实，局部获知不等于知道全貌。未知时不写真相，部分或误认只写本人所知或所信，勿用否定句泄密。无变化省略，不刷新时间。没有明确结果不得仅因过期结案或推断延期，无期限旧事不重复新增。',
  merge: '保留重要信息的知情人、获知渠道和误认，区分叙述事实与角色所知。调查和计划只记已发生的进度，不推断结果。',
};
export const ruleLabels = { boundary: '正文 · 认知边界', life: '正文 · 独立生活', extract: '摘要 · 变化提取', merge: '多层总结 · 压缩' };
export type Person = { name: string; visible: boolean; knowledge: boolean; progress: boolean };
export type PlanMode = 'auto' | 'scheduled' | 'background' | 'active';
export interface Settings {
  enabled: boolean; display: boolean; updating: boolean; people: Person[];
  rules: Partial<typeof defaults>; plans: Record<string, PlanMode>;
}
export function person(name: string): Person { return { name, visible: true, knowledge: true, progress: true }; }
export function settings(name = ''): Settings {
  return { enabled: false, display: true, updating: true, people: name ? [person(name)] : [], rules: {}, plans: {} };
}
export function showing(d: Data) { return d.enabled && d.display && d.cognition?.enabled && d.cognition.display; }
export function tracking(d: Data) { return d.enabled && d.updating && d.cognition?.enabled && d.cognition.updating; }
export function tracked(d: Data, e: Entry) {
  const p = d.cognition?.people.find(p => p.name === e.actor);
  return tracking(d) && p && (e.key === 'activity' ? p.progress : p.knowledge);
}
export function instruction(d: Data) {
  if (!tracking(d)) return '';
  const s = d.cognition!;
  return '\n' + (s.rules.extract ?? defaults.extract)
    + '\nanchors.changes 另允许 module="cognition"。actor 必须在对应名单，个人进度 activity：' + JSON.stringify(s.people.filter(p => p.progress).map(p => p.name))
    + '；其他认知字段：' + JSON.stringify(s.people.filter(p => p.knowledge).map(p => p.name))
    + '。key 对照' + JSON.stringify(keys)
    + '。每条必填 actor,key,date,via(亲历或明确渠道，未知填未获知),value(简短正面陈述),sourceFloors,evidence。仅 thread 必填 topic(私有主题，跨人物沿用)、mode(未知/部分/误认/已知)，未知的 value 固定为“未知”。可用 ref 引用时间线。每人每字段或主题仅返回最终变化一次。';
}
export function entryFor(c: Partial<Entry>): Entry | undefined {
  const { actor, key, mode } = c;
  if (!actor || typeof actor !== 'string' || !key || !Object.hasOwn(keys, key)) return;
  const topic = key === 'thread' && typeof c.topic === 'string' ? c.topic.trim() : '';
  if (key === 'thread' && (!topic || topic.length > 120 || !mode || !modes.includes(mode))) return;
  const value = key === 'thread' && mode === '未知' ? '未知' : typeof c.value === 'string' ? c.value.trim() : '';
  if (!value || value.length > 800 || (topic && mode !== '未知' && value === '未知')) return;
  return { module: 'cognition', actor, key, id: 'cog:' + JSON.stringify([actor, key, topic]),
    ...(topic ? { topic, mode } : {}), value, date: typeof c.date === 'string' ? c.date.slice(0,80) : '',
    via: typeof c.via === 'string' ? c.via.trim().slice(0,100) : '' };
}
export function heading(e: Entry) {
  return [e.actor, keys[e.key as keyof typeof keys], e.topic, e.mode].filter(Boolean).join(' · ');
}
export function body(d: Data, visible: Entry[]) {
  if (!showing(d)) return '';
  const s = d.cognition!;
  const rows = s.people.filter(p => p.visible).map(p => {
    const own = visible.filter(e => e.actor === p.name && e.value);
    const lines = own.filter(e => e.mode !== '未知' && e.value).map(e =>
      [e.mode ? (e.mode === '误认' ? '本人相信' : '本人已获知') : keys[e.key as keyof typeof keys], e.date, e.value].filter(Boolean).join(' | '));
    return own.length ? [p.name, ...(lines.length ? lines : ['仅依据本人已获信息行动'])].join('\n') : '';
  });
  const text = [s.rules.boundary ?? defaults.boundary, s.rules.life ?? defaults.life, ...rows].filter(Boolean).join('\n');
  return text ? '<character_perspective>\n' + text + '\n</character_perspective>' : '';
}

function day(text = '') {
  const m = text.trim().match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?(?!\d)/);
  if (!m) return;
  const date = new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
  if (date.getUTCMonth() === +m[2]-1 && date.getUTCDate() === +m[3]) return +date;
}
export function planView(p: MemPlan, now: string, mode: PlanMode = 'auto') {
  if (mode === 'active' || mode === 'background') return mode;
  const time = p.targetTime?.trim() ?? '';
  const target = day(time), today = day(now);
  // Only a single explicit story date can age out. Ranges and deadlines stay open.
  const single = /^\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?\s*(?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|晚|夜间)?\s*(?:\d{1,2}(?:[:：点时]\d{1,2}分?|点|时)(?::\d{2})?)?$/.test(time);
  const schedule = mode === 'scheduled' || (p.kind === 'plan' && /会议|开会|会面|约会|赴约|出席|航班|参加|聚餐|面试|典礼|演出/.test(p.content)
    && !/截止|之前|以前|日前|会前|前完成|最迟|期限|调查|查清|提交|筹备|准备|安排好|内完成|交付|交材料|预订|确认|延期|推迟|取消|每周|每天|为期/.test(p.content));
  if (single && schedule && target !== undefined && today !== undefined && target < today) return 'past';
  return /^(?:以后|将来|有机会|长期|未定|待定|无|暂无|不详|无期限)?$/.test(time) && p.kind === 'plan' ? 'background' : 'active';
}
