<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener } from '../composables/useEventListener'
import {
  bindSidebarResize,
  bindSidebarTitles,
} from '../utils/sidebar-resize.js'
import { useChatStore } from '../stores/chat'
import { useWorkspaceStore } from '../stores/workspace'
import { useInterfaceStore } from '../stores/interface'
const workspace = useWorkspaceStore()
const ui = useInterfaceStore()
const chat = useChatStore()
const conversations = computed(() => {
  const updatedAt = (item: (typeof workspace.state.conversations)[number]) =>
    Math.max(
      item.createdAt,
      item.updatedAt || 0,
      item.messages?.[item.messages.length - 1]?.createdAt || item.createdAt,
    )
  const time =
    workspace.state.settings.conversationSort === 'created'
      ? (item: (typeof workspace.state.conversations)[number]) => item.createdAt
      : updatedAt
  return [...workspace.state.conversations]
    .filter((item) => item.messages.length > 0 && !item.archived)
    .sort((first, second) => time(second) - time(first))
})
const archivedConversations = computed(() =>
  [...workspace.state.conversations]
    .filter((item) => item.messages.length > 0 && item.archived)
    .sort((first, second) => (second.archivedAt || 0) - (first.archivedAt || 0)),
)
const showArchived = ref(false)
const visibleConversations = computed(() => {
  const rows: Array<
    | {
        kind: 'conversation'
        conversation: (typeof workspace.state.conversations)[number]
      }
    | { kind: 'archive'; count: number }
  > = conversations.value.map((conversation) => ({
    kind: 'conversation',
    conversation,
  }))
  if (!chat.conversationSelectionMode && archivedConversations.value.length) {
    rows.push({ kind: 'archive', count: archivedConversations.value.length })
    if (showArchived.value)
      rows.push(
        ...archivedConversations.value.map((conversation) => ({
          kind: 'conversation' as const,
          conversation,
        })),
      )
  }
  return rows
})
const CONVERSATION_BATCH = 60
const conversationLimit = ref(CONVERSATION_BATCH)
const renderedConversations = computed(() =>
  visibleConversations.value.slice(0, conversationLimit.value),
)
const hiddenConversationCount = computed(() =>
  Math.max(0, visibleConversations.value.length - conversationLimit.value),
)
function loadMoreConversations() {
  conversationLimit.value += CONVERSATION_BATCH
}
watch(
  () => workspace.state.activeConversationId,
  (id) => {
    const index = visibleConversations.value.findIndex(
      (row) => row.kind === 'conversation' && row.conversation.id === id,
    )
    if (index >= conversationLimit.value)
      conversationLimit.value = Math.min(
        visibleConversations.value.length,
        index + 1,
      )
  },
)
const editingId = ref('')
const editingTitle = ref('')
const titleInput = ref<HTMLInputElement | null>(null)
let ignoreBlur = false
const menuId = ref('')
const menuPosition = ref({ left: '0px', top: '0px' })
const menuConversation = computed(() =>
  workspace.state.conversations.find((item) => item.id === menuId.value),
)
const menu = ref<HTMLElement | null>(null)
let disposeResize: (() => void) | undefined
let disposeTitles: (() => void) | undefined
onMounted(() => {
  disposeResize = bindSidebarResize(
    document.getElementById('sidebar'),
    document.getElementById('sidebarResize'),
    () => {
      ui.sidebarCollapsed = true
    },
  )
  disposeTitles = bindSidebarTitles(document.getElementById('conversationList'))
})
onBeforeUnmount(() => {
  disposeResize?.()
  disposeTitles?.()
})
function closeMenu() {
  menuId.value = ''
}
async function openMenu(id: string, event: MouseEvent) {
  if (menuId.value === id) {
    closeMenu()
    return
  }
  menuId.value = id
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  await nextTick()
  menuPosition.value = {
    left: Math.max(8, Math.min(rect.right + 6, window.innerWidth - 180)) + 'px',
    top:
      Math.max(
        8,
        Math.min(
          rect.bottom + 4,
          window.innerHeight - (menu.value?.offsetHeight || 190) - 8,
        ),
      ) + 'px',
  }
}
useEventListener(document, 'click', (event) => {
  if (
    !(event.target as Element).closest(
      '.conversation-row-menu, .conversation-more',
    )
  )
    closeMenu()
})
useEventListener(window, 'resize', closeMenu)
useEventListener(
  document,
  'scroll',
  (event) => {
    if (!(event.target as Element).closest?.('.conversation-row-menu'))
      closeMenu()
  },
  { capture: true },
)
useEventListener(window, 'keydown', (event) => {
  if (event.key === 'Escape') closeMenu()
})

function setTitleInput(el: unknown) {
  titleInput.value = el instanceof HTMLInputElement ? el : null
}

async function startRename(id: string, currentTitle: string) {
  editingId.value = id
  editingTitle.value = currentTitle
  await nextTick()
  const input = titleInput.value
  if (!input) return
  input.focus()
  input.select()
}

function cancelRename() {
  ignoreBlur = true
  editingId.value = ''
  editingTitle.value = ''
  void nextTick(() => {
    ignoreBlur = false
  })
}

function commitRename() {
  if (!editingId.value) return
  if (ignoreBlur) return
  const id = editingId.value
  const title = editingTitle.value
  editingId.value = ''
  editingTitle.value = ''
  chat.renameConversation(id, title)
}

function toggleSelectionMode() {
  cancelRename()
  chat.toggleConversationSelection()
}

function onRenameKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    event.preventDefault()
    commitRename()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancelRename()
  }
}
</script>

<template>
  <aside
    :class="{ open: ui.sidebarOpen }"
    class="sidebar"
    id="sidebar"
    aria-label="会话侧栏"
  >
    <div
      id="sidebarResize"
      class="sidebar-resize"
      role="separator"
      aria-label="调整对话侧栏宽度"
      aria-orientation="vertical"
      aria-valuemin="160"
      aria-valuemax="520"
      aria-valuenow="274"
      tabindex="0"
    ></div>
    <button
      class="icon-button mobile-only"
      id="closeSidebar"
      aria-label="关闭侧栏"
      @click="ui.sidebarOpen = false"
    >
      ×
    </button>
    <button
      class="new-chat-button"
      id="newChatButton"
      @click="chat.newConversation()"
    >
      <span class="button-glyph">＋</span> 新建对话
      <span class="shortcut-hint">⌘ K</span>
    </button>

    <div class="sidebar-section-heading">
      <div class="conversation-heading-label">
        <span>最近对话</span
        ><span class="conversation-count" id="conversationCount">{{
          conversations.length
        }}</span>
      </div>
      <div class="conversation-header-actions">
        <button
          id="toggleConversationSelection"
          class="conversation-multi-toggle"
          type="button"
          :aria-pressed="chat.conversationSelectionMode"
          data-tooltip="批量选择对话"
          @click="toggleSelectionMode"
        >
          {{ chat.conversationSelectionMode ? '退出多选' : '多选' }}
        </button>
      </div>
    </div>
    <div
      v-if="chat.conversationSelectionMode"
      class="conversation-selection-bar"
      id="conversationSelectionBar"
      aria-label="对话批量操作"
    >
      <span id="conversationSelectionCount"
        >{{ chat.selectedConversations.size }} 项</span
      >
      <button id="conversationSelectAll" @click="chat.toggleAllConversations">
        {{ chat.allConversationsSelected ? '取消全选' : '全选' }}
      </button>
      <button
        id="conversationDeleteSelected"
        class="danger-action"
        :disabled="!chat.selectedConversations.size"
        @click="chat.deleteSelectedConversations"
      >
        删除
      </button>
      <button
        id="conversationSelectionDone"
        @click="chat.exitConversationSelection"
      >
        完成
      </button>
    </div>
    <div
      class="conversation-list"
      id="conversationList"
      @scroll.passive="
        (event) => {
          const el = event.currentTarget as HTMLElement
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 80)
            loadMoreConversations()
        }
      "
    >
      <template
        v-for="row in renderedConversations"
        :key="row.kind === 'conversation' ? row.conversation.id : 'archive'"
      >
        <button
          v-if="row.kind === 'archive'"
          class="conversation-archive-toggle"
          type="button"
          :aria-expanded="showArchived"
          @click="showArchived = !showArchived"
        >
          <span>已归档</span>
          <span class="conversation-count">{{ row.count }}</span>
          <span class="conversation-archive-chevron" aria-hidden="true">{{
            showArchived ? '▾' : '▸'
          }}</span>
        </button>
        <div
          v-else-if="row.kind === 'conversation'"
          class="conversation-row"
          :class="{
            editing: editingId === row.conversation.id,
            archived: row.conversation.archived,
          }"
        >
          <label
            v-if="chat.conversationSelectionMode"
            class="conversation-item conversation-select-item"
            :class="{
              active:
                row.conversation.id === workspace.state.activeConversationId,
            }"
          >
            <input
              type="checkbox"
              :checked="chat.selectedConversations.has(row.conversation.id)"
              :disabled="chat.isGenerating(row.conversation.id)"
              @change="chat.toggleSelectedConversation(row.conversation.id)"
            />
            <span class="conversation-title">{{
              row.conversation.title
            }}</span>
          </label>
          <template v-else-if="editingId === row.conversation.id">
            <input
              :ref="setTitleInput"
              class="conversation-title-input"
              :value="editingTitle"
              aria-label="编辑对话标题"
              @input="editingTitle = ($event.target as HTMLInputElement).value"
              @keydown="onRenameKeydown"
              @blur="commitRename"
            />
          </template>
          <template v-else>
            <button
              class="conversation-item"
              :class="{
                active:
                  row.conversation.id === workspace.state.activeConversationId,
              }"
              :aria-busy="chat.isGenerating(row.conversation.id)"
              @click="chat.selectConversation(row.conversation.id)"
              @dblclick.stop="
                startRename(row.conversation.id, row.conversation.title)
              "
            >
              <span
                class="conversation-icon"
                :class="{
                  'is-generating': chat.isGenerating(row.conversation.id),
                }"
                >{{
                  chat.isGenerating(row.conversation.id)
                    ? ''
                    : row.conversation.id ===
                        workspace.state.activeConversationId
                      ? '●'
                      : '○'
                }}</span
              >
              <span class="conversation-title">{{
                row.conversation.title
              }}</span>
            </button>
            <div class="conversation-actions">
              <button
                class="conversation-action conversation-more"
                aria-label="对话操作"
                aria-haspopup="menu"
                :aria-expanded="menuId === row.conversation.id"
                @click.stop="openMenu(row.conversation.id, $event)"
              >
                ⋯
              </button>
            </div>
          </template>
        </div>
      </template>
      <button
        v-if="hiddenConversationCount"
        type="button"
        class="load-more-conversations"
        @click="loadMoreConversations"
      >
        显示更多对话（还有 {{ hiddenConversationCount }} 个）
      </button>
    </div>
  </aside>
  <Teleport to="body">
    <div
      v-if="menuConversation"
      ref="menu"
      class="conversation-row-menu"
      :style="menuPosition"
      role="menu"
      @click="closeMenu"
    >
      <button
        class="rename-conversation"
        role="menuitem"
        @click="startRename(menuConversation.id, menuConversation.title)"
      >
        重命名对话
      </button>
      <button
        class="duplicate-conversation"
        role="menuitem"
        :disabled="chat.isGenerating(menuId)"
        @click="chat.duplicateConversation(menuConversation.id)"
      >
        复制对话
      </button>
      <button
        class="copy-conversation-markdown"
        role="menuitem"
        :disabled="!menuConversation.messages.length || ui.exporting"
        @click="chat.exportConversation('clipboard', menuConversation.id)"
      >
        复制为 Markdown
      </button>
      <button
        role="menuitem"
        :disabled="!menuConversation.messages.length || ui.exporting"
        @click="chat.exportConversation('markdown', menuConversation.id)"
      >
        导出 Markdown
      </button>
      <button
        role="menuitem"
        :disabled="!menuConversation.messages.length || ui.exporting"
        @click="chat.exportConversation('html', menuConversation.id)"
      >
        导出 HTML
      </button>
      <button
        class="archive-conversation"
        role="menuitem"
        :disabled="chat.isGenerating(menuId)"
        @click="
          chat.archiveConversation(
            menuConversation.id,
            !menuConversation.archived,
          )
        "
      >
        {{ menuConversation.archived ? '取消归档' : '归档对话' }}
      </button>
      <button
        class="delete-conversation danger-action"
        role="menuitem"
        @click="chat.deleteConversation(menuConversation.id)"
      >
        删除对话
      </button>
    </div>
  </Teleport>
</template>
