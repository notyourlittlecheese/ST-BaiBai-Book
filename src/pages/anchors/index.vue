<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { heading } from '@/memory/anchors/cognition';
import Icon from '@/components/Icon.vue';
import CognitionPanel from './CognitionPanel.vue';
import ModalMask from '@/components/ModalMask.vue';
import { anchors, syncAnchors, saveAnchors, anchorEntries, anchorText, newEntry, manualEntry, setEntryPolicy, policy, sources, activeSources, orphanedManual, MODULES, LABELS, FIELDS, ENUMS, render, type Entry, type Module, type Control } from '@/memory/anchors';
import { derivedMeta, memory } from '@/memory/store';
import { planAnchorHistory, historyPayload, DEFAULT_HISTORY_CHARS } from '@/memory/anchors/history';
import { initializeAnchors, engineState, anchorInitialization, stopAnchorInitialization, discardAnchorInitialization } from '@/memory/engine';
import { refreshInjection } from '@/memory/inject';
syncAnchors();
const error = ref('');
const sameTask = computed(() => anchorInitialization.chatId === anchors.chatId);
const start = ref(sameTask.value ? anchorInitialization.start : 0);
const end = ref(sameTask.value ? anchorInitialization.end : Math.max(0, ...sources().map(s => s.floor)));
const maxChars = ref(sameTask.value ? anchorInitialization.maxChars : DEFAULT_HISTORY_CHARS);
const resumeSelected = computed(() => sameTask.value && anchorInitialization.canResume && start.value === anchorInitialization.start && end.value === anchorInitialization.end && maxChars.value === anchorInitialization.maxChars);
const historyPlan = computed(() => {
  void derivedMeta.rev;
  try {
    const blocks = planAnchorHistory(sources(), memory.summaries, start.value, end.value, maxChars.value);
    return { count: blocks.length, summaries: blocks.flat().filter(p => p.level > 0).length, leaves: blocks.flat().filter(p => p.level === 0).length, chars: blocks.reduce((n,b) => n + historyPayload(b).length, 0), error: '' };
  } catch (e) { return { count: 0, summaries: 0, leaves: 0, chars: 0, error: e instanceof Error ? e.message : String(e) }; }
});
const edit = ref<Entry | null>(null);
const insertion = ref('__keep');
const linked = ref<Entry | null>(null);
const keep = ref<string[]>([]);
const deleteTarget = ref<Entry | null>(null);
const selectedModule = ref<Module>('cognition');
const tabs = [
  ['cognition','认知','eye'], ['relationship_status','关系','npcs'],
  ['current_scene','场景','scenes'], ['long_term_timeline','时间线','history'], ['relation_facts','事实','bookmark'],
] as const;
type Tool = 'manage' | 'history' | 'preview';
const tool = ref<Tool>();
const page = ref<HTMLElement>();
function scrollToTop() {
  nextTick(() => {
    const pane = page.value?.closest('.bbs-body');
    if (pane) pane.scrollTop = 0;
  });
}
function toggleTool(t: Tool) {
  tool.value = tool.value === t ? undefined : t;
  scrollToTop();
}
function switchModule(id: Module) {
  tool.value = undefined;
  selectedModule.value = id;
  scrollToTop();
}
const selectedKey = ref('Stage');
const busy = computed(() => engineState.running || anchors.running);
const entries = computed(() => { void derivedMeta.rev; return anchorEntries(); });
const parts = computed(() => { void derivedMeta.rev; return render(anchors.data, activeSources()); });
const orphaned = computed(() => { void derivedMeta.rev; void anchors.data.revision; return orphanedManual(); });
const total = computed(() => { void derivedMeta.rev; return anchorText(); });
const estimate = (s: string) => Math.ceil([...s].reduce((n, c) => n + (/[^\x00-\x7F]/.test(c) ? 1 : 0.25), 0));
const fixedKeys = computed(() => selectedModule.value === 'current_scene' ? ['Meeting', 'Start', 'Progress', 'CurrentActivity', 'OpenIssue'] : ['Date', 'Stage', 'UserToChar', 'CharToUser', 'TrustUserToChar', 'TrustCharToUser', 'Boundary']);
const linkedEntries = computed(() => entries.value.filter(e => e.ref === linked.value?.id));
watch(() => anchors.chatId, () => { tool.value = undefined; selectedModule.value = 'cognition'; edit.value = null; linked.value = null; deleteTarget.value = null; });
watch(selectedModule, () => { selectedKey.value = fixedKeys.value[0]; });
function save() { saveAnchors(); refreshInjection(); }
function setting(e: Entry, control: Control, visible: boolean) { setEntryPolicy(e, control, visible); refreshInjection(); }
function display(e: Entry, checked: boolean) {
  if (!checked && e.module === 'long_term_timeline' && entries.value.some(x => x.ref === e.id)) {
    linked.value = e; keep.value = entries.value.filter(x => x.ref === e.id && policy(anchors.data, x).visible).map(x => x.id); return;
  }
  setting(e, policy(anchors.data, e).control, checked);
}
function applyLinked() {
  if (!linked.value) return;
  for (const e of linkedEntries.value) setting(e, policy(anchors.data, e).control, keep.value.includes(e.id));
  setting(linked.value, policy(anchors.data, linked.value).control, false); linked.value = null;
}
function add() { const e = newEntry(selectedModule.value, selectedKey.value); edit.value = { ...(entries.value.find(x => x.id === e.id) ?? e) }; insertion.value = '__end'; }
function commit() {
  if (!edit.value) return;
  if (edit.value.ref && !entries.value.some(e => e.id === edit.value!.ref && e.module === 'long_term_timeline')) { error.value = '引用的时间线不存在'; return; }
  const e = edit.value;
  manualEntry(e);
  if (e.module === 'long_term_timeline' && insertion.value !== '__keep') {
    const ids = ordered(e.module).map(x => x.id).filter(id => id !== e.id);
    const at = insertion.value === '__start' ? 0 : insertion.value === '__end' ? ids.length : ids.indexOf(insertion.value) + 1;
    ids.splice(at, 0, e.id); anchors.data.sequence = { ...anchors.data.sequence, [e.module]: ids };
  }
  edit.value = null; save();
}
function remove() {
  if (!deleteTarget.value) return;
  const target = deleteTarget.value;
  for (const e of entries.value.filter(x => x.ref === target.id)) manualEntry({ ...e, ref: undefined });
  manualEntry(target, true); deleteTarget.value = null; save();
}
function move(entry: Entry, offset: number) {
  const list = entries.value.filter(e => e.module === entry.module);
  const index = list.findIndex(e => e.id === entry.id), other = list[index + offset];
  if (!other) return;
  // Reorder insertion without changing event replay: explicit order is a display-only setting.
  const ids = list.map(e => e.id); [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
  anchors.data.sequence = { ...anchors.data.sequence, [entry.module]: ids }; save();
}
function ordered(module: Module) {
  const order = anchors.data.sequence?.[module] ?? [];
  return entries.value.filter(e => e.module === module).sort((a,b) => (order.includes(a.id) ? order.indexOf(a.id) : order.length) - (order.includes(b.id) ? order.indexOf(b.id) : order.length));
}
async function initialize() {
  error.value = '';
  if (!Number.isInteger(start.value) || !Number.isInteger(end.value) || start.value < 0 || end.value < start.value) { error.value = '请填写有效的起止楼号'; return; }
  try { await initializeAnchors(start.value, end.value, undefined, maxChars.value); }
  catch (e) { error.value = e instanceof Error ? e.message : String(e); }
}
</script>
<template>
  <section class="anchors-page" ref="page">
    <div class="anchor-title">
      <div><h2>重点提示</h2><small>本次注入约 {{ estimate(total) }} tokens</small></div>
      <button type="button" @click="toggleTool('manage')" :aria-pressed="tool==='manage'"><Icon name="settings" /> 管理</button>
    </div>
    <label v-if="!anchors.data.enabled && tool!=='manage'" class="enable"><input v-model="anchors.data.enabled" :disabled="busy" type="checkbox" @change="save">启用重点提示</label>
    <p v-if="tool==='preview'">实际准备发送：{{ total.length }} 字符 · 估算 {{ estimate(total) }} tokens（不含酒馆模板，模型分词可能不同）</p>
    <p v-if="error || anchors.error" role="alert">{{ error || anchors.error }}</p>
    <button v-if="anchors.pending.length" type="button" @click="anchors.reviewOpen = true">审核 {{ anchors.pending.length }} 项更新</button>
    <nav class="modules" aria-label="重点分类">
      <button v-for="[id,label,icon] in tabs" :key="id" type="button" :aria-pressed="!tool && selectedModule===id" @click="switchModule(id)">
        <Icon :name="icon" :size="20" />{{ label }}
      </button>
    </nav>
    <div v-show="tool==='manage'" class="sheet">
    <p>独立于普通摘要和向量召回。勾选＝启用／向正文显示；取消显示不会删除记录。</p>
    <fieldset :disabled="busy">
      <label><input v-model="anchors.data.enabled" type="checkbox" @change="save">启用重点提示</label>
      <label><input v-model="anchors.data.display" type="checkbox" @change="save">向正文发送重点提示</label>
      <label><input v-model="anchors.data.updating" type="checkbox" @change="save">随摘要更新重点提示</label>
      <label v-if="anchors.data.cognition?.enabled"><input v-model="anchors.data.cognition.display" type="checkbox" @change="save">向正文显示角色认知与进度</label>
      <label v-for="m in MODULES" :key="m"><input v-model="anchors.data.modules[m]" type="checkbox" @change="save">向正文显示{{ LABELS[m] }}</label>
    </fieldset>
    </div>
    <div v-show="tool==='history'" class="sheet"><h3>从已校对摘要初始化／补充</h3>
      <p>优先读取完整覆盖所选楼层的最高层总结，其余用单楼摘要补齐，不重复发送。按历史文本总量分批，不限制条数；每批连同累积重点和规则一起请求。全部完成后统一审核。</p>
      <p>切换插件页或关闭面板不会停止任务。失败／停止后可续跑，已完成批次不重复请求；未完成批次重试仍会产生费用。刷新酒馆页面会丢失临时进度和待审核提案。</p>
      <label>起始楼 <input v-model.number="start" type="number" min="0" :disabled="busy"></label>
      <label>结束楼 <input v-model.number="end" type="number" min="0" :disabled="busy"></label>
      <label>每批历史字符上限 <input v-model.number="maxChars" type="number" min="1000" max="60000" step="1000" :disabled="busy"></label>
      <p>此上限包含历史文本及其楼号标记，不包含额外的规则和累积重点，也不是 token 数或模型上下文保证。</p>
      <p v-if="historyPlan.error" role="alert">{{ historyPlan.error }}</p>
      <p v-else>预计 {{ historyPlan.count }} 批：{{ historyPlan.summaries }} 条总结 + {{ historyPlan.leaves }} 条单楼摘要，历史文本合计 {{ historyPlan.chars }} 字符。</p>
      <button type="button" :disabled="busy || !anchors.data.enabled || !!historyPlan.error || !historyPlan.count" @click="initialize">{{ resumeSelected ? '继续初始化（保留已完成批次）' : '调用 API 补充重点（新任务）' }}</button>
      <button v-if="anchors.running" type="button" @click="stopAnchorInitialization">停止</button>
      <button v-if="sameTask && anchorInitialization.canResume" type="button" :disabled="busy" @click="discardAnchorInitialization(); error = ''">清除本次临时进度</button>
      <template v-if="sameTask">
        <p>范围 #{{ anchorInitialization.start }}–#{{ anchorInitialization.end }}：{{ anchorInitialization.status }} · 已完成 {{ anchorInitialization.done }}/{{ anchorInitialization.total }} 批</p>
        <p v-if="anchorInitialization.error" role="alert">{{ anchorInitialization.error }}</p>
        <details v-if="anchorInitialization.error && anchorInitialization.raw"><summary>失败批次的 API 返回（仅本次会话）</summary><pre>{{ anchorInitialization.raw }}</pre></details>
      </template>
    </div>
    <section v-show="!tool" class="sheet">
    <h3 class="module-title">{{ LABELS[selectedModule] }}<small>≈ {{ estimate(parts[selectedModule]) }} tokens</small></h3>
    <CognitionPanel v-show="selectedModule==='cognition'" :key="anchors.chatId" :entries="entries" :busy="busy" />
    <fieldset v-if="selectedModule!=='cognition'" class="add-field" :disabled="busy">
      <select v-if="selectedModule === 'relationship_status' || selectedModule === 'current_scene'" v-model="selectedKey"><option v-for="k in fixedKeys" :key="k" :value="k">{{ FIELDS[k] }}</option></select>
      <button type="button" @click="add">＋ 填写</button>
    </fieldset>
    <ModalMask :open="!!edit" @close="edit = null">
    <fieldset v-if="edit" class="anchor-dialog" role="dialog" aria-modal="true" aria-label="编辑重点记录" :disabled="busy"><legend>编辑（空值不发送；权限保持不变）</legend>
      <p v-if="error" role="alert">{{ error }}</p>
      <label>剧情日期 <input v-model="edit.date"></label>
      <label v-if="edit.module === 'long_term_timeline'">插入位置 <select v-model="insertion"><option value="__keep">保持当前位置</option><option value="__start">最前</option><option value="__end">最后</option><option v-for="e in ordered('long_term_timeline').filter(x => x.id !== edit?.id)" :key="e.id" :value="e.id">在 {{ e.date }} {{ e.value }} 之后</option></select></label>
      <select v-if="ENUMS[edit.key] && edit.value !== null" v-model="edit.value" aria-label="重点内容"><option v-if="!ENUMS[edit.key].includes(edit.value)" :value="edit.value">{{ edit.value || '空' }}（当前值）</option><option v-for="v in ENUMS[edit.key]" :key="v">{{ v }}</option></select>
      <textarea v-else-if="edit.value !== null" v-model="edit.value" rows="4" aria-label="重点内容" />
      <p v-else>空值</p>
      <label>来源时间线 <select v-model="edit.ref"><option :value="undefined">未建立引用</option><option v-for="e in entries.filter(x => x.module === 'long_term_timeline')" :key="e.id" :value="e.id">{{ e.date }} {{ e.value }}</option></select></label>
      <button type="button" @click="edit.value = edit.value === null ? '' : null">{{ edit.value === null ? '填写内容' : '清空' }}</button>
      <button type="button" @click="commit">保存</button><button type="button" @click="edit = null">取消</button>
    </fieldset>
    </ModalMask>
    <ModalMask :open="!!linked" @close="linked = null">
    <fieldset v-if="linked" class="anchor-dialog" role="dialog" aria-modal="true" aria-label="关联状态显示设置" :disabled="busy"><legend>选择仍要向正文显示的关联状态</legend>
      <p>将隐藏：{{ linked.value }}。以下未勾选项也会隐藏，来源仍保留。</p>
      <label v-for="e in linkedEntries" :key="e.id"><input v-model="keep" type="checkbox" :value="e.id">向正文显示 {{ e.actor ? heading(e) : FIELDS[e.key] || e.key }}：{{ e.value }}</label>
      <button type="button" @click="applyLinked">确认显示选择</button><button type="button" @click="linked = null">取消</button>
    </fieldset>
    </ModalMask>
    <ModalMask :open="!!deleteTarget" @close="deleteTarget = null">
    <fieldset v-if="deleteTarget" class="anchor-dialog" role="dialog" aria-modal="true" aria-label="删除重点记录" :disabled="busy"><legend>删除重点记录？</legend><p>{{ deleteTarget.value }}。普通摘要不变；引用它的状态值保留，引用解除。</p><button type="button" @click="remove">确认删除</button><button type="button" @click="deleteTarget = null">取消</button></fieldset>
    </ModalMask>
    <section v-for="m in MODULES" :key="m" v-show="selectedModule===m">
      <p v-if="!ordered(m).length">暂无记录</p>
      <article v-for="e in ordered(m)" :key="e.id">
        <strong>{{ FIELDS[e.key] || LABELS[e.module] }}</strong><small>{{ e.date }}</small><p>{{ e.value ?? '空（不发送）' }}</p>
        <div class="record-tools">
          <button type="button" :disabled="busy" @click="error = ''; edit = { ...e }; insertion = '__keep'"><Icon name="edit" /> 编辑</button>
          <details><summary>{{ policy(anchors.data,e).visible ? '显示' : '隐藏' }} · {{ {AUTO:'自动',LOCKED:'锁定',SUGGEST:'审核'}[policy(anchors.data,e).control] }} · 更多</summary>
        <fieldset :disabled="busy">
          <label><input type="checkbox" :checked="policy(anchors.data, e).visible" @change="display(e, ($event.target as HTMLInputElement).checked)">向正文显示</label>
          <select :value="policy(anchors.data, e).control" aria-label="修改权限" @change="setting(e, ($event.target as HTMLSelectElement).value as Control, policy(anchors.data, e).visible)"><option value="SUGGEST">SUGGEST · 审核后更新</option><option value="AUTO">AUTO · 自动更新</option><option value="LOCKED">LOCKED · 仅手动修改</option></select>
          <button type="button" @click="deleteTarget = e">删除</button>
          <template v-if="m === 'long_term_timeline'"><button type="button" @click="move(e, -1)">上移</button><button type="button" @click="move(e, 1)">下移</button></template>
        </fieldset>
        <details><summary>来源与引用</summary><p>引用：{{ e.ref || '无' }}{{ e.ref && !entries.some(x => x.id === e.ref) ? '（来源已失效）' : '' }}</p><p v-for="s in anchors.data.events.filter(x => x.entry.id === e.id).at(-1)?.sources ?? []" :key="s.id">{{ s.id.startsWith('input:') ? '用户原文' : '摘要' }}来源 #{{ s.floor }} · {{ s.id }}</p></details>
          </details>
        </div>
      </article>
    </section>
    </section>
    <details v-if="orphaned.length"><summary>{{ orphaned.length }} 项手工／锁定记录的来源已变化</summary><p>这些记录未自动撤销。请检查当前内容；不需要时手动删除。</p><p v-for="e in orphaned" :key="e.id">{{ e.entry.actor ? heading(e.entry) : FIELDS[e.entry.key] || e.entry.id }}：{{ e.entry.value }}</p></details>
    <section v-if="tool==='preview'" class="sheet"><h3>本次重点注入预览</h3><pre>{{ total || '未注入' }}</pre></section>
    <footer>
      <button type="button" :aria-pressed="tool==='history'" @click="toggleTool('history')"><Icon name="history" />{{ anchors.running ? '进度' : '补历史' }}</button>
      <button type="button" :aria-pressed="tool==='preview'" @click="toggleTool('preview')"><Icon name="eye" />注入预览</button>
      <button type="button" :aria-pressed="tool==='manage'" @click="toggleTool('manage')"><Icon name="settings" />显示设置</button>
    </footer>
  </section>
</template>
<style scoped>
.anchors-page { padding:16px; } fieldset { border:1px solid var(--bbs-line); border-radius:10px; padding:12px; margin:12px 0; display:flex; flex-wrap:wrap; gap:10px; min-width:0; } label { display:flex; align-items:center; gap:6px; flex-wrap:wrap; } article { border-top:1px solid var(--bbs-line); padding:12px 0; overflow-wrap:anywhere; } p,pre { white-space:pre-wrap; overflow-wrap:anywhere; } textarea { width:100%; box-sizing:border-box; } select,input { max-width:100%; } button { padding:6px 10px; } small { margin-left:8px; } input[type=number] { width:90px; }
button,select,textarea,input:not([type=checkbox]) { background:var(--bbs-surface-2); color:var(--bbs-ink); border:1px solid var(--bbs-line); border-radius:6px; padding:7px; }
.anchor-dialog { box-sizing:border-box; width:min(640px,94vw); max-height:82vh; max-height:82dvh; overflow-y:auto; overscroll-behavior:contain; background:var(--bbs-surface); color:var(--bbs-ink); padding:18px; margin:0; box-shadow:0 12px 40px #0003; }
.anchor-dialog legend { background:var(--bbs-surface); padding:4px 8px; border-radius:6px; }
.anchor-dialog label,.anchor-dialog p { width:100%; }
.anchor-dialog select { min-width:0; width:100%; }
.anchor-dialog textarea { min-height:160px; resize:vertical; }
.anchors-page { padding:12px; --tone:color-mix(in srgb,var(--bbs-accent) 80%,var(--bbs-ink)); }
.anchor-title,.module-title,footer,.record-tools {display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.anchor-title h2 {font-size:21px;margin:0}
.anchor-title small,.module-title small {font-weight:400;font-size:12px;margin:0;color:var(--bbs-ink-soft)}
.anchors-page button {min-height:40px;display:inline-flex;align-items:center;justify-content:center;gap:5px}
.modules {position:sticky;top:0;z-index:1;background:var(--bbs-bg);backdrop-filter:blur(18px);border-radius:14px;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:3px;margin:14px 0}
.modules button,footer button,.record-tools>button {background:transparent;border:1px solid transparent;padding:4px;color:var(--bbs-ink-soft);font-size:13px}
.modules button {flex-direction:column;min-height:62px;border-radius:13px}
.modules button:nth-child(2),.modules button:nth-child(5) {--tone:color-mix(in srgb,#9181b4 65%,var(--bbs-ink))}
.modules button:nth-child(3) {--tone:var(--bbs-ink-soft)}
.anchors-page button[aria-pressed=true] {color:var(--tone);font-weight:650;background:var(--bbs-surface);border-color:var(--bbs-line-strong);box-shadow:0 3px 9px #243c6110}
.sheet {background:var(--bbs-surface);border:1px solid var(--bbs-line);border-radius:16px;padding:14px;margin:10px 0;overflow-wrap:anywhere;backdrop-filter:blur(14px)}
.sheet h3 {margin:0 0 8px;font-size:16px}
.module-title {background:var(--bbs-accent-soft);margin:-14px -14px 0!important;padding:14px;border-radius:16px 16px 0 0}
.sheet article strong,.record-tools>button {color:var(--tone)}
.sheet article p {margin:6px 0;line-height:1.65}
.record-tools {align-items:start;flex-direction:row-reverse}
.record-tools details[open] {width:100%}
.record-tools summary {min-height:40px;padding:9px 0;color:var(--bbs-ink-soft);font-size:13px}
.add-field {border:0;padding:0;justify-content:space-between}
.enable {padding:10px 0}
footer {z-index:1;position:sticky;bottom:0;border-top:1px solid var(--bbs-line);background:var(--bbs-surface);backdrop-filter:blur(16px);border-radius:12px;padding:4px;gap:0}
@media(max-width:370px){footer button {font-size:12px;gap:2px}.anchors-page{padding:8px}}
</style>
