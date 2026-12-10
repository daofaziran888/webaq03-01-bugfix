/**
 * 空白超标重测办理域
 *
 * 业务闭环：
 * 空白实验(blank) 空白值超标且「已确认」→ 按检测指标精确匹配同方法的分析记录(analysis)
 * → 实验员提交重测办理（待重测待办）→ 复核员在结果复核页按分析登记号领取
 * → 复核员交回，写明实际核对的空白编号；还有独立依据未办时不算全部重测完。
 *
 * 关键约束：
 * - 检测指标(空白)与方法编号(分析)必须精确相等，CL-1 与 CL-10 是两个不同方法。
 * - 只有「已确认」的空白能作为依据；提交瞬间重新校验，已撤回的空白不能再为新重测提供依据。
 * - 同一次分析可同时挂多份有效超标空白依据；撤回其中一份不得清掉另一份的待办与标记。
 * - 同一生效事项重复提交只落一条；已领取的事项不允许重复领取/重复生成。
 * - 撤回空白后同步收敛：失效依据从事项上摘除，无任何有效依据的待办撤销，
 *   已确认（已领取/已交回）的事项保留，撤回记录刷新后仍可查。
 */

import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

const RETEST_STORAGE_KEY = 'lab-analysis-desk:blank-retests'
const BLANK_LIMIT = 0.01
const BLANK_MODULE = 'blank'
const ANALYSIS_MODULE = 'analysis'

export type RetestStatus = '待重测' | '待复核' | '已交回'

export interface RetestItem {
  /** 事项编号，同一分析登记号的事项全局唯一，重复提交复用同一条 */
  id: number
  /** 分析记录 row id */
  analysisRowId: number
  /** 分析登记号，复核席按此领取 */
  分析登记号: string
  样品编号: string
  方法编号: string
  /** 当次生效的空白依据（空白 row id + 空白编号 + 方法/检测指标） */
  bases: RetestBasis[]
  status: RetestStatus
  领取人: string
  复核结论: string
  /** 交回时实际核对到的空白编号 */
  coveredBlankNos: string[]
  createdAt: string
  updatedAt: string
}

export interface RetestBasis {
  blankRowId: number
  空白编号: string
  方法编号: string
}

export interface RetestSubmitResult {
  ok: boolean
  message: string
  item?: RetestItem
  /** 提交时已失效（被撤回）的空白编号 */
  invalidBlankNos?: string[]
}

export interface AnalysisRetestState {
  analysisRowId: number
  分析登记号: string
  方法编号: string
  /** 当前仍有效的超标空白依据 */
  validBases: RetestBasis[]
  /** 重测事项（可能不存在） */
  item?: RetestItem
  /** 全部有效依据是否都已通过已交回事项核对 */
  fullyRetested: boolean
  /** 还没有被已交回事项核对的依据 */
  pendingBases: RetestBasis[]
}

function nowText(): string {
  return new Date().toISOString()
}

function toNumber(value: unknown): number {
  const n = Number(value)
  return Number.isNaN(n) ? NaN : n
}

// =====================================================
// 持久化：独立 localStorage 键，刷新/重开浏览器后仍可查
// =====================================================

function readItems(): RetestItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  const raw = window.localStorage.getItem(RETEST_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as RetestItem[]) : []
  } catch {
    return []
  }
}

function writeItems(items: RetestItem[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(RETEST_STORAGE_KEY, JSON.stringify(items))
  }
}

// =====================================================
// 匹配规则：检测指标(空白) === 方法编号(分析)，精确相等
// =====================================================

export function methodMatches(blankIndicator: string, analysisMethod: string): boolean {
  return blankIndicator.trim() === analysisMethod.trim()
}

/** 当前仍为「已确认」且空白值超标的空白记录，即合法有效依据。 */
export function activeExceedanceBlanks(): EntryRow[] {
  return listRows(BLANK_MODULE).filter((row) => {
    if (row.status !== '已确认') return false
    const value = toNumber(row['空白值'])
    return !Number.isNaN(value) && value > BLANK_LIMIT
  })
}

/** 一份空白依据当前影响的、已确认的同方法分析记录。 */
export function affectedAnalysesForBlank(blankRow: EntryRow): EntryRow[] {
  const indicator = String(blankRow['检测指标'] ?? '')
  return listRows(ANALYSIS_MODULE).filter(
    (row) => row.status === '已确认' && methodMatches(indicator, String(row['方法编号'] ?? '')),
  )
}

function toBasis(blankRow: EntryRow): RetestBasis {
  return {
    blankRowId: Number(blankRow.id),
    空白编号: String(blankRow['空白编号'] ?? ''),
    方法编号: String(blankRow['检测指标'] ?? ''),
  }
}

/** 当前所有有效依据：空白编号 → 受影响的已确认分析。 */
function validBasisMap(): Map<number, { blank: EntryRow; analyses: EntryRow[] }> {
  const map = new Map<number, { blank: EntryRow; analyses: EntryRow[] }>()
  for (const blank of activeExceedanceBlanks()) {
    const analyses = affectedAnalysesForBlank(blank)
    if (analyses.length > 0) {
      map.set(Number(blank.id), { blank, analyses })
    }
  }
  return map
}

/** 某条分析当前仍有效的全部超标空白依据。 */
export function validBasesForAnalysis(analysisRowId: number): RetestBasis[] {
  const bases: RetestBasis[] = []
  for (const { blank, analyses } of validBasisMap().values()) {
    if (analyses.some((row) => Number(row.id) === Number(analysisRowId))) {
      bases.push(toBasis(blank))
    }
  }
  return bases
}

// =====================================================
// 状态收敛：撤回空白后同步，保证留下的待办确实还有有效依据
// =====================================================

/**
 * 按当前落盘数据收敛重测事项：
 * - 待重测/待复核事项摘除已失效依据；一个有效依据都不剩的待重测事项撤销；
 *   已领取（待复核）的事项即使依据失效也保留领取事实，但 bases 只留仍有效的。
 * - 已交回事项原样保留（办理历史不得改写），coveredBlankNos 是当时核对的事实。
 */
export function syncRetestItems(): RetestItem[] {
  const items = readItems()
  const activeIds = new Set(activeExceedanceBlanks().map((row) => Number(row.id)))
  const kept: RetestItem[] = []

  for (const item of items) {
    if (item.status === '已交回') {
      kept.push(item)
      continue
    }

    const liveBases = item.bases.filter((basis) => activeIds.has(basis.blankRowId))
    if (liveBases.length === 0 && item.status === '待重测') {
      // 依据全部失效且尚未被领取：撤销这条待办，不再留在待办列表里。
      continue
    }
    const changed = liveBases.length !== item.bases.length
    kept.push(changed ? { ...item, bases: liveBases, updatedAt: nowText() } : item)
  }

  writeItems(kept)
  return kept
}

export function listRetestItems(): RetestItem[] {
  return syncRetestItems()
}

// =====================================================
// 实验员提交重测办理
// =====================================================

/**
 * 提交一笔空白超标重测办理。
 *
 * 提交瞬间重新读取空白记录：只有仍「已确认」且超标的空白能作为本次依据，
 * 另一标签页已撤回的空白会被拒绝并在 invalidBlankNos 中写明。
 * 同一次分析可携带多份有效依据；同一生效事项重复提交只出现一次。
 */
export function submitBlankRetest(input: {
  blankRowIds: number[]
  analysisRowIds?: number[]
}): RetestSubmitResult {
  // 先按最新落盘状态收敛历史事项，杜绝旧页面状态串号。
  let items = syncRetestItems()
  const activeMap = validBasisMap()
  const requestedIds = [...new Set(input.blankRowIds.map(Number))]

  const validBlanks: EntryRow[] = []
  const invalidBlankNos: string[] = []
  for (const id of requestedIds) {
    const entry = activeMap.get(id)
    if (!entry) {
      const withdrawn = listRows(BLANK_MODULE).find((row) => Number(row.id) === id)
      if (withdrawn) invalidBlankNos.push(String(withdrawn['空白编号'] ?? id))
      continue
    }
    validBlanks.push(entry.blank)
  }

  if (validBlanks.length === 0) {
    return {
      ok: false,
      message:
        invalidBlankNos.length > 0
          ? `空白依据 ${invalidBlankNos.join('、')} 已撤回或不再超标，不能作为新的重测依据`
          : '没有可办理的有效超标空白依据',
      invalidBlankNos,
    }
  }

  // 收集本次依据实际命中的已确认同方法分析；可显式限定分析范围。
  const analysisById = new Map<number, EntryRow>()
  for (const blank of validBlanks) {
    for (const analysis of affectedAnalysesForBlank(blank)) {
      if (
        !input.analysisRowIds ||
        input.analysisRowIds.map(Number).includes(Number(analysis.id))
      ) {
        analysisById.set(Number(analysis.id), analysis)
      }
    }
  }

  if (analysisById.size === 0) {
    return {
      ok: false,
      message: '有效空白依据下没有已确认的同方法分析记录可办理重测',
      invalidBlankNos,
    }
  }

  let nextId = items.reduce((max, item) => Math.max(max, item.id), 0) + 1
  const touched: RetestItem[] = []

  for (const analysis of analysisById.values()) {
    const analysisRowId = Number(analysis.id)
    const freshBases = validBlanks
      .filter((blank) =>
        affectedAnalysesForBlank(blank).some((row) => Number(row.id) === analysisRowId),
      )
      .map(toBasis)

    const existing = items.find((item) => item.analysisRowId === analysisRowId)
    if (existing) {
      if (existing.status === '待复核') {
        // 已被复核席领取：不允许再开新事项，已有事项保留，只补登尚未登记的依据。
        const known = new Set(existing.bases.map((basis) => basis.blankRowId))
        const merged = [...existing.bases, ...freshBases.filter((basis) => !known.has(basis.blankRowId))]
        if (merged.length !== existing.bases.length) {
          const mergedItem = { ...existing, bases: merged, updatedAt: nowText() }
          items = items.map((item) => (item.id === existing.id ? mergedItem : item))
          touched.push(mergedItem)
        } else {
          touched.push(existing)
        }
        continue
      }
      if (existing.status === '已交回') {
        // 已交回事项是历史事实，不重开；新依据若仍需办理会体现在待核状态里。
        touched.push(existing)
        continue
      }
      // 待重测：合并新依据并去重，重复提交不产生第二条。
      const known = new Set(existing.bases.map((basis) => basis.blankRowId))
      const merged = [...existing.bases, ...freshBases.filter((basis) => !known.has(basis.blankRowId))]
      const mergedItem = { ...existing, bases: merged, updatedAt: nowText() }
      items = items.map((item) => (item.id === existing.id ? mergedItem : item))
      touched.push(mergedItem)
    } else {
      const item: RetestItem = {
        id: nextId++,
        analysisRowId,
        分析登记号: String(analysis['登记编号'] ?? ''),
        样品编号: String(analysis['样品编号'] ?? ''),
        方法编号: String(analysis['方法编号'] ?? ''),
        bases: freshBases,
        status: '待重测',
        领取人: '',
        复核结论: '',
        coveredBlankNos: [],
        createdAt: nowText(),
        updatedAt: nowText(),
      }
      items.push(item)
      touched.push(item)
    }
  }

  writeItems(items)
  const first = touched[0]
  return {
    ok: true,
    message:
      touched.length > 1
        ? `已为 ${touched.length} 笔分析登记重测事项${invalidBlankNos.length ? `；${invalidBlankNos.join('、')} 已撤回未采纳` : ''}`
        : `分析 ${first.分析登记号} 的重测事项已登记，依据 ${first.bases
            .map((basis) => basis.空白编号)
            .join('、')}`,
    item: first,
    invalidBlankNos,
  }
}

// =====================================================
// 复核席：按分析登记号领取 / 交回
// =====================================================

export function claimRetest(input: { 分析登记号: string; 领取人: string }): RetestSubmitResult {
  const items = syncRetestItems()
  const item = items.find((candidate) => candidate.分析登记号 === input.分析登记号.trim())
  if (!item) {
    return { ok: false, message: `没有找到分析登记号 ${input.分析登记号} 的待办重测事项` }
  }
  if (item.status !== '待重测') {
    return { ok: false, message: `分析 ${input.分析登记号} 的事项已被领取或已交回，不能重复领取` }
  }
  if (item.bases.length === 0) {
    return { ok: false, message: `分析 ${input.分析登记号} 的超标空白依据均已失效，无法领取` }
  }
  const claimed: RetestItem = {
    ...item,
    status: '待复核',
    领取人: input.领取人.trim(),
    updatedAt: nowText(),
  }
  writeItems(items.map((candidate) => (candidate.id === item.id ? claimed : candidate)))
  return {
    ok: true,
    message: `已领取分析 ${input.分析登记号}，生效空白依据 ${item.bases
      .map((basis) => `${basis.空白编号}（${basis.方法编号}）`)
      .join('、')}`,
    item: claimed,
  }
}

export function returnRetest(input: {
  分析登记号: string
  coveredBlankNos: string[]
  复核结论: string
}): RetestSubmitResult {
  const items = syncRetestItems()
  const item = items.find((candidate) => candidate.分析登记号 === input.分析登记号.trim())
  if (!item) {
    return { ok: false, message: `没有找到分析登记号 ${input.分析登记号} 的重测事项` }
  }
  if (item.status !== '待复核') {
    return { ok: false, message: `分析 ${input.分析登记号} 的事项不在待复核状态，不能交回` }
  }

  const validBlankNos = new Set(item.bases.map((basis) => basis.空白编号))
  const covered = [...new Set(input.coveredBlankNos.map((text) => text.trim()).filter(Boolean))]
  const ignored = covered.filter((no) => !validBlankNos.has(no))
  const returned: RetestItem = {
    ...item,
    status: '已交回',
    复核结论: input.复核结论.trim(),
    coveredBlankNos: covered.filter((no) => validBlankNos.has(no)),
    updatedAt: nowText(),
  }
  writeItems(items.map((candidate) => (candidate.id === item.id ? returned : candidate)))
  return {
    ok: true,
    message:
      ignored.length > 0
        ? `分析 ${input.分析登记号} 已交回；${ignored.join('、')} 不是当前生效依据，未计入`
        : `分析 ${input.分析登记号} 已交回`,
    item: returned,
  }
}

// =====================================================
// 分析维度的办理状态：是否还有独立依据没办
// =====================================================

export function analysisRetestStates(): AnalysisRetestState[] {
  const items = syncRetestItems()
  return listRows(ANALYSIS_MODULE).map((analysis) => {
    const analysisRowId = Number(analysis.id)
    const 登记号 = String(analysis['登记编号'] ?? '')
    const validBases = validBasesForAnalysis(analysisRowId)
    // 优先按 row id 关联，兼容历史事项按分析登记号关联的情况。
    const item =
      items.find((candidate) => candidate.analysisRowId === analysisRowId) ??
      items.find((candidate) => candidate.分析登记号 === 登记号)
    const covered = new Set(item?.coveredBlankNos ?? [])
    const pendingBases = validBases.filter((basis) => !covered.has(basis.空白编号))
    return {
      analysisRowId,
      分析登记号: 登记号,
      方法编号: String(analysis['方法编号'] ?? ''),
      validBases,
      item,
      // 有生效依据、且每份依据都已在已交回事项里核对过，才算全部重测完。
      fullyRetested: validBases.length > 0 && pendingBases.length === 0 && item?.status === '已交回',
      pendingBases,
    }
  })
}

/** 空白超标检查在分析记录上留下的异常标记集合（仅登记本域打出的标记）。 */
const MARK_STORAGE_KEY = 'lab-analysis-desk:blank-marks'

function readMarks(): number[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  const raw = window.localStorage.getItem(MARK_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(Number) : []
  } catch {
    return []
  }
}

function writeMarks(ids: number[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(MARK_STORAGE_KEY, JSON.stringify([...new Set(ids)]))
  }
}

/**
 * 标记空白超标受影响的分析记录（只打同方法、已确认的记录），
 * 并返回实际新标记的 row id。标记来源单独记账，只登记本域实际从
 * 非异常翻转为异常的行：原本就异常的记录不由本域负责，撤回后保持原样。
 */
export function markBlankAffectedAnalyses(): { marked: number[]; items: RetestItem[] } {
  const items = syncRetestItems()
  const ownedMarks = new Set(readMarks())
  const affectedIds = new Set<number>()
  for (const { analyses } of validBasisMap().values()) {
    for (const analysis of analyses) affectedIds.add(Number(analysis.id))
  }

  const newlyFlipped: number[] = []
  const rows = listRows(ANALYSIS_MODULE)
  const updated = rows.map((row) => {
    const id = Number(row.id)
    if (affectedIds.has(id)) {
      if (!row.abnormal) {
        newlyFlipped.push(id)
        ownedMarks.add(id)
        return { ...row, abnormal: true }
      }
      return row
    }
    return row
  })
  saveRows(ANALYSIS_MODULE, updated)
  writeMarks([...ownedMarks])
  return { marked: [...affectedIds], items }
}

/**
 * 依据撤回后清理残留标记：
 * 只清本域打过、且当前已无任何有效空白依据/在途重测事项的分析记录；
 * 原本就异常（非本域标记）的记录保持原样。
 */
export function reconcileBlankMarks(): { cleared: number[] } {
  const items = syncRetestItems()
  const ownedMarks = new Set(readMarks())
  const stillAffected = new Set<number>()
  for (const { analyses } of validBasisMap().values()) {
    for (const analysis of analyses) stillAffected.add(Number(analysis.id))
  }
  for (const item of items) {
    if (item.bases.length > 0) stillAffected.add(item.analysisRowId)
  }

  const rows = listRows(ANALYSIS_MODULE)
  const cleared: number[] = []
  const updated = rows.map((row) => {
    const id = Number(row.id)
    if (ownedMarks.has(id) && !stillAffected.has(id) && row.abnormal) {
      cleared.push(id)
      return { ...row, abnormal: false }
    }
    return row
  })
  if (cleared.length > 0) saveRows(ANALYSIS_MODULE, updated)
  writeMarks([...ownedMarks].filter((id) => stillAffected.has(id)))
  return { cleared }
}
