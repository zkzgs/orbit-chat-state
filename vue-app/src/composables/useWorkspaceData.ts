import { useWorkspaceStore } from '../stores/workspace'
import { useInterfaceStore } from '../stores/interface'
import { useImageGenerationStore } from '../stores/image-generation'
import { useChatStore } from '../stores/chat'
import { useSettingsStore } from '../stores/settings'
import { usePromptTemplatesStore } from '../stores/prompt-templates'
import { useHistoryStore } from '../stores/history'
import { downloadFile } from '../utils/files'
import { workspaceArchive } from '../storage/archive'
import { outputImageIds } from '../storage/workspace-archive.js'
import { errorMessage, formatExportTimestamp } from '../utils/format'
import { createDefaultSettings } from '../constants/workspace'
import { migrateRetryLimits } from '../storage/state'
import {
  saveState,
  createInitialState,
  normalizeFavoriteFolders,
} from '../storage/state'
import { clearProxyUrlHistory } from '../storage/proxy-url-history'
import { clearWebSearchUrlHistory } from '../storage/web-search-url-history'
import {
  collectImageIds,
  combineNamedRecords,
  combineRecords,
  mergeFolders,
  mergeImages,
} from '../storage/transfer'
import type { DataScope, WorkspaceExport } from '../types/models'
import { remapAgentMessage } from '../api/image-agent.js'
import { chatDocuments } from '../api/chat-files.js'
import {
  clearChatDrafts,
  clearImagePromptDraft,
} from '../storage/input-drafts.js'
import { imageStorage } from '../storage/database'

const scopeLabels: Record<DataScope, string> = {
  chat: '对话工作区',
  image: '生图工作区',
  workspace: '全部工作区',
  config: '配置',
  all: '全部数据',
  'chat-config': '对话、配置',
  'image-config': '生图、配置',
}
const exportFilePrefixes: Record<DataScope, string> = {
  chat: 'orbit-chat-workspace',
  image: 'orbit-image-workspace',
  workspace: 'orbit-workspace',
  config: 'orbit-config',
  all: 'orbit-all-data',
  'chat-config': 'orbit-chat-config',
  'image-config': 'orbit-image-config',
}

// 导入时遇到“声称有本地文件、实际取不到”的坏记录（例如生图/视频没下载成功），
// 不再让整批导入失败：找出这些记录并跳过，同时清掉各处的引用。
async function missingImportedAssetIds(
  images: { id: string; src?: string; hasBlob?: boolean; type?: string }[],
) {
  const missing = new Set<string>()
  for (const image of images) {
    if (image.type && image.type !== 'image') continue
    const src = image.src || ''
    // 内联 data: 会在保存时解码成文件，不算缺失。
    if (src.startsWith('data:')) continue
    let assetId = ''
    if (src.startsWith('orbit-image:')) assetId = src.slice('orbit-image:'.length)
    else if (image.hasBlob) assetId = image.id
    if (!assetId) continue
    if (!(await imageStorage.hasAsset(assetId))) missing.add(image.id)
  }
  return missing
}

function dropImagesFromWorkspace(
  workspace: ReturnType<typeof useWorkspaceStore>,
  ids: Set<string>,
) {
  if (!ids.size) return 0
  const hadImages = new Map(
    workspace.batches.map((batch) => [batch.id, batch.imageIds.length > 0]),
  )
  workspace.images = workspace.images.filter((image) => !ids.has(image.id))
  workspace.batches = workspace.batches
    .map((batch) => ({
      ...batch,
      imageIds: batch.imageIds.filter((id) => !ids.has(id)),
      referenceImageIds: batch.referenceImageIds.filter((id) => !ids.has(id)),
    }))
    // 整批都指向缺失文件时, 连这条空历史一起移除。
    .filter((batch) => !(hadImages.get(batch.id) && !batch.imageIds.length))
  workspace.tasks = workspace.tasks.map((task) => ({
    ...task,
    referenceImageIds: task.referenceImageIds.filter((id) => !ids.has(id)),
  }))
  for (const conversation of workspace.state.conversations)
    for (const message of conversation.messages) {
      message.imageIds = message.imageIds.filter((id) => !ids.has(id))
      if (message.mentionImageIds)
        message.mentionImageIds = message.mentionImageIds.filter(
          (id) => !ids.has(id),
        )
      for (const step of message.steps || [])
        if (step.imageIds)
          step.imageIds = step.imageIds.filter((id) => !ids.has(id))
    }
  for (const folder of workspace.favoriteFolders)
    if (folder.coverImageId && ids.has(folder.coverImageId))
      folder.coverImageId = null
  for (const template of [
    ...workspace.state.settings.imagePromptTemplates,
    ...workspace.state.settings.imagePolishTemplates,
  ])
    template.referenceImageIds = template.referenceImageIds.filter(
      (id) => !ids.has(id),
    )
  for (const template of workspace.state.settings.imagePromptTemplates)
    if (template.previewImageIds?.length)
      template.previewImageIds = template.previewImageIds.filter(
        (id) => !ids.has(id),
      )
  return ids.size
}

export function useWorkspaceData() {
  const workspace = useWorkspaceStore()
  const ui = useInterfaceStore()
  const image = useImageGenerationStore()
  const chat = useChatStore()
  const importProgress = ui.importProgress
  const exportProgress = ui.exportProgress
  function setImportProgress(
    label: string,
    percent: number,
    indeterminate = false,
  ) {
    Object.assign(importProgress, {
      active: true,
      label,
      percent,
      indeterminate,
    })
  }
  function open(action: 'export' | 'clear') {
    ui.dataScope.action = action
    ui.dataScope.open = true
  }
  async function exportScope(scope: DataScope) {
    if (ui.exporting) return
    if (['config', 'all', 'chat-config', 'image-config'].includes(scope)) {
      const label = scope === 'all' ? '全部数据' : '配置'
      if (
        !window.confirm(
          `导出${label}会包含 API Key、接口地址和模板, 请确认文件保存位置安全`,
        )
      )
        return
    }
    const includeChat = ['chat', 'workspace', 'all', 'chat-config'].includes(
      scope,
    )
    const includeImages = [
      'image',
      'workspace',
      'all',
      'image-config',
    ].includes(scope)
    const includeConfig = [
      'config',
      'all',
      'chat-config',
      'image-config',
    ].includes(scope)
    ui.exporting = true
    Object.assign(exportProgress, {
      active: true,
      label: '正在打包备份',
      percent: 0,
    })
    try {
      await new Promise((resolve) =>
        requestAnimationFrame(() => setTimeout(resolve, 0)),
      )
      await workspace.initialize()
      const conversations = includeChat
        ? workspace.state.conversations.filter(
            (item) => item.messages.length > 0,
          )
        : []
      const imageHistory = includeImages ? workspace.batches : []
      const imageTasks = includeImages ? workspace.tasks : []
      const draftIds: string[] = []
      if (includeImages)
        for (const reference of image.references)
          draftIds.push(
            reference.imageId ||
              (await workspace.saveImage(reference.data, reference.name)),
          )
      const ids = collectImageIds(
        conversations,
        imageHistory,
        imageTasks,
        includeConfig ? workspace.state.settings : undefined,
      )
      draftIds.forEach((id) => ids.add(id))
      if (includeImages)
        workspace.images
          .filter((item) => item.favoriteFolderIds?.length)
          .forEach((item) => ids.add(item.id))
      const outputs = outputImageIds({
        images: workspace.images,
        conversations: workspace.state.conversations,
        imageHistory: workspace.batches,
      })
      const payload: WorkspaceExport = {
        version: 12,
        scope,
        exportedAt: Date.now(),
        contextMode: workspace.state.contextMode,
        activeConversationId: conversations.some(
          (item) => item.id === workspace.state.activeConversationId,
        )
          ? workspace.state.activeConversationId
          : conversations[0]?.id || null,
        conversations,
        images: workspace.images
          .filter((item) => ids.has(item.id))
          .map((item) => ({
            ...item,
            favoriteFolderIds: includeImages
              ? item.favoriteFolderIds || []
              : [],
            origin: outputs.has(item.id) ? 'generated' : 'upload',
          })),
        imageHistory,
        imageTasks,
      }
      if (includeImages) {
        payload.favoriteFolders = workspace.favoriteFolders
        payload.imageDraft = {
          prompt: image.prompt,
          config: image.draftConfig,
          referenceImageIds: draftIds,
        }
      }
      if (includeConfig)
        payload.apiConfig = {
          settings: workspace.state.settings,
          connectionProfiles: workspace.state.connectionProfiles,
          activeConnectionProfiles: workspace.state.activeConnectionProfiles,
          modelCatalog: workspace.modelCatalog,
        }
      downloadFile(
        await workspaceArchive.exportFile(payload, (progress: number) => {
          exportProgress.percent = Math.max(
            exportProgress.percent,
            Math.min(100, Math.round(progress * 100)),
          )
        }),
        'application/zip',
        `${exportFilePrefixes[scope]}-${formatExportTimestamp()}.zip`,
      )
      ui.notify(`${scopeLabels[scope]}已导出`)
    } catch (error) {
      ui.notify(`导出失败: ${errorMessage(error)}`, 'error')
    } finally {
      ui.exporting = false
      exportProgress.active = false
    }
  }
  async function importFile(file?: File) {
    if (!file) return
    if (importProgress.active) return
    setImportProgress('正在读取备份', 0)
    let dispose = async () => {}
    try {
      await workspace.initialize()
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const archive = await workspaceArchive.importFile(
        file,
        (progress: number) =>
          setImportProgress('正在读取备份', Math.round(progress * 60)),
      )
      dispose = archive.dispose
      const incoming = archive.payload as unknown as WorkspaceExport
      setImportProgress('已读取备份, 等待确认', 60, true)
      const scope = [
        'chat',
        'image',
        'workspace',
        'config',
        'all',
        'chat-config',
        'image-config',
      ].includes(incoming.scope)
        ? incoming.scope
        : 'workspace'
      const includeChat = ['chat', 'workspace', 'all', 'chat-config'].includes(
        scope,
      )
      const includeImages = [
        'image',
        'workspace',
        'all',
        'image-config',
      ].includes(scope)
      const includeConfig = [
        'config',
        'all',
        'chat-config',
        'image-config',
      ].includes(scope)
      if (includeConfig && !incoming.apiConfig)
        throw new Error('文件中没有配置')
      if (
        !confirm(
          `导入工作区: ${incoming.conversations?.length || 0} 个对话, ${incoming.imageHistory?.length || 0} 条生图记录?`,
        )
      )
        return
      const input = prompt(
        '请选择导入方式:\n输入 "覆盖" 替换对应范围\n输入 "合并" 保留不同 ID 的项目, 同 ID 使用导入版本',
        '合并',
      )
      if (input === null) return
      const mode = input.trim().toLowerCase()
      if (!['覆盖', '合并', 'overwrite', 'merge'].includes(mode))
        throw new Error('导入方式只能填写 "覆盖" 或 "合并"')
      const merge = ['合并', 'merge'].includes(mode)
      if (includeChat)
        await chatDocuments.restore(incoming.conversations, imageStorage)
      setImportProgress('正在匹配图片内容', 65)
      // 覆盖只移除所选工作区独占的图片, 保留其他工作区和模板的引用
      const preserved = collectImageIds(
        includeChat ? [] : workspace.state.conversations,
        includeImages ? [] : workspace.batches,
        includeImages ? [] : workspace.tasks,
        includeConfig ? undefined : workspace.state.settings,
      )
      if (!includeImages) {
        workspace.imageDraftIds.forEach((id) => preserved.add(id))
        workspace.images
          .filter((item) => item.favoriteFolderIds?.length)
          .forEach((item) => preserved.add(item.id))
      }
      if (!includeChat)
        workspace.chatDraftIds.forEach((id) => preserved.add(id))
      if (!includeConfig)
        workspace.polishDraftIds.forEach((id) => preserved.add(id))
      const sourceImages = incoming.images || []
      if (includeImages && incoming.favoriteFolders) {
        const folders = merge
          ? mergeFolders(workspace.favoriteFolders, incoming.favoriteFolders)
          : null
        workspace.favoriteFolders =
          folders?.folders || normalizeFavoriteFolders(incoming.favoriteFolders)
        if (folders) {
          sourceImages.forEach((item) => {
            item.favoriteFolderIds = folders.remap(item.favoriteFolderIds)
          })
          incoming.imageTasks?.forEach((item) => {
            item.favoriteFolderIds = folders.remap(item.favoriteFolderIds)
          })
        }
      }
      const combined = await mergeImages(
        merge || scope === 'config'
          ? workspace.images
          : workspace.images.filter((item) => preserved.has(item.id)),
        sourceImages,
        (progress) =>
          setImportProgress('正在匹配图片内容', 65 + Math.round(progress * 25)),
        preserved,
      )
      const remap = combined.remap
      const remapRoles = (
        roles?: Record<string, 'first_frame' | 'last_frame'>,
      ) =>
        Object.fromEntries(
          Object.entries(roles || {})
            .map(([id, role]) => [remap([id])[0], role])
            .filter(([id]) => Boolean(id)),
        )
      if (includeImages && incoming.favoriteFolders) {
        for (const source of incoming.favoriteFolders) {
          if (!Object.hasOwn(source, 'coverImageId')) continue
          const target = workspace.favoriteFolders.find(
            (folder) =>
              folder.name.toLocaleLowerCase() ===
              source.name.toLocaleLowerCase(),
          )
          if (target)
            target.coverImageId =
              typeof source.coverImageId === 'string'
                ? remap([source.coverImageId])[0]
                : null
        }
      }
      incoming.conversations?.forEach((item) =>
        item.messages.forEach((message) => {
          message.imageIds = remap(message.imageIds)
          message.mentionImageIds = remap(message.mentionImageIds)
          remapAgentMessage(message, remap)
        }),
      )
      incoming.imageHistory?.forEach((item) => {
        item.imageIds = remap(item.imageIds)
        item.referenceImageIds = remap(item.referenceImageIds)
        item.referenceRoles = remapRoles(item.referenceRoles)
      })
      incoming.imageTasks?.forEach((item) => {
        item.referenceImageIds = remap(item.referenceImageIds)
        item.referenceRoles = remapRoles(item.referenceRoles)
        if (item.status === 'running') {
          item.status = 'error'
          item.detail = '导入的任务无法继续执行'
        }
      })
      if (includeImages && !merge) {
        workspace.generation++
        image.dispose()
      }
      if (includeChat) {
        chat.stopAll()
        if (!merge) chat.resetDraft()
      }
      if (!includeImages) {
        const importedIds = new Set(
          sourceImages.flatMap((item) => remap([item.id])),
        )
        combined.records.forEach((item) => {
          if (importedIds.has(item.id))
            item.favoriteFolderIds = [
              ...(workspace.imageMap.get(item.id)?.favoriteFolderIds || []),
            ]
        })
      }
      workspace.images = combined.records
      if (includeChat) {
        workspace.state.conversations = combineRecords(
          merge ? workspace.state.conversations : [],
          incoming.conversations || [],
        )
        if (!workspace.state.conversations.length)
          workspace.state.conversations = createInitialState().conversations
        workspace.state.activeConversationId =
          workspace.state.conversations.some(
            (item) => item.id === incoming.activeConversationId,
          )
            ? incoming.activeConversationId!
            : workspace.state.conversations[0].id
        if (incoming.contextMode)
          workspace.state.contextMode = incoming.contextMode
      }
      if (includeImages) {
        workspace.batches = combineRecords(
          merge ? workspace.batches : [],
          incoming.imageHistory || [],
        ).sort((a, b) => b.createdAt - a.createdAt)
        workspace.tasks = combineRecords(
          merge ? workspace.tasks : [],
          incoming.imageTasks || [],
        ).sort((a, b) => b.startedAt - a.startedAt)
        if (incoming.imageDraft)
          image.applyConfig(
            incoming.imageDraft.config,
            incoming.imageDraft.prompt,
            remap(incoming.imageDraft.referenceImageIds),
          )
        else if (!merge) {
          image.prompt = ''
          image.references = []
          image.requestType = 'generation'
        }
        useHistoryStore().setLibrary('history')
      }
      if (includeConfig && incoming.apiConfig) {
        const config = incoming.apiConfig
        const settings = config.settings
        if (settings) {
          const old = workspace.state.settings
          const prompts = settings.imagePromptTemplates || []
          const polish = settings.imagePolishTemplates || []
          ;[...prompts, ...polish].forEach((item) => {
            item.referenceImageIds = remap(item.referenceImageIds)
          })
          prompts.forEach((item) => {
            if (item.previewImageIds?.length)
              item.previewImageIds = remap(item.previewImageIds).filter(Boolean)
          })
          const imagePromptTemplates = merge
            ? combineNamedRecords(old.imagePromptTemplates, prompts)
            : prompts
          const imagePolishTemplates = merge
            ? combineNamedRecords(old.imagePolishTemplates, polish)
            : polish
          Object.assign(old, {
            ...(!merge
              ? {
                  deleteRetriedRecordOnSuccess: false,
                  clearInputAfterSubmit: false,
                  alwaysShowRetryButton: false,
                }
              : {}),
            ...migrateRetryLimits(settings),
            imageOptions: { ...old.imageOptions, ...settings.imageOptions },
            imagePromptTemplates,
            imagePolishTemplates,
            activeImagePromptTemplateId: imagePromptTemplates.some(
              (item) => item.id === settings.activeImagePromptTemplateId,
            )
              ? settings.activeImagePromptTemplateId
              : merge &&
                  imagePromptTemplates.some(
                    (item) => item.id === old.activeImagePromptTemplateId,
                  )
                ? old.activeImagePromptTemplateId
                : '',
            activeImagePolishTemplateId: imagePolishTemplates.some(
              (item) => item.id === settings.activeImagePolishTemplateId,
            )
              ? settings.activeImagePolishTemplateId
              : merge &&
                  imagePolishTemplates.some(
                    (item) => item.id === old.activeImagePolishTemplateId,
                  )
                ? old.activeImagePolishTemplateId
                : '',
          })
        }
        for (const kind of ['chat', 'image'] as const) {
          const profiles = config.connectionProfiles?.[kind] || []
          workspace.state.connectionProfiles[kind] = merge
            ? combineNamedRecords(
                workspace.state.connectionProfiles[kind],
                profiles,
              )
            : profiles
          const importedActive = config.activeConnectionProfiles
          const requested =
            importedActive && Object.hasOwn(importedActive, kind)
              ? importedActive[kind] || ''
              : merge
                ? workspace.state.activeConnectionProfiles[kind]
                : ''
          workspace.state.activeConnectionProfiles[kind] =
            workspace.state.connectionProfiles[kind].some(
              (item) => item.id === requested,
            )
              ? requested
              : ''
          const active = workspace.state.connectionProfiles[kind].find(
            (item) =>
              item.id === workspace.state.activeConnectionProfiles[kind],
          )
          const current = workspace.state.settings
          if (
            !(importedActive && Object.hasOwn(importedActive, kind)) &&
            active &&
            (active.baseUrl !==
              current[kind === 'chat' ? 'chatBaseUrl' : 'imageBaseUrl'] ||
              active.apiKey !==
                current[kind === 'chat' ? 'chatApiKey' : 'imageApiKey'])
          )
            workspace.state.activeConnectionProfiles[kind] = ''
          workspace.modelCatalog[kind] = [
            ...new Set(config.modelCatalog?.[kind] || []),
          ]
        }
      }
      await workspace.collectUnusedImages()
      setImportProgress('正在写入本地缓存', 93, true)
      const importedIds = new Set(
        sourceImages.map((image) => remap([image.id])[0]).filter(Boolean),
      )
      const skipped = dropImagesFromWorkspace(
        workspace,
        await missingImportedAssetIds(
          workspace.images.filter((image) => importedIds.has(image.id)),
        ),
      )
      // 备份里可能是相对取文件地址（/v1/videos/{id}/content），
      // 导入时按接口根地址补全，避免本地打开时被解析成 file:///...。
      const baseUrl = workspace.state.settings.imageBaseUrl
      if (/^https?:\/\//i.test(baseUrl || '')) {
        for (const image of workspace.images) {
          if (
            typeof image.src === 'string' &&
            image.src.startsWith('/') &&
            !image.src.startsWith('//')
          ) {
            try {
              image.src = new URL(image.src, baseUrl).href
            } catch {
              /* 保留原地址 */
            }
          }
        }
      }
      if (!(await workspace.saveAllImages()))
        throw new Error('图片未能写入本地缓存, 请重试导入')
      // 全部写完后再次核对：还有声称有本地文件却没落盘的，不能算导入完成。
      const unwritten = await missingImportedAssetIds(
        workspace.images.filter((image) => importedIds.has(image.id)),
      )
      if (unwritten.size)
        throw new Error(
          `还有 ${unwritten.size} 条媒体未写入本地缓存, 请重试导入`,
        )
      saveState(workspace.state)
      useSettingsStore().syncFromWorkspace()
      if (ui.polishOpen) usePromptTemplatesStore().syncPolishFromSettings()
      setImportProgress('导入完成', 100)
      ui.notify(
        `工作区已${merge ? '合并导入' : '覆盖导入'}${skipped ? `，已跳过 ${skipped} 条文件缺失的记录` : ''}`,
      )
    } catch (error) {
      ui.notify(errorMessage(error), 'error')
    } finally {
      if (importProgress.percent >= 100)
        await new Promise((resolve) => window.setTimeout(resolve, 600))
      await dispose()
      Object.assign(importProgress, {
        active: false,
        indeterminate: false,
        label: '',
        percent: 0,
      })
    }
  }
  async function clearScope(scope: DataScope) {
    const details: Partial<Record<DataScope, string>> = {
      chat: '会删除对话及其未被生图工作区引用的图片。',
      image: '会删除生图记录及其未被对话引用的图片。',
      workspace: '会删除对话和生图记录, 保留接口配置。',
      config: '会删除接口配置、模板和模型列表。',
      all: '会删除对话、生图记录、图片缓存、接口配置和模板。',
    }
    const detail =
      details[scope] ||
      '只清除所选范围，保留其他范围及其引用的图片。确认后不可撤销。'
    if (!window.confirm(`清除${scopeLabels[scope]}?\n\n${detail}`)) return
    await workspace.initialize()
    if (['chat', 'workspace', 'all', 'chat-config'].includes(scope)) {
      chat.stopAll()
      chat.resetDraft(true)
      clearChatDrafts()
      const state = createInitialState()
      workspace.state.conversations = state.conversations
      workspace.state.activeConversationId = state.activeConversationId
    }
    if (['image', 'workspace', 'all', 'image-config'].includes(scope)) {
      workspace.generation++
      image.dispose()
      workspace.batches = []
      workspace.tasks = []
      workspace.images = workspace.images.map((item) => ({
        ...item,
        favoriteFolderIds: [],
      }))
      workspace.favoriteFolders = normalizeFavoriteFolders([])
      image.prompt = ''
      clearImagePromptDraft()
      image.references = []
      image.requestType = 'generation'
      ui.details.open = false
      useHistoryStore().setLibrary('history')
    }
    if (['config', 'all', 'chat-config', 'image-config'].includes(scope)) {
      clearProxyUrlHistory()
      clearWebSearchUrlHistory()
      usePromptTemplatesStore().dispose()
      Object.assign(workspace.state.settings, createDefaultSettings())
      workspace.state.connectionProfiles = { chat: [], image: [] }
      workspace.state.activeConnectionProfiles = { chat: '', image: '' }
      workspace.modelCatalog.chat = []
      workspace.modelCatalog.image = []
    }
    if (scope === 'all') {
      const templates = usePromptTemplatesStore()
      templates.polish.references = []
      templates.polish.generationReferences = []
    }
    await workspace.collectUnusedImages()
    await workspace.saveAllImages()
    useSettingsStore().syncFromWorkspace()
    ui.settingsOpen = false
    ui.notify(`${scopeLabels[scope]}已清除`)
  }
  async function choose(scope: DataScope) {
    ui.dataScope.open = false
    if (ui.dataScope.action === 'export') await exportScope(scope)
    else await clearScope(scope)
  }
  return { open, choose, importFile, importProgress, exportProgress }
}
