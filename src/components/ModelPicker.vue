<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = defineProps<{ models: string[]; disabled?: boolean }>();
const model = defineModel<string>();
const host = ref<HTMLElement>();
const open = ref(false);
const query = ref('');
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (q ? props.models.filter(m => m.toLowerCase().includes(q)) : props.models).slice(0, 200);
});
function show() {
  if (!open.value) query.value = '';
  open.value = true;
}
function pick(name: string) {
  model.value = name;
  host.value?.querySelector('input')?.blur();
  open.value = false;
}
// Touch keyboards can blur the input before click. Only close on an outside
// interaction, not while tapping or scrolling the results inside the shadow root.
watch(open, (visible, _, cleanup) => {
  if (!visible) return;
  function outside(e: Event) {
    if (host.value && !e.composedPath().includes(host.value)) open.value = false;
  }
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  cleanup(() => {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('focusin', outside, true);
  });
});
watch(() => props.disabled, () => { open.value = false; });
</script>

<template>
  <div ref="host" class="bbs-modal-field" @keydown.esc.stop="open = false">
    <span class="bbs-modal-label">模型</span>
    <div class="model-line">
      <input v-model="model" class="bbs-input" aria-label="模型" :disabled="disabled"
        :placeholder="models.length ? '搜索或输入模型名…' : '模型名，或点右侧拉取'"
        @focus="show" @click="show" @input="query = ($event.target as HTMLInputElement).value; open = true" />
      <button v-if="models.length" class="bbs-icon-mini" type="button" :disabled="disabled" aria-label="展开或收起模型" :aria-expanded="open" @click="open ? open = false : show()">{{ open ? '⌃' : '⌄' }}</button>
      <slot />
    </div>
    <div v-if="open && models.length" class="model-menu">
      <span v-if="!filtered.length">无匹配模型</span>
      <button v-for="m in filtered" :key="m" type="button" :aria-pressed="m === model" @mousedown.prevent @click="pick(m)">{{ m }}</button>
    </div>
  </div>
</template>

<style scoped>
.bbs-modal-field { flex:none; }
.model-line { display:flex; gap:6px; align-items:center; }
.model-line input { flex:1; min-width:0; }
.model-menu { flex:none; max-height:min(220px,32dvh); overflow:auto; overscroll-behavior:contain; background:var(--bbs-surface); border:1px solid var(--bbs-line-strong); border-radius:var(--bbs-radius-sm); padding:4px; }
.model-menu button { display:block; text-align:left; padding:9px; width:100%; min-height:44px; background:transparent; border:none; color:var(--bbs-ink); overflow-wrap:anywhere; font-size:14px; cursor:pointer; }
.model-menu button:hover,.model-menu button[aria-pressed=true] { background:var(--bbs-accent-soft); }
</style>
