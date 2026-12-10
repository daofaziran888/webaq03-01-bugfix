// @ts-nocheck
/**
 * 空白超标重测办理域测试
 *
 * 覆盖需求链路：
 * - 检测指标(空白) 与 方法编号(分析) 精确匹配，CL-1 不牵连 CL-10
 * - 提交瞬间重新校验依据，已撤回空白不能再为新重测提供依据
 * - 撤回只清失效依据，其他独立有效依据与已确认事项保留
 * - 复核席按分析登记号领取、交回，事项写明生效空白编号与方法
 * - 重复提交/重复领取只出现一次；刷新后办理结果与撤回记录均可查
 * - 还有独立依据没办时，不得显示该分析已全部重测完
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { runAction } from '@/api/local-service'
import {
  activeExceedanceBlanks,
  affectedAnalysesForBlank,
  analysisRetestStates,
  claimRetest,
  listRetestItems,
  markBlankAffectedAnalyses,
  methodMatches,
  reconcileBlankMarks,
  returnRetest,
  submitBlankRetest,
  syncRetestItems,
} from './blank-retest'

const RETEST_KEY = 'lab-analysis-desk:blank-retests'
const MARK_KEY = 'lab-analysis-desk:blank-marks'

function makeRow(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '已确认',
    pending: overrides.pending ?? false,
    abnormal: overrides.abnormal ?? false,
    ...overrides,
  } as EntryRow
}

function seedScenario() {
  saveRows('blank', [
    makeRow({ id: 1, status: '已确认', '空白编号': 'BL-1', '检测指标': 'CL-1', '空白值': '0.016' }),
    makeRow({ id: 2, status: '已确认', '空白编号': 'BL-2', '检测指标': 'CL-10', '空白值': '0.021' }),
    makeRow({ id: 3, status: '已确认', '空白编号': 'BL-3', '检测指标': 'CL-10', '空白值': '0.018' }),
    makeRow({ id: 4, status: '已确认', '空白编号': 'BL-OK', '检测指标': 'CL-1', '空白值': '0.005' }),
  ])
  saveRows('analysis', [
    makeRow({ id: 1, status: '已确认', abnormal: false, '样品编号': 'S-1', '检测值': '0.08', '方法编号': 'CL-1', '登记编号': 'ANA-1' }),
    makeRow({ id: 2, status: '已确认', abnormal: true, '样品编号': 'S-1', '检测值': '0.15', '方法编号': 'CL-10', '登记编号': 'ANA-2' }),
    makeRow({ id: 3, status: '已确认', abnormal: false, '样品编号': 'S-2', '检测值': '0.21', '方法编号': 'CL-10', '登记编号': 'ANA-3' }),
    makeRow({ id: 4, status: '草稿', abnormal: false, '样品编号': 'S-3', '检测值': '0.30', '方法编号': 'CL-1', '登记编号': 'ANA-DRAFT' }),
  ])
}

beforeEach(() => {
  window.localStorage.clear()
  seedScenario()
})

describe('方法精确匹配', () => {
  it('CL-1 与 CL-10 是不同方法，不互相包含命中', () => {
    expect(methodMatches('CL-1', 'CL-1')).toBe(true)
    expect(methodMatches('CL-1', 'CL-10')).toBe(false)
    expect(methodMatches('CL-10', 'CL-1')).toBe(false)
  })

  it('BL-1 只命中采用 CL-1 的已确认分析 ANA-1，不命中 CL-10 的 ANA-2/ANA-3', () => {
    const bl1 = activeExceedanceBlanks().find((b) => b['空白编号'] === 'BL-1')
    const affected = affectedAnalysesForBlank(bl1)
    expect(affected.map((a) => a['登记编号'])).toEqual(['ANA-1'])
  })

  it('草稿状态分析不在空白超标影响范围内', () => {
    const bl1 = activeExceedanceBlanks().find((b) => b['空白编号'] === 'BL-1')
    const ids = affectedAnalysesForBlank(bl1).map((a) => Number(a.id))
    expect(ids).not.toContain(4)
  })

  it('空白值未超标（0.005）的记录不是有效依据', () => {
    const nos = activeExceedanceBlanks().map((b) => b['空白编号'])
    expect(nos).toContain('BL-1')
    expect(nos).not.toContain('BL-OK')
  })

  it('BL-2/BL-3 同方法依据命中 CL-10 的两笔已确认分析', () => {
    for (const no of ['BL-2', 'BL-3']) {
      const blank = activeExceedanceBlanks().find((b) => b['空白编号'] === no)
      const ids = affectedAnalysesForBlank(blank).map((a) => a['登记编号'])
      expect(ids).toEqual(['ANA-2', 'ANA-3'])
    }
  })
})

describe('提交重测办理', () => {
  it('BL-1 只让 ANA-1 进入待重测，ANA-2 保持原有异常状态', () => {
    const result = submitBlankRetest({ blankRowIds: [1] })
    expect(result.ok).toBe(true)
    const items = listRetestItems()
    expect(items).toHaveLength(1)
    expect(items[0].分析登记号).toBe('ANA-1')
    expect(items[0].status).toBe('待重测')
    expect(items[0].bases.map((b) => b.空白编号)).toEqual(['BL-1'])
    expect(items[0].bases[0].方法编号).toBe('CL-1')

    const analyses = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries')).analysis
    const ana2 = analyses.find((a) => a.id === 2)
    const ana3 = analyses.find((a) => a.id === 3)
    expect(ana2.abnormal).toBe(true) // 原有异常保持
    expect(ana3.abnormal).toBe(false) // 未被牵连
  })

  it('事项写明当次生效的空白编号和方法', () => {
    submitBlankRetest({ blankRowIds: [2, 3] })
    const items = listRetestItems()
    const ana2 = items.find((i) => i.分析登记号 === 'ANA-2')
    expect(ana2.bases.map((b) => `${b.空白编号}/${b.方法编号}`).sort()).toEqual(['BL-2/CL-10', 'BL-3/CL-10'])
  })

  it('提交时空白已在另一标签页撤回：拒绝办理且不产生事项', () => {
    runAction('blank', 1, '撤回记录')
    const result = submitBlankRetest({ blankRowIds: [1] })
    expect(result.ok).toBe(false)
    expect(result.invalidBlankNos).toContain('BL-1')
    expect(listRetestItems()).toHaveLength(0)
  })

  it('多依据提交时其中一份已撤回：撤回的不采纳，其余依据正常办理', () => {
    runAction('blank', 1, '撤回记录')
    const result = submitBlankRetest({ blankRowIds: [1, 2] })
    expect(result.ok).toBe(true)
    expect(result.invalidBlankNos).toEqual(['BL-1'])
    const items = listRetestItems()
    expect(items.every((i) => i.bases.every((b) => b.空白编号 !== 'BL-1'))).toBe(true)
  })

  it('同一笔生效事项重复提交只出现一次（依据去重合并）', () => {
    submitBlankRetest({ blankRowIds: [1] })
    submitBlankRetest({ blankRowIds: [1] })
    const items = listRetestItems()
    expect(items).toHaveLength(1)
    expect(items[0].bases).toHaveLength(1)
  })

  it('同一次分析挂两份依据后事项合并为一条并保留两份依据', () => {
    submitBlankRetest({ blankRowIds: [2] })
    submitBlankRetest({ blankRowIds: [3] })
    const ana2 = listRetestItems().find((i) => i.分析登记号 === 'ANA-2')
    expect(ana2.bases.map((b) => b.空白编号).sort()).toEqual(['BL-2', 'BL-3'])
  })

  it('刷新后重读 localStorage 仍能查到办理结果', () => {
    submitBlankRetest({ blankRowIds: [1] })
    const raw = window.localStorage.getItem(RETEST_KEY)
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw)).toHaveLength(1)
    expect(listRetestItems()[0].分析登记号).toBe('ANA-1')
  })
})

describe('撤回空白后的状态收敛', () => {
  it('撤回 BL-1：其待重测事项撤销，CL-10 的事项与标记不受影响', () => {
    submitBlankRetest({ blankRowIds: [1, 2] })
    expect(listRetestItems().map((i) => i.分析登记号).sort()).toEqual(['ANA-1', 'ANA-2', 'ANA-3'])

    runAction('blank', 1, '撤回记录')
    const remaining = listRetestItems().map((i) => i.分析登记号).sort()
    expect(remaining).toEqual(['ANA-2', 'ANA-3'])
    expect(remaining).not.toContain('ANA-1')
  })

  it('撤回一份依据不会清掉同分析的另一份有效依据', () => {
    submitBlankRetest({ blankRowIds: [2, 3] })
    runAction('blank', 2, '撤回记录')
    const ana2 = listRetestItems().find((i) => i.分析登记号 === 'ANA-2')
    expect(ana2.bases.map((b) => b.空白编号)).toEqual(['BL-3'])
    const ana3 = listRetestItems().find((i) => i.分析登记号 === 'ANA-3')
    expect(ana3.bases.map((b) => b.空白编号)).toEqual(['BL-3'])
  })

  it('已领取（待复核）事项在依据撤回后保留领取事实，仅摘除失效依据', () => {
    submitBlankRetest({ blankRowIds: [1, 2] })
    claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' })
    runAction('blank', 1, '撤回记录')
    const ana1 = listRetestItems().find((i) => i.分析登记号 === 'ANA-1')
    expect(ana1).toBeTruthy()
    expect(ana1.status).toBe('待复核')
    expect(ana1.领取人).toBe('复核员甲')
    expect(ana1.bases).toHaveLength(0)
  })

  it('已交回事项是历史事实，撤回依据后原样保留', () => {
    submitBlankRetest({ blankRowIds: [1] })
    claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' })
    returnRetest({ 分析登记号: 'ANA-1', coveredBlankNos: ['BL-1'], 复核结论: '重测合格' })
    runAction('blank', 1, '撤回记录')
    const ana1 = listRetestItems().find((i) => i.分析登记号 === 'ANA-1')
    expect(ana1.status).toBe('已交回')
    expect(ana1.coveredBlankNos).toEqual(['BL-1'])
    expect(ana1.复核结论).toBe('重测合格')
  })

  it('撤回记录刷新后仍可查，且不会恢复成已确认', () => {
    runAction('blank', 1, '撤回记录')
    const stored = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
    const bl1 = stored.blank.find((b) => b.id === 1)
    expect(bl1.status).toBe('已撤回')
    // 重新读缓存（模拟重开页面）
    expect(listRows('blank').find((b) => b.id === 1).status).toBe('已撤回')
  })
})

describe('异常标记的打上与清理', () => {
  it('标记只打同方法已确认分析：ANA-1 被标记，CL-10 记录与草稿不被牵连', () => {
    const { marked } = markBlankAffectedAnalyses()
    expect(marked.sort((a, b) => a - b)).toEqual([1, 2, 3])
    const stored = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
    expect(stored.analysis.find((a) => a.id === 1).abnormal).toBe(true)
    expect(stored.analysis.find((a) => a.id === 4).abnormal).toBe(false)
  })

  it('撤回全部依据后清理本域残留标记，原本异常的 ANA-2 保持异常', () => {
    markBlankAffectedAnalyses()
    runAction('blank', 1, '撤回记录')
    runAction('blank', 2, '撤回记录')
    runAction('blank', 3, '撤回记录')
    reconcileBlankMarks()
    const stored = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
    expect(stored.analysis.find((a) => a.id === 1).abnormal).toBe(false) // 本域标记被清
    expect(stored.analysis.find((a) => a.id === 2).abnormal).toBe(true) // 原有异常保留
    expect(stored.analysis.find((a) => a.id === 3).abnormal).toBe(false)
  })

  it('撤回 BL-1 只清 ANA-1 的标记，BL-2/BL-3 支撑的 ANA-2/ANA-3 标记保留', () => {
    markBlankAffectedAnalyses()
    runAction('blank', 1, '撤回记录')
    reconcileBlankMarks()
    const stored = JSON.parse(window.localStorage.getItem('lab-analysis-desk:entries'))
    expect(stored.analysis.find((a) => a.id === 1).abnormal).toBe(false)
    expect(stored.analysis.find((a) => a.id === 3).abnormal).toBe(true)
  })
})

describe('复核席领取与交回', () => {
  it('按分析登记号领取待重测事项，事项写明生效空白编号与方法', () => {
    submitBlankRetest({ blankRowIds: [1] })
    const result = claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('BL-1')
    expect(result.message).toContain('CL-1')
    const item = listRetestItems().find((i) => i.分析登记号 === 'ANA-1')
    expect(item.status).toBe('待复核')
    expect(item.领取人).toBe('复核员甲')
  })

  it('重复领取被拒绝', () => {
    submitBlankRetest({ blankRowIds: [1] })
    claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' })
    const again = claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员乙' })
    expect(again.ok).toBe(false)
    expect(listRetestItems()[0].领取人).toBe('复核员甲')
  })

  it('领取不存在登记号的事项返回失败', () => {
    expect(claimRetest({ 分析登记号: 'NOPE', 领取人: 'x' }).ok).toBe(false)
  })

  it('依据已全部失效的待办不能被领取', () => {
    submitBlankRetest({ blankRowIds: [1] })
    runAction('blank', 1, '撤回记录')
    // 撤回后待办已撤销，查无此项
    expect(claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' }).ok).toBe(false)
  })

  it('交回时勾选实际核对的空白编号，交回后状态为已交回', () => {
    submitBlankRetest({ blankRowIds: [2, 3] })
    claimRetest({ 分析登记号: 'ANA-2', 领取人: '复核员甲' })
    const result = returnRetest({ 分析登记号: 'ANA-2', coveredBlankNos: ['BL-2'], 复核结论: '部分核对' })
    expect(result.ok).toBe(true)
    const item = listRetestItems().find((i) => i.分析登记号 === 'ANA-2')
    expect(item.status).toBe('已交回')
    expect(item.coveredBlankNos).toEqual(['BL-2'])
  })

  it('交回时填入非生效依据的空白编号会被剔除', () => {
    submitBlankRetest({ blankRowIds: [1] })
    claimRetest({ 分析登记号: 'ANA-1', 领取人: '复核员甲' })
    const result = returnRetest({ 分析登记号: 'ANA-1', coveredBlankNos: ['BL-1', 'BL-9'], 复核结论: 'x' })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('BL-9')
    expect(listRetestItems().find((i) => i.分析登记号 === 'ANA-1').coveredBlankNos).toEqual(['BL-1'])
  })
})

describe('全部重测完判定（独立依据未办不得算完）', () => {
  it('只核对 BL-2 时，ANA-2 还有 BL-3 待核，不算全部重测完', () => {
    submitBlankRetest({ blankRowIds: [2, 3] })
    claimRetest({ 分析登记号: 'ANA-2', 领取人: '复核员甲' })
    returnRetest({ 分析登记号: 'ANA-2', coveredBlankNos: ['BL-2'], 复核结论: '部分' })

    const state = analysisRetestStates().find((s) => s.分析登记号 === 'ANA-2')
    expect(state.fullyRetested).toBe(false)
    expect(state.pendingBases.map((b) => b.空白编号)).toEqual(['BL-3'])
  })

  it('同一交回涵盖 BL-2 与 BL-3 后才算全部重测完', () => {
    submitBlankRetest({ blankRowIds: [2, 3] })
    claimRetest({ 分析登记号: 'ANA-2', 领取人: '复核员甲' })
    returnRetest({ 分析登记号: 'ANA-2', coveredBlankNos: ['BL-2', 'BL-3'], 复核结论: '全部核对' })

    const state = analysisRetestStates().find((s) => s.分析登记号 === 'ANA-2')
    expect(state.fullyRetested).toBe(true)
    expect(state.pendingBases).toHaveLength(0)
  })

  it('BL-3 在 BL-1 撤回后才提交：可并入同次交回，也可另留待核', () => {
    // 先办理 BL-2 并领取 ANA-2
    submitBlankRetest({ blankRowIds: [2] })
    claimRetest({ 分析登记号: 'ANA-2', 领取人: '复核员甲' })
    // BL-1 撤回（与 CL-10 无关，不应影响 ANA-2）
    runAction('blank', 1, '撤回记录')
    // BL-3 之后才提交，补登到已领取事项上
    const later = submitBlankRetest({ blankRowIds: [3] })
    expect(later.ok).toBe(true)
    const item = listRetestItems().find((i) => i.分析登记号 === 'ANA-2')
    expect(item.bases.map((b) => b.空白编号).sort()).toEqual(['BL-2', 'BL-3'])

    // 路径一：同次交回涵盖 BL-3
    returnRetest({ 分析登记号: 'ANA-2', coveredBlankNos: ['BL-2', 'BL-3'], 复核结论: '一并核对' })
    expect(analysisRetestStates().find((s) => s.分析登记号 === 'ANA-2').fullyRetested).toBe(true)
  })

  it('BL-3 另留待核：只交回 BL-2 时 ANA-2 仍显示 BL-3 待核', () => {
    submitBlankRetest({ blankRowIds: [2] })
    claimRetest({ 分析登记号: 'ANA-2', 领取人: '复核员甲' })
    submitBlankRetest({ blankRowIds: [3] })
    returnRetest({ 分析登记号: 'ANA-2', coveredBlankNos: ['BL-2'], 复核结论: '先核 BL-2' })

    const state = analysisRetestStates().find((s) => s.分析登记号 === 'ANA-2')
    expect(state.fullyRetested).toBe(false)
    expect(state.pendingBases.map((b) => b.空白编号)).toEqual(['BL-3'])
  })

  it('留下的待办确实还有有效依据', () => {
    submitBlankRetest({ blankRowIds: [1, 2] })
    runAction('blank', 1, '撤回记录')
    syncRetestItems()
    for (const item of listRetestItems()) {
      expect(item.bases.length).toBeGreaterThan(0)
    }
  })
})
