<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { anchors, activeSources, replayEvents, moveThread, manualEntry, policy, saveAnchors, setEntryPolicy, type Entry, type Control } from '@/memory/anchors';
import { defaults, entryFor, heading, keys, modes, person, planView, ruleLabels, type PlanMode } from '@/memory/anchors/cognition';
import { editPlan } from '@/memory/apply';
import type { MemPlan } from '@/memory/types';
import { derivedMeta, memory } from '@/memory/store';
import { refreshInjection } from '@/memory/inject';

const props = defineProps<{ entries: Entry[]; busy: boolean }>();
const config = computed(() => anchors.data.cognition!);
const name = ref('');
const selected = ref('');
const current = computed(() => config.value.people.find(p => p.name === selected.value) ?? config.value.people[0]);
const adding = ref(false);
const draft = ref<Partial<Entry>>();
const targetActor = ref('');
const editor = ref<HTMLElement[]>([]);
async function edit(record: Partial<Entry>) {
  targetActor.value = record.actor ?? '';
  draft.value = { ...record }; error.value = '';
  await nextTick();
  editor.value[0]?.scrollIntoView({ block: 'nearest' });
}
const error = ref('');
const removing = ref('');
const plans = computed(() => memory.plans.filter(p => p.status === 'open'));
const sourceFloors = computed(() => {
  void derivedMeta.rev;
  const map = new Map<string, number[]>();
  for (const [id,event] of replayEvents(anchors.data, activeSources())) {
    if (event.entry.module !== 'cognition') continue;
    const floors = event.sources.map(s => s.floor).filter(n => n >= 0);
    if (floors.length) map.set(id, [...new Set(floors)].sort((a,b) => a-b));
  }
  return map;
});
const planDraft = ref<MemPlan>();
const planError = ref('');
function savePlan() {
  const p = planDraft.value;
  if (!p || !p.content.trim()) return;
  if (!plans.value.some(x => x.id === p.id) || !editPlan(p.id, {
    content: p.content, createdTime: p.createdTime ?? '',
    targetTime: p.kind === 'plan' ? p.targetTime ?? '' : undefined,
  })) {
    planError.value = '计划来源已变化，未保存。请重新打开原记录。';
    return;
  }
  planDraft.value = undefined;
  refreshInjection();
}
const records = (name: string) => props.entries.filter(e => e.module === 'cognition' && e.actor === name);
const links = computed(() => props.entries.filter(e => e.module === 'long_term_timeline'));
const save = () => { saveAnchors(); refreshInjection(); };
function add() {
  const actor = name.value.trim();
  if (!actor || config.value.people.some(p => p.name === actor)) return;
  config.value.people.push(person(actor)); selected.value = actor; adding.value = false; name.value = ''; save();
}
function change(e: Entry, control: Control, visible: boolean) {
  setEntryPolicy(e, control, visible); refreshInjection();
}
function commit() {
  const edit = draft.value!;
  const e = entryFor({ ...edit, actor: edit.key === 'thread' ? targetActor.value : edit.actor });
  if (!e) { error.value = '请填写内容。长期信息差还需填写私有主题。'; return; }
  if (!edit.id && props.entries.some(x => x.id === e.id)) { error.value = '该字段或主题已有记录，请编辑原记录。'; return; }
  if (edit.ref) e.ref = edit.ref;
  if (!edit.id) anchors.data.policies[e.id] = { visible: true, control: 'LOCKED' };
  if (edit.id && edit.id !== e.id) {
    try { moveThread(edit.id, e); }
    catch (err) { error.value = String(err); return; }
  } else manualEntry(e);
  selected.value = e.actor!;
  draft.value = undefined; refreshInjection();
}
</script>
<template>
  <section v-if="config" class="cog">
    <fieldset :disabled="busy">
      <label><input type="checkbox" v-model="config.enabled" @change="save">启用角色认知与个人进度</label>
      <p v-if="!anchors.data.enabled">请同时开启「管理」里的重点提示。</p>
      <template v-if="config.enabled">
        <details><summary>显示与更新设置</summary>
        <label><input type="checkbox" v-model="config.display" @change="save">向正文发送认知与进度规则、角色记录及计划分级</label>
        <label><input type="checkbox" v-model="config.updating" @change="save">随摘要维护，随总结保留知情边界</label>
        <p>同时受上方总开关控制。只跟踪下列人物，不指定本轮视角。未知主题仅供审核和摘要维护，普通摘要仍包含叙述者知道的事实。</p>
        </details>
        <nav class="actors" aria-label="跟踪人物">
          <button v-for="p in config.people" :key="p.name" type="button" :aria-pressed="current===p" @click="selected=p.name; adding=false">{{ p.name }}</button>
          <button type="button" aria-label="添加人物" @click="adding=!adding">＋</button>
        </nav>
        <div v-if="adding || !current" class="row">
          <input placeholder="角色或 NPC 全名" v-model="name" list="bbs-actors" @keydown.enter.prevent="add">
          <datalist id="bbs-actors"><option v-for="n in memory.npcs" :key="n.name" :value="n.name" /></datalist>
          <button type="button" @click="add" :disabled="!name.trim() || config.people.some(p=>p.name===name.trim())">添加人物</button>
        </div>
        <section v-for="(p,i) in config.people" v-show="current===p" :key="p.name">
          <details><summary>{{ p.name }} · {{ records(p.name).length }} 条 · 跟踪设置</summary>
          <div class="row">
            <label><input type="checkbox" v-model="p.visible" @change="save">向正文显示</label>
            <label><input type="checkbox" v-model="p.knowledge" @change="save">更新认知</label>
            <label><input type="checkbox" v-model="p.progress" @change="save">更新个人进度</label>
            <button type="button" @click="config.people.splice(i,1); draft=undefined; save()">移出跟踪（保留记录）</button>
          </div>
          </details>
          <article v-for="e in records(p.name)" :key="e.id">
            <strong>{{ heading(e) }}</strong>
            <p>{{ e.value }}</p>
            <small>{{ [e.date,e.via].filter(Boolean).join(' · ') }}</small>
            <details v-if="sourceFloors.has(e.id)" class="sources">
              <summary>来源楼层（共 {{ sourceFloors.get(e.id)?.length }} 楼）</summary>
              <small>{{ sourceFloors.get(e.id)?.map(n=>'#'+n).join(' ') }}</small>
            </details>
            <div class="record-bar">
              <button type="button" @click="edit(e)">编辑</button>
              <details><summary>{{ e.mode === '未知' ? '私有' : policy(anchors.data,e).visible ? '显示' : '隐藏' }} · {{ {AUTO:'自动',LOCKED:'锁定',SUGGEST:'审核'}[policy(anchors.data,e).control] }} · 更多</summary>
            <p v-if="e.ref">关联时间线 · {{ links.find(x=>x.id===e.ref)?.value || '来源已变化' }}</p>
            <div class="row">
              <label><input type="checkbox" :checked="policy(anchors.data,e).visible" @change="change(e,policy(anchors.data,e).control,($event.target as HTMLInputElement).checked)">向正文显示（未知除外）</label>
              <select :value="policy(anchors.data,e).control" @change="change(e,($event.target as HTMLSelectElement).value as Control,policy(anchors.data,e).visible)">
                <option value="LOCKED">仅手动</option><option value="SUGGEST">审核后更新</option><option value="AUTO">自动更新</option>
              </select>
              <button type="button" v-if="removing!==e.id" @click="removing=e.id">删除</button>
              <template v-else><button type="button" @click="manualEntry(e,true); removing=''; refreshInjection()">确认删除</button><button type="button" @click="removing=''">取消</button></template>
            </div>
              </details>
            </div>
          </article>
          <button type="button" @click="edit({actor:p.name,key:'thread',mode:'未知',date:memory.state.time,via:'手动'})">手动新增（默认锁定）</button>
          <fieldset v-if="draft && draft.actor===p.name" ref="editor">
            <legend>{{ p.name }} · {{ draft.id ? '编辑' : '新增' }}</legend>
            <select v-model="draft.key" :disabled="!!draft.id"><option v-for="(label,k) in keys" :key="k" :value="k">{{ label }}</option></select>
            <template v-if="draft.key==='thread'">
              <label>归属人物
                <select v-model="targetActor" aria-label="归属人物">
                  <option v-for="actor in config.people" :key="actor.name" :value="actor.name">{{ actor.name }}</option>
                </select>
              </label>
              <small v-if="draft.id && targetActor!==draft.actor">保存后移至{{ targetActor }}，原人物下不再保留这条记录。</small>
              <input v-model="draft.topic" placeholder="私有主题，同一事件用同一名称" :disabled="!!draft.id" maxlength="120">
              <select v-model="draft.mode" @change="draft.value==='未知' && (draft.value='')"><option v-for="m in modes" :key="m">{{ m }}</option></select>
            </template>
            <textarea v-if="draft.key!=='thread' || draft.mode!=='未知'" v-model="draft.value" rows="4" maxlength="800" placeholder="仅写本人所知、所信或已发生的进度" />
            <input v-model="draft.date" placeholder="剧情时间"><input v-model="draft.via" placeholder="渠道或来源（仅维护用）">
            <select v-model="draft.ref"><option :value="undefined">无关联时间线</option><option v-for="e in links" :key="e.id" :value="e.id">{{ e.date }} {{ e.value?.slice(0,36) }}</option></select>
            <p v-if="error" role="alert">{{ error }}</p>
            <div class="row"><button type="button" @click="commit">保存</button><button type="button" @click="draft=undefined">取消</button></div>
          </fieldset>
        </section>
        <details>
          <summary>计划显示 · {{ plans.length }} 项</summary>
          <p>自动按剧情日期判断。明确日程过日后移出正文待办，结果留给剧情决定。无日期计划保留为背景。这里不改变计划的结案状态。</p>
          <article v-for="p in plans" :key="p.id">
            <fieldset v-if="planDraft && planDraft.id===p.id">
              <legend>编辑{{ p.kind==='plan' ? '计划' : '悬念' }}</legend>
              <textarea v-model="planDraft.content" rows="4" aria-label="计划或悬念内容" />
              <label>建立时间<input v-model="planDraft.createdTime" placeholder="可留空"></label>
              <label v-if="p.kind==='plan'">目标时间<input v-model="planDraft.targetTime" placeholder="可留空"></label>
              <p role="alert" v-if="planError">{{ planError }}</p>
              <div class="row">
                <button type="button" :disabled="!planDraft.content.trim()" @click="savePlan">保存</button>
                <button type="button" @click="planDraft=undefined">取消</button>
              </div>
            </fieldset>
            <template v-else>
              <p>{{ p.content }} {{ p.targetTime }}</p>
              <button type="button" :disabled="!!planDraft" @click="planDraft={...p}; planError=''">编辑{{ p.kind==='plan' ? '计划' : '悬念' }}</button>
            </template>
            <select :value="config.plans[p.id] || 'auto'" @change="config.plans[p.id]=($event.target as HTMLSelectElement).value as PlanMode; save()">
              <option value="auto">自动</option><option value="scheduled">单日日程</option><option value="background">长期背景</option><option value="active">保留待办</option>
            </select>
            {{ ({ past:'已过期，结果未定', background:'背景', active:'待办' })[planView(p,memory.state.time ?? '',config.plans[p.id])] }}
          </article>
        </details>
        <details>
          <summary>分开编辑提示词</summary>
          <article v-for="(label,k) in ruleLabels" :key="k">
            <label>{{ label }}</label>
            <textarea rows="6" :value="config.rules[k] ?? defaults[k]" @change="config.rules[k]=($event.target as HTMLTextAreaElement).value; save()" />
            <button type="button" @click="delete config.rules[k]; save()">恢复默认</button>
          </article>
        </details>
      </template>
    </fieldset>
  </section>
</template>
<style scoped>
.cog { margin:14px 0; overflow-wrap:anywhere; }
fieldset { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:10px; padding:12px; margin:10px 0; border:1px solid var(--bbs-line); border-radius:10px; }
summary { cursor:pointer; padding:8px 0; font-weight:600; }
article { border-top:1px solid var(--bbs-line); padding:10px 0; }
p { margin:6px 0; white-space:pre-wrap; }
.row,label { display:flex; flex-wrap:wrap; gap:7px; align-items:center; margin:6px 0; }
button,select,textarea,input:not([type=checkbox]) { box-sizing:border-box; max-width:100%; min-width:0; padding:8px; background:var(--bbs-surface-2); color:var(--bbs-ink); border:1px solid var(--bbs-line); border-radius:7px; }
textarea { width:100%; }
.sources small {display:block;max-height:10em;overflow:auto;line-height:1.8}
.cog>fieldset {border:0;padding:0;margin:0;gap:4px}
.actors,.record-bar {display:flex;align-items:start;flex-wrap:wrap;gap:6px}
.actors {border-bottom:1px solid var(--bbs-line)}
.actors button,.record-bar>button {min-height:42px;border:none;background:transparent;color:var(--bbs-ink-soft);overflow-wrap:anywhere}
.actors button[aria-pressed=true] {box-shadow:inset 0 -3px var(--bbs-accent);font-weight:650;color:var(--bbs-ink);border-radius:0}
.record-bar {flex-direction:row-reverse;justify-content:space-between}
.record-bar details[open] {width:100%}
article strong,.record-bar>button {color:color-mix(in srgb,var(--bbs-accent) 70%,var(--bbs-ink))}
article small,summary {font-size:13px;color:var(--bbs-ink-soft);font-weight:400}
.cog label {min-height:36px}
.cog section {min-width:0}
.cog section fieldset {scroll-margin-block:72px}
.cog article p {line-height:1.65}
</style>
