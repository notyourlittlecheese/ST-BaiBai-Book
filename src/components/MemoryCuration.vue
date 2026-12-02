<script setup lang="ts">
import { ref, shallowRef, computed } from 'vue';
import ModalMask from './ModalMask.vue';
import { exportCuration, previewCuration, applyCuration, restoreCuration, downloadCurationBackup } from '@/memory/curation';
import { toast } from '@/st/toast';
const open = ref(false);
const raw = ref('');
const error = ref('');
const preview = shallowRef<ReturnType<typeof previewCuration> | null>(null);
const fileName = ref('');
const busy = ref(false);
const pasteMode = ref(false);
const acknowledged = ref(false);
const page = ref(0);
const expanded = ref<number | null>(null);
const visibleChanges = computed(() => preview.value?.changes.slice(page.value * 10, page.value * 10 + 10) ?? []);
let fileRaw = '';
const restoreOpen = ref(false);
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function exportFile() {
  try { download(JSON.stringify(exportCuration(), null, 2), '柏宝书-全部记忆-可回写.json'); toast('已导出；刷新或重复导出不影响回写，整理期间请暂停修改聊天和记忆', 'info'); }
  catch (e) { toast(e instanceof Error ? e.message : String(e), 'error'); }
}
async function load(event: Event) {
  const input = event.target as HTMLInputElement; const file = input.files?.[0];
  if (!file) return;
  busy.value = true; preview.value = null; error.value = ''; fileRaw = ''; raw.value = ''; fileName.value = ''; pasteMode.value = false;
  try {
    if (file.size > 30 * 1024 * 1024) throw new Error('文件超过 30MB，请确认选择的是记忆 JSON');
    fileRaw = await file.text(); fileName.value = `${file.name}（${Math.ceil(file.size / 1024)} KB）`;
    await new Promise(resolve => setTimeout(resolve, 0));
    inspect();
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); }
  finally { input.value = ''; busy.value = false; }
}
function inspect() {
  preview.value = null; error.value = ''; acknowledged.value = false; page.value = 0; expanded.value = null;
  try { preview.value = previewCuration(pasteMode.value ? raw.value : fileRaw); }
  catch (e) { error.value = e instanceof Error ? e.message : String(e); }
}
function apply() {
  if (!preview.value) return;
  try {
    const before = preview.value.beforeTokens;
    const after = applyCuration(preview.value);
    open.value = false; preview.value = null; raw.value = ''; fileRaw = ''; fileName.value = '';
    toast(`已回写。历史/当前档案/重点注入估算：${before} → ${after} tokens（不含向量与酒馆正文）`, 'success');
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); preview.value = null; }
}
function restore() {
  try { restoreCuration(); restoreOpen.value = false; toast('已恢复整理前备份', 'success'); }
  catch (e) { toast(e instanceof Error ? e.message : String(e), 'error'); }
}
function backup() {
  try { download(downloadCurationBackup(), '柏宝书-整理前恢复资料.json'); }
  catch (e) { toast(e instanceof Error ? e.message : String(e), 'error'); }
}
</script>
<template>
  <details class="bbs-curation">
    <summary>全部记忆 · AI 精简与回写</summary>
    <p>导出带编号 JSON，交给 AI 按文件内规则精简，再导入预览并确认覆盖。保留所有记录和字段，移出当前档案/隐藏重点请设 keep=false。摘要只精简，不删除历史。</p>
    <p>包含摘要、各级总结、当前档案与四个重点模块；共享变量模板只读。回写前自动备份，后续新剧情可继续更新整理后的档案。</p>
    <div class="actions">
      <button class="bbs-btn" @click="exportFile">导出可回写 JSON</button>
      <button class="bbs-btn" @click="open = true; preview = null; error = ''">导入精简文件</button>
      <button class="bbs-btn" @click="restoreOpen = true">恢复上次整理</button>
      <button class="bbs-btn" @click="backup">下载整理前备份</button>
    </div>
  </details>
  <ModalMask :open="open" @close="open = false">
    <div class="bbs-modal curation-dialog" role="dialog" aria-modal="true" aria-label="精简记忆导入预览">
      <h3>导入精简后的完整 JSON</h3>
      <input type="file" :disabled="busy" accept=".json,application/json" aria-label="选择精简后的 JSON" @change="load" />
      <p v-if="fileName">{{ fileName }}（全文不载入输入框）</p>
      <p v-if="busy">正在检查文件…</p>
      <button class="bbs-btn" :disabled="busy" @click="pasteMode = !pasteMode; preview = null">{{ pasteMode ? '返回文件模式' : '改用粘贴（大文件建议选择文件）' }}</button>
      <textarea v-if="pasteMode" v-model="raw" class="bbs-input" rows="6" placeholder="粘贴完整 JSON" aria-label="精简后的完整 JSON" @input="preview = null" />
      <button class="bbs-btn" :disabled="busy" @click="inspect">检查并预览</button>
      <p v-if="error" class="error">{{ error }}</p>
      <template v-if="preview">
        <p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p>
        <label v-if="preview.warnings.length"><input v-model="acknowledged" type="checkbox" /> 我已核对旧版文件，保留本次覆盖操作</label>
        <p>{{ preview.changes.length }} 条变化。确认后整体回写，不会调用摘要 API；已开启的向量索引会更新，可能产生 embedding 费用。当前历史/档案/重点注入约 {{ preview.beforeTokens }} tokens；写入后显示新估算。</p>
        <p>移出当前档案不会清除旧摘要中的提及。精简各级总结时，请检查下层摘要与上层总结是否仍一致。回写不会修改聊天正文。</p>
        <div v-for="change in visibleChanges" :key="change.index">
          <button class="bbs-btn" @click="expanded = expanded === change.index ? null : change.index">{{ change.label }} · {{ change.excluded ? '移出当前档案 / 隐藏重点' : '替换值' }} · 展开/收起</button>
          <template v-if="expanded === change.index">
          <strong>原值</strong><pre>{{ change.before }}</pre>
          <strong>{{ change.excluded ? '保留内容（不再作为当前档案/可见重点）' : '新值' }}</strong><pre>{{ change.after }}</pre>
          </template>
        </div>
        <div v-if="preview.changes.length > 10" class="actions">
          <button class="bbs-btn" :disabled="page === 0" @click="page--; expanded = null">上一页</button>
          <span>{{ page + 1 }} / {{ Math.ceil(preview.changes.length / 10) }}</span>
          <button class="bbs-btn" :disabled="(page + 1) * 10 >= preview.changes.length" @click="page++; expanded = null">下一页</button>
        </div>
        <button class="bbs-btn bbs-btn-primary" :disabled="!preview.changes.length || (preview.warnings.length > 0 && !acknowledged)" @click="apply">确认全部变化并回写</button>
      </template>
      <button class="bbs-btn" @click="open = false">取消</button>
    </div>
  </ModalMask>
  <ModalMask :open="restoreOpen" @close="restoreOpen = false">
    <div class="bbs-modal curation-dialog" role="dialog" aria-modal="true" aria-label="恢复整理前备份">
      <p>恢复上次整理前的摘要、档案与重点。整理后若已有新剧情或编辑，会阻止恢复，以免覆盖新内容。</p>
      <button class="bbs-btn" @click="restore">确认恢复</button>
      <button class="bbs-btn" @click="restoreOpen = false">取消</button>
    </div>
  </ModalMask>
</template>
<style scoped>
.bbs-curation { margin: 12px 0; padding: 12px; border: 1px solid var(--bbs-line); border-radius: 12px; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.curation-dialog { max-height: 82dvh; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; padding: 8px; border: 1px solid var(--bbs-line); }
.error { color: var(--bbs-danger, #b35b7b); }
</style>
