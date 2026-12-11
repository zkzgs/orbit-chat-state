<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ text: string }>()
const box = ref<HTMLElement | null>(null)
const scrollable = ref(false)
const thumbTop = ref(0)
const thumbHeight = ref(0)
let observer: ResizeObserver | undefined

function sync() {
  const el = box.value
  if (!el) return
  const max = el.scrollHeight - el.clientHeight
  scrollable.value = max > 1
  if (!scrollable.value) {
    thumbTop.value = 0
    thumbHeight.value = 0
    return
  }
  const track = el.clientHeight
  const height = Math.max(24, Math.round(track * (el.clientHeight / el.scrollHeight)))
  thumbHeight.value = height
  thumbTop.value = Math.round((el.scrollTop / max) * (track - height))
}

onMounted(() => {
  sync()
  requestAnimationFrame(sync)
  observer = new ResizeObserver(sync)
  if (box.value) observer.observe(box.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="prompt-scroll">
    <p ref="box" class="template-library-prompt" @scroll.passive="sync">{{ props.text }}</p>
    <span
      v-if="scrollable"
      class="prompt-scroll-thumb"
      :style="{ top: `${thumbTop}px`, height: `${thumbHeight}px` }"
    ></span>
  </div>
</template>
