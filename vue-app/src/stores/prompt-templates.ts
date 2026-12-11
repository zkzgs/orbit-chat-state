import { imageStorage } from '../storage/database'
import { defineStore } from 'pinia'
import { nextTick, reactive, watch } from 'vue'
import { useWorkspaceStore } from './workspace'
import { useInterfaceStore } from './interface'
import { useImageGenerationStore } from './image-generation'
import {
  requestChat,
  type ChatRequestMessage,
  type ImagePart,
} from '../api/chat'
import type { PromptTemplate, ReferenceImage } from '../types/models'
import { createId } from '../utils/id'
import { errorMessage } from '../utils/format'
import { prepareReferences, readReference } from '../utils/images'
import {
  remapMentions,
  moveReference as reorderReference,
} from '../utils/references'

export const usePromptTemplatesStore = defineStore('prompt-templates', () => {
  const workspace = useWorkspaceStore()
  const ui = useInterfaceStore()
  const image = useImageGenerationStore()
  const polish = reactive({
    source: '',
    instruction: '',
    result: '',
    status: '尚未生成',
    busy: false,
    useGenerationReferences: false,
    generationReferences: [] as ReferenceImage[],
    references: [] as ReferenceImage[],
  })
  let controller: AbortController | null = null
  watch(
    () =>
      [...polish.references, ...polish.generationReferences]
        .map(
          (item) =>
            item.imageId ||
            (imageStorage.isSource(item.data)
              ? item.data.slice('orbit-image:'.length)
              : ''),
        )
        .filter(Boolean),
    (ids) => {
      workspace.polishDraftIds = ids
    },
    { immediate: true, flush: 'sync' },
  )
  async function referenceIds(references: ReferenceImage[]) {
    const ids: string[] = []
    for (const reference of references) {
      ids.push(
        reference.imageId ||
          (await workspace.saveImage(reference.data, reference.name)),
      )
      reference.imageId = ids[ids.length - 1]
      reference.data = workspace.imageMap.get(reference.imageId)!.src
      reference.file = undefined
    }
    return ids
  }
  function referencesFromIds(ids: string[]) {
    return workspace.messageImages(ids).map((item) => ({
      id: createId(),
      data: item.src,
      name: item.name || '模板参考图',
      imageId: item.id,
    }))
  }
  async function selectPrompt(id: string) {
    workspace.state.settings.activeImagePromptTemplateId = id
    const template = workspace.state.settings.imagePromptTemplates.find(
      (item) => item.id === id,
    )
    if (template) {
      const existing = new Set(
        image.references
          .map((item) => item.imageId)
          .filter((value): value is string => Boolean(value)),
      )
      const additions = template.referenceImageIds.filter(
        (imageId) => !existing.has(imageId) && workspace.imageMap.get(imageId),
      )
      image.prompt = template.prompt
      // 模板参考图直接追加, 不覆盖当前列表, 也不打断已有输入。
      const room = Math.max(0, 16 - image.references.length)
      const appended = additions.slice(0, room)
      if (appended.length)
        image.references = [
          ...image.references,
          ...referencesFromIds(appended),
        ]
      if (additions.length > appended.length)
        ui.notify('参考图最多 16 张，模板图片已部分追加', 'warning')
      await nextTick()
      document.getElementById('imagePrompt')?.focus()
    }
  }
  async function savePromptFromBatch(
    prompt: string,
    referenceImageIds: string[] = [],
    previewImageIds: string[] = [],
    model = '',
  ) {
    const text = prompt.trim()
    if (!text) {
      ui.notify('这条记录没有可保存的关键词', 'error')
      return
    }
    const templates = workspace.state.settings.imagePromptTemplates
    const name = window.prompt(
      '请输入关键词模板名称',
      `关键词模板 ${templates.length + 1}`,
    )
    if (name === null) return
    const cleanName = name.trim()
    if (!cleanName) {
      ui.notify('模板名称不能为空', 'error')
      return
    }
    const existing = templates.find(
      (item) => item.name.toLowerCase() === cleanName.toLowerCase(),
    )
    if (
      existing &&
      !window.confirm(`关键词模板 "${existing.name}" 已存在, 覆盖它吗?`)
    )
      return
    const available = referenceImageIds.filter((imageId) =>
      workspace.imageMap.get(imageId),
    )
    const includeReferences =
      available.length > 0 &&
      window.confirm(
        `这条记录有 ${available.length} 张参考图, 是否一并保存到模板?\n\n选择“取消”只保存关键词。`,
      )
    const effectImages = previewImageIds.filter((imageId) => {
      const image = workspace.imageMap.get(imageId)
      return image && image.mediaType !== 'video'
    })
    const now = Date.now()
    const values = {
      prompt: text,
      referenceImageIds: includeReferences ? available : [],
      previewImageIds: effectImages,
      model: model.trim(),
      updatedAt: now,
    }
    if (existing)
      Object.assign(existing, { ...values, name: cleanName, updatedAt: now })
    else
      templates.push({
        id: createId(),
        name: cleanName,
        createdAt: now,
        ...values,
      })
    await workspace.collectUnusedImages()
    ui.notify(
      `${existing ? '关键词模板已覆盖' : '已保存为关键词模板'}, 可在关键词模板中选择`,
    )
  }
  async function updatePromptTemplate(
    templateId: string,
    values: {
      name: string
      prompt: string
      referenceImageIds: string[]
      previewImageIds: string[]
    },
  ) {
    const templates = workspace.state.settings.imagePromptTemplates
    const template = templates.find((item) => item.id === templateId)
    if (!template) return false
    const name = values.name.trim()
    if (!name) {
      ui.notify('模板名称不能为空', 'error')
      return false
    }
    const prompt = values.prompt.trim()
    if (!prompt) {
      ui.notify('关键词不能为空', 'error')
      return false
    }
    const clash = templates.find(
      (item) =>
        item.id !== templateId &&
        item.name.toLowerCase() === name.toLowerCase(),
    )
    if (clash) {
      ui.notify(`已有同名模板“${clash.name}”`, 'error')
      return false
    }
    const available = (ids: string[]) =>
      ids.filter((id) => workspace.imageMap.get(id))
    Object.assign(template, {
      name,
      prompt,
      referenceImageIds: available(values.referenceImageIds),
      previewImageIds: available(values.previewImageIds),
      updatedAt: Date.now(),
    })
    await workspace.collectUnusedImages()
    ui.notify('关键词模板已保存')
    return true
  }
  function effectImages(template: PromptTemplate) {
    return (template.previewImageIds || []).flatMap((id) => {
      const image = workspace.imageMap.get(id)
      return image && image.mediaType !== 'video' ? [image] : []
    })
  }
  async function addEffectImages(templateId: string, files: File[]) {
    const template = workspace.state.settings.imagePromptTemplates.find(
      (item) => item.id === templateId,
    )
    if (!template) return
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (!images.length) return
    const added: string[] = []
    for (const file of images) {
      const reference = await readReference(file)
      const id = await workspace.saveImage(reference.data, reference.name)
      if (id) added.push(id)
    }
    if (!added.length) return
    template.previewImageIds = [...(template.previewImageIds || []), ...added]
    template.updatedAt = Date.now()
    ui.notify(`已添加 ${added.length} 张效果图`)
  }
  async function removeEffectImage(templateId: string, imageId: string) {
    const template = workspace.state.settings.imagePromptTemplates.find(
      (item) => item.id === templateId,
    )
    if (!template?.previewImageIds?.includes(imageId)) return
    template.previewImageIds = template.previewImageIds.filter(
      (id) => id !== imageId,
    )
    template.updatedAt = Date.now()
    await workspace.collectUnusedImages()
  }
  async function deletePromptById(templateId: string) {
    const template = workspace.state.settings.imagePromptTemplates.find(
      (item) => item.id === templateId,
    )
    if (!template || !confirm(`删除关键词模板“${template.name}”?`)) return
    workspace.state.settings.imagePromptTemplates =
      workspace.state.settings.imagePromptTemplates.filter(
        (item) => item.id !== templateId,
      )
    if (workspace.state.settings.activeImagePromptTemplateId === templateId)
      workspace.state.settings.activeImagePromptTemplateId = ''
    await workspace.collectUnusedImages()
    ui.notify('关键词模板已删除')
  }
  async function savePrompt(update = false) {
    if (!image.prompt.trim()) {
      ui.notify('请先填写生图关键词', 'error')
      return
    }
    const templates = workspace.state.settings.imagePromptTemplates
    const active = templates.find(
      (item) =>
        item.id === workspace.state.settings.activeImagePromptTemplateId,
    )
    if (update && !active) {
      ui.notify('请先选择需要更新的关键词模板', 'error')
      return
    }
    const name = update
      ? active?.name
      : window.prompt(
          '请输入关键词模板名称',
          `关键词模板 ${templates.length + 1}`,
        )
    if (name === null || name === undefined) return
    const cleanName = name.trim()
    if (!cleanName) {
      ui.notify('模板名称不能为空', 'error')
      return
    }
    const existing = update
      ? active
      : templates.find(
          (item) => item.name.toLowerCase() === cleanName.toLowerCase(),
        )
    if (
      existing &&
      !update &&
      !window.confirm(`关键词模板 "${existing.name}" 已存在, 覆盖它吗?`)
    )
      return
    const now = Date.now()
    const values = {
      prompt: image.prompt,
      referenceImageIds: await referenceIds(image.references),
      model: workspace.state.settings.imageModel || '',
      updatedAt: now,
    }
    if (existing) {
      Object.assign(existing, {
        ...values,
        name: cleanName,
        updatedAt: now,
      })
    } else {
      const id = createId()
      templates.push({ id, name: cleanName, createdAt: now, ...values })
      workspace.state.settings.activeImagePromptTemplateId = id
    }
    workspace.state.settings.activeImagePromptTemplateId =
      existing?.id || templates.at(-1)!.id
    await workspace.collectUnusedImages()
    ui.notify(existing ? '关键词模板已覆盖' : '关键词模板已保存')
  }
  async function deletePrompt() {
    const id = workspace.state.settings.activeImagePromptTemplateId
    const template = workspace.state.settings.imagePromptTemplates.find(
      (item) => item.id === id,
    )
    if (!template || !confirm(`删除关键词模板“${template.name}”?`)) return
    workspace.state.settings.imagePromptTemplates =
      workspace.state.settings.imagePromptTemplates.filter(
        (item) => item.id !== id,
      )
    workspace.state.settings.activeImagePromptTemplateId = ''
    await workspace.collectUnusedImages()
    ui.notify('关键词模板已删除, 当前关键词和参考图仍保留')
  }
  function selectPolish(id: string) {
    workspace.state.settings.activeImagePolishTemplateId = id
    const template = workspace.state.settings.imagePolishTemplates.find(
      (item) => item.id === id,
    )
    if (template) {
      polish.instruction = template.instruction
      polish.references = referencesFromIds(template.referenceImageIds)
    } else {
      polish.instruction =
        workspace.state.settings.imagePolishInstruction ||
        '保留原始创作意图，补充主体、构图、光影、材质和画面质量细节。只输出可直接用于生图的完整提示词。'
      polish.references = []
    }
  }
  async function savePolish(update = false) {
    if (!polish.instruction.trim()) {
      ui.notify('请先填写润色要求', 'error')
      return
    }
    const templates = workspace.state.settings.imagePolishTemplates
    const active = templates.find(
      (item) =>
        item.id === workspace.state.settings.activeImagePolishTemplateId,
    )
    if (update && !active) {
      ui.notify('请先选择需要更新的润色模板', 'error')
      return
    }
    const name = update
      ? active?.name
      : window.prompt('请输入润色模板名称', `润色模板 ${templates.length + 1}`)
    if (name === null || name === undefined) return
    const cleanName = name.trim()
    if (!cleanName) {
      ui.notify('模板名称不能为空', 'error')
      return
    }
    const existing = update
      ? active
      : templates.find(
          (item) => item.name.toLowerCase() === cleanName.toLowerCase(),
        )
    if (
      existing &&
      !update &&
      !window.confirm(`润色模板“${existing.name}”已存在，覆盖它吗?`)
    )
      return
    const now = Date.now()
    const values = {
      instruction: polish.instruction,
      referenceImageIds: await referenceIds(polish.references),
      updatedAt: now,
    }
    if (existing) {
      Object.assign(existing, {
        ...values,
        name: cleanName,
        updatedAt: now,
      })
    } else {
      const id = createId()
      templates.push({ id, name: cleanName, createdAt: now, ...values })
      workspace.state.settings.activeImagePolishTemplateId = id
    }
    workspace.state.settings.imagePolishInstruction = polish.instruction
    workspace.state.settings.activeImagePolishTemplateId =
      existing?.id || templates.at(-1)!.id
    await workspace.collectUnusedImages()
    ui.notify(existing ? '润色模板已覆盖' : '润色模板已保存')
  }
  async function deletePolish() {
    const id = workspace.state.settings.activeImagePolishTemplateId
    const template = workspace.state.settings.imagePolishTemplates.find(
      (item) => item.id === id,
    )
    if (!template || !window.confirm(`删除润色模板“${template.name}”?`)) return
    workspace.state.settings.imagePolishTemplates =
      workspace.state.settings.imagePolishTemplates.filter(
        (item) => item.id !== id,
      )
    workspace.state.settings.activeImagePolishTemplateId = ''
    await workspace.collectUnusedImages()
    ui.notify('润色模板已删除，当前润色要求仍保留')
  }
  function syncPolishFromSettings() {
    const activeTemplate = workspace.state.settings.imagePolishTemplates.find(
      (item) =>
        item.id === workspace.state.settings.activeImagePolishTemplateId,
    )
    polish.instruction =
      activeTemplate?.instruction ||
      workspace.state.settings.imagePolishInstruction
  }
  function openPolish() {
    const activeTemplate = workspace.state.settings.imagePolishTemplates.find(
      (item) =>
        item.id === workspace.state.settings.activeImagePolishTemplateId,
    )
    Object.assign(polish, {
      source: image.prompt.trim(),
      instruction: workspace.state.settings.imagePolishInstruction,
      result: '',
      status: '尚未生成',
      generationReferences: [...image.references],
      references: [],
      useGenerationReferences: false,
    })
    selectPolish(workspace.state.settings.activeImagePolishTemplateId)
    ui.polishOpen = true
    void nextTick(() => {
      const input = document.getElementById(
        polish.source ? 'polishInstruction' : 'polishSourcePrompt',
      )
      input?.focus()
      const body = document.querySelector<HTMLElement>('.polish-body')
      if (body) body.scrollTop = 0
      if (!activeTemplate && !polish.instruction)
        polish.instruction = workspace.state.settings.imagePolishInstruction
    })
  }
  function closePolish() {
    controller?.abort()
    if (!workspace.state.settings.activeImagePolishTemplateId)
      workspace.state.settings.imagePolishInstruction = polish.instruction
    polish.generationReferences = []
    polish.references = []
    polish.useGenerationReferences = false
    ui.polishOpen = false
  }
  watch(
    () => polish.instruction,
    (value) => {
      if (!workspace.state.settings.activeImagePolishTemplateId)
        workspace.state.settings.imagePolishInstruction = value
    },
  )
  async function addPolishReferences(
    files: File[],
    kind: 'generation' | 'polish',
  ) {
    const target =
      kind === 'generation' ? polish.generationReferences : polish.references
    for (const file of files.filter((file) => file.type.startsWith('image/'))) {
      if (target.length >= 16) break
      const reference = await readReference(file)
      if (!(await imageStorage.includesSource(target, reference.data)))
        target.push(reference)
    }
  }
  function setReferences(
    kind: 'generation' | 'polish',
    next: ReferenceImage[],
  ) {
    const before =
      kind === 'generation' ? polish.generationReferences : polish.references
    polish.source = remapMentions(polish.source, before, next, kind)
    polish.instruction = remapMentions(polish.instruction, before, next, kind)
    if (kind === 'generation') polish.generationReferences = next
    else polish.references = next
  }
  function removeReference(kind: 'generation' | 'polish', index: number) {
    const images =
      kind === 'generation' ? polish.generationReferences : polish.references
    setReferences(
      kind,
      images.filter((_, i) => i !== index),
    )
  }
  function moveReference(
    kind: 'generation' | 'polish',
    from: number,
    to: number,
  ) {
    setReferences(
      kind,
      reorderReference(
        kind === 'generation' ? polish.generationReferences : polish.references,
        from,
        to,
      ),
    )
  }
  async function replaceReference(
    kind: 'generation' | 'polish',
    index: number,
    file: File,
  ) {
    const images =
      kind === 'generation' ? polish.generationReferences : polish.references
    images.splice(index, 1, await readReference(file))
  }
  function clearReferences(kind: 'generation' | 'polish') {
    const references =
      kind === 'generation' ? polish.generationReferences : polish.references
    if (!references.length) return
    const label = kind === 'generation' ? '生成参考图' : '润色参考图'
    if (window.confirm(`清空全部${label}？`)) setReferences(kind, [])
  }
  function submittedText(text: string, source: boolean) {
    return text.replace(
      /@(图|生成参考图|润色参考图)(\d+|\?)/g,
      (token, label: string, number: string) => {
        const generation = label !== '润色参考图'
        const images = generation
          ? polish.generationReferences
          : polish.references
        const index = Number(number) - 1
        if (!images[index])
          throw new Error(`引用的参考图不存在, 请修改 ${token}`)
        if (generation && !polish.useGenerationReferences)
          throw new Error('关键词引用了生成参考图, 请勾选“润色时分析这组图片”')
        if (!generation && source) throw new Error('润色参考图只能用于润色要求')
        return `${generation ? '生成参考图' : '润色参考图'} ${index + 1}`
      },
    )
  }
  async function generatePolish() {
    if (polish.busy) return
    polish.busy = true
    polish.status = '请求中'
    const request = new AbortController()
    controller = request
    const timeout = setTimeout(() => request.abort(), 60000)
    try {
      const source = submittedText(polish.source, true)
      const instruction = submittedText(polish.instruction, false)
      const settings = workspace.state.settings
      const generationReferences = polish.useGenerationReferences
        ? polish.generationReferences
        : []
      const referenceCount =
        generationReferences.length + polish.references.length
      if (!source && !referenceCount)
        throw new Error('请填写关键词, 添加润色参考图或勾选生成参考图参与润色')
      if (!instruction) throw new Error('请填写润色要求')
      workspace.state.settings.imagePolishInstruction = polish.instruction
      if (settings.demoMode || !settings.chatApiKey || !settings.chatBaseUrl) {
        polish.result = `${polish.source}\n\n${polish.instruction}`
        polish.status = referenceCount ? '演示建议（未分析参考图）' : '演示建议'
      } else {
        const references = [...generationReferences, ...polish.references]
        const prepared = await prepareReferences(references, settings, true)
        request.signal.throwIfAborted()
        const labels = [
          ...(polish.useGenerationReferences
            ? polish.generationReferences.map(
                (_, index) => `生成参考图 ${index + 1}`,
              )
            : []),
          ...polish.references.map((_, index) => `润色参考图 ${index + 1}`),
        ]
        const referenceNote = labels.length
          ? `\n\n后续图片依次标记为: ${labels.join(', ')}. 用户可能使用这些名称指代具体图片. 生成参考图会继续用于最终生图, 润色参考图只用于辅助生成关键词.`
          : ''
        const text = `原始关键词:\n${source || '未提供, 请根据参考图生成完整的生图关键词'}\n\n润色要求:\n${instruction}${referenceNote}`
        const polishReferenceNote = polish.references.length
          ? '注：润色参考图不会出现在最终生成参数内，请勿在提示词中提及润色参考图，或使用“参考图中的…”、“as in the reference”等依赖润色参考图的表述；应将其中需要的视觉信息（主体、风格、构图、色彩等）直接用文字描述出来。此限制不影响会传入最终生图的生成参考图。'
          : ''
        const systemPrompt = [
          settings.imagePolishSystemPrompt,
          polishReferenceNote,
        ]
          .filter(Boolean)
          .join('\n\n')
        const messages: ChatRequestMessage[] = [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: prepared.length
              ? [
                  { type: 'text', text },
                  ...prepared.map<ImagePart>((item) => ({
                    type: 'image_url',
                    image_url: { url: item.data },
                  })),
                ]
              : text,
          },
        ]
        const result = await requestChat(
          { ...settings, chatStream: false, chatWebSearch: false },
          messages,
          request.signal,
        )
        polish.result = result.content
        polish.status = '已生成建议'
      }
    } catch (error) {
      if (ui.polishOpen) {
        polish.status = '生成失败'
        ui.notify(errorMessage(error), 'error')
      }
    } finally {
      clearTimeout(timeout)
      polish.busy = false
      controller = null
    }
  }
  function applyPolish() {
    if (!polish.result.trim()) {
      ui.notify('还没有可使用的润色结果', 'error')
      return
    }
    if (!workspace.state.settings.activeImagePolishTemplateId)
      workspace.state.settings.imagePolishInstruction = polish.instruction
    image.prompt = polish.result
    image.references = [...polish.generationReferences]
    closePolish()
    ui.notify('已使用润色结果')
  }
  function dispose() {
    controller?.abort()
  }
  return {
    polish,
    selectPrompt,
    savePrompt,
    savePromptFromBatch,
    updatePromptTemplate,
    effectImages,
    addEffectImages,
    removeEffectImage,
    deletePrompt,
    deletePromptById,
    selectPolish,
    savePolish,
    deletePolish,
    syncPolishFromSettings,
    openPolish,
    closePolish,
    addPolishReferences,
    removeReference,
    moveReference,
    replaceReference,
    clearReferences,
    generatePolish,
    applyPolish,
    dispose,
  }
})
