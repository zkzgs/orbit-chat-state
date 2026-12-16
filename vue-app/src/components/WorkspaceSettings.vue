<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEventListener } from '../composables/useEventListener'
import { useSettingsStore } from '../stores/settings'
import ModelListSettings from './ModelListSettings.vue'
import { useWorkspaceData } from '../composables/useWorkspaceData'
import { inputFiles } from '../utils/events'
import { useWorkspaceStore } from '../stores/workspace'
import { useInterfaceStore } from '../stores/interface'
import {
  forgetProxyUrl,
  proxyUrlHistory,
  rememberProxyUrl,
} from '../storage/proxy-url-history'
import {
  forgetWebSearchUrl,
  rememberWebSearchUrl,
  webSearchUrlHistory,
} from '../storage/web-search-url-history'
import CustomSelect from './CustomSelect.vue'
import ModelInput from './ModelInput.vue'
import { exportRequestErrors } from '../api/request-error.js'
import { WEB_SEARCH_MODE_OPTIONS } from '../constants/workspace'
const workspace = useWorkspaceStore()
const ui = useInterfaceStore()
const settings = useSettingsStore()
const data = useWorkspaceData()
const importInput = ref<HTMLInputElement | null>(null)
const settingsTabs = [
  { id: 'chat', label: '对话接口' },
  { id: 'image', label: '生图接口' },
  { id: 'proxy', label: '请求代理' },
  { id: 'chat-policy', label: '对话策略' },
  { id: 'images', label: '图片策略' },
  { id: 'agent', label: '生图 Agent' },
  { id: 'prompts', label: '提示词偏好' },
  { id: 'habits', label: '操作习惯' },
  { id: 'display', label: '外观与隐私' },
  { id: 'data', label: '数据管理' },
] as const
const activeTab = computed({
  get: () => ui.settingsTab,
  set: (id: string) => {
    ui.settingsTab = id
  },
})
const settingsPane = ref<HTMLElement | null>(null)
const narrow = ref(window.innerWidth <= 780)
useEventListener(window, 'resize', () => {
  narrow.value = window.innerWidth <= 780
})
watch(
  () => ui.settingsOpen,
  (open) => {
    if (!open) {
      closeProxyHistory()
      closeWebSearchHistory()
    }
  },
)
watch([() => ui.settingsOpen, activeTab], ([open, tab]) => {
  if (open && (tab === 'chat' || tab === 'image')) settings.ensureModels(tab)
})
function selectTab(id: string) {
  activeTab.value = id
  closeProxyHistory()
  closeWebSearchHistory()
  if (settingsPane.value) settingsPane.value.scrollTop = 0
}
const proxyCombo = ref<HTMLDivElement | null>(null)
const proxyMenu = ref<HTMLDivElement | null>(null)
const proxyHistoryOpen = ref(false)
const proxyHistory = proxyUrlHistory
const webSearchCombo = ref<HTMLDivElement | null>(null)
const webSearchMenu = ref<HTMLDivElement | null>(null)
const webSearchHistoryOpen = ref(false)
const webSearchHistory = webSearchUrlHistory

function closeProxyHistory() {
  proxyHistoryOpen.value = false
}
function closeWebSearchHistory() {
  webSearchHistoryOpen.value = false
}
function positionHistory(
  anchor: HTMLDivElement | null,
  dropdown: HTMLDivElement | null,
) {
  if (!anchor || !dropdown) return
  const rect = anchor.getBoundingClientRect()
  const viewport = window.visualViewport
  const viewportTop = viewport?.offsetTop || 0
  const viewportHeight = viewport?.height || window.innerHeight
  const spaceAbove = Math.max(0, rect.top - viewportTop - 8)
  const spaceBelow = Math.max(0, viewportTop + viewportHeight - rect.bottom - 8)
  const desired = Math.min(dropdown.scrollHeight || 210, 210)
  const opensUp = spaceBelow < desired && spaceAbove > spaceBelow
  const available = opensUp ? spaceAbove : spaceBelow
  dropdown.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8))}px`
  dropdown.style.width = `${Math.max(1, Math.min(rect.width, window.innerWidth - 16))}px`
  dropdown.style.maxHeight = `${Math.max(1, Math.min(210, available))}px`
  dropdown.style.top = opensUp
    ? 'auto'
    : `${Math.max(viewportTop, rect.bottom + 4)}px`
  dropdown.style.bottom = opensUp
    ? `${Math.max(0, window.innerHeight - rect.top + 4)}px`
    : 'auto'
}
function positionProxyHistory() {
  positionHistory(proxyCombo.value, proxyMenu.value)
}
function positionWebSearchHistory() {
  positionHistory(webSearchCombo.value, webSearchMenu.value)
}
async function openProxyHistory() {
  if (!proxyHistory.value.length) {
    closeProxyHistory()
    return
  }
  proxyHistoryOpen.value = true
  await nextTick()
  positionProxyHistory()
}
async function openWebSearchHistory() {
  if (!webSearchHistory.value.length) {
    closeWebSearchHistory()
    return
  }
  webSearchHistoryOpen.value = true
  await nextTick()
  positionWebSearchHistory()
}
function toggleProxyHistory() {
  if (proxyHistoryOpen.value) closeProxyHistory()
  else void openProxyHistory()
}
function toggleWebSearchHistory() {
  if (webSearchHistoryOpen.value) closeWebSearchHistory()
  else void openWebSearchHistory()
}
function onProxyUrlInput(event: Event) {
  settings.draft.proxyUrl = (event.target as HTMLInputElement).value
  settings.invalidateProxy()
}
function rememberCurrentProxyUrl(event?: FocusEvent) {
  rememberProxyUrl(settings.draft.proxyUrl)
  const next = event?.relatedTarget as Node | null
  if (proxyCombo.value?.contains(next) || proxyMenu.value?.contains(next))
    return
  closeProxyHistory()
}
function rememberCurrentWebSearchUrl(event?: FocusEvent) {
  if (settings.draft.webSearchModuleUrl.trim())
    rememberWebSearchUrl(settings.draft.webSearchModuleUrl)
  const next = event?.relatedTarget as Node | null
  if (
    webSearchCombo.value?.contains(next) ||
    webSearchMenu.value?.contains(next)
  )
    return
  closeWebSearchHistory()
}
function chooseProxyHistory(url: string) {
  if (url !== settings.draft.proxyUrl) {
    settings.draft.proxyUrl = url
    settings.invalidateProxy()
  }
  rememberProxyUrl(url)
  closeProxyHistory()
}
function chooseWebSearchHistory(url: string) {
  if (url !== settings.draft.webSearchModuleUrl) {
    settings.draft.webSearchModuleUrl = url
    settings.resetWebSearchStatus()
  }
  rememberWebSearchUrl(url)
  closeWebSearchHistory()
}
function removeProxyHistory(url: string, event: Event) {
  event.preventDefault()
  event.stopPropagation()
  forgetProxyUrl(url)
  if (!proxyHistory.value.length) closeProxyHistory()
  else void nextTick(positionProxyHistory)
}
function removeWebSearchHistory(url: string, event: Event) {
  event.preventDefault()
  event.stopPropagation()
  forgetWebSearchUrl(url)
  if (!webSearchHistory.value.length) closeWebSearchHistory()
  else void nextTick(positionWebSearchHistory)
}
function importBackup(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = inputFiles(event)[0]
  input.value = ''
  void data.importFile(file)
}
function onProxyHistoryOutside(event: Event) {
  const target = event.target as Node
  if (
    proxyCombo.value?.contains(target) ||
    proxyMenu.value?.contains(target) ||
    webSearchCombo.value?.contains(target) ||
    webSearchMenu.value?.contains(target)
  )
    return
  closeProxyHistory()
  closeWebSearchHistory()
}
function onWebSearchModuleUrlInput(event: Event) {
  settings.draft.webSearchModuleUrl = (event.target as HTMLInputElement).value
  settings.resetWebSearchStatus()
}
function onProxyHistoryKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (proxyHistoryOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    closeProxyHistory()
  } else if (webSearchHistoryOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    closeWebSearchHistory()
  }
}
function onProxyHistoryViewport() {
  if (proxyHistoryOpen.value) positionProxyHistory()
  if (webSearchHistoryOpen.value) positionWebSearchHistory()
}
onMounted(() => {
  document.addEventListener('pointerdown', onProxyHistoryOutside)
  window.addEventListener('keydown', onProxyHistoryKeydown, true)
  window.addEventListener('resize', onProxyHistoryViewport)
  window.visualViewport?.addEventListener('resize', onProxyHistoryViewport)
  window.visualViewport?.addEventListener('scroll', onProxyHistoryViewport)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onProxyHistoryOutside)
  window.removeEventListener('keydown', onProxyHistoryKeydown, true)
  window.removeEventListener('resize', onProxyHistoryViewport)
  window.visualViewport?.removeEventListener('resize', onProxyHistoryViewport)
  window.visualViewport?.removeEventListener('scroll', onProxyHistoryViewport)
})
function onTabKey(event: KeyboardEvent) {
  const keys = narrow.value
    ? ['ArrowLeft', 'ArrowRight']
    : ['ArrowUp', 'ArrowDown']
  if (![...keys, 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = settingsTabs.findIndex((tab) => tab.id === activeTab.value)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? settingsTabs.length - 1
        : (index + (event.key === keys[0] ? -1 : 1) + settingsTabs.length) %
          settingsTabs.length
  selectTab(settingsTabs[next].id)
  const button = document.getElementById(`settings-tab-${activeTab.value}`)
  button?.focus()
  button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
</script>

<template>
  <div :hidden="!ui.settingsOpen" class="modal-backdrop" id="settingsBackdrop">
    <section
      class="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settingsTitle"
    >
      <div class="modal-header">
        <div>
          <div class="eyebrow">Workspace setup</div>
          <h2 id="settingsTitle">接口与偏好设置</h2>
        </div>
        <button
          class="icon-button"
          id="closeSettings"
          aria-label="关闭设置"
          @click="settings.close()"
        >
          ×
        </button>
      </div>
      <div class="settings-layout">
        <nav
          class="settings-tabs"
          role="tablist"
          aria-label="设置模块"
          :aria-orientation="narrow ? 'horizontal' : 'vertical'"
          @keydown="onTabKey"
        >
          <button
            v-for="(tab, index) in settingsTabs"
            :key="tab.id"
            :id="`settings-tab-${tab.id}`"
            type="button"
            role="tab"
            :data-settings-tab="tab.id"
            :aria-controls="`settings-panel-${tab.id}`"
            :aria-selected="activeTab === tab.id"
            :tabindex="activeTab === tab.id ? 0 : -1"
            :class="{ active: activeTab === tab.id }"
            @click="selectTab(tab.id)"
          >
            <span aria-hidden="true">{{
              String(index + 1).padStart(2, '0')
            }}</span
            >{{ tab.label }}
          </button>
        </nav>
        <div class="settings-scroll" ref="settingsPane">
          <div
            class="settings-section"
            v-show="activeTab === 'chat'"
            id="settings-panel-chat"
            role="tabpanel"
            aria-labelledby="settings-tab-chat"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">01</span>
              <div>
                <strong>对话接口</strong
                ><small>兼容 OpenAI Chat Completions / Responses 格式</small>
              </div>
            </div>
            <div class="profile-manager">
              <label class="profile-select-label"
                >对话接口模板<CustomSelect
                  :model-value="workspace.state.activeConnectionProfiles.chat"
                  id="chatProfileSelect"
                  aria-label="选择对话接口模板"
                  :options="[
                    { value: '', label: '临时配置（未保存）' },
                    ...workspace.state.connectionProfiles.chat.map(
                      (profile) => ({
                        value: profile.id,
                        label: profile.name,
                      }),
                    ),
                  ]"
                  @change="settings.selectProfile('chat', $event)"
              /></label>
              <div class="profile-actions">
                <button
                  class="secondary-button"
                  id="saveChatProfile"
                  type="button"
                  @click="settings.saveProfile('chat')"
                >
                  另存为</button
                ><button
                  :disabled="!workspace.state.activeConnectionProfiles.chat"
                  class="secondary-button"
                  id="updateChatProfile"
                  type="button"
                  @click="settings.updateProfile('chat')"
                >
                  更新</button
                ><button
                  :disabled="!workspace.state.activeConnectionProfiles.chat"
                  class="secondary-button profile-delete"
                  id="deleteChatProfile"
                  type="button"
                  title="删除当前对话模板"
                  aria-label="删除当前对话模板"
                  @click="settings.deleteProfile('chat')"
                >
                  ×
                </button>
              </div>
              <small class="profile-help"
                >选择后立即切换。模板包含接口地址、Key、模型和已获取的模型列表。名称用
                / 分组，可输入筛选。</small
              >
            </div>
            <label class="field-label"
              >接口格式<CustomSelect
                v-model="settings.draft.chatApiFormat"
                id="chatApiFormat"
                :options="[
                  { value: 'chat', label: 'Chat Completions' },
                  { value: 'responses', label: 'Responses' },
                ]"
              /><small class="field-help"
                >Chat Completions 请求 /chat/completions；Responses 请求
                /responses</small
              ></label
            >
            <label class="field-label"
              >接口地址<input
                :value="settings.draft.chatBaseUrl"
                @input="
                  settings.connectionEdited(
                    'chat',
                    'BaseUrl',
                    ($event.target as HTMLInputElement).value,
                  )
                "
                id="chatBaseUrl"
                @change="settings.ensureModels('chat')"
                type="url"
                placeholder="https://api.openai.com/v1"
              /><small class="field-help"
                >填写 API 根地址, 系统会自动追加对话请求路径</small
              ></label
            >
            <div class="field-grid">
              <label class="field-label"
                >API Key
                <div class="input-with-action">
                  <input
                    :type="settings.showKey.chat ? 'text' : 'password'"
                    :value="settings.draft.chatApiKey"
                    @input="
                      settings.connectionEdited(
                        'chat',
                        'ApiKey',
                        ($event.target as HTMLInputElement).value,
                      )
                    "
                    id="chatApiKey"
                    @change="settings.ensureModels('chat')"
                    autocomplete="new-password"
                    name="orbit-chat-api-secret"
                    placeholder="sk-..."
                  /><button
                    class="show-key"
                    data-target="chatApiKey"
                    @click="settings.showKey.chat = !settings.showKey.chat"
                    type="button"
                  >
                    {{ settings.showKey.chat ? '隐藏' : '显示' }}
                  </button>
                </div></label
              ><label class="field-label"
                >模型<ModelInput
                  v-model="settings.draft.chatModel"
                  id="chatModel"
                  placeholder="选择或输入默认模型"
                  label="对话模型"
                  :base-url="settings.draft.chatBaseUrl"
                  :loading="settings.loadingModels.chat"
                  :empty-message="settings.modelStatus.chat"
                  @retry="settings.loadModels('chat')"
                  :models="workspace.modelChoices('chat', settings.draft)"
              /></label>
            </div>
            <ModelListSettings v-if="ui.settingsOpen" kind="chat" v-model="settings.draft.chatCustomModels" />
            <label class="field-label"
              >思考程度
              <CustomSelect
                v-model="settings.draft.reasoningEffort"
                id="reasoningEffort"
                :options="[
                  { value: 'auto', label: '自动, 由模型决定' },
                  { value: 'none', label: '关闭 · none' },
                  { value: 'minimal', label: '最小 · minimal' },
                  { value: 'low', label: '轻度 · low' },
                  { value: 'medium', label: '中 · medium' },
                  { value: 'high', label: '高 · high' },
                  { value: 'xhigh', label: '极高 · xhigh' },
                  { value: 'max', label: 'Ultra · max' },
                ]"
              />
              <small class="field-help"
                >官方取值按模型而异,
                不支持的取值会被接口拒绝。自动模式不发送此字段</small
              ></label
            >
          </div>
          <div
            class="settings-section"
            v-show="activeTab === 'image'"
            id="settings-panel-image"
            role="tabpanel"
            aria-labelledby="settings-tab-image"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">02</span>
              <div>
                <strong>生图接口</strong
                ><small>可以使用和对话不同的服务商或密钥</small>
              </div>
            </div>
            <div class="profile-manager">
              <label class="profile-select-label"
                >生图接口模板<CustomSelect
                  :model-value="workspace.state.activeConnectionProfiles.image"
                  id="imageProfileSelect"
                  aria-label="选择生图接口模板"
                  :options="[
                    { value: '', label: '临时配置（未保存）' },
                    ...workspace.state.connectionProfiles.image.map(
                      (profile) => ({
                        value: profile.id,
                        label: profile.name,
                      }),
                    ),
                  ]"
                  @change="settings.selectProfile('image', $event)"
              /></label>
              <div class="profile-actions">
                <button
                  class="secondary-button"
                  id="saveImageProfile"
                  type="button"
                  @click="settings.saveProfile('image')"
                >
                  另存为</button
                ><button
                  :disabled="!workspace.state.activeConnectionProfiles.image"
                  class="secondary-button"
                  id="updateImageProfile"
                  type="button"
                  @click="settings.updateProfile('image')"
                >
                  更新</button
                ><button
                  :disabled="!workspace.state.activeConnectionProfiles.image"
                  class="secondary-button profile-delete"
                  id="deleteImageProfile"
                  type="button"
                  title="删除当前生图模板"
                  aria-label="删除当前生图模板"
                  @click="settings.deleteProfile('image')"
                >
                  ×
                </button>
              </div>
              <small class="profile-help"
                >选择后立即切换。模板包含接口地址、Key、模型和已获取的模型列表。名称用
                / 分组，可输入筛选。</small
              >
            </div>
            <label class="field-label"
              >接口协议<CustomSelect
                id="imageProvider"
                :model-value="settings.draft.imageProvider"
                @update:model-value="settings.providerEdited($event as typeof settings.draft.imageProvider)"
                :options="[
                  { value: 'openai', label: 'OpenAI 兼容' },
                  { value: 'xai', label: 'xAI / Grok 原生' },
                  { value: 'gemini', label: 'Gemini 原生' },
                ]"
            /></label>
            <label class="field-label"
              >接口地址<input
                :value="settings.draft.imageBaseUrl"
                @input="
                  settings.connectionEdited(
                    'image',
                    'BaseUrl',
                    ($event.target as HTMLInputElement).value,
                  )
                "
                id="imageBaseUrl"
                @change="settings.ensureModels('image')"
                type="url"
                placeholder="https://api.openai.com/v1"
              /><small class="field-help"
                >填写 API 根地址, 系统会自动追加生图或改图请求路径</small
              ></label
            >
            <div class="field-grid">
              <label class="field-label"
                >API Key
                <div class="input-with-action">
                  <input
                    :type="settings.showKey.image ? 'text' : 'password'"
                    :value="settings.draft.imageApiKey"
                    @input="
                      settings.connectionEdited(
                        'image',
                        'ApiKey',
                        ($event.target as HTMLInputElement).value,
                      )
                    "
                    id="imageApiKey"
                    @change="settings.ensureModels('image')"
                    autocomplete="new-password"
                    name="orbit-image-api-secret"
                    placeholder="sk-..."
                  /><button
                    class="show-key"
                    data-target="imageApiKey"
                    @click="settings.showKey.image = !settings.showKey.image"
                    type="button"
                  >
                    {{ settings.showKey.image ? '隐藏' : '显示' }}
                  </button>
                </div></label
              ><label class="field-label"
                >模型<ModelInput
                  v-model="settings.draft.imageModel"
                  id="imageModel"
                  placeholder="选择或输入默认模型"
                  label="生图模型"
                  :base-url="settings.draft.imageBaseUrl"
                  :loading="settings.loadingModels.image"
                  :empty-message="settings.modelStatus.image"
                  @retry="settings.loadModels('image')"
                  :models="workspace.modelChoices('image', settings.draft)"
              /></label>
            </div>
            <ModelListSettings v-if="ui.settingsOpen" kind="image" v-model="settings.draft.imageCustomModels" />
            <div class="field-grid">
              <label class="field-label"
                >数量请求方式<CustomSelect
                  v-model="settings.draft.imageCountMode"
                  id="imageCountModeSetting"
                  :options="[
                    { value: 'parameter', label: '单次请求，使用 n 参数' },
                    { value: 'parallel', label: '并发请求，每次 n=1' },
                  ]"
                />
                <small class="field-help"
                  >官方标准是
                  n；并发是客户端策略，会把一批请求关联到同一条记录。</small
                ></label
              ><label class="field-label"
                >透明背景实现<CustomSelect
                  v-model="settings.draft.imageBackgroundMode"
                  id="imageBackgroundModeSetting"
                  :options="[
                    { value: 'parameter', label: '使用 background 参数' },
                    { value: 'prompt', label: '兼容模式，仅提示透明' },
                  ]"
                />
                <small class="field-help"
                  >优先使用 background
                  参数；兼容模式只为透明背景追加提示词，不会把“不透明”写进关键词。</small
                ></label
              >
            </div>
            <label class="toggle-row">
              <span
                ><strong>返回 Base64 图片数据</strong>
                <small
                  >开启后在 OpenAI 兼容请求中附加 response_format:
                  b64_json，让接口直接返回 Base64 图片编码而非 URL；并非所有服务商支持</small
                ></span
              >
              <input
                id="imageReturnBase64"
                type="checkbox"
                v-model="settings.draft.imageReturnBase64"
              /><span class="toggle-ui"></span>
            </label>
          </div>
          <div
            class="settings-section"
            v-show="activeTab === 'proxy'"
            id="settings-panel-proxy"
            role="tabpanel"
            aria-labelledby="settings-tab-proxy"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">03</span>
              <div>
                <strong>请求代理</strong
                ><small>用于访问不支持浏览器跨域的接口</small>
              </div>
            </div>
            <div class="field-label">
              <label for="proxyUrl">代理地址</label>
              <div class="proxy-address-row">
                <div
                  ref="proxyCombo"
                  class="proxy-url-combo"
                  id="proxyUrlCombo"
                >
                  <input
                    :value="settings.draft.proxyUrl"
                    id="proxyUrl"
                    type="url"
                    placeholder="http://127.0.0.1:8787"
                    autocomplete="off"
                    spellcheck="false"
                    @input="onProxyUrlInput"
                    @focus="proxyHistory.length && openProxyHistory()"
                    @blur="rememberCurrentProxyUrl($event)"
                  /><button
                    class="proxy-history-toggle"
                    id="proxyHistoryToggle"
                    type="button"
                    aria-label="代理地址历史"
                    aria-haspopup="listbox"
                    :aria-expanded="proxyHistoryOpen"
                    aria-controls="proxyHistoryMenu"
                    :disabled="!proxyHistory.length"
                    @mousedown.prevent
                    @click="toggleProxyHistory"
                  >
                    ▾
                  </button>
                </div>
                <Teleport to="body">
                  <div
                    v-show="proxyHistoryOpen"
                    id="proxyHistoryMenu"
                    ref="proxyMenu"
                    class="proxy-history-menu"
                    role="listbox"
                    aria-label="代理地址历史"
                  >
                    <div
                      v-for="url in proxyHistory"
                      :key="url"
                      class="proxy-history-item"
                      :class="{ selected: url === settings.draft.proxyUrl }"
                    >
                      <button
                        type="button"
                        class="proxy-history-select"
                        role="option"
                        :title="url"
                        :aria-selected="url === settings.draft.proxyUrl"
                        @mousedown.prevent
                        @click="chooseProxyHistory(url)"
                      >
                        <span class="proxy-history-url">{{ url }}</span>
                      </button>
                      <button
                        type="button"
                        class="proxy-history-delete"
                        title="删除这条记录"
                        :aria-label="`删除 ${url}`"
                        @mousedown.prevent
                        @click="removeProxyHistory(url, $event)"
                      >
                        ×
                      </button>
                    </div>
                  </div> </Teleport
                ><button
                  class="secondary-button"
                  id="testProxyConnection"
                  type="button"
                  @click="settings.testProxy()"
                >
                  测试连接
                </button>
              </div>
              <small class="proxy-test-status" id="proxyTestStatus">{{
                settings.proxyStatus
              }}</small>
            </div>
            <label
              class="toggle-row"
              :class="{ 'is-disabled': !settings.canEnableProxy }"
              id="proxyToggleRow"
              ><span
                ><strong>使用本地代理</strong
                ><small
                  >测试成功后才可开启, 开启后对话, 模型,
                  润色和生图接口统一转发</small
                ></span
              ><input
                :disabled="!settings.canEnableProxy"
                v-model="settings.draft.proxyEnabled"
                type="checkbox"
                id="proxyEnabled" /><span class="toggle-ui"></span
            ></label>
            <p class="field-help">
              代理只处理请求转发和跨域响应, 不保存 Key 或请求内容, Key
              仍保存在当前浏览器
            </p>
            <button id="exportRequestErrors" class="secondary-button" type="button" @click="exportRequestErrors">导出错误日志</button>
          </div>
          <div
            class="settings-section compact-section"
            v-show="activeTab === 'chat-policy'"
            id="settings-panel-chat-policy"
            role="tabpanel"
            aria-labelledby="settings-tab-chat-policy"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">04</span>
              <div><strong>对话策略</strong></div>
            </div>
            <label class="toggle-row" id="settingsWebSearchRow">
              <span
                ><strong>联网搜索</strong
                ><small>开启后允许模型联网搜索</small></span
              >
              <input
                id="settingsChatWebSearch"
                type="checkbox"
                v-model="settings.draft.chatWebSearch"
              /><span class="toggle-ui"></span>
            </label>
            <label class="field-label"
              >联网方式
              <CustomSelect
                id="settingsChatWebSearchMode"
                v-model="settings.draft.chatWebSearchMode"
                aria-label="联网方式"
                :disabled="!settings.draft.chatWebSearch"
                :options="WEB_SEARCH_MODE_OPTIONS"
                @change="settings.resetWebSearchStatus()"
              />
            </label>
            <div
              class="field-label"
              v-show="settings.draft.chatWebSearchMode === 'module'"
              id="webSearchModuleField"
            >
              <label for="webSearchModuleUrl">联网服务地址</label>
              <div class="proxy-address-row">
                <div
                  ref="webSearchCombo"
                  class="proxy-url-combo"
                  id="webSearchUrlCombo"
                >
                  <input
                    :value="settings.draft.webSearchModuleUrl"
                    id="webSearchModuleUrl"
                    type="url"
                    placeholder="https://…"
                    autocomplete="off"
                    spellcheck="false"
                    @input="onWebSearchModuleUrlInput"
                    @focus="webSearchHistory.length && openWebSearchHistory()"
                    @blur="rememberCurrentWebSearchUrl($event)"
                  /><button
                    class="proxy-history-toggle"
                    id="webSearchHistoryToggle"
                    type="button"
                    aria-label="联网服务地址历史"
                    aria-haspopup="listbox"
                    :aria-expanded="webSearchHistoryOpen"
                    aria-controls="webSearchHistoryMenu"
                    :disabled="!webSearchHistory.length"
                    @mousedown.prevent
                    @click="toggleWebSearchHistory"
                  >
                    ▾
                  </button>
                </div>
                <Teleport to="body">
                  <div
                    v-show="webSearchHistoryOpen"
                    id="webSearchHistoryMenu"
                    ref="webSearchMenu"
                    class="proxy-history-menu"
                    role="listbox"
                    aria-label="联网服务地址历史"
                  >
                    <div
                      v-for="url in webSearchHistory"
                      :key="url"
                      class="proxy-history-item"
                      :class="{
                        selected: url === settings.draft.webSearchModuleUrl,
                      }"
                    >
                      <button
                        type="button"
                        class="proxy-history-select"
                        role="option"
                        :title="url"
                        :aria-selected="
                          url === settings.draft.webSearchModuleUrl
                        "
                        @mousedown.prevent
                        @click="chooseWebSearchHistory(url)"
                      >
                        <span class="proxy-history-url">{{ url }}</span>
                      </button>
                      <button
                        type="button"
                        class="proxy-history-delete"
                        title="删除这条记录"
                        :aria-label="`删除 ${url}`"
                        @mousedown.prevent
                        @click="removeWebSearchHistory(url, $event)"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                </Teleport>
                <button
                  class="secondary-button"
                  id="testWebSearchModule"
                  type="button"
                  :disabled="settings.webSearchTesting"
                  @click="settings.testWebSearchModule()"
                >
                  {{ settings.webSearchTesting ? '测试中' : '测试连接' }}
                </button>
              </div>
              <small
                class="proxy-test-status"
                :class="settings.webSearchStatusKind"
                id="webSearchModuleStatus"
                >{{ settings.webSearchStatus }}</small
              >
            </div>
            <label class="field-label"
              >历史图片
              <CustomSelect
                id="chatHistoryImages"
                v-model="settings.draft.chatHistoryImages"
                :options="[
                  { value: 'id', label: '仅保留图片 ID' },
                  { value: 'all', label: '每轮携带历史图片' },
                ]"
              />
            </label>
            <label class="field-label"
              >对话排序方式
              <CustomSelect
                id="conversationSort"
                v-model="settings.draft.conversationSort"
                :options="[
                  { value: 'updated', label: '更新时间' },
                  { value: 'created', label: '创建时间' },
                ]"
              />
            </label>
            <label class="toggle-row"
              ><span
                ><strong>缓存对话模型发送的图片</strong>
                <small
                  >将模型回复中的外链图片保存到本机，避免链接失效或每次加载内容变化；站内生成的图片不受影响</small
                ></span
              >
              <input
                id="cacheChatImages"
                type="checkbox"
                v-model="settings.draft.cacheChatImages"
              /><span class="toggle-ui"></span>
            </label>
            <label class="toggle-row"
              ><span
                ><strong>对话发图使用预览图</strong>
                <small>关闭后按图片策略中的压缩设置提交原尺寸图片</small></span
              >
              <input
                id="chatImagePreview"
                type="checkbox"
                v-model="settings.draft.chatImagePreview"
              /><span class="toggle-ui"></span>
            </label>
            <label class="toggle-row"
              ><span
                ><strong>回传推理内容</strong>
                <small>使用 reasoning_content, 需接口支持</small></span
              >
              <input
                id="chatSendReasoning"
                type="checkbox"
                v-model="settings.draft.chatSendReasoning"
              /><span class="toggle-ui"></span>
            </label>
            <label class="toggle-row"
              ><span
                ><strong>性能监控</strong>
                <small
                  >在回复下方显示首字延迟、输出速度和总耗时</small
                ></span
              >
              <input
                id="showChatMetrics"
                type="checkbox"
                v-model="settings.draft.showChatMetrics"
              /><span class="toggle-ui"></span>
            </label>
          </div>
          <div
            class="settings-section"
            v-show="activeTab === 'images'"
            id="settings-panel-images"
            role="tabpanel"
            aria-labelledby="settings-tab-images"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">05</span>
              <div>
                <strong>图片策略</strong>
              </div>
            </div>
            <label class="toggle-row"
              ><span
                ><strong>压缩接口图片</strong
                ><small
                  >图片超过目标体积时压缩为 WebP, 本地缓存和历史记录仍保留原图,
                  GIF 为保留动画不会压缩</small
                ></span
              ><input
                v-model="settings.draft.compressRequestImages"
                type="checkbox"
                id="compressRequestImages" /><span class="toggle-ui"></span
            ></label>
            <label class="field-label"
              >单张图片目标体积 (MB)<input
                v-model.number="settings.draft.requestImageCompressionLimitMb"
                id="requestImageCompressionLimit"
                type="number"
                min="0.1"
                step="0.1"
                inputmode="decimal"
              /><small class="field-help"
                >默认 1MB, 只调整编码质量, 不改变像素宽高和比例,
                无法达到目标时会保留原尺寸并使用更小的提交副本</small
              ></label
            >
            <label class="toggle-row">
              <span
                ><strong>防止上游优化提示词</strong>
                <small
                  >会在原文前添加保留提示词的指令,
                  但供应商是否遵从由其实现决定</small
                ></span
              >
              <input
                id="imagePreventPromptRewrite"
                type="checkbox"
                v-model="settings.draft.imagePreventPromptRewrite"
              /><span class="toggle-ui"></span>
            </label>
          </div>
          <div
            class="settings-section compact-section"
            v-show="activeTab === 'agent'"
            id="settings-panel-agent"
            role="tabpanel"
            aria-labelledby="settings-tab-agent"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">06</span>
              <div><strong>生图 Agent</strong></div>
            </div>
            <label class="toggle-row"
              ><span><strong>由 AI 决定生图参数</strong></span>
              <input
                id="imageAgentAutoParameters"
                type="checkbox"
                v-model="settings.draft.imageAgentAutoParameters"
              /><span class="toggle-ui"></span>
            </label>
            <div class="agent-retry-group">
            <label class="toggle-row"
              ><span
                ><strong>将生成图预览回传给对话模型</strong>
                <small>用于检查生成效果, 会额外消耗图片 token</small></span
              >
              <input
                id="imageAgentPreview"
                type="checkbox"
                v-model="settings.draft.imageAgentPreview"
              /><span class="toggle-ui"></span>
            </label>
            <div class="agent-retry-child" v-show="settings.draft.imageAgentPreview">
              <label class="toggle-row">
                <span><strong>效果不符时重试</strong></span>
                <input
                  id="imageAgentRetryMismatch"
                  type="checkbox"
                  v-model="settings.draft.imageAgentRetryMismatch"
                  :disabled="!settings.draft.imageAgentPreview"
                /><span class="toggle-ui"></span>
              </label>
              <label class="field-label agent-retry-limit" v-show="settings.draft.imageAgentRetryMismatch">
                <span>每轮最多重试</span>
                <input
                  id="imageAgentMismatchRetryLimit"
                  type="number"
                  min="0"
                  max="5"
                  step="1"
                  v-model.number="settings.draft.imageAgentMismatchRetryLimit"
                />
                <span>次</span>
              </label>
            </div>
            </div>
            <div class="agent-retry-group">
            <label class="toggle-row"
              ><span><strong>生图失败时重试</strong></span>
              <input
                id="imageAgentRetryErrors"
                type="checkbox"
                v-model="settings.draft.imageAgentRetryErrors"
              /><span class="toggle-ui"></span>
            </label>
            <label class="field-label agent-retry-limit" v-show="settings.draft.imageAgentRetryErrors">
              <span>每轮最多重试</span>
              <input
                id="imageAgentErrorRetryLimit"
                type="number"
                min="0"
                max="5"
                step="1"
                v-model.number="settings.draft.imageAgentErrorRetryLimit"
              />
              <span>次</span>
            </label>
            </div>
            <label class="field-label">
              Agent 生图补充提示词
              <textarea
                v-model="settings.draft.imageAgentInstruction"
                id="imageAgentInstruction"
                rows="4"
                placeholder="给对话模型的额外生图要求"
              ></textarea>
            </label>
          </div>
          <div
            class="settings-section compact-section"
            v-show="activeTab === 'prompts'"
            id="settings-panel-prompts"
            role="tabpanel"
            aria-labelledby="settings-tab-prompts"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">07</span>
              <div>
                <strong>提示词偏好</strong
                ><small>系统提示词会随对应请求发送</small>
              </div>
            </div>
            <label class="field-label"
              >系统提示词<textarea
                v-model="settings.draft.systemPrompt"
                id="systemPrompt"
                rows="3"
                placeholder="例如: 你是一位简洁, 直接的中文助手，使用中文思考"
              ></textarea
              ><small class="field-help"
                >作为对话请求中的 system 消息发送, 不会拼接到生图关键词</small
              ></label
            >
            <label class="field-label"
              >润色系统提示词<textarea
                v-model="settings.draft.imagePolishSystemPrompt"
                id="imagePolishSystemPrompt"
                rows="4"
                placeholder="定义润色模型的角色和输出规则"
              ></textarea
              ><small class="field-help"
                >作为润色请求中的 system 消息发送,
                用于定义润色模型的角色和输出规则</small
              ></label
            >
          </div>
          <div
            class="settings-section compact-section"
            v-show="activeTab === 'habits'"
            id="settings-panel-habits"
            role="tabpanel"
            aria-labelledby="settings-tab-habits"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">08</span>
              <div>
                <strong>操作习惯</strong><small>默认视图、重试与输入保存习惯设置</small>
              </div>
            </div>
            <label class="field-label"
              >默认打开的视图
              <CustomSelect
                id="defaultView"
                v-model="settings.draft.defaultView"
                :options="[
                  { value: 'chat', label: '对话' },
                  { value: 'image', label: '生图' },
                ]"
              />
              <small class="field-help">打开站点或地址无效时默认进入的视图</small>
            </label>
            <label class="toggle-row"
              ><span
                ><strong>重试请求后删除旧记录 (仅失败)</strong
                ><small
                  >新请求发出后删除失败旧记录, 不等待结果;
                  成功、部分成功或含收藏内容的记录保留。</small
                ></span
              ><input
                id="deleteRetriedRecordOnSuccess"
                type="checkbox"
                v-model="settings.draft.deleteRetriedRecordOnSuccess" /><span
                class="toggle-ui"
              ></span
            ></label>
            <label class="toggle-row"
              ><span
                ><strong>生图后清空对话框</strong
                ><small
                  >提交生图后清空提示词，保留参考图；重试不影响正在编辑的输入。</small
                ></span
              ><input
                id="clearInputAfterSubmit"
                type="checkbox"
                v-model="settings.draft.clearInputAfterSubmit" /><span
                class="toggle-ui"
              ></span
            ></label>
            <label class="toggle-row"
              ><span
                ><strong>输入内容持久化</strong>
                <small
                  >开启后, 生图关键词和对话草稿保存到本机, 刷新后仍保留;
                  关闭后仅在当前页面保留</small
                ></span
              ><input
                id="persistInputContent"
                type="checkbox"
                v-model="settings.draft.persistInputContent"
              /><span class="toggle-ui"></span>
            </label>
            <label class="toggle-row"
              ><span
                ><strong>成功请求也显示重试按钮</strong
                ><small>在已完成的生图记录上也提供重试操作。</small></span
              ><input
                id="alwaysShowRetryButton"
                type="checkbox"
                v-model="settings.draft.alwaysShowRetryButton" /><span
                class="toggle-ui"
              ></span
            ></label>
          </div>
          <div
            class="settings-section compact-section"
            v-show="activeTab === 'display'"
            id="settings-panel-display"
            role="tabpanel"
            aria-labelledby="settings-tab-display"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">09</span>
              <div><strong>外观与隐私</strong></div>
            </div>
            <label class="field-label"
              >主题<CustomSelect
                id="themeSetting"
                v-model="settings.draft.theme"
                :options="[
                  { value: 'dark', label: '深色' },
                  { value: 'light', label: '浅色' },
                  { value: 'system', label: '跟随系统' },
                ]"
            /></label>
            <div class="image-privacy-settings">
              <label class="toggle-row"
                ><span><strong>图片隐私遮罩</strong></span
                ><input
                  v-model="settings.draft.imagePrivacyEnabled"
                  type="checkbox"
                  id="imagePrivacyEnabled" /><span class="toggle-ui"></span
              ></label>
              <label
                class="field-label"
                :class="{
                  'is-disabled': !settings.draft.imagePrivacyEnabled,
                }"
                >遮罩范围<CustomSelect
                  v-model="settings.draft.imagePrivacyMode"
                  id="imagePrivacyMode"
                  :disabled="!settings.draft.imagePrivacyEnabled"
                  :options="[
                    { value: 'single', label: '单张图片' },
                    { value: 'list', label: '生图列表' },
                  ]"
              /></label>
            </div>
            <label class="toggle-row"
              ><span
                ><strong>演示模式</strong
                ><small>不填写 Key 时也能体验完整交互</small></span
              ><input
                v-model="settings.draft.demoMode"
                type="checkbox"
                id="demoMode" /><span class="toggle-ui"></span
            ></label>
          </div>
          <div
            class="settings-section compact-section data-management-section"
            v-show="activeTab === 'data'"
            id="settings-panel-data"
            role="tabpanel"
            aria-labelledby="settings-tab-data"
            tabindex="0"
          >
            <div class="section-title">
              <span class="section-number">10</span>
              <div>
                <strong>数据管理</strong
                ><small>所有数据保存在本机浏览器中</small>
              </div>
            </div>
            <div class="data-management-actions">
              <button
                class="secondary-button"
                id="exportWorkspace"
                type="button"
                :disabled="ui.exporting"
                @click="data.open('export')"
              >
                {{ ui.exporting ? '导出中' : '导出' }}</button
              ><button
                class="secondary-button"
                id="importWorkspace"
                type="button"
                :disabled="data.importProgress.active"
                @click="importInput?.click()"
              >
                {{ data.importProgress.active ? '导入中' : '导入' }}</button
              ><button
                class="secondary-button danger"
                id="resetLocalData"
                type="button"
                @click="data.open('clear')"
              >
                清除数据</button
              ><input
                ref="importInput"
                type="file"
                id="workspaceImportFile"
                accept="application/json,application/zip,.json,.zip"
                hidden
                @change="importBackup"
              />
            </div>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <span></span>
        <div>
          <button
            class="secondary-button"
            id="cancelSettings"
            @click="settings.close()"
          >
            取消</button
          ><button
            class="primary-button"
            id="saveSettings"
            @click="settings.save()"
          >
            保存设置
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
