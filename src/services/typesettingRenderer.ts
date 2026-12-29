import type { TranslationBlock, TranslationPoint, TranslationRect, TypesettingEdit } from '../types/translation'
import { normalizeRect } from '../utils/translationImage'
import { customFonts, getCustomFontCss, loadCustomFonts } from './customFonts'

export interface TypesettingIssue { blockId: string; reason: string }
export interface TypesettingSlot { x: number; y: number; text: string }
export interface TypesettingPlan {
  block: TranslationBlock
  rect: TranslationRect
  fontSize: number
  lines: string[]
  vertical: boolean
  angle: number
  bgColor: string
  fgColor: string
  strokeColor?: string
  strokeWidth?: number
  fontFamily: string
  fontWeight: 'normal' | 'bold'
  lineHeight: number
  textAlign: 'left' | 'center' | 'right'
  eraseShape: 'rect' | 'rounded' | 'ellipse'
  eraseRect?: TranslationRect
  slots?: TypesettingSlot[]
  contourFitted?: boolean
}
export interface TypesettingOptions { targetLanguage?: string; defaultFontFamily?: string }

export const TYPESETTING_FONTS = [
  { key: 'default', label: '思源黑体（内置）', css: '"MangaReader Dialogue", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  { key: 'hei', label: '现代黑体', css: '"Microsoft YaHei", "PingFang SC", "MangaReader Dialogue", sans-serif' },
  { key: 'song', label: '旁白宋体', css: '"SimSun", "Songti SC", "Noto Serif CJK SC", "MangaReader Dialogue", serif' },
  { key: 'kai', label: '手写楷体', css: '"KaiTi", "Kaiti SC", "STKaiti", "MangaReader Dialogue", serif' },
  { key: 'round', label: '可爱圆体', css: '"YouYuan", "STYuanti", "Microsoft YaHei UI", "MangaReader Dialogue", sans-serif' },
] as const

export interface TypesettingStylePreset {
  id: string
  label: string
  patch: Partial<TypesettingEdit>
}

export const TYPESETTING_STYLE_PRESETS: TypesettingStylePreset[] = [
  {
    id: 'dialogue',
    label: '对白',
    patch: { fontFamily: 'default', fontWeight: 'normal', fgColor: '#111111', bgColor: '#ffffff', strokeWidth: 0, textAlign: 'center', lineHeight: 1.25 },
  },
  {
    id: 'narration',
    label: '旁白',
    patch: { fontFamily: 'song', fontWeight: 'normal', fgColor: '#18181b', bgColor: '#f7f5f0', strokeWidth: 0, textAlign: 'left', lineHeight: 1.35 },
  },
  {
    id: 'shout',
    label: '呐喊',
    patch: { fontFamily: 'hei', fontWeight: 'bold', fgColor: '#000000', bgColor: '#ffffff', strokeColor: '#ffffff', strokeWidth: 3, textAlign: 'center', lineHeight: 1.15 },
  },
  {
    id: 'thought',
    label: '心声',
    patch: { fontFamily: 'kai', fontWeight: 'normal', fgColor: '#3f3f46', bgColor: '#ffffff', strokeWidth: 0, textAlign: 'center', lineHeight: 1.3 },
  },
  {
    id: 'sfx',
    label: '拟声词',
    patch: { fontFamily: 'round', fontWeight: 'bold', fgColor: '#ffffff', strokeColor: '#111111', strokeWidth: 4, textAlign: 'center', lineHeight: 1.15 },
  },
]

export function allTypesettingFonts() {
  return [
    ...TYPESETTING_FONTS.map((f) => ({ key: f.key, label: f.label })),
    ...customFonts.value.map((f) => ({ key: f.key, label: `${f.label}（本地）` })),
  ]
}

export function resolveTypesettingFont(fontKey: string | undefined, weight: 'normal' | 'bold', size: number) {
  const custom = getCustomFontCss(fontKey)
  const family = custom || TYPESETTING_FONTS.find(item => item.key === fontKey)?.css || TYPESETTING_FONTS[0].css
  return `${weight === 'bold' ? '700 ' : ''}${size}px ${family}`
}

function autoContrastStroke(fgColor: string) {
  const hex = fgColor.replace('#', '')
  if (hex.length !== 6) return '#ffffff'
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16)
  const luma = 0.299 * r + 0.587 * g + 0.114 * b
  return luma < 128 ? '#ffffff' : '#000000'
}

export const CJK_H2V: Record<string, string> = {
  '‥': '︰', '—': '︱', '―': '|', '–': '︲', '_': '︴',
  '(': '︵', ')': '︶', '（': '︵', '）': '︶',
  '{': '︷', '}': '︸', '〔': '︹', '〕': '︺',
  '【': '︻', '】': '︼', '《': '︽', '》': '︾',
  '〈': '︿', '〉': '﹀', '⟨': '︿', '⟩': '﹀',
  '「': '﹁', '」': '﹂', '『': '﹃', '』': '﹄',
  '[': '﹇', ']': '﹈', '…': '⋮', '⋯': '︙',
  '“': '﹁', '”': '﹂', '‘': '﹁', '’': '﹂',
  '~': '︴', '〜': '︴', '～': '︴', '〰': '︴',
  '!': '︕', '！': '︕', '?': '︖', '？': '︖',
  '.': '︒', '。': '︒', ';': '︔', '；': '︔',
  ':': '︓', '：': '︓', ',': '︐', '，': '︐',
  '-': '︲', '−': '︲', '・': '·',
}

export const ROTATED_VERTICAL_CHARS = new Set(['ー', '―', '-', '−', '~'])

// Keep opening punctuation with the following character and closing/small-kana punctuation with the preceding character.
const OPEN_PUNCT = new Set([...'「『（〔［【〈《“‘([{﹁﹃︵︷︹︻︽︿﹇'])
const CLOSE_PUNCT = new Set([
  ...'」』）〕］】〉》”’)]}、。，．！？：；,.!?;:%％…‥ー〜～ぁぃぅぇぉっゃゅょァィゥェォッャュョ',
  ...'﹂﹄︶︸︺︼︾﹀﹈︐︑︒︓︔︕︖︙⋮︰︱︲︴',
])
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u3000-\u303f\uff01-\uff60\ufe10-\ufe4f]/
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

interface TextUnit {
  gap: string
  word: string
}

interface LayoutItem {
  gap: string
  word: string
  width: number
  gapWidth: number
  newPara: boolean
  forcedOwnLine: boolean
}

export function compactSpecialSymbols(text: string) {
  return text.replace(/\.\.\./g, '…').replace(/\.\./g, '…')
}

export function mapVerticalChar(ch: string) {
  return CJK_H2V[ch] ?? ch
}

export function shouldRenderVertical(block: TranslationBlock, edit?: TypesettingEdit, targetLanguage?: string) {
  if (edit?.direction === 'v') return true
  if (edit?.direction === 'h') return false
  if (block.typesetting?.direction !== 'v') return false
  if (targetLanguage) return ['zh-Hans', 'zh-Hant', 'ja'].includes(targetLanguage)
  const text = (edit?.translation ?? block.translation).replace(/\s+/g, '')
  if (!text) return false
  const chars = [...text]
  const cjkCount = chars.filter(ch => /[\u3040-\u30ff\u3400-\u9fff]/.test(ch)).length
  return cjkCount / chars.length >= 0.4
}

let fontReady: Promise<void> | undefined
export function loadDialogueFont() {
  return fontReady ||= document.fonts.load('24px "MangaReader Dialogue"').then(faces => {
    if (!faces.length) throw new Error('嵌字字体未能加载，请重新打开漫画。')
  }).catch(error => { fontReady = undefined; throw error })
}

function splitHorizontalUnits(paragraph: string): TextUnit[] {
  const units: TextUnit[] = []
  let word = ''
  let lastChar = ''
  let gap = ''
  for (const { segment: ch } of GRAPHEME_SEGMENTER.segment(paragraph.trim())) {
    if (/^\s+$/.test(ch)) {
      if (word) {
        units.push({ gap, word })
        word = ''
        lastChar = ''
      }
      gap = ch === '　' ? '　' : ' '
      continue
    }
    const first = [...ch][0] ?? ch
    if (word && !OPEN_PUNCT.has(lastChar) && !CLOSE_PUNCT.has(first)) {
      if (CJK_CHAR_RE.test(lastChar) || CJK_CHAR_RE.test(first) || OPEN_PUNCT.has(first)) {
        units.push({ gap, word })
        gap = ''
        word = ''
      }
    }
    word += ch
    lastChar = first
  }
  if (word) units.push({ gap, word })
  return units
}

function splitVerticalUnits(paragraph: string, maxCap: number): string[] {
  const rawUnits: string[] = []
  let word = ''
  let lastChar = ''
  for (const ch of [...paragraph]) {
    if (ch === ' ' || ch === '\t') continue
    const mapped = mapVerticalChar(ch)
    if (word && !OPEN_PUNCT.has(lastChar) && !CLOSE_PUNCT.has(mapped)) {
      rawUnits.push(word)
      word = ''
    }
    word += mapped
    lastChar = mapped
  }
  if (word) rawUnits.push(word)
  if (maxCap < 1) return rawUnits
  const units: string[] = []
  for (const unit of rawUnits) {
    const chars = [...unit]
    if (chars.length <= maxCap) {
      units.push(unit)
    } else {
      for (let i = 0; i < chars.length; i += maxCap) {
        units.push(chars.slice(i, i + maxCap).join(''))
      }
    }
  }
  return units
}

function safeMeasure(measure: (value: string) => number, value: string): number {
  const width = measure(value)
  return Number.isFinite(width) && width > 0 ? width : 0
}

function balanceUniformParagraph(units: TextUnit[], limit: number, measure: (value: string) => number): string[] {
  if (!units.length) return ['']
  const effectiveLimit = Math.max(1e-3, limit)
  const widths = units.map(unit => safeMeasure(measure, unit.word))
  const gaps = units.map((unit, idx) => (idx > 0 && unit.gap ? safeMeasure(measure, unit.gap) : 0))
  let totalWidth = 0
  for (let i = 0; i < units.length; i++) totalWidth += widths[i]! + gaps[i]!
  if (totalWidth <= effectiveLimit) {
    return [units.map((u, idx) => (idx > 0 ? u.gap : '') + u.word).join('')]
  }

  const n = units.length
  const costLines = new Int32Array(n + 1)
  const costWaste = new Float64Array(n + 1)
  const starts = new Int32Array(n)

  for (let i = 0; i < n; i++) {
    let lineWidth = 0
    let bestLines = Infinity
    let bestWaste = Infinity
    let bestStart = i
    for (let j = i; j >= 0; j--) {
      lineWidth += widths[j]!
      if (j < i) lineWidth += gaps[j + 1]!
      if (lineWidth > effectiveLimit && j < i) break
      const lines = costLines[j]! + 1
      const diff = effectiveLimit - lineWidth
      const waste = costWaste[j]! + diff * diff
      if (lines < bestLines || (lines === bestLines && waste < bestWaste)) {
        bestLines = lines
        bestWaste = waste
        bestStart = j
      }
    }
    costLines[i + 1] = bestLines
    costWaste[i + 1] = bestWaste
    starts[i] = bestStart
  }

  const rows: string[] = []
  let end = n
  while (end > 0) {
    const start = starts[end - 1]!
    let row = units[start]!.word
    for (let k = start + 1; k < end; k++) row += units[k]!.gap + units[k]!.word
    rows.push(row)
    end = start
  }
  return rows.reverse()
}

function balanceVariableCapacities(items: LayoutItem[], capacities: number[]): string[] | null {
  const n = items.length
  const k = capacities.length
  if (!n) return ['']
  if (!k) return null

  let minTotal = 0
  let maxCap = 0
  let totalCap = 0
  for (const item of items) minTotal += item.width
  for (const cap of capacities) {
    if (cap > maxCap) maxCap = cap
    if (cap > 0) totalCap += cap
  }
  if (minTotal > totalCap + 1e-6) return null
  for (const item of items) {
    if (!item.forcedOwnLine && item.width > maxCap + 1e-6) return null
  }

  const dp: Float64Array[] = Array.from({ length: k + 1 }, () => new Float64Array(n + 1).fill(Infinity))
  const starts: Int32Array[] = Array.from({ length: k + 1 }, () => new Int32Array(n + 1).fill(-1))
  dp[0]![0] = 0

  for (let r = 1; r <= k; r++) {
    const cap = capacities[r - 1]!
    if (cap <= 0) continue
    const prevDp = dp[r - 1]!
    const curDp = dp[r]!
    const curStarts = starts[r]!
    for (let i = 1; i <= n; i++) {
      let lineWidth = 0
      let bestWaste = Infinity
      let bestStart = -1
      for (let j = i - 1; j >= 0; j--) {
        if (j < i - 1 && (items[j + 1]!.newPara || items[j]!.forcedOwnLine)) break
        lineWidth += items[j]!.width
        if (j < i - 1) lineWidth += items[j + 1]!.gapWidth
        if (lineWidth > cap + 1e-6) break
        const prev = prevDp[j]!
        if (prev === Infinity) continue
        const ratio = (cap - lineWidth) / cap
        const waste = prev + ratio * ratio
        if (waste < bestWaste) {
          bestWaste = waste
          bestStart = j
        }
      }
      curDp[i] = bestWaste
      curStarts[i] = bestStart
    }
    if (curDp[n]! < Infinity) {
      const rows: string[] = []
      let end = n
      for (let lineIdx = r; lineIdx >= 1; lineIdx--) {
        const start = starts[lineIdx]![end]!
        if (start < 0) return null
        if (items[start]!.forcedOwnLine) {
          rows.push('')
        } else {
          let row = items[start]!.word
          for (let m = start + 1; m < end; m++) row += items[m]!.gap + items[m]!.word
          rows.push(row)
        }
        end = start
      }
      return rows.reverse()
    }
  }
  return null
}

function wrapHorizontalParagraphs(paragraphs: TextUnit[][], width: number, measure: (value: string) => number): string[] {
  const limit = Number.isFinite(width) && width > 0 ? width : 1
  const lines: string[] = []
  for (const units of paragraphs) {
    lines.push(...balanceUniformParagraph(units, limit, measure))
  }
  return lines
}

export function wrapDialogue(text: string, width: number, measure: (value: string) => number) {
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n').map(splitHorizontalUnits)
  return wrapHorizontalParagraphs(paragraphs, width, measure)
}

export function wrapDialogueVertical(text: string, maxColHeights: number | number[], charStep: number): string[] | null {
  if (!Number.isFinite(charStep) || charStep <= 0) return null
  const paragraphs = compactSpecialSymbols(text).replace(/\r\n?/g, '\n').split('\n')

  if (Array.isArray(maxColHeights)) {
    const caps = maxColHeights.map(h => (Number.isFinite(h) ? Math.floor(h / charStep) : 0))
    const maxCap = caps.reduce((m, c) => Math.max(m, c), 0)
    if (maxCap < 1) return null
    const items: LayoutItem[] = []
    for (const para of paragraphs) {
      const units = splitVerticalUnits(para, maxCap)
      if (!units.length) {
        items.push({ gap: '', word: '', width: 0, gapWidth: 0, newPara: true, forcedOwnLine: true })
        continue
      }
      units.forEach((word, idx) => {
        items.push({ gap: '', word, width: [...word].length, gapWidth: 0, newPara: idx === 0, forcedOwnLine: false })
      })
    }
    return balanceVariableCapacities(items, caps)
  }

  if (!Number.isFinite(maxColHeights)) return null
  const cap = Math.floor(maxColHeights / charStep)
  if (cap < 1) return null
  const columns: string[] = []
  for (const para of paragraphs) {
    const units = splitVerticalUnits(para, cap)
    if (!units.length) {
      columns.push('')
      continue
    }
    const textUnits: TextUnit[] = units.map(word => ({ gap: '', word }))
    columns.push(...balanceUniformParagraph(textUnits, cap, word => [...word].length))
  }
  return columns
}

function widestSpanInterval(poly: TranslationPoint[], coord: number, horizontal: boolean) {
  const vals: number[] = []
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p1 = poly[j]!, p2 = poly[i]!
    const aC = horizontal ? p1.y : p1.x, bC = horizontal ? p2.y : p2.x
    if ((aC <= coord && bC > coord) || (bC <= coord && aC > coord)) {
      const aV = horizontal ? p1.x : p1.y, bV = horizontal ? p2.x : p2.y
      vals.push(aV + (coord - aC) * (bV - aV) / (bC - aC))
    }
  }
  if (vals.length < 2) return null
  vals.sort((a, b) => a - b)
  let best: [number, number] | null = null
  for (let i = 0; i + 1 < vals.length; i += 2) {
    const lo = vals[i]!, hi = vals[i + 1]!
    if (!best || hi - lo > best[1] - best[0]) best = [lo, hi]
  }
  return best
}

function clippedPolygonSpan(poly: TranslationPoint[], start: number, end: number, padding: number, horizontal: boolean) {
  const s1 = widestSpanInterval(poly, start, horizontal)
  const sm = widestSpanInterval(poly, (start + end) / 2, horizontal)
  const s2 = widestSpanInterval(poly, end, horizontal)
  if (!s1 || !sm || !s2) return null
  const lo = Math.max(s1[0], sm[0], s2[0]) + padding
  const hi = Math.min(s1[1], sm[1], s2[1]) - padding
  return hi > lo ? [lo, hi, hi - lo] as const : null
}

export function polygonHorizontalSpan(poly: TranslationPoint[], yTop: number, yBottom: number, padding = 0) {
  const span = clippedPolygonSpan(poly, yTop, yBottom, padding, true)
  return span ? { left: span[0], right: span[1], width: span[2] } : null
}

export function polygonVerticalSpan(poly: TranslationPoint[], xLeft: number, xRight: number, padding = 0) {
  const span = clippedPolygonSpan(poly, xLeft, xRight, padding, false)
  return span ? { top: span[0], bottom: span[1], height: span[2] } : null
}

function wrapHorizontalToWidths(paragraphs: TextUnit[][], widths: number[], measure: (value: string) => number): string[] | null {
  const items: LayoutItem[] = []
  for (const units of paragraphs) {
    if (!units.length) {
      items.push({ gap: '', word: '', width: 0, gapWidth: 0, newPara: true, forcedOwnLine: true })
      continue
    }
    units.forEach((unit, idx) => {
      items.push({
        gap: idx > 0 ? unit.gap : '',
        word: unit.word,
        width: safeMeasure(measure, unit.word),
        gapWidth: idx > 0 && unit.gap ? safeMeasure(measure, unit.gap) : 0,
        newPara: idx === 0,
        forcedOwnLine: false,
      })
    })
  }
  const lines = balanceVariableCapacities(items, widths)
  if (!lines || lines.length > widths.length) return null
  const startRow = Math.floor((widths.length - lines.length) / 2)
  for (let i = 0; i < lines.length; i++) {
    if (safeMeasure(measure, lines[i]!) > widths[startRow + i]! + 1e-3) return null
  }
  return lines
}

function attemptContourLayout(
  ctx: Pick<CanvasRenderingContext2D, 'font' | 'measureText'>,
  polyPx: TranslationPoint[],
  centerPx: { x: number; y: number },
  text: string,
  preHorizontalUnits: TextUnit[][] | null,
  measureCached: (value: string) => number,
  size: number,
  vertical: boolean,
  pageWidth: number,
  pageHeight: number,
  fontKey?: string,
  fontWeight: 'normal' | 'bold' = 'normal',
  lineHeight = 1.25,
): { rect: TranslationRect; lines: string[]; slots: TypesettingSlot[] } | null {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of polyPx) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }

  if (vertical) {
    const colAdvance = size * lineHeight
    const charStep = size * 1.08
    const pad = Math.max(2, pageHeight * 0.0025)
    const maxCols = Math.min(20, Math.floor((maxX - minX) / colAdvance))
    for (let k = 1; k <= maxCols; k++) {
      const rightEdge = centerPx.x + (k * colAdvance) / 2
      const spans: { x: number; top: number; bottom: number; height: number }[] = []
      let valid = true
      for (let i = 0; i < k; i++) {
        const colLeft = rightEdge - (i + 1) * colAdvance + (colAdvance - size) / 2
        const span = polygonVerticalSpan(polyPx, colLeft, colLeft + size, pad)
        if (!span || span.height < charStep) { valid = false; break }
        spans.push({ x: colLeft + size / 2, ...span })
      }
      if (!valid) continue
      const cols = wrapDialogueVertical(text, spans.map(s => s.height), charStep)
      if (!cols || cols.length > k) continue
      const startCol = Math.floor((k - cols.length) / 2)
      const slots = cols.map((colText, idx) => {
        const span = spans[startCol + idx]!
        const colH = [...colText].length * charStep
        const y = span.top + (span.height - colH) / 2 + charStep / 2
        return { x: span.x, y, text: colText }
      })
      const x1 = Math.min(...slots.map(s => s.x - size / 2))
      const x2 = Math.max(...slots.map(s => s.x + size / 2))
      const y1 = Math.min(...slots.map((_, idx) => spans[startCol + idx]!.top))
      const y2 = Math.max(...slots.map((_, idx) => spans[startCol + idx]!.bottom))
      return {
        lines: cols,
        slots,
        rect: normalizeRect({ x: x1 / pageWidth, y: y1 / pageHeight, width: (x2 - x1) / pageWidth, height: (y2 - y1) / pageHeight }),
      }
    }
    return null
  }

  ctx.font = resolveTypesettingFont(fontKey, fontWeight, size)
  const leading = size * lineHeight
  const pad = Math.max(2, pageWidth * 0.0025)
  const maxLines = Math.min(24, Math.floor((maxY - minY) / leading))
  const paragraphs = preHorizontalUnits || text.replace(/\r\n?/g, '\n').split('\n').map(splitHorizontalUnits)
  for (let k = 1; k <= maxLines; k++) {
    const top0 = centerPx.y - (k * leading) / 2
    const spans: { left: number; right: number; width: number; y: number }[] = []
    let valid = true
    for (let i = 0; i < k; i++) {
      const yTop = top0 + i * leading
      const span = polygonHorizontalSpan(polyPx, yTop, yTop + leading, pad)
      if (!span || span.width < size) { valid = false; break }
      spans.push({ ...span, y: yTop + leading / 2 })
    }
    if (!valid) continue
    const lines = wrapHorizontalToWidths(paragraphs, spans.map(s => s.width), measureCached)
    if (!lines || lines.length > k) continue
    const startRow = Math.floor((k - lines.length) / 2)
    const slots = lines.map((lineText, idx) => {
      const span = spans[startRow + idx]!
      return { x: (span.left + span.right) / 2, y: span.y, text: lineText }
    })
    const x1 = Math.min(...slots.map((_, idx) => spans[startRow + idx]!.left))
    const x2 = Math.max(...slots.map((_, idx) => spans[startRow + idx]!.right))
    const y1 = top0 + startRow * leading
    const y2 = y1 + lines.length * leading
    return {
      lines,
      slots,
      rect: normalizeRect({ x: x1 / pageWidth, y: y1 / pageHeight, width: (x2 - x1) / pageWidth, height: (y2 - y1) / pageHeight }),
    }
  }
  return null
}

export function planTypesetting(
  ctx: Pick<CanvasRenderingContext2D, 'font' | 'measureText'>,
  width: number,
  height: number,
  blocks: TranslationBlock[],
  edits: Record<string, TypesettingEdit> = {},
  options: TypesettingOptions = {},
) {
  const plans: TypesettingPlan[] = [], issues: TypesettingIssue[] = []
  for (const block of blocks) {
    const edit = edits[block.id], geometry = block.typesetting, text = (edit?.translation ?? block.translation).trim()
    const fail = (reason: string) => issues.push({ blockId: block.id, reason })
    if (edit?.skip) { fail('已手动跳过'); continue }
    if (!text) { fail('尚无译文'); continue }
    if (!edit?.eraseRect && (!geometry?.safe || !geometry.bubblePolygon?.length || !geometry.textPolygons?.length)) {
      fail(geometry?.reason || '缺少气泡边界，请补做本地识别或手动调整'); continue
    }

    const vertical = shouldRenderVertical(block, edit, options.targetLanguage)
    const rect = normalizeRect(edit?.layoutRect || geometry?.layoutRect || block.rect), margin = width * .0025
    const w = rect.width * width - margin * 2, h = rect.height * height - margin * 2
    if (w <= 0 || h <= 0) { fail('排版区域过小'); continue }

    const bgColor = edit?.bgColor || geometry?.bgColor || '#ffffff'
    const fgColor = edit?.fgColor || geometry?.fgColor || '#000000'
    const fontFamily = edit?.fontFamily || options.defaultFontFamily || 'default'
    const fontWeight = edit?.fontWeight || 'normal'
    const lineHeight = edit?.lineHeight && Number.isFinite(edit.lineHeight) ? Math.min(1.6, Math.max(1.05, edit.lineHeight)) : 1.25
    const strokeWidth = edit?.strokeWidth
    const strokeColor = strokeWidth === 0 ? undefined : (edit?.strokeColor || geometry?.strokeColor || (strokeWidth && strokeWidth > 0 ? autoContrastStroke(fgColor) : undefined))
    const angle = typeof edit?.angle === 'number' && Number.isFinite(edit.angle) ? edit.angle : (geometry?.angle ?? 0)
    const textAlign = edit?.textAlign || 'center'
    const eraseShape = edit?.eraseShape || 'rect'

    const useContour = !edit?.layoutRect && (geometry?.bubblePolygon?.length ?? 0) >= 6
    const polyPx = useContour ? geometry!.bubblePolygon!.map(p => ({ x: p.x * width, y: p.y * height })) : null
    const centerPx = { x: (rect.x + rect.width / 2) * width, y: (rect.y + rect.height / 2) * height }
    const polyBoxH = polyPx ? Math.max(...polyPx.map(p => p.y)) - Math.min(...polyPx.map(p => p.y)) : h
    const polyBoxW = polyPx ? Math.max(...polyPx.map(p => p.x)) - Math.min(...polyPx.map(p => p.x)) : w

    const minimum = Math.max(1, width * .008)
    const maximum = Math.max(minimum, Math.min(width * .045, (vertical ? polyBoxW : polyBoxH) / lineHeight))

    const preHorizontalUnits = vertical ? null : text.replace(/\r\n?/g, '\n').split('\n').map(splitHorizontalUnits)

    const attemptRect = (size: number, measureCached: (v: string) => number) => {
      if (vertical) {
        const colAdvance = size * lineHeight
        const charStep = size * 1.08
        const maxCols = Math.floor(w / colAdvance)
        if (maxCols < 1) return null
        const cols = wrapDialogueVertical(text, h, charStep)
        if (!cols || cols.length > maxCols) return null
        return { size, lines: cols, rect, contourFitted: false as const }
      }
      ctx.font = resolveTypesettingFont(fontFamily, fontWeight, size)
      const lines = wrapHorizontalParagraphs(preHorizontalUnits!, w, measureCached)
      return lines.length * size * lineHeight <= h && lines.every(line => measureCached(line) <= w)
        ? { size, lines, rect, contourFitted: false as const }
        : null
    }

    const widthMemo = new Map<string, number>()
    const attempt = (size: number): { size: number; lines: string[]; rect: TranslationRect; slots?: TypesettingSlot[]; contourFitted: boolean } | null => {
      const fontSpec = resolveTypesettingFont(fontFamily, fontWeight, size)
      const measureCached = (value: string) => {
        const key = `${fontSpec}\0${value}`
        let cached = widthMemo.get(key)
        if (cached === undefined) {
          ctx.font = fontSpec
          cached = ctx.measureText(value).width
          widthMemo.set(key, cached)
        }
        return cached
      }
      if (polyPx) {
        const contourFit = attemptContourLayout(ctx, polyPx, centerPx, text, preHorizontalUnits, measureCached, size, vertical, width, height, fontFamily, fontWeight, lineHeight)
        if (contourFit) return { size, lines: contourFit.lines, rect: contourFit.rect, slots: contourFit.slots, contourFitted: true }
      }
      return attemptRect(size, measureCached)
    }

    const manualSize = typeof edit?.fontSize === 'number' && Number.isFinite(edit.fontSize) && edit.fontSize > 0
      ? Math.max(1, Math.min(0.2, edit.fontSize) * width)
      : undefined
    let best = manualSize !== undefined ? attempt(manualSize) : null
    if (manualSize === undefined) {
      let low = minimum, high = maximum
      let lastTried = -1
      for (let i = 0; i < 10 && high - low > 0.5; i++) {
        const rawMid = (low + high) / 2
        const size = Math.max(minimum, Math.min(maximum, Math.round(rawMid * 2) / 2))
        if (size === lastTried) break
        lastTried = size
        const fitted = attempt(size)
        if (fitted) { best = fitted; low = size } else high = size
      }
      best ||= attempt(minimum)
    }
    if (!best) { fail('译文放不下，请调整区域、字号或译文'); continue }

    plans.push({
      block,
      rect: best.rect,
      fontSize: best.size,
      lines: best.lines,
      vertical,
      angle,
      bgColor,
      fgColor,
      strokeColor,
      strokeWidth,
      fontFamily,
      fontWeight,
      lineHeight,
      textAlign,
      eraseShape,
      eraseRect: edit?.eraseRect && normalizeRect(edit.eraseRect),
      slots: best.slots,
      contourFitted: best.contourFitted,
    })
  }

  const overlapping = new Set<string>()
  for (const a of plans) for (const b of plans) {
    if (a === b) continue
    if (Math.max(a.rect.x, b.rect.x) < Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) && Math.max(a.rect.y, b.rect.y) < Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height)) overlapping.add(a.block.id)
  }
  for (const blockId of overlapping) issues.push({ blockId, reason: '对白排版区域重叠，请手动调整后导出' })
  return { plans: plans.filter(plan => !overlapping.has(plan.block.id)), issues }
}

function polygon(ctx: CanvasRenderingContext2D, points: TranslationPoint[], width: number, height: number) {
  ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x * width, p.y * height) : ctx.moveTo(p.x * width, p.y * height)); ctx.closePath()
}

const decodedPatchCache = new Map<string, HTMLImageElement>()
const MAX_DECODED_PATCH_CACHE = 48

function decodeImage(src: string) {
  const hit = decodedPatchCache.get(src)
  if (hit) {
    decodedPatchCache.delete(src)
    decodedPatchCache.set(src, hit)
    return Promise.resolve(hit)
  }
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      decodedPatchCache.set(src, img)
      while (decodedPatchCache.size > MAX_DECODED_PATCH_CACHE) {
        const oldest = decodedPatchCache.keys().next().value
        if (oldest) decodedPatchCache.delete(oldest)
        else break
      }
      resolve(img)
    }
    img.onerror = () => reject(new Error('patch decode failed'))
    img.src = src
  })
}

/** The same transparent patches are used for reading and full-resolution export. */
export async function renderTypesetting(
  width: number,
  height: number,
  blocks: TranslationBlock[],
  edits: Record<string, TypesettingEdit> = {},
  options: TypesettingOptions = {},
  targetCanvas?: HTMLCanvasElement,
) {
  await Promise.all([loadDialogueFont(), loadCustomFonts()])
  const canvas = targetCanvas || document.createElement('canvas')
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, width, height)
  const { plans, issues } = planTypesetting(ctx, width, height, blocks, edits, options)

  const patches = new Map<string, HTMLImageElement>()
  await Promise.all(plans.map(async plan => {
    const g = plan.block.typesetting
    if (plan.eraseRect || g?.eraseMode !== 'inpaint' || !g.inpaintPatch || !g.patchRect || patches.has(g.inpaintPatch)) return
    try { patches.set(g.inpaintPatch, await decodeImage(g.inpaintPatch)) } catch { /* fallback to solid fill if decode fails */ }
  }))

  // Erase all regions first, so adjacent regions never erase already drawn translations.
  for (const plan of plans) {
    ctx.save()
    const g = plan.block.typesetting
    if (plan.eraseRect) {
      const r = plan.eraseRect
      const x = r.x * width, y = r.y * height, rw = r.width * width, rh = r.height * height
      ctx.fillStyle = plan.bgColor
      if (plan.eraseShape === 'ellipse') {
        ctx.beginPath()
        ctx.ellipse(x + rw / 2, y + rh / 2, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2)
        ctx.fill()
      } else if (plan.eraseShape === 'rounded') {
        const rad = Math.min(rw, rh) * 0.22
        ctx.beginPath()
        if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, rw, rh, rad)
        else ctx.rect(x, y, rw, rh)
        ctx.fill()
      } else {
        ctx.fillRect(x, y, rw, rh)
      }
    } else if (g?.eraseMode === 'inpaint' && g.inpaintPatch && g.patchRect && patches.has(g.inpaintPatch)) {
      polygon(ctx, g.bubblePolygon!, width, height); ctx.clip()
      const pr = g.patchRect
      ctx.drawImage(patches.get(g.inpaintPatch)!, pr.x * width, pr.y * height, pr.width * width, pr.height * height)
    } else {
      ctx.fillStyle = plan.bgColor; ctx.strokeStyle = plan.bgColor; ctx.lineJoin = 'round'
      polygon(ctx, g!.bubblePolygon!, width, height); ctx.clip()
      ctx.lineWidth = Math.max(1, (g!.padding || .001) * Math.max(width, height) * 2)
      for (const points of g!.textPolygons!) { polygon(ctx, points, width, height); ctx.fill(); ctx.stroke() }
    }
    ctx.restore()
  }

  for (const plan of plans) {
    ctx.save()
    const r = plan.rect
    const g = plan.block.typesetting
    if (plan.contourFitted && g?.bubblePolygon?.length) {
      polygon(ctx, g.bubblePolygon, width, height); ctx.clip()
    } else {
      ctx.beginPath(); ctx.rect(r.x * width, r.y * height, r.width * width, r.height * height); ctx.clip()
    }

    if (Math.abs(plan.angle) >= 3) {
      const cx = (r.x + r.width / 2) * width, cy = (r.y + r.height / 2) * height
      ctx.translate(cx, cy); ctx.rotate(plan.angle * Math.PI / 180); ctx.translate(-cx, -cy)
    }

    ctx.font = resolveTypesettingFont(plan.fontFamily, plan.fontWeight, plan.fontSize)
    ctx.textAlign = plan.vertical ? 'center' : plan.textAlign
    ctx.textBaseline = 'middle'

    const passes: ('stroke' | 'fill')[] = plan.strokeColor ? ['stroke', 'fill'] : ['fill']
    for (const pass of passes) {
      if (pass === 'stroke') {
        ctx.strokeStyle = plan.strokeColor!
        ctx.lineWidth = plan.strokeWidth && plan.strokeWidth > 0 ? Math.max(1.5, plan.fontSize * (plan.strokeWidth * 0.055)) : Math.max(2, plan.fontSize * 0.14)
        ctx.lineJoin = 'round'
        ctx.miterLimit = 2
      } else {
        ctx.fillStyle = plan.fgColor
      }

      if (plan.vertical) {
        const colAdvance = plan.fontSize * plan.lineHeight
        const charStep = plan.fontSize * 1.08
        const slots = plan.slots || plan.lines.map((colText, i) => {
          const totalW = plan.lines.length * colAdvance
          const rightEdge = (r.x + r.width / 2) * width + totalW / 2
          const x = rightEdge - i * colAdvance - colAdvance / 2
          const colH = [...colText].length * charStep
          const y = r.y * height + (r.height * height - colH) / 2 + charStep / 2
          return { x, y, text: colText }
        })
        for (const slot of slots) {
          const chars = [...slot.text]
          chars.forEach((ch, idx) => {
            const cy = slot.y + idx * charStep
            if (ROTATED_VERTICAL_CHARS.has(ch)) {
              ctx.save()
              ctx.translate(slot.x, cy); ctx.rotate(Math.PI / 2)
              if (pass === 'stroke') ctx.strokeText(ch, 0, 0)
              else ctx.fillText(ch, 0, 0)
              ctx.restore()
            } else {
              if (pass === 'stroke') ctx.strokeText(ch, slot.x, cy)
              else ctx.fillText(ch, slot.x, cy)
            }
          })
        }
      } else {
        const leading = plan.fontSize * plan.lineHeight
        const alignX = plan.textAlign === 'left' ? r.x * width + 4 : plan.textAlign === 'right' ? (r.x + r.width) * width - 4 : (r.x + r.width / 2) * width
        const slots = plan.slots || plan.lines.map((line, i) => {
          const top = r.y * height + (r.height * height - plan.lines.length * leading) / 2 + leading / 2
          return { x: alignX, y: top + i * leading, text: line }
        })
        for (const slot of slots) {
          const drawX = plan.slots && plan.textAlign !== 'center' ? alignX : slot.x
          if (pass === 'stroke') ctx.strokeText(slot.text, drawX, slot.y)
          else ctx.fillText(slot.text, drawX, slot.y)
        }
      }
    }
    ctx.restore()
  }
  return { canvas, issues }
}
