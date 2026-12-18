import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'
import type {
  ChatFile,
  GenerationBatch,
  GenerationTask,
  WorkspaceView,
} from '../types/models'
import { chatDocuments } from '../api/chat-files.js'
import { errorMessage } from '../utils/format'

export const useInterfaceStore = defineStore('interface', () => {
  const activeView = ref<WorkspaceView>('chat')
  const sidebarOpen = ref(false)
  const sidebarCollapsed = ref(false)
  function toggleSidebar() {
    if (window.innerWidth <= 780) sidebarOpen.value = !sidebarOpen.value
    else sidebarCollapsed.value = !sidebarCollapsed.value
  }
  const settingsOpen = ref(false)
  const settingsTab = ref('chat')
  const sizeOpen = ref(false)
  const agentImageSettingsOpen = ref(false)
  const polishOpen = ref(false)
  const exporting = ref(false)
  const exportProgress = reactive({
    active: false,
    label: '正在打包备份',
    percent: 0,
  })
  const importProgress = reactive({
    active: false,
    indeterminate: false,
    label: '',
    percent: 0,
  })
  const toast = reactive({
    open: false,
    message: '',
    kind: 'info' as 'info' | 'error' | 'warning',
  })
  const viewer = reactive({ open: false, sources: [] as string[], index: 0 })
  const details = reactive({
    open: false,
    batchId: '',
    taskId: '',
    imageId: '',
    index: 0,
  })
  const favorite = reactive({
    append: false,
    open: false,
    imageIds: [] as string[],
    taskIds: [] as string[],
    selected: [] as string[],
    name: '',
  })
  const favoriteDelete = reactive({
    open: false,
    folderId: '',
    deleteImages: false,
  })
  const audit = reactive({ open: false, content: '' })
  const textPreview = reactive({
    open: false,
    id: '',
    name: '',
    content: '',
    loading: false,
    error: '',
  })
  const dataScope = reactive({
    open: false,
    action: 'export' as 'export' | 'clear',
  })
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function notify(
    message: string,
    kind: 'info' | 'error' | 'warning' = 'info',
  ) {
    clearTimeout(toastTimer)
    Object.assign(toast, { open: true, message, kind })
    if (kind !== 'error')
      toastTimer = setTimeout(() => {
        toast.open = false
      }, 3200)
  }
  function openViewer(sources: string[], index = 0) {
    Object.assign(viewer, { open: true, sources, index })
  }
  function openDetails(
    batch?: GenerationBatch,
    task?: GenerationTask,
    index = 0,
    imageId = '',
  ) {
    // 详情灯箱 z-index 低于图片预览, 预览开着时打开详情会藏在预览后面。
    // 打开详情一律先收起预览, 保证用户看到的是详情本身。
    viewer.open = false
    Object.assign(details, {
      open: true,
      batchId: batch?.id || '',
      taskId: task?.id || batch?.taskId || '',
      index,
      imageId,
    })
  }
  async function openTextPreview(file: ChatFile) {
    Object.assign(textPreview, {
      open: true,
      id: file.id,
      name: file.name,
      content: '',
      loading: true,
      error: '',
    })
    try {
      const content = file.file
        ? await file.file.text()
        : await chatDocuments.readText(file.id)
      if (!textPreview.open || textPreview.id !== file.id) return
      textPreview.content = content
    } catch (error) {
      if (!textPreview.open || textPreview.id !== file.id) return
      textPreview.error = errorMessage(error)
    } finally {
      if (textPreview.open && textPreview.id === file.id)
        textPreview.loading = false
    }
  }
  function closeTextPreview() {
    textPreview.open = false
    textPreview.id = ''
    textPreview.content = ''
    textPreview.error = ''
    textPreview.loading = false
  }
  function closeTopDialog() {
    if (textPreview.open) closeTextPreview()
    else if (favoriteDelete.open) favoriteDelete.open = false
    else if (favorite.open) favorite.open = false
    else if (viewer.open) viewer.open = false
    else if (audit.open) audit.open = false
    else if (details.open) details.open = false
    else if (polishOpen.value) polishOpen.value = false
    else if (sizeOpen.value) sizeOpen.value = false
    else if (agentImageSettingsOpen.value) agentImageSettingsOpen.value = false
    else if (dataScope.open) dataScope.open = false
    else if (settingsOpen.value) settingsOpen.value = false
    else {
      toast.open = false
      sidebarOpen.value = false
    }
  }
  function dispose() {
    clearTimeout(toastTimer)
  }
  return {
    activeView,
    sidebarOpen,
    sidebarCollapsed,
    toggleSidebar,
    settingsOpen,
    settingsTab,
    sizeOpen,
    agentImageSettingsOpen,
    polishOpen,
    exporting,
    exportProgress,
    importProgress,
    toast,
    viewer,
    details,
    favorite,
    favoriteDelete,
    audit,
    dataScope,
    textPreview,
    notify,
    openViewer,
    openDetails,
    openTextPreview,
    closeTextPreview,
    closeTopDialog,
    dispose,
  }
})
