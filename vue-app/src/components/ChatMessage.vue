<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { AgentStep, ChatFile, Message, StoredImage } from '../types/models'
import { renderMarkdown } from '../utils/markdown'
import { errorMessage, formatTime } from '../utils/format'
import { copyText } from '../utils/files'
import { agentStepTitle, agentWaitSeconds } from '../api/image-agent.js'
import { useChatStore } from '../stores/chat'
import { useInterfaceStore } from '../stores/interface'
import { useViewerStore } from '../stores/viewer'
import { useWorkspaceStore } from '../stores/workspace'
import { imageStorage } from '../storage/database'
const props = defineProps<{
  message: Message
  images: StoredImage[]
  streaming?: boolean
}>()
const chat = useChatStore()
const ui = useInterfaceStore()
const viewer = useViewerStore()
const workspace = useWorkspaceStore()
const contentEl = ref<HTMLElement | null>(null)
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
watch(
  () =>
    Boolean(
      props.streaming &&
        props.message.steps?.some(
          (step) => step.type === 'waiting' && !step.endedAt,
        ),
    ),
  (running) => {
    clearInterval(timer)
    timer = undefined
    if (!running) return
    now.value = Date.now()
    timer = setInterval(() => {
      now.value = Date.now()
    }, 1000)
  },
  { immediate: true },
)
const remoteImagesEnabled = computed(
  () =>
    props.message.role === 'assistant' &&
    workspace.state.settings.cacheChatImages !== false,
)
function renderMessageMarkdown(value: string | undefined) {
  return renderMarkdown(value || '', {
    remoteImages: remoteImagesEnabled.value,
  })
}
type RemoteImageState = 'loading' | 'loaded' | 'error'
const REMOTE_IMAGE_LOADING_TEXT = '正在获取图片…'
const REMOTE_IMAGE_ERROR_TEXT = '图片加载失败，点击右上角重试'
function setRemoteImageState(image: HTMLImageElement, state: RemoteImageState) {
  const frame = image.closest<HTMLElement>('.markdown-image-frame')
  if (!frame) return
  frame.classList.toggle('is-loading', state === 'loading')
  frame.classList.toggle('is-loaded', state === 'loaded')
  frame.classList.toggle('is-error', state === 'error')
  const button = frame.querySelector<HTMLButtonElement>('.markdown-image-refresh')
  if (button && !button.classList.contains('is-loading'))
    button.disabled = state === 'loading'
  const status = frame.querySelector<HTMLElement>('.markdown-image-status')
  if (status)
    status.textContent =
      state === 'error'
        ? REMOTE_IMAGE_ERROR_TEXT
        : state === 'loading'
          ? REMOTE_IMAGE_LOADING_TEXT
          : ''
}
function bindRemoteImage(image: HTMLImageElement) {
  if (image.dataset.remoteStateBound) return
  image.dataset.remoteStateBound = '1'
  image.addEventListener('load', () => {
    if (image.dataset.remoteUrl && !image.dataset.remotePlaceholder)
      setRemoteImageState(image, 'loaded')
  })
  image.addEventListener('error', () => {
    if (image.dataset.remoteUrl && !image.dataset.remotePlaceholder)
      setRemoteImageState(image, 'error')
  })
}
function applyRemoteImageSource(
  image: HTMLImageElement,
  src: string,
  failed = false,
) {
  bindRemoteImage(image)
  image.classList.toggle('is-remote-failed', failed)
  delete image.dataset.remotePlaceholder
  if (image.getAttribute('src') === src) {
    if (image.complete)
      setRemoteImageState(image, image.naturalWidth > 0 ? 'loaded' : 'error')
    return
  }
  setRemoteImageState(image, 'loading')
  image.src = src
}
async function hydrateRemoteImages() {
  const root = contentEl.value
  if (!root) return
  const images = Array.from(
    root.querySelectorAll<HTMLImageElement>(
      'img.markdown-inline-image[data-remote-url]',
    ),
  )
  images.forEach(bindRemoteImage)
  await Promise.all(
    images.map(async (image) => {
      const url = image.dataset.remoteUrl
      if (!url) return
      const result = await imageStorage.resolveChatImage(url, { persist: true })
      if (!image.isConnected || image.dataset.remoteUrl !== url) return
      applyRemoteImageSource(image, result.src, Boolean(result.failed))
    }),
  )
}
let unsubscribeChatImages: (() => void) | undefined
onMounted(() => {
  unsubscribeChatImages = imageStorage.subscribeChatImage(({ url, src }: { url: string; src: string }) => {
    const root = contentEl.value
    if (!root) return
    root
      .querySelectorAll<HTMLImageElement>(
        'img.markdown-inline-image[data-remote-url]',
      )
      .forEach((image) => {
        if (image.dataset.remoteUrl !== url) return
        applyRemoteImageSource(image, src, false)
      })
  })
  void hydrateRemoteImages()
})
onUnmounted(() => {
  clearInterval(timer)
  unsubscribeChatImages?.()
})
watch(
  () => [
    props.message.content,
    props.message.reasoning,
    props.message.steps?.map((step) => step.text || '').join('\n'),
    remoteImagesEnabled.value,
  ],
  async () => {
    await nextTick()
    void hydrateRemoteImages()
  },
  { flush: 'post' },
)
const hasSteps = computed(() => Boolean(props.message.steps?.length))
async function handleContentClick(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof Element)) return
  const refresh = target.closest<HTMLButtonElement>('.markdown-image-refresh')
  if (refresh) {
    event.preventDefault()
    event.stopPropagation()
    const url = refresh.dataset.remoteUrl
    if (!url || refresh.disabled) return
    refresh.disabled = true
    refresh.classList.add('is-loading')
    try {
      await imageStorage.refreshChatImage(url, { persist: true })
      ui.notify('图片已更新')
    } catch (error) {
      ui.notify('刷新图片失败：' + errorMessage(error), 'error')
    } finally {
      refresh.disabled = false
      refresh.classList.remove('is-loading')
    }
    return
  }
  const fileCard = target.closest<HTMLElement>('.chat-file[data-file-id]')
  if (fileCard) {
    const file = props.message.files?.find(
      (item) => item.id === fileCard.dataset.fileId,
    )
    if (file) openFilePreview(file)
    return
  }
  if (
    !(target instanceof HTMLImageElement) ||
    !target.classList.contains('markdown-inline-image')
  )
    return
  const content = event.currentTarget as HTMLElement
  const images = Array.from(
    content.querySelectorAll<HTMLImageElement>('.markdown-inline-image'),
  )
  viewer.open(
    images.map((image) => image.dataset.remoteUrl || image.src),
    images.indexOf(target),
  )
}
function openFilePreview(file: ChatFile) {
  if (file.kind === 'text') void ui.openTextPreview(file)
}
async function copy() {
  await copyText(props.message.content)
  ui.notify('已复制到剪贴板')
}
function stepBatch(step: AgentStep) {
  return step.batchId
    ? workspace.batches.find((item) => item.id === step.batchId)
    : undefined
}
function stepImages(step: AgentStep) {
  if (step.batchId) return workspace.batchImages(stepBatch(step))
  return workspace.messageImages(step.imageIds || [])
}
function waitLabel(step: AgentStep) {
  return `${agentStepTitle(step)} · ${agentWaitSeconds(step, now.value)} 秒`
}
const metricsLabel = computed(() => {
  const metrics = props.message.metrics
  if (!workspace.state.settings.showChatMetrics || !metrics) return ''
  const parts: string[] = []
  if (Number.isFinite(metrics.firstTokenMs))
    parts.push(`首字 ${(metrics.firstTokenMs / 1000).toFixed(1)}s`)
  if (metrics.tps > 0) parts.push(`${metrics.tps.toFixed(1)} tok/s`)
  if (Number.isFinite(metrics.durationMs))
    parts.push(`耗时 ${(metrics.durationMs / 1000).toFixed(1)}s`)
  return parts.join(' · ')
})
const metricsTitle = computed(() => {
  const metrics = props.message.metrics
  if (!metrics) return ''
  return `输出约 ${metrics.outputTokens} tokens${metrics.estimated ? '（估算）' : ''} · 总耗时 ${(metrics.durationMs / 1000).toFixed(1)}s`
})
function stepOpen(index: number) {
  return Boolean(props.streaming && index === (props.message.steps?.length || 0) - 1)
}
function openImage(image: StoredImage, index: number, batch = props.images) {
  const found = workspace.batches.find(
    (item) => item.id === image.batchId || item.imageIds.includes(image.id),
  )
  if (found || image.batchId || image.taskId) {
    const task = workspace.tasks.find(
      (item) => item.id === image.taskId || item.batchId === found?.id,
    )
    const batchIndex = found?.imageIds.indexOf(image.id) ?? index
    ui.openDetails(found, task, Math.max(0, batchIndex), image.id)
    return
  }
  viewer.open(
    batch.map((item) => item.src),
    index,
  )
}
function openStepImage(step: AgentStep, image: StoredImage, index: number) {
  openImage(image, index, stepImages(step))
}
</script>
<template>
  <article
    class="message"
    :class="[message.role, { streaming }]"
    :data-message-id="message.id"
  >
    <div class="message-avatar">
      {{ message.role === 'assistant' ? 'O' : 'ME' }}
    </div>
    <div ref="contentEl" class="message-content" @click="handleContentClick">
      <div class="message-meta">
        <span class="message-role">{{
          message.role === 'assistant' ? 'Orbit' : '你'
        }}</span
        ><span class="message-time">{{ formatTime(message.createdAt) }}</span
        ><span
          v-if="metricsLabel"
          class="message-metrics"
          :title="metricsTitle"
          >{{ metricsLabel }}</span
        >
      </div>
      <div v-if="hasSteps" class="message-steps">
        <section
          v-for="(step, index) in message.steps"
          :key="index"
          class="agent-step"
          :class="'agent-step-' + step.type"
        >
          <details
            v-if="step.type === 'thinking'"
            class="message-reasoning"
            :open="stepOpen(index)"
          >
            <summary>{{ agentStepTitle(step) }}</summary>
            <div
              class="message-reasoning-content markdown-body"
              v-html="renderMessageMarkdown(step.text)"
            ></div>
          </details>
          <details
            v-else-if="
              (step.type === 'tool_call' || step.type === 'retry') && step.prompt
            "
            class="message-reasoning"
            :open="stepOpen(index)"
          >
            <summary>{{ agentStepTitle(step) }}</summary>
            <pre class="agent-step-prompt">{{ step.prompt }}</pre>
          </details>
          <div
            v-else-if="step.type === 'tool_call' || step.type === 'retry'"
            class="agent-step-tool"
          >
            <div class="agent-step-label">{{ agentStepTitle(step) }}</div>
          </div>
          <div v-else-if="step.type === 'waiting'" class="agent-step-waiting">
            <span
              v-if="!step.endedAt"
              class="agent-activity-spinner"
              aria-hidden="true"
            ></span>
            <span data-step-waiting>{{ waitLabel(step) }}</span>
          </div>
          <div v-else-if="step.type === 'image'" class="agent-step-image">
            <div class="agent-step-label">{{ agentStepTitle(step) }}</div>
            <div v-if="step.error && !stepImages(step).length" class="message-error">
              {{ step.error }}
            </div>
            <div
              v-else-if="step.batchId && !stepBatch(step)"
              class="message-images"
            >
              <div class="message-image-missing">已删除</div>
            </div>
            <div v-else-if="stepImages(step).length" class="message-images">
              <button
                v-for="(image, imageIndex) in stepImages(step)"
                :key="image.id"
                class="message-image-button"
                aria-label="预览消息图片"
                @click.stop="openStepImage(step, image, imageIndex)"
              >
                <img
                  class="message-image"
                  v-image-source.full="image.src"
                  alt=""
                  :data-image-id="image.id"
                  draggable="false"
                  decoding="async"
                  loading="lazy"
                />
              </button>
            </div>
          </div>
          <div
            v-else-if="step.type === 'summary'"
            class="message-text markdown-body"
            v-html="renderMessageMarkdown(step.text)"
          ></div>
        </section>
      </div>
      <details
        v-else-if="message.reasoning"
        class="message-reasoning"
        :open="streaming"
      >
        <summary>
          {{
            streaming && !message.content
              ? chat.agentActivity?.status || '正在思考'
              : '思考过程'
          }}
        </summary>
        <div
          class="message-reasoning-content markdown-body"
          v-html="renderMessageMarkdown(message.reasoning)"
        ></div>
      </details>
      <div
        v-if="!hasSteps || !message.steps?.some((step) => step.type === 'summary')"
        class="message-text markdown-body"
        v-html="renderMessageMarkdown(message.content)"
      ></div>
      <div v-if="message.sources?.length" class="message-sources">
        <span>来源</span>
        <ol>
          <li v-for="source in message.sources" :key="source.url">
            <a :href="source.url" target="_blank" rel="noopener noreferrer">{{
              source.title || source.url
            }}</a>
          </li>
        </ol>
      </div>
      <div v-if="message.error" class="message-error" role="alert">
        请求失败: {{ message.error }}
      </div>
      <div v-if="message.files?.length" class="chat-files">
        <div
          v-for="file in message.files"
          :key="file.id"
          class="chat-file"
          :class="{
            'is-text': file.kind === 'text',
            'is-previewable': file.kind === 'text',
          }"
          :data-file-id="file.kind === 'text' ? file.id : undefined"
          :role="file.kind === 'text' ? 'button' : undefined"
          :tabindex="file.kind === 'text' ? 0 : undefined"
          @keydown.enter.prevent="openFilePreview(file)"
        >
          <svg
            v-if="file.kind === 'text'"
            class="chat-file-icon"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5M9 13h6M9 17h4" />
          </svg>
          <span v-else>PDF</span
          ><span class="chat-file-name">{{ file.name }}</span>
        </div>
      </div>
      <div class="message-images" v-if="!hasSteps && images.length">
        <button
          v-for="(image, index) in images"
          :key="image.id"
          class="message-image-button"
          aria-label="预览消息图片"
          @click.stop="openImage(image, index)"
        >
          <img
            class="message-image"
            v-image-source.full="image.src"
            alt=""
            :data-image-id="image.id"
            draggable="false"
            decoding="async"
            loading="lazy"
          />
        </button>
      </div>
      <div class="message-actions">
        <button
          v-if="message.role === 'user'"
          class="message-action"
          @click="chat.editMessage(message)"
        >
          修改</button
        ><button class="message-action" @click="copy">复制</button
        ><button class="message-action" @click="chat.deleteMessage(message.id)">
          删除
        </button>
      </div>
    </div>
  </article>
</template>
