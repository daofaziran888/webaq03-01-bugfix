import type { EntryRow } from '@/data/types'

export const MODULE = 'review'
export const ENTITY = '结果复核'
export const NAME = '结果复核'
export const OPERATION_TERM = "提交复核"
export const FIELDS = ["分析编号", "复核结论", "复核人", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["分析编号", "复核结论", "复核人"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交复核": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
