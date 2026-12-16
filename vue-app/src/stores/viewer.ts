import { defineStore } from 'pinia'
import { useInterfaceStore } from './interface'
import { copyImage, downloadImage } from '../utils/images'
import { errorMessage } from '../utils/format'
import { imageStorage } from '../storage/database'
import { useWorkspaceStore } from './workspace'

export const useViewerStore = defineStore('image-viewer', () => {
  const ui = useInterfaceStore()
  function open(sources: string[], index = 0) {
    ui.openViewer(sources, index)
  }
  function close() {
    ui.viewer.open = false
  }
  function next(direction: number) {
    const count = ui.viewer.sources.length
    if (count) ui.viewer.index = (ui.viewer.index + direction + count) % count
  }
  async function effectiveSource() {
    const raw = ui.viewer.sources[ui.viewer.index]
    if (!raw) return ''
    if (
      /^https?:\/\//i.test(raw) &&
      useWorkspaceStore().state.settings.cacheChatImages !== false
    ) {
      const peeked = imageStorage.peekChatImage(raw)
      if (peeked?.src && !peeked.failed) return peeked.src
      return (await imageStorage.resolveChatImage(raw, { persist: true })).src
    }
    return raw
  }
  async function copy() {
    try {
      const source = await effectiveSource()
      if (!source) return
      await copyImage(source)
      ui.notify('图片已复制')
    } catch (error) {
      ui.notify(errorMessage(error), 'error')
    }
  }
  async function download() {
    try {
      const source = await effectiveSource()
      if (source) await downloadImage(source)
    } catch (error) {
      ui.notify(errorMessage(error), 'error')
    }
  }
  return { open, close, next, copy, download }
})
