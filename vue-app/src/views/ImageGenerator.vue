<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useImageGenerationStore } from '../stores/image-generation'
import { usePromptTemplatesStore } from '../stores/prompt-templates'
import { useImageSizeStore } from '../stores/image-size'
import { inputFiles, pastedImages } from '../utils/events'
import ReferenceImages from '../components/ReferenceImages.vue'
import PromptEditor from '../components/PromptEditor.vue'
import CustomSelect from '../components/CustomSelect.vue'
import ModelInput from '../components/ModelInput.vue'
import ImageTemplateLibrary from '../components/ImageTemplateLibrary.vue'
import { useWorkspaceStore } from '../stores/workspace'
const workspace = useWorkspaceStore()
const image = useImageGenerationStore()
const templates = usePromptTemplatesStore()
const size = useImageSizeStore()
const promptEditor = ref<InstanceType<typeof PromptEditor> | null>(null)
const libraryOpen = ref(false)
const isVideoMode = computed(
  () =>
    workspace.state.settings.imageProvider === 'xai' &&
    workspace.state.settings.imageOptions.mediaType === 'video',
)
function pickExtensionFile(event: Event) {
  const file = inputFiles(event)[0]
  if (file) void image.startExtensionFile(file)
}
function paste(event: ClipboardEvent) {
  const files = pastedImages(event)
  if (files.length) {
    event.preventDefault()
    void image.addReferences(files)
  }
}
function drop(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files || [])
  if (files.length) {
    event.preventDefault()
    void image.addReferences(files)
  }
}
// 续写只适用于 xAI 视频; 切走协议或类型时收起续写源, 避免带着视频参数去生图。
watch(
  () => [
    workspace.state.settings.imageProvider,
    workspace.state.settings.imageOptions.mediaType,
  ],
  ([provider, mediaType]) => {
    if (image.extensionSource && (provider !== 'xai' || mediaType !== 'video'))
      image.cancelExtension()
  },
)
</script>

<template>
  <div class="image-generator-column">
    <div class="image-generator-panel" @dragover.prevent @drop="drop">
      <div class="panel-label-row">
        <span>画面描述</span>
        <div class="panel-label-actions">
          <span class="panel-label-hint">支持中文, 可粘贴参考图</span
          ><button
            class="field-action"
            id="polishImagePrompt"
            type="button"
            @click="templates.openPolish()"
          >
            润色关键词
          </button>
        </div>
      </div>
      <PromptEditor
        ref="promptEditor"
        id="imagePrompt" aria-label="画面描述"
        v-model="image.prompt"
        :images="image.references"
        placeholder="描述想要的画面，也可以粘贴参考图…"
        @paste="paste"
        @drop="image.addReferences($event)"
      />
      <div
        v-if="image.extensionSource"
        id="videoExtensionBar"
        class="video-extension-bar"
      >
        <video
          class="video-extension-thumb"
          v-image-source="image.extensionSource.src"
          muted
          playsinline
          preload="metadata"
        ></video>
        <div class="video-extension-copy">
          <strong>续写源视频</strong>
          <small :title="image.extensionSource.name">{{
            image.extensionSource.name
          }}</small>
        </div>
        <button
          type="button"
          class="secondary-button"
          @click="image.cancelExtension()"
        >
          取消续写
        </button>
      </div>
      <div class="profile-manager image-prompt-template-manager">
        <label class="profile-select-label"
          >关键词模板<CustomSelect
            id="imagePromptTemplateSelect"
            aria-label="选择生图关键词模板"
            :model-value="workspace.state.settings.activeImagePromptTemplateId"
            :options="[
              { value: '', label: '选择模板' },
              ...workspace.state.settings.imagePromptTemplates.map(
                (template) => ({ value: template.id, label: template.name }),
              ),
            ]"
            @change="templates.selectPrompt($event)"
        /></label>
        <div class="profile-actions">
          <button
            class="secondary-button"
            id="saveImagePromptTemplate"
            type="button"
            @click="templates.savePrompt()"
          >
            另存为</button
          ><button
            :disabled="!workspace.state.settings.activeImagePromptTemplateId"
            class="secondary-button"
            id="updateImagePromptTemplate"
            type="button"
            @click="templates.savePrompt(true)"
          >
            更新</button
          ><button
            :disabled="!workspace.state.settings.activeImagePromptTemplateId"
            class="secondary-button profile-delete"
            id="deleteImagePromptTemplate"
            type="button"
            title="删除当前关键词模板"
            aria-label="删除当前关键词模板"
            @click="templates.deletePrompt()"
          >
            ×
          </button>
          <button
            class="secondary-button"
            id="openImageTemplateLibrary"
            type="button"
            @click="libraryOpen = true"
          >
            模板库</button
          >
        </div>
        <small class="profile-help"
          >模板保存关键词和生成参考图, 不保存尺寸, 质量等生成参数</small
        >
      </div>
      <div class="reference-row">
        <div class="reference-upload-actions">
          <label class="reference-upload"
            ><span>⊕</span> 添加参考图<input
              type="file"
              id="imageReferenceUpload"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              @change="image.addReferences(inputFiles($event))" /></label
          ><label
            v-if="isVideoMode"
            class="reference-upload"
            id="videoExtensionUploadLabel"
            ><span>↻</span>
            {{ image.extensionSource ? '更换续写视频' : '续写源视频'
            }}<input
              type="file"
              id="videoExtensionUpload"
              accept="video/mp4,video/webm,video/quicktime"
              hidden
              @change="pickExtensionFile" /></label
          ><button
            class="reference-clear"
            id="clearImageReferences"
            type="button"
            :disabled="!image.references.length"
            @click="image.clearReferences()"
          >
            清空
          </button>
        </div>
        <div class="reference-options">
          <span
            v-if="image.references.length"
            id="imageReferenceCount"
            class="panel-label-hint"
          >
            {{ image.references.length }} 张参考图
          </span>
          <div
            id="imageRequestType"
            v-show="workspace.state.settings.imageProvider === 'openai'"
            class="image-request-toggle"
            role="radiogroup"
            aria-label="请求接口"
          >
            <label
              ><input
                v-model="image.requestType"
                type="radio"
                name="imageRequestType"
                value="generation"
              /><span>生图</span></label
            >
            <label
              ><input
                v-model="image.requestType"
                type="radio"
                name="imageRequestType"
                value="edit"
              /><span>改图</span></label
            >
          </div>
        </div>
      </div>
      <ReferenceImages
        id="imageReferencePreview"
        :images="image.references"
        :roles="
          workspace.state.settings.imageProvider === 'xai' &&
          workspace.state.settings.imageOptions.mediaType === 'video'
        "
        @remove="image.removeReference"
        @replace="image.replaceReference"
        @move="image.moveReference"
        @mention="promptEditor?.insertReference($event)"
        @role="image.setReferenceRole"
      />
      <div class="sky-options">生成参数</div><div class="image-model-quick">
        <label class="quick-setting"
          ><span>模型</span
          ><ModelInput
            id="imageModelQuick" placeholder="选择或输入模型"
            v-model="workspace.state.settings.imageModel"
            :base-url="workspace.state.settings.imageBaseUrl"
            :models="workspace.modelChoices('image')"
            label="当前生图模型"
        /></label>
        <label class="quick-setting"
          ><span>协议</span
          ><CustomSelect
            id="imageProviderQuick"
            :model-value="workspace.state.settings.imageProvider"
            @update:model-value="
              workspace.state.settings.imageProvider = $event as
                'openai' | 'xai' | 'gemini'
            "
            :options="[
              { value: 'openai', label: 'OpenAI 兼容' },
              { value: 'xai', label: 'xAI / Grok' },
              { value: 'gemini', label: 'Gemini' },
            ]"
        /></label>
      </div>
      <div
        v-if="workspace.state.settings.imageProvider !== 'openai'"
        class="image-controls native-media-controls"
      >
        <label
          v-if="workspace.state.settings.imageProvider === 'xai'"
          class="select-control"
          ><span>类型</span
          ><CustomSelect
            id="mediaType"
            :model-value="
              workspace.state.settings.imageOptions.mediaType || 'image'
            "
            @update:model-value="
              workspace.state.settings.imageOptions.mediaType = $event as
                'image' | 'video'
            "
            :options="[
              { value: 'image', label: '图片' },
              { value: 'video', label: '视频' },
            ]"
        /></label>
        <label class="select-control"
          ><span>比例</span
          ><CustomSelect
            id="nativeRatio"
            v-model="workspace.state.settings.imageOptions.ratio"
            :options="
              [
                'auto',
                '1:1',
                '16:9',
                '9:16',
                '4:3',
                '3:4',
                '3:2',
                '2:3',
                '21:9',
              ].map((value) => ({
                value,
                label: value === 'auto' ? '自动' : value,
              }))
            "
        /></label>
        <template
          v-if="
            workspace.state.settings.imageProvider === 'xai' &&
            workspace.state.settings.imageOptions.mediaType === 'video'
          "
        >
          <label class="select-control"
            ><span>{{
              image.extensionSource ? '新增时长 (秒)' : '时长 (秒)'
            }}</span
            ><input
              id="videoDuration"
              type="number"
              min="1"
              max="15"
              v-model.number="
                workspace.state.settings.imageOptions.videoDuration
              "
          /></label>
          <label class="select-control"
            ><span>分辨率</span
            ><CustomSelect
              id="videoResolution"
              :model-value="
                workspace.state.settings.imageOptions.videoResolution || '720p'
              "
              @update:model-value="
                workspace.state.settings.imageOptions.videoResolution = $event
              "
              :options="
                ['480p', '720p', '1080p'].map((value) => ({
                  value,
                  label: value,
                }))
              "
          /></label>
          <label class="select-control"
            ><span>音频</span
            ><CustomSelect
              id="videoAudio"
              :model-value="
                workspace.state.settings.imageOptions.videoAudio === false
                  ? 'off'
                  : 'on'
              "
              @update:model-value="
                workspace.state.settings.imageOptions.videoAudio =
                  $event === 'on'
              "
              :options="[
                { value: 'on', label: '有声' },
                { value: 'off', label: '静音' },
              ]"
          /></label>
        </template>
        <template v-else
          ><label class="select-control"
            ><span>分辨率</span
            ><CustomSelect
              id="nativeResolution"
              v-model="workspace.state.settings.imageOptions.resolution"
              :options="
                (workspace.state.settings.imageProvider === 'xai'
                  ? ['1K', '1.5K', '2K']
                  : ['1K', '2K', '4K']
                ).map((value) => ({ value, label: value }))
              "
              @change="
                workspace.state.settings.imageOptions.sizeMode = 'ratio'
              " /></label
        ></template>
        <label class="select-control"
          ><span>数量</span
          ><input
            id="nativeCount"
            type="number"
            min="1"
            max="10"
            v-model.number="workspace.state.settings.imageOptions.count"
        /></label>
      </div>
      <div
        class="image-controls"
        v-show="workspace.state.settings.imageProvider === 'openai'"
      >
        <label class="select-control image-size-control"
          ><span>尺寸</span
          ><button
            class="size-button"
            id="imageSizeButton"
            type="button"
            @click="size.open()"
          >
            {{ size.label }}</button
          ><select
            v-model="workspace.state.settings.imageOptions.ratio"
            id="imageRatio"
            hidden
          >
            <option value="auto">自动</option>
            <option value="1:1">1:1 方形</option>
            <option value="3:2">3:2 横向</option>
            <option value="2:3">2:3 竖向</option>
            <option value="16:9">16:9 横向</option>
            <option value="9:16">9:16 竖向</option>
            <option value="4:3">4:3 横向</option>
            <option value="3:4">3:4 竖向</option>
            <option value="21:9">21:9 超宽</option>
          </select></label
        >
        <label class="select-control"
          ><span>质量</span
          ><CustomSelect
            v-model="workspace.state.settings.imageOptions.quality"
            id="imageQuality"
            :options="[
              { value: 'auto', label: '自动' },
              { value: 'low', label: '低' },
              { value: 'medium', label: '中' },
              { value: 'high', label: '高' },
              { value: 'xhigh', label: '极高' },
              { value: 'max', label: '最高' },
              { value: 'standard', label: '标准, DALL-E' },
              { value: 'hd', label: 'HD, DALL-E' },
            ]"
        /></label>
        <label class="select-control"
          ><span>思考</span
          ><CustomSelect
            v-model="workspace.state.settings.imageOptions.reasoningEffort"
            id="imageReasoningEffort"
            :options="[
              { value: 'auto', label: '自动' },
              { value: 'low', label: '低' },
              { value: 'medium', label: '中' },
              { value: 'high', label: '高' },
            ]"
        /></label>
        <label class="select-control"
          ><span>格式</span
          ><CustomSelect
            v-model="workspace.state.settings.imageOptions.format"
            id="imageFormat"
            :options="[
              { value: 'png', label: 'PNG' },
              { value: 'jpeg', label: 'JPEG（JPG）' },
              { value: 'webp', label: 'WebP' },
              { value: 'gif', label: 'GIF' },
              { value: 'svg', label: 'SVG' },
            ]"
        /></label>
        <label class="select-control compression-control"
          ><span>输出压缩 (%)</span
          ><input
            v-model.number="workspace.state.settings.imageOptions.compression"
            id="imageCompression"
            type="number"
            min="0"
            max="100"
            step="1"
            inputmode="numeric"
        /></label>
        <label class="select-control"
          ><span>输出透明度</span
          ><CustomSelect
            v-model="workspace.state.settings.imageOptions.background"
            id="imageBackground"
            :options="[
              { value: 'auto', label: '自动' },
              { value: 'opaque', label: '不透明' },
              { value: 'transparent', label: '透明' },
            ]"
        /></label>
        <label class="select-control"
          ><span>审核</span
          ><CustomSelect
            v-model="workspace.state.settings.imageOptions.moderation"
            id="imageModeration"
            :options="[
              { value: 'auto', label: '自动' },
              { value: 'low', label: '宽松' },
            ]"
        /></label>
        <label class="select-control count-control"
          ><span>数量</span
          ><input
            v-model.number="workspace.state.settings.imageOptions.count"
            id="imageCount"
            type="number"
            min="1"
            max="10"
        /></label>
      </div>
      <div class="image-controls-foot">
        <button
          class="primary-button"
          id="generateImage"
          :disabled="!workspace.ready"
          @click="image.generate()"
        >
          <span>✦</span>
          {{
            workspace.state.settings.imageProvider === 'xai' &&
            workspace.state.settings.imageOptions.mediaType === 'video'
              ? image.extensionSource
                ? '续写视频'
                : '生成视频'
              : '生成图片'
          }}
        </button>
      </div>
    </div>
    <ImageTemplateLibrary v-model:open="libraryOpen" />
  </div>
</template>
