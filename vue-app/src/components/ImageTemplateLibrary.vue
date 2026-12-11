<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import PromptScroll from './PromptScroll.vue'
import { usePromptTemplatesStore } from '../stores/prompt-templates'
import { useViewerStore } from '../stores/viewer'
import { useWorkspaceStore } from '../stores/workspace'
import { useInterfaceStore } from '../stores/interface'
import { readReference } from '../utils/images'
import { errorMessage } from '../utils/format'
import type { PromptTemplate } from '../types/models'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()
const workspace = useWorkspaceStore()
const templates = usePromptTemplatesStore()
const viewer = useViewerStore()
const ui = useInterfaceStore()
const list = computed(() => workspace.state.settings.imagePromptTemplates)
const query = ref('')
const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return list.value
  return list.value.filter(
    (template) =>
      template.name.toLowerCase().includes(keyword) ||
      template.prompt.toLowerCase().includes(keyword),
  )
})
const activeId = computed(
  () => workspace.state.settings.activeImagePromptTemplateId,
)
const editingId = ref('')
const editorBusy = ref(false)
const draft = reactive({
  name: '',
  prompt: '',
  referenceImageIds: [] as string[],
  previewImageIds: [] as string[],
})
const editing = computed(
  () => list.value.find((item) => item.id === editingId.value) || null,
)
const draftReferences = computed(() =>
  workspace.messageImages(draft.referenceImageIds),
)
const draftEffects = computed(() => workspace.messageImages(draft.previewImageIds))

function shots(template: PromptTemplate) {
  return templates.effectImages(template)
}
function refs(template: PromptTemplate) {
  return workspace.messageImages(template.referenceImageIds || [])
}
function openShot(template: PromptTemplate, index: number) {
  const images = shots(template)
  if (images.length) viewer.open(images.map((image) => image.src), index)
}
function openReference(template: PromptTemplate, index: number) {
  const images = refs(template)
  if (images.length) viewer.open(images.map((image) => image.src), index)
}
function useTemplate(template: PromptTemplate) {
  void templates.selectPrompt(template.id)
  emit('update:open', false)
}
async function upload(template: PromptTemplate, input: HTMLInputElement) {
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) await templates.addEffectImages(template.id, files)
}
async function removeShot(template: PromptTemplate, imageId: string) {
  await templates.removeEffectImage(template.id, imageId)
}
async function removeTemplate(template: PromptTemplate) {
  await templates.deletePromptById(template.id)
}

function openEditor(template: PromptTemplate) {
  editingId.value = template.id
  draft.name = template.name
  draft.prompt = template.prompt
  draft.referenceImageIds = [...(template.referenceImageIds || [])]
  draft.previewImageIds = [...(template.previewImageIds || [])]
}
function closeEditor() {
  if (editorBusy.value) return
  editingId.value = ''
  void workspace.collectUnusedImages()
}
async function saveEditor() {
  const template = editing.value
  if (!template || editorBusy.value) return
  editorBusy.value = true
  try {
    const ok = await templates.updatePromptTemplate(template.id, draft)
    if (ok) editingId.value = ''
  } finally {
    editorBusy.value = false
  }
}
async function stageFiles(
  files: File[],
  target: 'referenceImageIds' | 'previewImageIds',
  input: HTMLInputElement,
) {
  const picked = Array.from(files || []).filter((file) =>
    file.type.startsWith('image/'),
  )
  input.value = ''
  if (!picked.length || editorBusy.value) return
  const generation = workspace.generation
  editorBusy.value = true
  try {
    for (const file of picked) {
      if (target === 'referenceImageIds' && draft[target].length >= 16) break
      const reference = await readReference(file)
      if (workspace.generation !== generation) break
      const id = await workspace.saveImage(reference.data, reference.name)
      if (workspace.generation !== generation) break
      if (id && !draft[target].includes(id)) draft[target].push(id)
    }
  } catch (error) {
    ui.notify(errorMessage(error), 'error')
  } finally {
    editorBusy.value = false
  }
}
function removeDraftImage(target: 'referenceImageIds' | 'previewImageIds', id: string) {
  draft[target] = draft[target].filter((value) => value !== id)
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (ui.viewer.open || ui.details.open) return
  if (editingId.value) {
    void closeEditor()
    event.stopPropagation()
  } else if (props.open) {
    emit('update:open', false)
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <div
    id="imageTemplateLibraryBackdrop"
    class="modal-backdrop"
    :hidden="!open"
    @click.self="emit('update:open', false)"
  >
    <section
      class="settings-modal template-library-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="templateLibraryTitle"
    >
      <header class="modal-header">
        <div>
          <div class="eyebrow">Templates</div>
          <h2 id="templateLibraryTitle">关键词模板库</h2>
        </div>
        <button
          id="closeTemplateLibrary"
          class="icon-button"
          aria-label="关闭"
          @click="emit('update:open', false)"
        >
          ×
        </button>
      </header>
      <div class="template-library-toolbar-wrap">
        <div class="template-library-toolbar">
          <input
            id="templateLibrarySearch"
            v-model="query"
            type="search"
            placeholder="搜索模板名称或关键词"
            aria-label="搜索模板"
          />
          <small class="template-library-count"
            >{{ filtered.length }} / {{ list.length }}</small
          >
        </div>
      </div>
      <div id="templateLibraryBody" class="template-library-body">
        <p v-if="!list.length" class="template-library-empty">
          还没有关键词模板。先在生图页“另存为”，或在生成记录里“保存为关键词模板”。
        </p>
        <p v-else-if="!filtered.length" class="template-library-empty">
          没有匹配“{{ query.trim() }}”的模板。
        </p>
        <div v-else class="template-library-grid">
          <article
            v-for="template in filtered"
            :key="template.id"
            class="template-library-card"
            :class="{ active: template.id === activeId }"
            :data-template-id="template.id"
          >
            <div class="template-library-media">
              <div
                v-for="(image, index) in shots(template)"
                :key="image.id"
                class="template-library-shot"
                :data-template-image-id="image.id"
              >
                <button
                  class="template-library-shot-open"
                  type="button"
                  :aria-label="`查看效果图 ${index + 1}`"
                  @click="openShot(template, index)"
                >
                  <img
                    v-image-source="image.src"
                    :data-image-id="image.id"
                    alt=""
                    draggable="false"
                    loading="lazy"
                  />
                </button>
                <button
                  class="template-library-shot-remove"
                  type="button"
                  aria-label="删除效果图"
                  @click="removeShot(template, image.id)"
                >
                  ×
                </button>
              </div>
              <label class="template-library-upload">
                <span>＋ 效果图</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  @change="upload(template, $event.target as HTMLInputElement)"
                />
              </label>
            </div>
            <div v-if="refs(template).length" class="template-library-refs">
              <span class="template-library-refs-label"
                >参考图</span
              >
              <div class="template-library-refs-row">
                <button
                  v-for="(image, index) in refs(template)"
                  :key="image.id"
                  class="template-library-ref"
                  type="button"
                  :aria-label="`查看参考图 ${index + 1}`"
                  :data-template-reference-id="image.id"
                  @click="openReference(template, index)"
                >
                  <img
                    v-image-source="image.src"
                    :data-image-id="image.id"
                    alt=""
                    draggable="false"
                    loading="lazy"
                  />
                </button>
              </div>
            </div>
            <div class="template-library-head">
              <strong class="template-library-name">{{ template.name }}</strong>
              <small class="template-library-meta">{{
                template.referenceImageIds.length
                  ? `${template.referenceImageIds.length} 张参考图`
                  : '纯提示词'
              }}</small>
            </div>
            <div
              v-if="template.model"
              class="template-library-model"
              :title="template.model"
            >
              <span>模型</span>{{ template.model }}
            </div>
            <PromptScroll :text="template.prompt" />
            <div class="template-library-actions">
              <button
                type="button"
                class="secondary-button"
                data-template-action="use"
                @click="useTemplate(template)"
              >
                使用
              </button>
              <button
                type="button"
                class="secondary-button"
                data-template-action="edit"
                @click="openEditor(template)"
              >
                编辑
              </button>
              <button
                type="button"
                class="secondary-button profile-delete"
                data-template-action="delete"
                @click="removeTemplate(template)"
              >
                删除
              </button>
            </div>
          </article>
        </div>
      </div>
    </section>
  </div>

  <div
    id="imageTemplateEditorBackdrop"
    class="modal-backdrop"
    :hidden="!editing"
    @click.self="closeEditor()"
  >
    <section
      class="settings-modal template-editor-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="templateEditorTitle"
    >
      <header class="modal-header">
        <div>
          <div class="eyebrow">Edit</div>
          <h2 id="templateEditorTitle">编辑关键词模板</h2>
        </div>
        <button
          id="closeTemplateEditor"
          class="icon-button"
          :disabled="editorBusy"
          aria-label="关闭"
          @click="closeEditor()"
        >
          ×
        </button>
      </header>
      <div class="template-editor-body">
        <label class="field-label">
          名称
          <input
            id="templateEditorName"
            v-model="draft.name"
            type="text"
            maxlength="60"
            placeholder="模板名称"
          />
        </label>
        <label class="field-label">
          关键词
          <textarea
            id="templateEditorPrompt"
            v-model="draft.prompt"
            rows="6"
            placeholder="生成图片用的关键词"
          ></textarea>
        </label>
        <div class="template-editor-section">
          <div class="template-editor-section-head">
            <span>参考图</span>
            <small>使用模板时会追加到生图参考图</small>
          </div>
          <div class="template-editor-media">
            <div
              v-for="(image, index) in draftReferences"
              :key="image.id"
              class="template-library-shot"
              :data-template-editor-reference-id="image.id"
            >
              <button
                class="template-library-shot-open"
                type="button"
                :aria-label="`查看参考图 ${index + 1}`"
                @click="
                  viewer.open(
                    draftReferences.map((item) => item.src),
                    index,
                  )
                "
              >
                <img
                  v-image-source="image.src"
                  :data-image-id="image.id"
                  alt=""
                  draggable="false"
                />
              </button>
              <button
                class="template-library-shot-remove"
                type="button"
                  aria-label="删除参考图"
                  :disabled="editorBusy"
                data-template-editor-remove="reference"
                :data-template-editor-image-id="image.id"
                @click="removeDraftImage('referenceImageIds', image.id)"
              >
                ×
              </button>
            </div>
            <label class="template-library-upload">
              <span>＋ 参考图</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                data-template-editor-upload="reference"
                :disabled="editorBusy"
                @change="
                  stageFiles(
                    Array.from(
                      ($event.target as HTMLInputElement).files || [],
                    ),
                    'referenceImageIds',
                    $event.target as HTMLInputElement,
                  )
                "
              />
            </label>
          </div>
        </div>
        <div class="template-editor-section">
          <div class="template-editor-section-head">
            <span>效果图</span>
            <small>展示在模板卡片上, 方便选前预览</small>
          </div>
          <div class="template-editor-media">
            <div
              v-for="(image, index) in draftEffects"
              :key="image.id"
              class="template-library-shot"
              :data-template-editor-effect-id="image.id"
            >
              <button
                class="template-library-shot-open"
                type="button"
                :aria-label="`查看效果图 ${index + 1}`"
                @click="
                  viewer.open(
                    draftEffects.map((item) => item.src),
                    index,
                  )
                "
              >
                <img
                  v-image-source="image.src"
                  :data-image-id="image.id"
                  alt=""
                  draggable="false"
                />
              </button>
              <button
                class="template-library-shot-remove"
                type="button"
                  aria-label="删除效果图"
                  :disabled="editorBusy"
                data-template-editor-remove="effect"
                :data-template-editor-image-id="image.id"
                @click="removeDraftImage('previewImageIds', image.id)"
              >
                ×
              </button>
            </div>
            <label class="template-library-upload">
              <span>＋ 效果图</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                data-template-editor-upload="effect"
                :disabled="editorBusy"
                @change="
                  stageFiles(
                    Array.from(
                      ($event.target as HTMLInputElement).files || [],
                    ),
                    'previewImageIds',
                    $event.target as HTMLInputElement,
                  )
                "
              />
            </label>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="secondary-button" id="cancelTemplateEditor" type="button" :disabled="editorBusy" @click="closeEditor()">
          取消
        </button>
        <div>
          <button
            class="primary-button"
            id="saveTemplateEditor"
            type="button"
            :disabled="editorBusy"
            @click="saveEditor()"
          >
            保存
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
