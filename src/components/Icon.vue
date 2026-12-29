<script setup lang="ts">
import { computed, type Component } from 'vue'
import type { KubaiIconProps } from 'kubai-icons-vue/line'
import AlertTriangle from 'kubai-icons-vue/line/icons/triangle-alert'
import AppWindow from 'kubai-icons-vue/line/icons/app-window'
import ArrowDown from 'kubai-icons-vue/line/icons/arrow-down'
import ArrowLeft from 'kubai-icons-vue/line/icons/arrow-left'
import ArrowLeftRight from 'kubai-icons-vue/line/icons/arrow-left-right'
import ArrowRight from 'kubai-icons-vue/line/icons/arrow-right'
import ArrowUp from 'kubai-icons-vue/line/icons/arrow-up'
import BarChart from 'kubai-icons-vue/line/icons/chart-bar'
import BookOpen from 'kubai-icons-vue/line/icons/book-open'
import BookStack from 'kubai-icons-vue/line/icons/book-stack'
import Bookmark from 'kubai-icons-vue/line/icons/bookmark'
import Calendar from 'kubai-icons-vue/line/icons/calendar'
import Check from 'kubai-icons-vue/line/icons/check'
import ChevronDown from 'kubai-icons-vue/line/icons/chevron-down'
import ChevronRight from 'kubai-icons-vue/line/icons/chevron-right'
import ChevronUp from 'kubai-icons-vue/line/icons/chevron-up'
import Clock from 'kubai-icons-vue/line/icons/clock'
import Columns2 from 'kubai-icons-vue/line/icons/columns-2'
import Command from 'kubai-icons-vue/line/icons/command'
import Copy from 'kubai-icons-vue/line/icons/copy'
import Download from 'kubai-icons-vue/line/icons/download'
import ExternalLink from 'kubai-icons-vue/line/icons/external-link'
import Eye from 'kubai-icons-vue/line/icons/eye'
import FileArchive from 'kubai-icons-vue/line/icons/file-archive'
import FileText from 'kubai-icons-vue/line/icons/file-text'
import Flame from 'kubai-icons-vue/line/icons/flame'
import Folder from 'kubai-icons-vue/line/icons/folder'
import FolderOpen from 'kubai-icons-vue/line/icons/folder-open'
import FolderSearch from 'kubai-icons-vue/line/icons/folder-search'
import FolderUp from 'kubai-icons-vue/line/icons/folder-up'
import Globe from 'kubai-icons-vue/line/icons/globe'
import Grid from 'kubai-icons-vue/line/icons/grid'
import Image from 'kubai-icons-vue/line/icons/image'
import Languages from 'kubai-icons-vue/line/icons/languages'
import Layers from 'kubai-icons-vue/line/icons/layers'
import LayoutGrid from 'kubai-icons-vue/line/icons/layout-grid'
import ListChecks from 'kubai-icons-vue/line/icons/list-checks'
import Locate from 'kubai-icons-vue/line/icons/locate'
import Lock from 'kubai-icons-vue/line/icons/lock'
import Maximize from 'kubai-icons-vue/line/icons/maximize'
import Minimize from 'kubai-icons-vue/line/icons/minimize'
import Minus from 'kubai-icons-vue/line/icons/minus'
import Monitor from 'kubai-icons-vue/line/icons/monitor'
import Moon from 'kubai-icons-vue/line/icons/moon'
import MoreHorizontal from 'kubai-icons-vue/line/icons/more-horizontal'
import Move from 'kubai-icons-vue/line/icons/move'
import Palette from 'kubai-icons-vue/line/icons/palette'
import PanelRight from 'kubai-icons-vue/line/icons/panel-right'
import Pencil from 'kubai-icons-vue/line/icons/pencil'
import Pin from 'kubai-icons-vue/line/icons/pin'
import Plus from 'kubai-icons-vue/line/icons/plus'
import RotateCw from 'kubai-icons-vue/line/icons/rotate-cw'
import ScanLine from 'kubai-icons-vue/line/icons/scan-line'
import Search from 'kubai-icons-vue/line/icons/search'
import Settings from 'kubai-icons-vue/line/icons/settings'
import Sliders from 'kubai-icons-vue/line/icons/sliders'
import Sparkles from 'kubai-icons-vue/line/icons/sparkles'
import Star from 'kubai-icons-vue/line/icons/star'
import Sun from 'kubai-icons-vue/line/icons/sun'
import Tag from 'kubai-icons-vue/line/icons/tag'
import Trash from 'kubai-icons-vue/line/icons/trash'
import Undo from 'kubai-icons-vue/line/icons/undo'
import Upload from 'kubai-icons-vue/line/icons/upload'
import X from 'kubai-icons-vue/line/icons/x'
import ZoomIn from 'kubai-icons-vue/line/icons/zoom-in'
import ZoomOut from 'kubai-icons-vue/line/icons/zoom-out'

const ICONS: Record<string, Component> = {
  'alert-triangle': AlertTriangle,
  'app-window': AppWindow,
  'arrow-down': ArrowDown,
  'arrow-left': ArrowLeft,
  'arrow-left-right': ArrowLeftRight,
  'arrow-right': ArrowRight,
  'arrow-up': ArrowUp,
  'bar-chart': BarChart,
  'book-open': BookOpen,
  bookmark: Bookmark,
  books: BookStack,
  calendar: Calendar,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  clock: Clock,
  'columns-2': Columns2,
  command: Command,
  copy: Copy,
  download: Download,
  edit: Pencil,
  'external-link': ExternalLink,
  eye: Eye,
  'file-archive': FileArchive,
  'file-text': FileText,
  flame: Flame,
  folder: Folder,
  'folder-open': FolderOpen,
  'folder-search': FolderSearch,
  'folder-up': FolderUp,
  globe: Globe,
  grid: Grid,
  image: Image,
  languages: Languages,
  layers: Layers,
  'layout-grid': LayoutGrid,
  'list-checks': ListChecks,
  locate: Locate,
  lock: Lock,
  maximize: Maximize,
  minimize: Minimize,
  minus: Minus,
  monitor: Monitor,
  moon: Moon,
  'more-horizontal': MoreHorizontal,
  move: Move,
  palette: Palette,
  'panel-right': PanelRight,
  pin: Pin,
  plus: Plus,
  refresh: RotateCw,
  'rotate-cw': RotateCw,
  'scan-line': ScanLine,
  search: Search,
  settings: Settings,
  'sliders-horizontal': Sliders,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  tag: Tag,
  'trash-2': Trash,
  undo: Undo,
  upload: Upload,
  x: X,
  'zoom-in': ZoomIn,
  'zoom-out': ZoomOut,
}

const props = withDefaults(
  defineProps<{
    name: string
    size?: number
    strokeWidth?: number
    variant?: KubaiIconProps['variant']
    filled?: boolean
    trigger?: KubaiIconProps['trigger']
  }>(),
  {
    size: 18,
    strokeWidth: 1.75,
    variant: 'line-duo',
    filled: false,
    trigger: 'parent',
  },
)

const iconComponent = computed(() => ICONS[props.name])
const resolvedVariant = computed<KubaiIconProps['variant']>(() => (props.filled ? 'fill' : props.variant))
</script>

<template>
  <component
    :is="iconComponent"
    v-if="iconComponent"
    :size="size"
    :stroke-width="strokeWidth"
    :variant="resolvedVariant"
    :trigger="trigger"
    class="shrink-0"
  />
</template>
