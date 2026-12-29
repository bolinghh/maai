export interface TranslationRect { x: number; y: number; width: number; height: number }
export interface TranslationPoint { x: number; y: number }
export interface TypesettingGeometry {
  safe: boolean; reason?: string; textPolygons?: TranslationPoint[][]; bubblePolygon?: TranslationPoint[]
  layoutRect?: TranslationRect; padding?: number
  bgColor?: string; fgColor?: string; strokeColor?: string; direction?: 'h' | 'v'; angle?: number
  eraseMode?: 'fill' | 'inpaint'; inpaintPatch?: string; patchBlobKey?: string; patchRect?: TranslationRect
}
export type TranslationDisplayMode = 'point' | 'hover' | 'typeset'

export interface TypesettingEdit {
  key: string; comicId: string; recordKey: string; pageIndex: number; blockId: string; source: string
  translation?: string; eraseRect?: TranslationRect; layoutRect?: TranslationRect; fontSize?: number; skip?: boolean
  direction?: 'auto' | 'h' | 'v'; bgColor?: string; fgColor?: string
  fontFamily?: string; fontWeight?: 'normal' | 'bold'; strokeColor?: string; strokeWidth?: number; lineHeight?: number
  angle?: number; textAlign?: 'left' | 'center' | 'right'; eraseShape?: 'rect' | 'rounded' | 'ellipse'
}

export interface GlossaryEntry {
  source: string
  target: string
  note?: string
}

export interface GlossaryRecord {
  scopeKey: string
  label: string
  entries: GlossaryEntry[]
  updatedAt: number
}

export interface TranslationContext {
  glossary?: GlossaryEntry[]
  previousPages?: { source: string; translation: string }[]
}

export interface TranslationBlock {
  id: string
  source: string
  translation: string
  rect: TranslationRect
  originalRect?: TranslationRect
  uncertain: boolean
  typesetting?: TypesettingGeometry
}

export interface OptionalPackStatus {
  id: 'ctd' | 'lama' | 'manga_ocr'
  name: string
  description: string
  bytes: number
  installed: boolean
  state: 'not_installed' | 'downloading' | 'ready' | 'error'
  stage: string
  downloadedBytes: number
  totalBytes: number
}

export interface TranslationConfig {
  provider: 'mymemory' | 'tencent' | 'deepl' | 'libretranslate' | 'compatible' | 'indextranslate'
  ocrEndpoint: string
  ocrDetector?: 'auto' | 'rapidocr' | 'ctd'
  ocrRecognizer?: 'auto' | 'rapidocr' | 'manga_ocr'
  ocrInpainter?: 'auto' | 'telea' | 'lama'
  ocrExecutionProvider?: 'auto' | 'gpu' | 'cpu'
  endpoint: string
  model: string
  apiKey: string
  jsonMode: boolean
  sourceLanguage: string
  targetLanguage: string
  readingDirection: 'ltr' | 'rtl'
  secretId?: string
  region?: string
  email?: string
  styleProfile?: string
}

export interface TranslationFrame { dataUrl: string; width: number; height: number }

export interface TranslationRecord {
  key: string
  comicId: string
  pageIndex: number
  blocks: TranslationBlock[]
  complete: boolean
  updatedAt: number
  recognitionKey?: string
}

export interface RecognitionRecord {
  key: string
  comicId: string
  pageIndex: number
  blocks: TranslationBlock[]
  complete: boolean
  updatedAt: number
}

export interface TranslationSelection { pageIndex: number; rect: TranslationRect }
export interface TranslationActivation { pageIndex: number; block: TranslationBlock; anchor: HTMLElement }

export type TypesetExportFormat = 'webp' | 'jpeg' | 'png'

export interface TranslationLayerState {
  enabled: boolean
  selecting: boolean
  pages: Record<number, TranslationBlock[]>
  activeId: string | null
  displayMode?: TranslationDisplayMode
  edits?: Record<number, Record<string, TypesettingEdit>>
  targetLanguage?: string
  peekingOriginal?: boolean
  editingTypeset?: boolean
  editingBlockId?: string | null
  defaultFontFamily?: string
}
