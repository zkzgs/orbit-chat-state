import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import type {
  ApiKind,
  GenerationBatch,
  GenerationTask,
  ImageConfig,
  ImageRecord,
  StoredImage,
} from '../types/models'
import {
  loadFavoriteFolders,
  loadState,
  saveFavoriteFolders,
  saveState,
} from '../storage/state'
import { imageStorage, readImages, updateImages } from '../storage/database'
import { createId } from '../utils/id'
import { imageSize } from '../utils/image-options'
import { chatDocuments } from '../api/chat-files.js'

export const useWorkspaceStore = defineStore('workspace', () => {
  const state = reactive(loadState())
  const favoriteFolders = ref(loadFavoriteFolders())
  const images = shallowRef<StoredImage[]>([])
  const imageFavoriteFolders = reactive(new Map<string, string[]>())
  const batches = ref<GenerationBatch[]>([])
  const tasks = ref<GenerationTask[]>([])
  // 重试请求时先隐藏旧失败记录, 删除落盘完成前仍保留在内存中以便回滚。
  const suppressedTaskIds = reactive(new Set<string>())
  const imageDraftIds = ref<string[]>([])
  const chatDraftIds = ref<string[]>([])
  const chatFileDraftIds = ref<string[]>([])
  const polishDraftIds = ref<string[]>([])
  // 相对取文件地址 (/v1/videos/{id}/content) 按接口根地址补全，
  // 避免本地打开时被浏览器解析成 file:///...。
  function normalizeMediaSource(src: string) {
    if (
      typeof src === 'string' &&
      src.startsWith('/') &&
      !src.startsWith('//') &&
      /^https?:\/\//i.test(state.settings.imageBaseUrl || '')
    ) {
      try {
        return new URL(src, state.settings.imageBaseUrl).href
      } catch {
        return src
      }
    }
    return src
  }
  // The selected template is an update target, not proof that its saved
  // credentials still match the current connection after a settings-only save.
  function initialModels(kind: ApiKind) {
    const cached = state.settings[`${kind}FetchedModels`]
    if (Array.isArray(cached)) return cached.filter((id) => typeof id === 'string' && id.trim())
    const profile = state.connectionProfiles[kind].find(
      (item) => item.id === state.activeConnectionProfiles[kind],
    )
    return profile &&
      profile.baseUrl.trim() === state.settings[`${kind}BaseUrl`].trim() &&
      profile.apiKey.trim() === state.settings[`${kind}ApiKey`].trim()
      ? [...(profile.models || [])]
      : []
  }
  const modelCatalog = reactive<Record<ApiKind, string[]>>({
    chat: initialModels('chat'),
    image: initialModels('image'),
  })
  const ready = ref(false)
  let initialization: Promise<void> | undefined
  const generation = ref(0)
  const activeConversation = computed(
    () =>
      state.conversations.find(
        (item) => item.id === state.activeConversationId,
      ) || state.conversations[0],
  )
  function discardAbandonedEmptyConversations(
    shouldKeep?: (id: string) => boolean,
  ) {
    const next = state.conversations.filter(
      (item) =>
        item.id === state.activeConversationId ||
        item.messages.length > 0 ||
        shouldKeep?.(item.id),
    )
    if (next.length !== state.conversations.length) state.conversations = next
  }
  const imageMap = computed(
    () => new Map(images.value.map((image) => [image.id, image])),
  )
  watch(
    images,
    (value) => {
      imageFavoriteFolders.clear()
      value.forEach((image) =>
        imageFavoriteFolders.set(image.id, image.favoriteFolderIds || []),
      )
    },
    { immediate: true, flush: 'sync' },
  )
  const imageConfig = computed<ImageConfig>(() => ({
    ...state.settings.imageOptions,
    model: state.settings.imageModel,
    provider: state.settings.imageProvider,
    size: imageSize(state.settings.imageOptions),
    countMode: state.settings.imageCountMode,
    backgroundMode: state.settings.imageBackgroundMode,
    compressReferences: state.settings.compressRequestImages,
    referenceCompressionLimitMb: state.settings.requestImageCompressionLimitMb,
  }))
  let stateSaveTimer: ReturnType<typeof setTimeout> | undefined
  let favoriteSaveTimer: ReturnType<typeof setTimeout> | undefined
  function flushWorkspaceState() {
    if (stateSaveTimer) clearTimeout(stateSaveTimer)
    stateSaveTimer = undefined
    saveState(state)
  }
  function flushFavoriteFolders() {
    if (favoriteSaveTimer) clearTimeout(favoriteSaveTimer)
    favoriteSaveTimer = undefined
    saveFavoriteFolders(favoriteFolders.value)
  }
  function flushWorkspaceStorage() {
    if (stateSaveTimer) flushWorkspaceState()
    if (favoriteSaveTimer) flushFavoriteFolders()
  }
  watch(
    state,
    () => {
      if (stateSaveTimer) return
      stateSaveTimer = setTimeout(flushWorkspaceState, 120)
    },
    { deep: true },
  )
  watch(
    favoriteFolders,
    () => {
      if (favoriteSaveTimer) return
      favoriteSaveTimer = setTimeout(flushFavoriteFolders, 120)
    },
    { deep: true },
  )
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushWorkspaceStorage)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushWorkspaceStorage()
    })
  }
  function batchImages(batch?: GenerationBatch) {
    return (batch?.imageIds || []).flatMap((id) => {
      const image = imageMap.value.get(id)
      return image ? [image] : []
    })
  }
  function messageImages(ids: string[]) {
    return ids.flatMap((id) => {
      const image = imageMap.value.get(id)
      return image ? [image] : []
    })
  }
  function messageBatchImages(message: { steps?: { batchId?: string }[] }) {
    return (message.steps || []).flatMap((step) => {
      if (!step.batchId) return []
      const batch = batches.value.find((item) => item.id === step.batchId)
      return batch ? batchImages(batch) : []
    })
  }
  function setImageFavoriteFolders(id: string, folderIds: string[]) {
    const image = imageMap.value.get(id)
    if (image) image.favoriteFolderIds = folderIds
    imageFavoriteFolders.set(id, folderIds)
  }
  async function persistRecords(
    records: ImageRecord[],
    deleted: string[] = [],
    replace = false,
  ) {
    try {
      const saved = await updateImages(records, deleted, replace)
      const sources = new Map(
        saved
          .filter((record) => record.type === 'image')
          .map((record) => [record.id, record]),
      )
      for (const image of images.value) {
        const record = sources.get(image.id)
        if (record) Object.assign(image, record)
      }
      return true
    } catch {
      /* IndexedDB 禁用时继续使用页面内数据；清理重试旧记录须确认新结果已落盘。 */
      return false
    }
  }
  function initialize(): Promise<void> {
    if (initialization) return initialization
    initialization = (async () => {
      try {
        await readImages((records) => {
          const newImages = records
            .filter(
              (item): item is StoredImage => item.type === 'image',
            )
            .map((image) => ({
              ...image,
              src: normalizeMediaSource(image.src),
            }))
          const newBatches = records.filter(
            (item): item is GenerationBatch => item.type === 'generation-batch',
          )
          const newTasks = records
            .filter(
              (item): item is GenerationTask => item.type === 'generation-task',
            )
            .map((task) =>
              task.status === 'running'
                ? {
                    ...task,
                    status: 'error' as const,
                    finishedAt: Date.now(),
                    detail: '页面刷新后无法确认上次请求结果',
                  }
                : task,
            )
          if (newImages.length) images.value = [...images.value, ...newImages]
          if (newBatches.length)
            batches.value = [...batches.value, ...newBatches].sort(
              (a, b) =>
                b.createdAt - a.createdAt ||
                String(a.id).localeCompare(String(b.id)),
            )
          if (newTasks.length)
            tasks.value = [...tasks.value, ...newTasks].sort(
              (a, b) =>
                b.startedAt - a.startedAt ||
                String(a.id).localeCompare(String(b.id)),
            )
        })
      } catch {
        /* IndexedDB 禁用时保留页面内数据 */
      } finally {
        ready.value = true
      }
    })()
    return initialization
  }
  async function saveImage(
    src: string,
    name: string,
    metadata: Partial<StoredImage> = {},
  ) {
    if (!ready.value) await initialize()
    if (imageStorage.isSource(src)) return src.slice('orbit-image:'.length)
    const current = generation.value
    const fingerprint = await imageStorage.fingerprint(src)
    for (const item of images.value) {
      const key = item.fingerprint || (await imageStorage.fingerprint(item.src))
      item.fingerprint = key
      if (key !== fingerprint) continue
      if (await imageStorage.sameSource(item.src, src)) return item.id
    }
    if (current !== generation.value) return ''
    const image: StoredImage = {
      id: createId(),
      type: 'image',
      src,
      name,
      createdAt: Date.now(),
      fingerprint,
      ...metadata,
    }
    images.value = [...images.value, image]
    if (!(await persistRecords([image])) && current === generation.value)
      imageStorage.retain(image)
    return image.id
  }
  async function collectUnusedImages() {
    if (!ready.value) await initialize()
    await chatDocuments.collect(state.conversations, chatFileDraftIds.value)
    const used = new Set<string>([
      ...imageDraftIds.value,
      ...chatDraftIds.value,
      ...polishDraftIds.value,
    ])
    state.conversations.forEach((item) =>
      item.messages.forEach((message) =>
        [...message.imageIds, ...(message.mentionImageIds || [])].forEach(
          (id) => used.add(id),
        ),
      ),
    )
    batches.value.forEach((item) =>
      [...item.imageIds, ...item.referenceImageIds].forEach((id) =>
        used.add(id),
      ),
    )
    tasks.value.forEach((item) =>
      item.referenceImageIds.forEach((id) => used.add(id)),
    )
    for (const template of state.settings.imagePromptTemplates) {
      template.referenceImageIds.forEach((id) => used.add(id))
      template.previewImageIds?.forEach((id) => used.add(id))
    }
    for (const template of state.settings.imagePolishTemplates)
      template.referenceImageIds.forEach((id) => used.add(id))
    const deleted = images.value
      .filter(
        (image) => !used.has(image.id) && !image.favoriteFolderIds?.length,
      )
      .map((image) => image.id)
    images.value = images.value.filter((image) => !deleted.includes(image.id))
    await persistRecords([], deleted)
  }
  async function saveAllImages() {
    if (!ready.value) await initialize()
    return persistRecords(
      [...images.value, ...batches.value, ...tasks.value],
      [],
      true,
    )
  }
  return {
    state,
    favoriteFolders,
    images,
    batches,
    tasks,
    suppressedTaskIds,
    imageDraftIds,
    chatDraftIds,
    chatFileDraftIds,
    polishDraftIds,
    modelCatalog,
    modelChoices(kind: ApiKind, settings = state.settings) {
      const text = kind === 'chat' ? settings.chatCustomModels : settings.imageCustomModels
      const custom = typeof text === 'string' ? [...new Set(text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))] : []
      return custom.length ? custom : modelCatalog[kind]
    },
    ready,
    generation,
    activeConversation,
    discardAbandonedEmptyConversations,
    imageMap,
    imageFavoriteFolders,
    imageConfig,
    batchImages,
    messageImages,
    messageBatchImages,
    setImageFavoriteFolders,
    persistRecords,
    initialize,
    saveImage,
    collectUnusedImages,
    saveAllImages,
  }
})
