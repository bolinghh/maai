const GENERIC_CONTAINERS = new Set([
  'manga',
  'mangas',
  'comic',
  'comics',
  'book',
  'books',
  'ebook',
  'ebooks',
  'download',
  'downloads',
  'desktop',
  'documents',
  'pictures',
  'library',
  'reading',
  'reader',
  'archive',
  'archives',
  'temp',
  'tmp',
  'new folder',
  'untitled',
  '漫画',
  '本地漫画',
  '我的漫画',
  '漫画库',
  '书库',
  '未分类',
  '新建文件夹',
  '下载',
  '桌面',
  '文档',
  '合集',
  '资源',
  '收藏',
  '本子',
  '同人',
])

const SUBGROUP_DIR_RE = /^(?:season\s*\d+|s\d{1,2}|第\s*[零〇一二三四五六七八九十\d]+\s*[季部]|正片|正篇|本篇|单行本|连载|连载版|单话|分话|短篇|长篇|番外|番外篇|外传|特别篇|特典|画集|彩页|全彩|卷|话|修正|修订|修正版|补完|补丁|重制|sp|oad|ova|剧场版|原画质(?:[（(][^）)]*[）)])?|高清(?:[（(][^）)]*[）)])?|收藏版|精校版|完全版|extra|extras|specials?|omake|volumes?|chapters?|tankobon|raws?)$/i

const TRAILING_SP_DIR_RE = /(?:[\s\-_]+(?:sp|special|oad|ova|extra|extras|番外|特典)|[\[\(（【][^\]\)）】]*(?:特典|番外|附赠|壁纸|壁紙|拉页|拉頁)[^\]\)）】]*[\]\)）】])$/i

const RANGE_BUCKET_DIR_RE = /(?:第\s*\d+\s*[-~～—–]\s*\d+\s*[话卷册集本]?|\d+\s*[-~～—–]\s*\d+\s*[话卷册集本]|^\s*\d+\s*[-~～—–]\s*\d+\s*$)/i

const CATEGORY_BRACKET_RE = /^(?:comic|comics|manga|漫画|漫畫|コミック|pdf|epub|mobi|zip|rar|chn|chs|cht|jpn|eng|日|中|台|港|汉化|漢化|bk-\d+|\d{2,4}[.\-/]\d{1,2}[.\-/]\d{1,2})$/i

const NOISE_TAG_RE = /(?:[\[\(（【]\s*(?:(?:19|20)\d{2}|\d{2}[.\-/]\d{2}[.\-/]\d{2}|digital|raw|scan|scans?|dl|web|hd|hq|uhd|4k|x\d+|v\d+|pdf|mobi|epub|c(?:\(\d+\))?\.c|complete|completed|ongoing|end|完结|完結|全\d+[卷话册集本]|[\d+完未]+|\d+(?:\.\d+)?[gmk]b?|\d+[卷话册集本]完|未删减|高清|扫图|汉化|漢化|机翻|精修|无修|单行本|台版|港版|日版|繁体中文版?|简体中文版?|中文版?|英文|中文|简体|繁体|简中|繁中|chs|cht|eng|jpn|raws|漫画|漫畫|comic|[^\[\]\(\)（）【】]{1,24}(?:汉化组?|漢化組?|字幕组?|扫图组?|翻译组?|制作组?|工作室|压制))\s*[\]\)）】])/gi

const TRAILING_EDITION_NOISE_RE = /(?:[\s._\-]+(?:kindle\s*电子书|kindle|电子书|mobi\s*全集?|mobi|全屏精校版|精校版|彩版\s*\d*\s*[-~～—–]?\s*\d*\s*汉化|全\s*\d+\s*[卷话册集本]|漫画|漫畫|c\.c|高清版?))+$/gi

const EXPLICIT_CHAPTER_SPLIT_RE = /[\s\-_#·]*(?:(?:第\s*\d+(?:\.\d+)?(?:\s*[-~～—–]\s*\d+(?:\.\d+)?)?\s*[话卷期集回章节册本])|(?:(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|no|part|pt)\.?\s*\d+(?:\.\d+)?(?:\s*[-~～—–]\s*\d+(?:\.\d+)?)?)|(?:#\s*\d+(?:\.\d+)?))(?:\s+.*)?$/i

const TRAILING_NUMBER_RE = /[\s\-_#·]*(?:v|c|p)?\d+(?:\.\d+)?(?:\s*[-~～—–]\s*\d+(?:\.\d+)?)?[\s]*[话卷期集回章节册本完]?$/i

const EXPLICIT_CHAPTER_NUM_RE = /(?:第\s*(\d+(?:\.\d+)?)\s*[话卷期集回章节册本]|(?:ch(?:apter)?|ep(?:isode)?|vol(?:ume)?|no)\.?\s*(\d+(?:\.\d+)?)|#\s*(\d+(?:\.\d+)?))/i

const CN_CHAPTER_NUM_RE = /第\s*([零〇一二两三四五六七八九十百]+)\s*[话卷期集回章节册本]/

const VOLUME_NUM_RE = /(?:第\s*(\d+(?:\.\d+)?)\s*[卷册本]|(?:vol(?:ume)?|v)\.?\s*(\d+(?:\.\d+)?))/i

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

function parseChineseNumeral(raw: string): number {
  if (!raw) return 0
  if (raw === '十') return 10
  let total = 0
  let current = 0
  for (const ch of raw) {
    if (ch === '百') {
      total += (current || 1) * 100
      current = 0
    } else if (ch === '十') {
      total += (current || 1) * 10
      current = 0
    } else if (ch in CN_DIGIT_MAP) {
      current = current * 10 + CN_DIGIT_MAP[ch]!
    }
  }
  return total + current
}

function splitPathSegments(raw: string): string[] {
  return raw
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean)
}

function isDriveSegment(seg: string): boolean {
  return /^[a-zA-Z]:$/.test(seg)
}

function isGenericContainer(name: string): boolean {
  const lower = name.trim().toLowerCase()
  return !lower || isDriveSegment(lower) || GENERIC_CONTAINERS.has(lower)
}

/**
 * Parse HK/TW/CN multi-bracket naming such as:
 * - `[Comic][家庭教師HITMAN REBORN][天野明][東立][a09070811]` -> title: `家庭教師HITMAN REBORN`, author: `天野明`
 * - `[漫画][幽游白书][富坚义博]YOYOHAKUSHO.全19卷` -> title: `幽游白书`, author: `富坚义博`
 * - `[銃夢+外傳+Last.Order][木城幸人][天下][C(1).C][9完+1完+15未]` -> title: `銃夢+外傳+Last.Order`, author: `木城幸人`
 */
function parseStructuredBracketName(raw: string): { title?: string; author?: string } | null {
  const s = raw.trim()
  if (!s.startsWith('[') && !s.startsWith('【')) return null
  const tokens: string[] = []
  let pos = 0
  while (pos < s.length) {
    while (pos < s.length && /[\s._\-]/.test(s[pos]!)) pos++
    if (pos >= s.length) break
    const open = s[pos]
    const close = open === '[' ? ']' : open === '【' ? '】' : ''
    if (!close) break
    const end = s.indexOf(close, pos + 1)
    if (end < 0) break
    tokens.push(s.slice(pos + 1, end).trim())
    pos = end + 1
  }
  if (tokens.length < 2) return null

  const rest = s.slice(pos).trim()
  const startsWithCategory = CATEGORY_BRACKET_RE.test(tokens[0]!)
  // Only treat as structured multi-bracket title if:
  // 1) starts with a known category tag (`[Comic]`, `[漫画]`, etc.) followed by a title bracket, OR
  // 2) has >= 3 bracket segments covering almost the entire name (e.g. `[Title][Author][Publisher]...`)
  if (!startsWithCategory && !(tokens.length >= 3 && rest.length <= 20)) return null

  const meaningful = tokens.filter((t) => t && !CATEGORY_BRACKET_RE.test(t))
  if (!meaningful.length) return null
  // Only treat `tokens[1]` as author when prefixed by a category tag (`[Comic][Title][Author]`)
  // or when the first token is clearly a title (length >= 4 or contains non-name separators like `+`/`.`/space).
  const first = meaningful[0]!.replace(/!+$/, '').trim()
  const second = meaningful.length >= 2 ? meaningful[1]!.trim() : undefined
  if (!startsWithCategory && first.length <= 3 && !/[+.\s]/.test(first) && second && second.length >= 2) {
    // Pattern like `[佐伯俊][食戟之灵][番外篇]` -> author first, title second
    return { title: second, author: first }
  }
  const author = second && second.length <= 16 ? second : undefined
  return first ? { title: first, author } : null
}

/**
 * Extract author hint when folder/file uses structured `[Comic][Title][Author][Publisher]` naming.
 */
export function extractAuthorFromName(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  return parseStructuredBracketName(raw)?.author
}

/**
 * Strip common scanlation group / release / year / book-wrapper noise from a title or folder name.
 * Preserves Chinese titles inside `[Comic][Title][Author]` and `《Title》漫画` cleanly.
 */
export function cleanTitleNoise(raw: string): string {
  const s = raw.trim()
  if (!s) return ''

  // 1. Structured multi-bracket HK/TW/CN format
  const structured = parseStructuredBracketName(s)
  if (structured?.title) return structured.title

  let cleaned = s

  // 2. Book title guillemets: `《蓝锁》漫画` / `《间谍过家家》` -> `蓝锁` / `间谍过家家`
  const guillemet = cleaned.match(/^《([^》]{1,60})》(?:\s*(?:漫画|漫畫|全集|合集|彩版.*))?$/)
  if (guillemet && guillemet[1]) {
    return guillemet[1].trim()
  }

  // 3. Remove known noise tags anywhere
  cleaned = cleaned.replace(NOISE_TAG_RE, ' ')

  // 4. Remove leading/trailing date or small release brackets only if substantial title remains
  cleaned = cleaned.replace(/^(?:[\[\(（【]\s*\d{2,4}[.\-/]\d{1,2}[.\-/]\d{1,2}\s*[\]\)）】][\s\-_·]*)/, '').trim()

  // 5. Unwrap `《...》` if still present inside string
  cleaned = cleaned.replace(/《([^》]+)》/g, '$1')

  // 6. Strip trailing edition/format suffixes (`漫画`, `kindle电子书 mobi 全屏精校版`, `全19卷`, `mobi全集`)
  const strippedTrail = cleaned.replace(TRAILING_EDITION_NOISE_RE, '').trim()
  if (strippedTrail.length >= 2) cleaned = strippedTrail

  // 7. Strip parenthesized English/alias only when preceded by CJK title (e.g. `龙珠完全版 (DragonBall)` -> `龙珠完全版`)
  const cjkBeforeParen = cleaned.match(/^([\u4e00-\u9fff\u3040-\u30ff][\u4e00-\u9fff\u3040-\u30ff0-9A-Za-z·\s]{1,36}?)\s*[\(（][A-Za-z0-9\s._\-]{3,36}[\)）]$/)
  if (cjkBeforeParen && cjkBeforeParen[1]) {
    cleaned = cjkBeforeParen[1].trim()
  }

  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/^[\s\-_·]+|[\s\-_·]+$/g, '').trim()
  return cleaned || s
}

/**
 * Enhanced series extraction from a comic title when no explicit series or parent folder is available.
 */
export function smartSeriesOf(title: string): string {
  const cleaned = cleanTitleNoise(title)
  if (!cleaned) return title.trim()
  const byExplicit = cleaned.replace(EXPLICIT_CHAPTER_SPLIT_RE, '').trim()
  if (byExplicit && byExplicit !== cleaned) {
    const trimmed = byExplicit.replace(/[\s\-_·:：]+$/, '').trim()
    if (trimmed) return trimmed
  }
  const byNumber = cleaned.replace(TRAILING_NUMBER_RE, '').trim()
  if (byNumber) {
    const trimmed = byNumber.replace(/[\s\-_·:：]+$/, '').trim()
    if (trimmed) return trimmed
  }
  return cleaned || title.trim()
}

/**
 * Extract numeric chapter index for ordering and renaming templates.
 * Handles Arabic (`第10本`, `Vol.01`, `灌篮高手10完`) and Chinese numerals (`第八卷 白蛇`).
 */
export function extractChapterNumber(title: string): number {
  const explicit = title.match(EXPLICIT_CHAPTER_NUM_RE)
  if (explicit) {
    const raw = explicit[1] ?? explicit[2] ?? explicit[3]
    if (raw) return parseFloat(raw)
  }
  const cnMatch = title.match(CN_CHAPTER_NUM_RE)
  if (cnMatch && cnMatch[1]) {
    const n = parseChineseNumeral(cnMatch[1])
    if (n > 0) return n
  }
  const stripped = title
    .replace(/[\(\[（【]\s*(?:19|20)\d{2}\s*[\)\]）】]/g, '')
    .replace(/\b\d{2}[.\-/]\d{2}[.\-/]\d{2}\b/g, '')
    .replace(/(?:ver\.?|高清|原画质|精校|v)\s*\d+\.\d+/gi, '')
  const nums = stripped.match(/\d+(?:\.\d+)?/g)
  return nums ? parseFloat(nums[nums.length - 1]!) : 0
}

/**
 * Extract volume number when present (e.g. Vol.03 / 第3卷 / 第八卷); falls back to chapter number.
 */
export function extractVolumeNumber(title: string): number {
  const m = title.match(VOLUME_NUM_RE)
  if (m) {
    const raw = m[1] ?? m[2]
    if (raw) return parseFloat(raw)
  }
  const cnMatch = title.match(/第\s*([零〇一二两三四五六七八九十百]+)\s*[卷册本]/)
  if (cnMatch && cnMatch[1]) {
    const n = parseChineseNumeral(cnMatch[1])
    if (n > 0) return n
  }
  return extractChapterNumber(title)
}

/**
 * Infer a series name from a local comic's parent directory hierarchy.
 *
 * Handles real-world library patterns:
 * - Standard: `D:/漫画/GIGANT/GIGANT 第01话` -> `GIGANT`
 * - Guillemet/suffix: `D:/漫画/《蓝锁》漫画/蓝锁 第001-100话/蓝锁 第001话` -> `蓝锁`
 * - Double-nested wrapper: `D:/漫画/食戟之灵/[...第01话...]/[...第01话...]` -> `食戟之灵`
 * - Subgroup/quality dirs: `D:/漫画/排球少年/正片/排球小将_第201话` -> `排球少年`
 * - Subgroup variants: `D:/漫画/机器猫/短篇/Vol_01.rar` -> `机器猫`
 * - Quality subdirs: `D:/漫画/jojo彩版1–7汉化/JOJO第六部/高清（收藏版）/01.rar` -> `JOJO第六部`
 * - Range buckets under non-matching category: `D:/漫画/漫画教程/超级漫画技法宝典1—6/1.pdf` -> `超级漫画技法宝典`
 */
export function inferSeriesFromPath(
  sourcePath: string | undefined,
  _kind: 'images' | 'pdf' | 'archive',
  rootPath?: string,
): string | undefined {
  if (!sourcePath) return undefined
  const segments = splitPathSegments(sourcePath)
  if (segments.length < 2) return undefined

  const rootSegments = rootPath ? splitPathSegments(rootPath) : []
  const norm = (parts: string[]) => parts.join('/').toLowerCase()
  const rootNorm = rootSegments.length ? norm(rootSegments) : ''

  const leafRaw = segments[segments.length - 1]!.replace(/\.(pdf|cbz|cbr|cb7|zip|rar|7z|epub|mobi|azw3)$/i, '')
  let idx = segments.length - 2
  const isAtOrAboveRoot = (endIdx: number) => {
    if (!rootNorm) return false
    const candidatePath = norm(segments.slice(0, endIdx + 1))
    return candidatePath === rootNorm || rootNorm.startsWith(`${candidatePath}/`)
  }
  const sourceIsRoot = rootNorm && norm(segments) === rootNorm

  const canStepAbove = (curIdx: number) => {
    if (curIdx <= 0) return false
    const parentSeg = segments[curIdx - 1]!
    if (isDriveSegment(parentSeg) || isGenericContainer(parentSeg)) return false
    if (!sourceIsRoot && isAtOrAboveRoot(curIdx - 1)) return false
    return true
  }

  let childCompare = leafRaw

  while (idx >= 0) {
    const seg = segments[idx]!
    if (isDriveSegment(seg)) return undefined
    if (!sourceIsRoot && isAtOrAboveRoot(idx)) return undefined

    const trimmedSeg = seg.trim()

    // 1. Skip single-chapter duplicate / near-duplicate wrapper folders (e.g. `Ch01/Ch01/*.jpg` even with 1-char typo)
    if (canStepAbove(idx) && titleSimilarity(trimmedSeg, childCompare) >= 0.85) {
      childCompare = trimmedSeg
      idx--
      continue
    }

    // 2. Skip subgroup / quality / bonus folders (`正片`, `短篇`, `长篇`, `高清（收藏版）`, `... - SP`)
    if (SUBGROUP_DIR_RE.test(trimmedSeg) || TRAILING_SP_DIR_RE.test(trimmedSeg)) {
      if (canStepAbove(idx)) {
        childCompare = trimmedSeg
        idx--
        continue
      }
    }

    // 3. Skip chapter/volume range bucket folders (`蓝锁 第001-100话`, `【PDF】神奇宝贝特别篇 1~43卷`)
    //    ONLY when the grandparent shares title overlap with this bucket (keeps distinct sub-series under `漫画教程` separate).
    if (RANGE_BUCKET_DIR_RE.test(trimmedSeg) && canStepAbove(idx)) {
      const grandClean = normalizeMatchTitle(segments[idx - 1]!)
      const segClean = normalizeMatchTitle(trimmedSeg.replace(RANGE_BUCKET_DIR_RE, ''))
      const overlaps =
        grandClean.length >= 2 &&
        segClean.length >= 2 &&
        (segClean.includes(grandClean) || grandClean.includes(segClean) || titleSimilarity(grandClean, segClean) >= 0.5)
      if (overlaps) {
        childCompare = trimmedSeg
        idx--
        continue
      }
      // Otherwise stay here, but strip the range suffix so the series name is clean.
      const cleanedBucket = cleanTitleNoise(trimmedSeg.replace(RANGE_BUCKET_DIR_RE, '').trim())
      if (cleanedBucket) return cleanedBucket
    }

    if (isGenericContainer(trimmedSeg)) return undefined
    const cleaned = cleanTitleNoise(trimmedSeg)
    return cleaned || trimmedSeg
  }
  return undefined
}

/**
 * Normalize text for fuzzy title matching (used by high-confidence auto-scraping and wrapper detection).
 */
export function normalizeMatchTitle(raw: string): string {
  return cleanTitleNoise(raw)
    .toLowerCase()
    .replace(/[\s\-_·:：!！?？,，.。'"`~～—–/\\()（）\[\]【】<>《》「」『』]/g, '')
}

/**
 * Compute Dice coefficient over character bigrams (works well for both CJK and Latin titles).
 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeMatchTitle(a)
  const nb = normalizeMatchTitle(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na))) {
    const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length)
    if (ratio >= 0.55) return 0.72 + ratio * 0.25
  }
  if (na.length < 2 || nb.length < 2) return 0
  const bigrams = new Map<string, number>()
  for (let i = 0; i < na.length - 1; i++) {
    const g = na.slice(i, i + 2)
    bigrams.set(g, (bigrams.get(g) || 0) + 1)
  }
  let overlap = 0
  for (let i = 0; i < nb.length - 1; i++) {
    const g = nb.slice(i, i + 2)
    const count = bigrams.get(g) || 0
    if (count > 0) {
      overlap++
      bigrams.set(g, count - 1)
    }
  }
  return (2 * overlap) / (na.length - 1 + nb.length - 1)
}

/**
 * Sanitize a single filename or folder name segment for Windows/macOS/Linux safety.
 */
export function sanitizePathSegment(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 140) || '未命名'
}
