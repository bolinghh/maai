<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { translationProviders, useTranslationSettings, providerCredentialKey } from '../stores/translation'
import { getStoredCredential } from '../services/credentials'
import { checkLocalOCR, manageOptionalPack, prepareLocalOCR, translateBlocks } from '../services/translation'
import { isTauri } from '@tauri-apps/api/core'
import { open as openNativeDialog } from '@tauri-apps/plugin-dialog'
import { getOCRRuntimeStatus, installOCRRuntimePack, removeOCRRuntimePack, type OcrRuntimeStatus } from '../services/ocrRuntime'
import { validateTranslationConfig } from '../services/translationProviders'
import type { OptionalPackStatus, TranslationConfig } from '../types/translation'
import { useOverlayFocus } from '../composables/useOverlayFocus'
import Icon from './Icon.vue'
import UiSelect from './ui/UiSelect.vue'

const executionProviderOptions = [
  { value: 'auto', label: '自动（优先 GPU / DirectML，不可用时回退 CPU）' },
  { value: 'gpu', label: '优先 GPU 加速' },
  { value: 'cpu', label: '仅 CPU' },
]
const providerOptions = translationProviders.map((item) => ({ value: item.value, label: item.label }))

const props = withDefaults(defineProps<{ modelValue: boolean; sourceLanguage?: string }>(), { sourceLanguage: 'ja' })
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()
const settings = useTranslationSettings()
const open = ref(props.modelValue), dialog = ref<HTMLElement>()
const endpoint = ref(''), model = ref(''), apiKey = ref(''), indexEndpoint = ref(''), indexModel = ref(''), indexApiKey = ref(''), jsonMode = ref(true), error = ref('')
const provider = ref<TranslationConfig['provider']>('mymemory'), ocrEndpoint = ref(''), secretId = ref(''), region = ref('ap-guangzhou'), email = ref(''), rememberCredentials = ref(false)
const checking = ref(false), ocrStatus = ref(''), ocrIsError = ref(false)
const optionalPacks = ref<Record<string, OptionalPackStatus>>({}), packBusy = ref<Record<string, boolean>>({}), packError = ref('')
const enableCtd = ref(true), enableMangaOcr = ref(true), enableLama = ref(true)
const executionProvider = ref<'auto' | 'gpu' | 'cpu'>('auto')
const gpuHint = ref('')
const packControllers = new Map<string, AbortController>()
const packList = computed(() => [
  optionalPacks.value.ctd || { id: 'ctd' as const, name: '漫画文字检测器 (CTD)', description: '提升竖排、手写体、拟声词及无边框文字的检测召回率，并提供像素级文字掩码。', bytes: 94_669_756, installed: false, state: 'not_installed' as const, stage: '未检测（约 90 MB）', downloadedBytes: 0, totalBytes: 94_669_756 },
  optionalPacks.value.manga_ocr || { id: 'manga_ocr' as const, name: '日漫专用识别模型 (MangaOCR)', description: '专为日本漫画竖排、手写体及花体字优化的本地 ViT+Transformer 识别模型（约 111 MB）。', bytes: 116_619_775, installed: false, state: 'not_installed' as const, stage: '未检测（约 111 MB）', downloadedBytes: 0, totalBytes: 116_619_775 },
  optionalPacks.value.lama || { id: 'lama' as const, name: '复杂背景修复模型 (LaMa)', description: '仅对复杂网点或画面背景文字区域进行局部 AI 去字修复（512×512 CPU 推理）。', bytes: 208_044_816, installed: false, state: 'not_installed' as const, stage: '未检测（约 198 MB）', downloadedBytes: 0, totalBytes: 208_044_816 },
])
const native = isTauri(), preparing = ref(false), testing = ref(false), testStatus = ref(''), testIsError = ref(false)
const runtimeStatus = ref<OcrRuntimeStatus | null>(null)
const runtimeBusy = ref(false)
const runtimeMessage = ref('')
const runtimeIsError = ref(false)
const runtimeSourceLabel: Record<OcrRuntimeStatus['source'], string> = {
  appdata: '已安装独立扩展包',
  bundled: '随安装包内置',
  portable: '便携目录已就绪',
  dev: '开发环境 Python OCR',
  none: '未安装',
}

function abortAllControllers() {
  checkController?.abort()
  testController?.abort()
  for (const ctrl of packControllers.values()) ctrl.abort()
  packControllers.clear()
  checkController = null
  testController = null
  preparing.value = false
  checking.value = false
  testing.value = false
  packBusy.value = {}
}

async function refreshRuntimeStatus() {
  if (!native) return
  try {
    runtimeStatus.value = await getOCRRuntimeStatus()
  } catch {
    runtimeStatus.value = null
  }
}
async function importRuntimePack(directory: boolean) {
  if (!native || runtimeBusy.value) return
  const selected = await openNativeDialog({
    multiple: false,
    directory,
    ...(directory ? {} : { filters: [{ name: 'OCR 扩展包', extensions: ['zip'] }] }),
  })
  if (typeof selected !== 'string' || !selected) return
  runtimeBusy.value = true
  runtimeIsError.value = false
  runtimeMessage.value = directory ? '正在导入 ocr-runtime 目录…' : '正在解压并校验 OCR 扩展包…'
  try {
    runtimeStatus.value = await installOCRRuntimePack(selected)
    runtimeMessage.value = 'OCR 运行时扩展包导入完成，升级主程序后无需重复导入。'
  } catch (cause) {
    runtimeIsError.value = true
    runtimeMessage.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    runtimeBusy.value = false
  }
}
async function uninstallRuntimePack() {
  if (!native || runtimeBusy.value) return
  runtimeBusy.value = true
  runtimeIsError.value = false
  runtimeMessage.value = '正在卸载独立 OCR 扩展包…'
  try {
    runtimeStatus.value = await removeOCRRuntimePack()
    runtimeMessage.value = '已卸载独立 OCR 扩展包。'
  } catch (cause) {
    runtimeIsError.value = true
    runtimeMessage.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    runtimeBusy.value = false
  }
}
const modelNames: Record<string, string> = { auto: 'japan', ja: 'japan', en: 'en', ko: 'korean', 'zh-Hans': 'ch', 'zh-Hant': 'chinese_cht', fr: 'latin', es: 'latin', de: 'latin' }
let testController: AbortController | null = null
const selected = computed(() => translationProviders.find((item) => item.value === provider.value)!)
let checkController: AbortController | null = null
const overlay = useOverlayFocus(open, dialog)

watch(() => props.modelValue, (value) => {
  open.value = value
  if (value) {
    void settings.loadStoredCredentials().then(() => {
      if (!open.value) return
      if (!apiKey.value && settings.apiKey) apiKey.value = settings.apiKey
      if (!indexApiKey.value && settings.indexApiKey) indexApiKey.value = settings.indexApiKey
      if (!email.value && settings.email) email.value = settings.email
    }).catch(() => undefined)
    provider.value = settings.provider; ocrEndpoint.value = settings.ocrEndpoint; endpoint.value = settings.endpoint; model.value = settings.model; apiKey.value = settings.apiKey; indexEndpoint.value = settings.indexEndpoint; indexModel.value = settings.indexModel; indexApiKey.value = settings.indexApiKey; jsonMode.value = settings.jsonMode; secretId.value = settings.secretId; region.value = settings.region; email.value = settings.email; rememberCredentials.value = settings.rememberCredentials; enableCtd.value = settings.ocrDetector !== 'rapidocr'; enableMangaOcr.value = settings.ocrRecognizer !== 'rapidocr'; enableLama.value = settings.ocrInpainter !== 'telea'; executionProvider.value = settings.ocrExecutionProvider
    error.value = ''; ocrStatus.value = ''; ocrIsError.value = false; testStatus.value = ''; testIsError.value = false; packError.value = ''; packBusy.value = {}; runtimeMessage.value = ''; runtimeIsError.value = false
    void refreshRuntimeStatus()
  } else {
    abortAllControllers()
  }
}, { immediate: true })

function close() {
  abortAllControllers()
  emit('update:modelValue', false)
}

async function changeProvider(nextValue: string) {
  const next = nextValue as TranslationConfig['provider']
  provider.value = next; apiKey.value = ''; error.value = ''; testStatus.value = ''; testIsError.value = false
  if (native && rememberCredentials.value) {
    if (next === 'indextranslate' && !indexApiKey.value) indexApiKey.value = await getStoredCredential('indextranslate')
    else if (next === 'mymemory' && !email.value) email.value = await getStoredCredential('mymemory-email')
    else if (next !== 'indextranslate' && next !== 'mymemory') apiKey.value = await getStoredCredential(providerCredentialKey(next))
  }
}

async function checkOCR() {
  checkController?.abort()
  const control = new AbortController(); checkController = control
  checking.value = true; ocrIsError.value = false
  ocrStatus.value = native ? '正在启动并检测内置 OCR…' : '正在连接本机 OCR…'
  const timeout = window.setTimeout(() => control.abort(), 45_000)
  try {
    const health = await checkLocalOCR(ocrEndpoint.value, control.signal)
    if (health.optionalPacks) optionalPacks.value = health.optionalPacks
    if (health.gpuAvailable && health.gpuProvider) gpuHint.value = `已检测到 GPU 加速：${health.gpuProvider}`
    else if (health.availableProviders) gpuHint.value = '当前仅 CPU 推理；Windows 可运行 ocr/setup-directml.cmd 启用 DirectML GPU 加速'
    const state = health.models?.[modelNames[props.sourceLanguage]]
    if (open.value && checkController === control) ocrStatus.value = `本地 OCR 已连接。${state?.stage || '可点击准备所选语言模型。'}`
  } catch (cause) {
    if (open.value && checkController === control) {
      ocrIsError.value = true
      ocrStatus.value = native ? `OCR 未就绪：${cause instanceof Error ? cause.message : String(cause)}。可重试启动。` : '未连接到本机 OCR。浏览器模式请先运行 ocr/start-ocr.cmd；开发环境首次使用需运行 setup-ocr.cmd。'
    }
  } finally {
    window.clearTimeout(timeout)
    if (checkController === control) checking.value = false
  }
}

function draftConfig(): TranslationConfig { return { provider: provider.value, ocrEndpoint: ocrEndpoint.value, ocrDetector: enableCtd.value ? 'auto' : 'rapidocr', ocrRecognizer: enableMangaOcr.value ? 'auto' : 'rapidocr', ocrInpainter: enableLama.value ? 'auto' : 'telea', ocrExecutionProvider: executionProvider.value, endpoint: provider.value === 'indextranslate' ? indexEndpoint.value : endpoint.value, model: provider.value === 'indextranslate' ? indexModel.value : model.value, apiKey: provider.value === 'indextranslate' ? indexApiKey.value : apiKey.value, secretId: secretId.value, region: region.value, email: email.value, jsonMode: jsonMode.value, sourceLanguage: props.sourceLanguage === 'auto' ? 'ja' : props.sourceLanguage, targetLanguage: 'zh-Hans', readingDirection: 'rtl' } }

async function onOptionalToggle(event: Event) {
  if (!(event.target as HTMLDetailsElement).open || Object.keys(optionalPacks.value).length) return
  const control = new AbortController()
  packControllers.get('_probe')?.abort()
  packControllers.set('_probe', control)
  packError.value = ''
  try {
    const health = await checkLocalOCR(ocrEndpoint.value, control.signal)
    if (health.optionalPacks && !control.signal.aborted) optionalPacks.value = health.optionalPacks
  } catch {
    if (!control.signal.aborted) packError.value = '请先连接或启动本地 OCR，再管理可选增强模型。'
  } finally {
    if (packControllers.get('_probe') === control) packControllers.delete('_probe')
  }
}

function cancelPack(pack: string) {
  packControllers.get(pack)?.abort()
  packControllers.delete(pack)
  packBusy.value = { ...packBusy.value, [pack]: false }
}

async function downloadOptional(pack: 'ctd' | 'lama' | 'manga_ocr') {
  packControllers.get(pack)?.abort()
  const control = new AbortController(); packControllers.set(pack, control)
  packError.value = ''; packBusy.value = { ...packBusy.value, [pack]: true }
  try {
    const health = await checkLocalOCR(ocrEndpoint.value, control.signal)
    if (health.optionalPacks) optionalPacks.value = health.optionalPacks
    if (health.gpuAvailable && health.gpuProvider) gpuHint.value = `已检测到 GPU 加速：${health.gpuProvider}`
    else if (health.availableProviders) gpuHint.value = '当前仅 CPU 推理；Windows 可运行 ocr/setup-directml.cmd 启用 DirectML GPU 加速'
    if (!health.optionalEnhancements) throw new Error('请重启更新后的 OCR 服务后再下载可选模型。')
    await manageOptionalPack(ocrEndpoint.value, pack, 'download', control.signal)
    for (let attempt = 0; attempt < 600; attempt++) {
      if (control.signal.aborted) return
      const current = await checkLocalOCR(ocrEndpoint.value, control.signal)
      if (control.signal.aborted) return
      if (current.optionalPacks) optionalPacks.value = current.optionalPacks
      const status = current.optionalPacks?.[pack]
      if (status?.state === 'ready' || status?.installed) return
      if (status?.state === 'error') throw new Error(status.stage || '下载失败，请检查网络后重试。')
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    packError.value = '模型仍在下载，可稍后点击“检测 OCR”查看进度。'
  } catch (cause) {
    if (!control.signal.aborted) packError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (packControllers.get(pack) === control) {
      packControllers.delete(pack)
      packBusy.value = { ...packBusy.value, [pack]: false }
    }
  }
}

async function deleteOptional(pack: 'ctd' | 'lama' | 'manga_ocr') {
  packControllers.get(pack)?.abort()
  const control = new AbortController(); packControllers.set(pack, control)
  packError.value = ''; packBusy.value = { ...packBusy.value, [pack]: true }
  try {
    await manageOptionalPack(ocrEndpoint.value, pack, 'delete', control.signal)
    const health = await checkLocalOCR(ocrEndpoint.value, control.signal)
    if (health.optionalPacks && !control.signal.aborted) optionalPacks.value = health.optionalPacks
  } catch (cause) {
    if (!control.signal.aborted) packError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (packControllers.get(pack) === control) {
      packControllers.delete(pack)
      packBusy.value = { ...packBusy.value, [pack]: false }
    }
  }
}

async function prepareModel() {
  const control = new AbortController(); checkController?.abort(); checkController = control
  preparing.value = true; ocrIsError.value = false; ocrStatus.value = '正在准备所选语言模型…'
  try {
    const health = await checkLocalOCR(ocrEndpoint.value, control.signal)
    if (!health.modelPreparation) throw new Error('请重启更新后的 OCR 服务，再准备模型。')
    await prepareLocalOCR(ocrEndpoint.value, props.sourceLanguage, control.signal)
    for (let attempt = 0; attempt < 600; attempt++) {
      if (control.signal.aborted) return
      const status = (await checkLocalOCR(ocrEndpoint.value, control.signal)).models?.[modelNames[props.sourceLanguage]]
      if (control.signal.aborted) return
      ocrStatus.value = status?.stage || '等待模型准备…'
      if (status?.state === 'ready') { ocrStatus.value = '所选语言模型已就绪。'; return }
      if (status?.state === 'error') throw new Error(status.stage)
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    ocrStatus.value = '模型仍在准备，可稍后再次检测。'
  } catch (cause) {
    if (!control.signal.aborted) {
      ocrIsError.value = true
      ocrStatus.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (checkController === control) preparing.value = false
  }
}

async function testTranslation() {
  testController?.abort(); const control = new AbortController(); testController = control
  testing.value = true; testStatus.value = ''; testIsError.value = false
  try {
    const config = { ...draftConfig(), sourceLanguage: 'ja' }
    validateTranslationConfig(config)
    const translated = await translateBlocks([{ id: 'test', source: 'こんにちは', translation: '', uncertain: false, rect: { x: 0, y: 0, width: 1, height: 1 } }], config, control.signal)
    if (!control.signal.aborted) testStatus.value = `文字翻译已连接：${translated[0]!.translation}`
  } catch (cause) {
    if (!control.signal.aborted) {
      testIsError.value = true
      testStatus.value = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    if (testController === control) testing.value = false
  }
}

onBeforeUnmount(abortAllControllers)

async function save() {
  try {
    validateTranslationConfig(draftConfig())
    settings.provider = provider.value; settings.ocrEndpoint = ocrEndpoint.value.trim(); settings.ocrDetector = enableCtd.value ? 'auto' : 'rapidocr'; settings.ocrRecognizer = enableMangaOcr.value ? 'auto' : 'rapidocr'; settings.ocrInpainter = enableLama.value ? 'auto' : 'telea'; settings.ocrExecutionProvider = executionProvider.value; settings.secretId = secretId.value.trim(); settings.region = region.value.trim(); settings.email = email.value.trim()
    settings.endpoint = endpoint.value.trim(); settings.model = model.value.trim(); settings.apiKey = apiKey.value.trim(); settings.indexEndpoint = indexEndpoint.value.trim(); settings.indexModel = indexModel.value.trim(); settings.indexApiKey = indexApiKey.value.trim(); settings.jsonMode = jsonMode.value; settings.rememberCredentials = rememberCredentials.value
    try { await settings.persistCredentials() } catch (cause) { error.value = cause instanceof Error ? cause.message : '无法保存系统凭据。'; return }
    close()
  } catch (cause) { error.value = (cause as Error).message }
}
</script>
<template>
  <Teleport to="body">
    <Transition name="view">
      <div v-if="modelValue" class="translation-settings-scrim" @click.self="close" @keydown.esc.stop.prevent="close" @keydown="overlay.trap($event)" @wheel.stop @pointerdown.stop>
        <section ref="dialog" role="dialog" aria-modal="true" aria-labelledby="translation-settings-title" class="translation-settings-card card">
          <header class="translation-row justify-between">
            <div><h2 id="translation-settings-title" class="mt-1 text-xl">翻译服务设置</h2></div>
            <button type="button" class="icon-button" aria-label="关闭翻译服务设置" @click="close"><Icon name="x" /></button>
          </header>
          <p class="translation-muted mt-3">漫画图片由本机 OCR 识别，仅识别文字会发送到你选择的翻译服务。无需图片模型。</p>
          <form id="translation-settings-form" class="translation-settings-form" @submit.prevent="save">
            <label for="translation-ocr">本地 OCR 地址</label>
            <input id="translation-ocr" v-model="ocrEndpoint" type="url" class="translation-input" placeholder="http://127.0.0.1:8876" autocomplete="off" required />
            <div class="translation-row flex-wrap">
              <button type="button" class="comic-btn" :disabled="checking || preparing" @click="checkOCR">{{ checking ? (native ? '启动/检测中…' : '检测中…') : (native ? '启动 / 检测 OCR' : '检测 OCR') }}</button>
              <button type="button" class="comic-btn" :disabled="checking || preparing" @click="prepareModel">{{ preparing ? '模型准备中…' : '准备所选语言模型' }}</button>
            </div>
            <p class="translation-muted">{{ native ? '桌面版支持轻量主程序 + 独立 OCR 扩展包（或离线完整版内置 OCR）；首次识别时自动启动。日语、英语和简体中文模型无需额外下载，其他语言首次使用时联网准备。' : '浏览器模式需启动独立的本机 OCR 服务。' }}自动模式使用日语模型；OCR 离线可用，文字翻译仍取决于所选服务。</p>
            <div v-if="native && runtimeStatus" class="rounded-lg border border-[color:var(--line)] bg-[color:var(--canvas)] p-3 space-y-2">
              <div class="translation-row justify-between flex-wrap">
                <strong class="text-xs">本地 OCR 运行时</strong>
                <span class="text-xs" :class="runtimeStatus.installed ? 'text-[color:var(--accent-text)] font-semibold' : 'text-[color:var(--danger)] font-semibold'">{{ runtimeSourceLabel[runtimeStatus.source] }}</span>
              </div>
              <p class="translation-muted text-xs">
                {{ runtimeStatus.installed ? '扩展包保存在本机用户数据目录或程序目录中，后续升级主程序无需重复打包或安装。' : '当前为轻量安装包，尚未导入 OCR 运行时。可导入独立扩展包（.zip）或已解出的 ocr-runtime 目录。' }}
              </p>
              <div class="translation-row flex-wrap">
                <button type="button" class="comic-btn !min-h-8 !py-1.5 text-xs" :disabled="runtimeBusy || checking" @click="importRuntimePack(false)">{{ runtimeBusy ? '处理中…' : '导入扩展包 (.zip)' }}</button>
                <button type="button" class="comic-btn !min-h-8 !py-1.5 text-xs" :disabled="runtimeBusy || checking" @click="importRuntimePack(true)">选择 ocr-runtime 目录</button>
                <button v-if="runtimeStatus.removable" type="button" class="comic-btn comic-btn--ghost !min-h-8 !py-1.5 text-xs text-[color:var(--danger)]" :disabled="runtimeBusy || checking" @click="uninstallRuntimePack">卸载扩展包</button>
              </div>
              <p v-if="runtimeMessage" :class="runtimeIsError ? 'translation-error text-xs' : 'translation-muted text-xs'" :role="runtimeIsError ? 'alert' : 'status'">{{ runtimeMessage }}</p>
            </div>
            <p v-if="ocrStatus" :class="ocrIsError ? 'translation-error' : 'translation-muted'" :role="ocrIsError ? 'alert' : 'status'">{{ ocrStatus }}</p>
            <p v-if="gpuHint" class="translation-muted text-xs" role="status">{{ gpuHint }}</p>
            <label for="translation-ocr-device">OCR 推理设备</label>
            <UiSelect id="translation-ocr-device" v-model="executionProvider" :options="executionProviderOptions" aria-label="OCR 推理设备" />
            <details class="translation-original" @toggle="onOptionalToggle">
              <summary>可选增强模型（按需下载）</summary>
              <p class="translation-muted mt-2">默认安装包不含下列模型；按需下载后可在本机 CPU 上增强复杂漫画检测与去字嵌字，随时可删除。</p>
              <div v-for="pack in packList" :key="pack.id" class="mt-3 pt-2 border-t border-[color:var(--line)]">
                <div class="translation-row justify-between flex-wrap">
                  <strong class="text-sm">{{ pack.name }}</strong>
                  <span class="translation-muted text-xs">{{ pack.stage }}</span>
                </div>
                <p class="translation-muted mt-1">{{ pack.description }}</p>
                <progress
                  v-if="pack.state === 'downloading' || packBusy[pack.id]"
                  class="translation-job-progress mt-2 h-1.5 w-full"
                  :value="pack.downloadedBytes || 0"
                  :max="pack.totalBytes || pack.bytes || 1"
                  :aria-label="`${pack.name} 下载进度`"
                />
                <div class="translation-row flex-wrap mt-2">
                  <button v-if="!pack.installed" type="button" class="comic-btn" :disabled="packBusy[pack.id] || pack.state === 'downloading'" @click="downloadOptional(pack.id)">{{ pack.state === 'downloading' ? '下载中…' : `下载（${Math.round(pack.bytes / (1024 * 1024))} MB）` }}</button>
                  <button v-else type="button" class="comic-btn" :disabled="packBusy[pack.id]" @click="deleteOptional(pack.id)">删除模型</button>
                  <button v-if="packBusy[pack.id]" type="button" class="translation-link text-xs" @click="cancelPack(pack.id)">停止监听</button>
                  <label v-if="pack.id === 'ctd'" class="translation-row text-sm"><input v-model="enableCtd" type="checkbox" />启用 CTD 检测（已下载时）</label>
                  <label v-else-if="pack.id === 'manga_ocr'" class="translation-row text-sm"><input v-model="enableMangaOcr" type="checkbox" />启用 MangaOCR 日语识别（已下载时）</label>
                  <label v-else class="translation-row text-sm"><input v-model="enableLama" type="checkbox" />启用 LaMa 修复（已下载时）</label>
                </div>
              </div>
              <p v-if="packError" role="alert" class="translation-error mt-2">{{ packError }}</p>
            </details>
            <label for="translation-provider">文字翻译服务</label>
            <UiSelect id="translation-provider" :model-value="provider" :options="providerOptions" aria-label="文字翻译服务" @update:model-value="changeProvider" />
            <p class="translation-muted">{{ selected.hint }} <a v-if="selected.url" :href="selected.url" class="translation-link" target="_blank" rel="noopener noreferrer">查看官方说明</a></p>
            <template v-if="provider === 'compatible' || provider === 'libretranslate'">
              <label for="translation-endpoint">服务地址</label>
              <input id="translation-endpoint" v-model="endpoint" type="url" class="translation-input" :placeholder="provider === 'compatible' ? 'https://服务域名/v1' : 'http://127.0.0.1:5000'" autocomplete="off" required />
            </template>
            <template v-if="provider === 'compatible'">
              <label for="translation-model">文字模型名称</label><input id="translation-model" v-model="model" class="translation-input" placeholder="填写服务商提供的文字模型名称" autocomplete="off" required />
            </template>
            <template v-if="provider === 'indextranslate'">
              <label for="translation-index-endpoint">Index-Translate 服务地址</label>
              <input id="translation-index-endpoint" v-model="indexEndpoint" type="url" class="translation-input" placeholder="https://index-translate.bilibili.com/v1" autocomplete="off" required />
              <label for="translation-index-model">Index-Translate 模型名称</label>
              <input id="translation-index-model" v-model="indexModel" class="translation-input" placeholder="Index-Translate-35B-A3B" autocomplete="off" required />
              <p class="translation-muted">默认连接官方免费接口，无需密钥；本地部署可填写本机服务地址及对应模型名称。</p>
              <label for="translation-index-key">API 密钥 <span class="translation-muted">（服务无需认证时可留空）</span></label>
              <input id="translation-index-key" v-model="indexApiKey" type="password" class="translation-input" :placeholder="native && rememberCredentials ? '保存在本机系统凭据管理器' : '仅保留在本次会话'" autocomplete="off" spellcheck="false" />
              <p class="translation-muted">{{ native && rememberCredentials ? '密钥将加密保存在本机系统凭据管理器中，重启后自动加载。' : '密钥仅保留在本次会话，重新启动后需再次填写。' }}</p>
            </template>
            <template v-if="provider === 'tencent'">
              <label for="translation-secret-id">SecretId</label><input id="translation-secret-id" v-model="secretId" class="translation-input" autocomplete="off" required />
              <label for="translation-region">地域</label><input id="translation-region" v-model="region" class="translation-input" placeholder="ap-guangzhou" autocomplete="off" required />
            </template>
            <template v-if="provider !== 'mymemory' && provider !== 'indextranslate'">
              <label for="translation-key">{{ provider === 'tencent' ? 'SecretKey' : 'API 密钥' }} <span v-if="provider === 'compatible' || provider === 'libretranslate'" class="translation-muted">（服务无需认证时可留空）</span></label>
              <input id="translation-key" v-model="apiKey" type="password" class="translation-input" :placeholder="native && rememberCredentials ? '保存在本机系统凭据管理器' : '仅保留在本次会话'" autocomplete="off" spellcheck="false" :required="provider === 'deepl' || provider === 'tencent'" />
              <p class="translation-muted">{{ native && rememberCredentials ? '密钥将加密保存在本机系统凭据管理器中，重启后自动加载。' : '密钥仅保留在本次会话，重新启动后需再次填写。' }}</p>
            </template>
            <details v-if="provider === 'mymemory'" class="translation-original"><summary>可选：提高每日额度</summary><label for="translation-email" class="translation-muted">联系邮箱</label><input id="translation-email" v-model="email" type="email" class="translation-input mt-2" autocomplete="off" /><p class="translation-muted mt-2">填写后会将邮箱发送给 MyMemory，用于联系及提高额度；可留空。</p></details>
            <label v-if="native" class="translation-row text-sm mt-1">
              <input v-model="rememberCredentials" type="checkbox" />
              <span>在本机系统凭据管理器中安全记住密钥（重启后无需重填）</span>
            </label>
            <details v-if="provider === 'compatible'" class="translation-original">
              <summary>翻译风格提示词 & 兼容性选项</summary>
              <label for="translation-style-profile" class="block mt-2 text-xs font-semibold">翻译风格 Profile（全局生效）</label>
              <textarea
                id="translation-style-profile"
                v-model="settings.styleProfile"
                rows="2"
                maxlength="600"
                class="translation-input mt-1.5 text-xs"
                placeholder="例如：保留日语敬称（-君/-酱/-前辈），拟声词结合语境意译，台词口语自然贴近原作性格"
              />
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                <button type="button" class="rounded border border-[color:var(--line)] px-2 py-0.5 text-[11px] hover:border-[color:var(--accent)]" @click="settings.styleProfile = '保留日语敬称（如-君/-酱/-前辈/-老师），人名音译统一，台词口语化自然。'">日漫敬称保留</button>
                <button type="button" class="rounded border border-[color:var(--line)] px-2 py-0.5 text-[11px] hover:border-[color:var(--accent)]" @click="settings.styleProfile = '完全本土化意译，符合中文日常漫画语感，拟声词贴合画面氛围，避免机翻腔。'">地道本土化</button>
                <button type="button" class="rounded border border-[color:var(--line)] px-2 py-0.5 text-[11px] hover:border-[color:var(--accent)]" @click="settings.styleProfile = '直译忠实原文结构与细微语气，适合日语/英语学习者对照精读。'">精读直译风</button>
              </div>
              <label class="translation-row mt-3"><input v-model="jsonMode" type="checkbox" />请求 JSON 模式</label>
              <p class="translation-muted mt-1">如果服务提示不支持输出格式，可以关闭后重试。</p>
            </details>
            <p v-if="error" role="alert" class="translation-error">{{ error }}</p>
            <div class="translation-row"><button type="button" class="comic-btn" :disabled="testing" @click="testTranslation">{{ testing ? '测试中…' : '测试文字翻译' }}</button><span class="translation-muted">使用一句日语问候验证接口。</span></div>
            <p v-if="testStatus" :class="testIsError ? 'translation-error break-words' : 'translation-muted break-words'" :role="testIsError ? 'alert' : 'status'">{{ testStatus }}</p>
          </form>
          <div class="flex justify-end gap-2 mt-4"><button type="button" class="comic-btn comic-btn--ghost" @click="close">取消</button><button type="submit" form="translation-settings-form" class="comic-btn comic-btn--accent">保存设置</button></div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
