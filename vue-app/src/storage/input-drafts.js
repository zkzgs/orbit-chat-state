const INPUT_DRAFTS_KEY = 'orbit-input-drafts-v1'

function readDrafts() {
  try {
    const value = JSON.parse(localStorage.getItem(INPUT_DRAFTS_KEY) || '{}')
    return {
      imagePrompt:
        typeof value.imagePrompt === 'string' ? value.imagePrompt : '',
      chat: value.chat && typeof value.chat === 'object' ? value.chat : {},
    }
  } catch {
    return { imagePrompt: '', chat: {} }
  }
}

function updateDrafts(update) {
  try {
    const drafts = readDrafts()
    update(drafts)
    if (!drafts.imagePrompt && !Object.keys(drafts.chat).length)
      localStorage.removeItem(INPUT_DRAFTS_KEY)
    else localStorage.setItem(INPUT_DRAFTS_KEY, JSON.stringify(drafts))
  } catch {}
}

let draftSaveTimer
let pendingImagePrompt
const pendingChatDrafts = new Map()

function cancelDraftSave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer)
  draftSaveTimer = undefined
}

export function flushInputDrafts() {
  cancelDraftSave()
  if (pendingImagePrompt === undefined && !pendingChatDrafts.size) return
  const imagePrompt = pendingImagePrompt
  const chat = [...pendingChatDrafts]
  pendingImagePrompt = undefined
  pendingChatDrafts.clear()
  updateDrafts((drafts) => {
    if (imagePrompt !== undefined) drafts.imagePrompt = imagePrompt
    for (const [id, value] of chat) {
      if (value) drafts.chat[id] = value
      else delete drafts.chat[id]
    }
  })
}

function scheduleDraftSave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer)
  draftSaveTimer = setTimeout(flushInputDrafts, 180)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushInputDrafts)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushInputDrafts()
  })
}

export function readImagePromptDraft() {
  return readDrafts().imagePrompt
}

export function saveImagePromptDraft(value) {
  pendingImagePrompt = undefined
  updateDrafts((drafts) => {
    drafts.imagePrompt = value
  })
}

export function scheduleImagePromptDraft(value) {
  pendingImagePrompt = value
  scheduleDraftSave()
}

export function clearImagePromptDraft() {
  saveImagePromptDraft('')
}

export function readChatDraft(id) {
  const value = readDrafts().chat[id]
  return typeof value === 'string' ? value : undefined
}

export function saveChatDraft(id, value) {
  pendingChatDrafts.delete(id)
  updateDrafts((drafts) => {
    if (value) drafts.chat[id] = value
    else delete drafts.chat[id]
  })
}

export function scheduleChatDraft(id, value) {
  pendingChatDrafts.set(id, value)
  scheduleDraftSave()
}

export function removeChatDraft(id) {
  pendingChatDrafts.delete(id)
  updateDrafts((drafts) => {
    delete drafts.chat[id]
  })
}

export function clearChatDrafts() {
  pendingChatDrafts.clear()
  updateDrafts((drafts) => {
    drafts.chat = {}
  })
}

export function clearInputDrafts() {
  try {
    localStorage.removeItem(INPUT_DRAFTS_KEY)
  } catch {}
}
