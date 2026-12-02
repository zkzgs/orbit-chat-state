<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { imageStorage } from '../storage/database'
import type { StoredImage } from '../types/models'
const props = defineProps<{ images: StoredImage[]; group: boolean }>()
const durations = ref<Record<string, number>>({})
const resolving = new Set<string>()
const resolved = new Map<string, number | null>()
const videos = computed(() =>
  props.images.filter((image) => image.mediaType === 'video'),
)
function storedDuration(image: StoredImage) {
  const value = Number(image.duration ?? image.responseMeta?.duration)
  return Number.isFinite(value) && value > 0 ? value : null
}
function formatVideoDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = String(total % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}
async function readDuration(image: StoredImage) {
  if (resolved.has(image.id) || resolving.has(image.id)) return
  const stored = storedDuration(image)
  if (stored) {
    resolved.set(image.id, stored)
    durations.value = { ...durations.value, [image.id]: stored }
    return
  }
  resolving.add(image.id)
  let acquired: Awaited<ReturnType<typeof imageStorage.acquire>> | undefined
  try {
    acquired = await imageStorage.acquire(image.src, false)
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    video.src = acquired.src
    const duration = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('视频读取超时')), 10000)
      video.onloadedmetadata = () => {
        clearTimeout(timer)
        resolve(video.duration)
      }
      video.onerror = () => {
        clearTimeout(timer)
        reject(new Error('视频无法解码'))
      }
    })
    const value = Number.isFinite(duration) && duration > 0 ? duration : null
    resolved.set(image.id, value)
    if (value) durations.value = { ...durations.value, [image.id]: value }
  } catch {
    resolved.set(image.id, null)
  } finally {
    acquired?.release()
    resolving.delete(image.id)
  }
}
function readMissing() {
  const image = videos.value.find(
    (item) => !resolved.has(item.id) && !storedDuration(item),
  )
  if (image) void readDuration(image)
}
const label = computed(() => {
  const items = videos.value
  if (!items.length) return ''
  const duration = items
    .map((image) => durations.value[image.id] ?? storedDuration(image))
    .find((value) => Boolean(value))
  if (props.group && items.length > 1) return '视频 ×' + items.length
  return duration ? formatVideoDuration(duration) : '视频'
})
onMounted(readMissing)
watch(videos, readMissing, { deep: true })
</script>
<template>
  <span v-if="label" class="history-media-badge" aria-label="视频">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5 18 12 8 18.5z" />
    </svg>
    {{ label }}
  </span>
</template>