<script setup lang="ts">
import { useInterfaceStore } from '../stores/interface'
const ui = useInterfaceStore()
</script>
<template>
  <div
    id="textPreviewBackdrop"
    class="modal-backdrop"
    :hidden="!ui.textPreview.open"
    @click.self="ui.closeTextPreview()"
  >
    <section
      class="settings-modal text-preview-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="textPreviewTitle"
    >
      <header class="modal-header">
        <div>
          <div class="eyebrow">Text attachment</div>
          <h2 id="textPreviewTitle">{{ ui.textPreview.name }}</h2>
        </div>
        <button
          id="closeTextPreview"
          class="icon-button"
          type="button"
          aria-label="关闭文本预览"
          @click="ui.closeTextPreview()"
        >
          ×
        </button>
      </header>
      <div class="text-preview-body">
        <div
          v-if="ui.textPreview.loading || ui.textPreview.error"
          id="textPreviewStatus"
          class="text-preview-status"
          role="status"
        >
          {{ ui.textPreview.loading ? '正在读取…' : ui.textPreview.error }}
        </div>
        <pre
          v-else
          id="textPreviewContent"
          class="text-preview-content"
        >{{ ui.textPreview.content }}</pre>
      </div>
    </section>
  </div>
</template>
