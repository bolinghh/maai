<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Comic } from '../types'
import { useTheme } from '../composables/useTheme'
import { useToast } from '../composables/useToast'
import Icon from './Icon.vue'

interface CommandAction {
  id: string
  group: '漫画' | '快捷指令' | '主题与色板'
  label: string
  sub?: string
  icon: string
  keywords?: string
  swatch?: string
  run: () => void
}

const props = defineProps<{
  modelValue: boolean
  comics: Comic[]
  nativeSupported: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'open-comic', comic: Comic): void
  (e: 'import-files'): void
  (e: 'import-folder'): void
  (e: 'open-bookmarks'): void
  (e: 'open-jobs'): void
  (e: 'open-stats'): void
  (e: 'open-health'): void
  (e: 'toggle-select'): void
}>()

const theme = useTheme()
const toast = useToast()
const query = ref('')
const activeIndex = ref(0)
const inputEl = ref<HTMLInputElement>()
let opener: HTMLElement | null = null

function close() {
  emit('update:modelValue', false)
}

const allItems = computed<CommandAction[]>(() => {
  const q = query.value.trim().toLowerCase()
  const items: CommandAction[] = []

  const matchedComics = (q
    ? props.comics.filter((c) => {
        const hay = `${c.title} ${c.series || ''} ${c.author || ''} ${(c.tags || []).join(' ')}`.toLowerCase()
        return hay.includes(q)
      })
    : [...props.comics].sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0))
  ).slice(0, q ? 10 : 5)

  for (const c of matchedComics) {
    const pct = c.totalPages ? `${Math.min(100, Math.round((c.lastPosition / c.totalPages) * 100))}%` : ''
    items.push({
      id: `comic:${c.id}`,
      group: '漫画',
      label: c.title,
      sub: c.lastReadAt > 0 && pct ? `已读 ${pct}` : c.series || (c.format === 'pdf' ? 'PDF' : '图片'),
      icon: 'book-open',
      run: () => {
        close()
        emit('open-comic', c)
      },
    })
  }

  const actions: CommandAction[] = [
    {
      id: 'act:import-files',
      group: '快捷指令',
      label: '导入漫画文件（PDF / CBZ / CBR / 图片）',
      icon: 'file-text',
      keywords: 'import file pdf cbz cbr 导入 文件',
      run: () => { close(); emit('import-files') },
    },
    {
      id: 'act:import-folder',
      group: '快捷指令',
      label: '导入漫画文件夹',
      icon: 'folder-open',
      keywords: 'import folder dir 导入 文件夹 目录',
      run: () => { close(); emit('import-folder') },
    },
    {
      id: 'act:bookmarks',
      group: '快捷指令',
      label: '打开书签列表',
      icon: 'bookmark',
      keywords: 'bookmark 书签',
      run: () => { close(); emit('open-bookmarks') },
    },
    {
      id: 'act:jobs',
      group: '快捷指令',
      label: '打开翻译任务与译文管理',
      icon: 'languages',
      keywords: 'translate job 翻译 任务 译文',
      run: () => { close(); emit('open-jobs') },
    },
    {
      id: 'act:stats',
      group: '快捷指令',
      label: '查看阅读统计',
      icon: 'bar-chart',
      keywords: 'stats 统计 阅读时长',
      run: () => { close(); emit('open-stats') },
    },
    {
      id: 'act:select',
      group: '快捷指令',
      label: '进入批量管理模式',
      icon: 'list-checks',
      keywords: 'batch select 批量 管理 多选',
      run: () => { close(); emit('toggle-select') },
    },
  ]

  if (props.nativeSupported) {
    actions.push({
      id: 'act:health',
      group: '快捷指令',
      label: '打开来源健康中心',
      icon: 'scan-line',
      keywords: 'health source 来源 健康 体检 缓存',
      run: () => { close(); emit('open-health') },
    })
  }

  const themeActions: CommandAction[] = [
    ...theme.palettes.map((p) => ({
      id: `palette:${p.v}`,
      group: '主题与色板' as const,
      label: `切换色板：${p.label}`,
      sub: theme.palette.value === p.v ? '当前使用' : p.subtitle,
      icon: 'palette',
      swatch: theme.isDark.value ? p.swatchDark : p.swatchLight,
      keywords: `palette theme color 色板 主题 ${p.label} ${p.subtitle} ${p.v}`,
      run: () => {
        theme.setPalette(p.v)
        toast.success(`已切换至「${p.label}」色板`)
        close()
      },
    })),
    ...theme.modes.map((m) => ({
      id: `mode:${m.v}`,
      group: '主题与色板' as const,
      label: `外观模式：${m.label}`,
      sub: theme.mode.value === m.v ? '当前使用' : undefined,
      icon: m.icon,
      keywords: `theme dark light system 亮色 暗色 夜间 深色 模式 ${m.label}`,
      run: () => {
        theme.set(m.v)
        toast.info(`外观已切换为${m.label}模式`)
        close()
      },
    })),
  ]

  const filterList = (list: CommandAction[]) =>
    q ? list.filter((a) => `${a.label} ${a.sub || ''} ${a.keywords || ''}`.toLowerCase().includes(q)) : list

  items.push(...filterList(actions))
  items.push(...filterList(themeActions))
  return items
})

const grouped = computed(() => {
  const groups: { name: CommandAction['group']; items: (CommandAction & { flatIndex: number })[] }[] = []
  let idx = 0
  for (const name of ['漫画', '快捷指令', '主题与色板'] as const) {
    const list = allItems.value.filter((i) => i.group === name)
    if (list.length) {
      groups.push({
        name,
        items: list.map((item) => ({ ...item, flatIndex: idx++ })),
      })
    }
  }
  return groups
})

watch(allItems, () => {
  activeIndex.value = 0
})

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      query.value = ''
      activeIndex.value = 0
      await nextTick()
      inputEl.value?.focus()
    } else {
      await nextTick()
      if (opener?.isConnected) opener.focus()
      opener = null
    }
  },
)

function move(delta: number) {
  const len = allItems.value.length
  if (!len) return
  activeIndex.value = (activeIndex.value + delta + len) % len
}

function runActive(event?: KeyboardEvent) {
  if (event?.isComposing) return
  const item = allItems.value[activeIndex.value]
  if (item) item.run()
}
</script>

<template>
  <Teleport to="body">
    <Transition name="view">
      <div
        v-if="modelValue"
        class="cmd-scrim"
        @click.self="close"
        @keydown.esc.stop.prevent="close"
      >
        <section
          class="cmd-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="全局命令面板"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.enter.prevent="runActive($event)"
        >
          <div class="cmd-input-row">
            <Icon name="command" :size="18" class="text-[color:var(--accent-text)]" trigger="none" />
            <input
              ref="inputEl"
              v-model="query"
              type="text"
              class="cmd-input"
              placeholder="搜索书库漫画、切换色板或执行快捷指令…"
              aria-label="命令面板搜索"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="icon-button !h-8 !w-8 !basis-8" aria-label="关闭命令面板" @click="close">
              <Icon name="x" :size="16" />
            </button>
          </div>

          <div class="cmd-list" role="listbox" aria-label="匹配结果">
            <template v-if="grouped.length">
              <div v-for="group in grouped" :key="group.name" class="mb-2 last:mb-0">
                <p class="cmd-group-label">{{ group.name }}</p>
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  role="option"
                  :aria-selected="activeIndex === item.flatIndex"
                  class="cmd-item"
                  :class="{ 'is-active': activeIndex === item.flatIndex }"
                  @mouseenter="activeIndex = item.flatIndex"
                  @click="item.run()"
                >
                  <span
                    v-if="item.swatch"
                    class="palette-swatch__dot"
                    :style="{ backgroundColor: item.swatch }"
                    aria-hidden="true"
                  />
                  <Icon v-else :name="item.icon" :size="16" trigger="none" />
                  <span class="min-w-0 truncate font-medium">{{ item.label }}</span>
                  <span v-if="item.sub" class="cmd-item__sub">{{ item.sub }}</span>
                </button>
              </div>
            </template>
            <div v-else class="py-10 text-center text-sm text-[color:var(--text-dim)]">
              没有找到与“{{ query }}”匹配的漫画或指令
            </div>
          </div>

          <footer class="cmd-footer">
            <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
            <span class="tabular-nums">共 {{ allItems.length }} 项</span>
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
