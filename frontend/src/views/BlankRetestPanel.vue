<template>
  <section class="retest-panel" data-testid="blank-retest-panel">
    <header class="retest-head">
      <h3>空白超标重测办理</h3>
      <button class="btn ghost" type="button" data-testid="retest-refresh" @click="refresh">刷新办理状态</button>
    </header>
    <p v-if="message" class="retest-message" :class="messageOk ? 'ok' : 'err'" data-testid="blank-retest-message">
      {{ message }}
    </p>

    <!-- 实验员视角：有效超标空白依据 + 提交重测 -->
    <template v-if="mode === 'workbench'">
      <div class="retest-block">
        <h4>有效超标空白依据（仅已确认且空白值 &gt; 0.01）</h4>
        <p v-if="!activeBlanks.length" class="retest-empty">当前没有可办理的超标空白依据。</p>
        <ul v-else class="retest-list">
          <li v-for="blank in activeBlanks" :key="String(blank.id)" class="retest-row">
            <label class="retest-check">
              <input
                type="checkbox"
                :data-testid="`blank-checkbox-${blank.id}`"
                :value="Number(blank.id)"
                v-model="selectedBlankIds"
              />
              <span>
                <strong>{{ blank['空白编号'] }}</strong>
                （方法 {{ blank['检测指标'] }}，空白值 {{ blank['空白值'] }}）
                → 命中 {{ impactCount(blank) }} 笔同方法已确认分析
              </span>
            </label>
          </li>
        </ul>
        <div class="retest-actions">
          <button class="btn" type="button" data-testid="blank-mark-btn" :disabled="!activeBlanks.length" @click="markAffected">
            标记受影响记录
          </button>
          <button class="btn primary" type="button" data-testid="blank-submit-retest" :disabled="!selectedBlankIds.length" @click="submitRetest">
            提交重测办理
          </button>
        </div>
      </div>
    </template>

    <!-- 复核员视角：按分析登记号领取 -->
    <template v-else>
      <div class="retest-block">
        <h4>待领取重测事项（按分析登记号领取）</h4>
        <p v-if="!claimableItems.length" class="retest-empty">暂无可领取的重测事项。</p>
        <ul v-else class="retest-list">
          <li v-for="item in claimableItems" :key="item.id" class="retest-row" :data-testid="`retest-item-${item.分析登记号}`">
            <div class="retest-item-main">
              <strong>{{ item.分析登记号 }}</strong>
              <span>样品 {{ item.样品编号 }} · 方法 {{ item.方法编号 }}</span>
              <span class="retest-bases">生效空白：{{ basisText(item) }}</span>
            </div>
            <div class="retest-claim">
              <input
                v-model="claimNames[item.分析登记号]"
                :data-testid="`claim-${item.分析登记号}`"
                placeholder="领取人"
              />
              <button
                class="btn primary"
                type="button"
                :data-testid="`claim-btn-${item.分析登记号}`"
                @click="claim(item)"
              >
                领取
              </button>
            </div>
          </li>
        </ul>
      </div>
    </template>

    <!-- 在途与历史事项 -->
    <div class="retest-block">
      <h4>{{ mode === 'review' ? '复核中与已交回事项' : '重测事项（从原待办可查）' }}</h4>
      <p v-if="!items.length" class="retest-empty">暂无重测事项。</p>
      <ul v-else class="retest-list">
        <li v-for="item in items" :key="item.id" class="retest-row" :data-testid="`retest-row-${item.分析登记号}`">
          <div class="retest-item-main">
            <strong>{{ item.分析登记号 }}</strong>
            <span class="retest-status" :data-testid="`retest-status-${item.分析登记号}`">{{ item.status }}</span>
            <span>方法 {{ item.方法编号 }}</span>
            <span class="retest-bases">生效空白：{{ basisText(item) }}</span>
            <span v-if="item.领取人">领取人：{{ item.领取人 }}</span>
            <span v-if="item.coveredBlankNos.length">已核对空白：{{ item.coveredBlankNos.join('、') }}</span>
          </div>

          <!-- 复核员交回：勾选实际核对的空白编号 + 结论 -->
          <div v-if="mode === 'review' && item.status === '待复核'" class="retest-return">
            <div class="retest-covered">
              <label v-for="basis in item.bases" :key="basis.blankRowId" class="retest-check">
                <input
                  type="checkbox"
                  :data-testid="`covered-${item.分析登记号}-${basis.空白编号}`"
                  :value="basis.空白编号"
                  v-model="coveredMap[item.分析登记号]"
                />
                <span>{{ basis.空白编号 }}（{{ basis.方法编号 }}）</span>
              </label>
            </div>
            <input
              v-model="conclusionMap[item.分析登记号]"
              :data-testid="`conclusion-${item.分析登记号}`"
              placeholder="复核结论"
            />
            <button
              class="btn primary"
              type="button"
              :data-testid="`return-btn-${item.分析登记号}`"
              @click="returnItem(item)"
            >
              交回
            </button>
          </div>
        </li>
      </ul>
    </div>

    <!-- 分析维度办理进度：还有独立依据没办时不得显示全部重测完 -->
    <div class="retest-block">
      <h4>分析办理进度</h4>
      <ul class="retest-list">
        <li
          v-for="state in affectedStates"
          :key="state.analysisRowId"
          class="retest-row"
          :data-testid="`analysis-state-${state.分析登记号}`"
          :data-full="state.fullyRetested ? 'true' : 'false'"
        >
          <strong>{{ state.分析登记号 }}</strong>
          <span>方法 {{ state.方法编号 }}</span>
          <span>有效依据：{{ state.validBases.map((b) => b.空白编号).join('、') || '无' }}</span>
          <span v-if="state.fullyRetested" class="retest-ok">已全部重测完</span>
          <span v-else class="retest-pending">
            待核依据：{{ state.pendingBases.map((b) => b.空白编号).join('、') || '—' }}
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'

import type { EntryRow } from '@/data/types'
import { onStorageChange } from '@/data/local-store'
import {
  activeExceedanceBlanks,
  affectedAnalysesForBlank,
  analysisRetestStates,
  claimRetest,
  listRetestItems,
  markBlankAffectedAnalyses,
  returnRetest,
  submitBlankRetest,
  type RetestItem,
} from '@/domain/blank-retest'

const props = defineProps<{ mode: 'workbench' | 'review' }>()

const blanks = ref<EntryRow[]>([])
const items = ref<RetestItem[]>([])
const selectedBlankIds = ref<number[]>([])
const message = ref('')
const messageOk = ref(true)
const claimNames = reactive<Record<string, string>>({})
const coveredMap = reactive<Record<string, string[]>>({})
const conclusionMap = reactive<Record<string, string>>({})

const activeBlanks = computed(() => blanks.value)
const claimableItems = computed(() => items.value.filter((item) => item.status === '待重测'))
// analysisRetestStates 直接读 localStorage，不在 Vue 追踪范围内，
// 显式依赖 items.value / blanks.value，保证每次办理后重新计算。
const affectedStates = computed(() => {
  void items.value
  void blanks.value
  return analysisRetestStates().filter((state) => state.validBases.length > 0 || state.item)
})

function basisText(item: RetestItem): string {
  if (!item.bases.length) return '（依据均已撤回）'
  return item.bases.map((basis) => `${basis.空白编号}（${basis.方法编号}）`).join('、')
}

function impactCount(blank: EntryRow): number {
  return affectedAnalysesForBlank(blank).length
}

function flash(ok: boolean, text: string) {
  messageOk.value = ok
  message.value = text
}

function refresh() {
  blanks.value = activeExceedanceBlanks()
  items.value = listRetestItems()
  // 他页撤回/办理后重新收敛，旧页面的办理提示不应残留误导。
  message.value = ''
  // checkbox 数组 v-model 必须绑定真实数组，否则首项会被写成字符串。
  for (const item of items.value) {
    if (!Array.isArray(coveredMap[item.分析登记号])) {
      coveredMap[item.分析登记号] = []
    }
  }
}

function markAffected() {
  const { marked } = markBlankAffectedAnalyses()
  flash(true, `已按精确方法匹配标记 ${marked.length} 条分析记录，其他方法记录保持原样`)
  refresh()
}

function submitRetest() {
  const result = submitBlankRetest({ blankRowIds: selectedBlankIds.value })
  flash(result.ok, result.message)
  if (result.ok) selectedBlankIds.value = []
  refresh()
}

function claim(item: RetestItem) {
  const name = (claimNames[item.分析登记号] ?? '').trim()
  if (!name) {
    flash(false, '请填写领取人')
    return
  }
  const result = claimRetest({ 分析登记号: item.分析登记号, 领取人: name })
  flash(result.ok, result.message)
  refresh()
}

function returnItem(item: RetestItem) {
  const rawCovered = coveredMap[item.分析登记号]
  const covered = Array.isArray(rawCovered) ? rawCovered : rawCovered ? [String(rawCovered)] : []
  const conclusion = (conclusionMap[item.分析登记号] ?? '').trim()
  if (!covered.length) {
    flash(false, '请勾选本次实际核对的空白编号')
    return
  }
  if (!conclusion) {
    flash(false, '请填写复核结论')
    return
  }
  const result = returnRetest({
    分析登记号: item.分析登记号,
    coveredBlankNos: covered,
    复核结论: conclusion,
  })
  flash(result.ok, result.message)
  refresh()
}

let unsubscribe: (() => void) | undefined
onMounted(() => {
  refresh()
  // 他页撤回/办理后本页自动收敛，旧页面不再展示已失效的依据与待办。
  unsubscribe = onStorageChange(() => refresh())
})

onUnmounted(() => {
  unsubscribe?.()
})
</script>

<style scoped>
.retest-panel {
  margin: 16px 0;
  padding: 14px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  max-height: 60vh;
  overflow: auto;
}
.retest-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.retest-head h3 {
  margin: 0;
  font-size: 16px;
}
.retest-block {
  margin-top: 12px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.retest-block h4 {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--muted);
}
.retest-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.retest-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 13px;
}
.retest-item-main {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  flex: 1 1 260px;
}
.retest-bases {
  color: var(--muted);
}
.retest-status {
  background: #eef2f7;
  border-radius: 999px;
  padding: 2px 10px;
}
.retest-actions,
.retest-claim,
.retest-return {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.retest-check {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}
.retest-covered {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.retest-empty {
  color: var(--muted);
  font-size: 13px;
}
.retest-message {
  margin: 8px 0 0;
  font-size: 13px;
}
.retest-message.ok {
  color: #175849;
}
.retest-message.err {
  color: #b42318;
}
.retest-ok {
  color: #175849;
  font-weight: 600;
}
.retest-pending {
  color: #b45309;
}
.retest-return input {
  padding: 6px 10px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
}
</style>
