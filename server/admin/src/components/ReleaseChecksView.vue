<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api, ApiError } from '../api'
import type { ExportIssue } from '../types'

const props = defineProps<{ app: string }>()

interface CheckRow {
  id: number
  app_id: string
  checked_at: string
  status: string
  summary: string | null
  detail: string | null
}

const rows = ref<CheckRow[]>([])
const loading = ref(false)
const running = ref(false)
const exportChecked = ref<number | null>(null)
const exportIssues = ref<ExportIssue[]>([])
const exportLoading = ref(false)
const exportFixing = ref(false)
const detailVisible = ref(false)
const detail = ref<{ checks: Array<{ name: string; status: string; detail: string }>; issues: Array<{ path: string; message: string }>; currentVersion: string | null; latestVersion: string | null } | null>(null)

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    rows.value = await api.releaseChecks(props.app)
  } catch (error) {
    if (error instanceof ApiError) ElMessage.error(error.message)
  } finally {
    loading.value = false
  }
}

async function run(): Promise<void> {
  running.value = true
  try {
    const results = await api.runReleaseChecks(props.app)
    const status = results[0]?.status === 'ok' ? '检查通过' : '发现异常'
    ElMessage.success(`已执行检查：${status}`)
    await load()
  } catch (error) {
    if (error instanceof ApiError) ElMessage.error(error.message)
    else ElMessage.error(String(error))
  } finally {
    running.value = false
  }
}

function openDetail(row: CheckRow): void {
  try {
    detail.value = row.detail ? JSON.parse(row.detail) : null
  } catch {
    detail.value = null
  }
  detailVisible.value = true
}

async function checkExports(): Promise<void> {
  exportLoading.value = true
  try {
    const result = await api.exportsVerify()
    exportChecked.value = result.checked
    exportIssues.value = result.issues
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : String(error))
  } finally {
    exportLoading.value = false
  }
}

async function fixExports(): Promise<void> {
  exportFixing.value = true
  try {
    const result = await api.exportsReconcile()
    ElMessage.success(`已按数据库重写 ${result.fixed.length} 个文件`)
    await checkExports()
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : String(error))
  } finally {
    exportFixing.value = false
  }
}

onMounted(async () => {
  await load()
  await checkExports()
})
watch(() => props.app, () => {
  void load()
  void checkExports()
})
</script>

<template>
  <div class="editor">
    <header class="editor-head">
      <div>
        <h2>发版检查</h2>
        <p class="muted">服务端每 15 分钟自动执行一次；也可以手动运行。检查只读，不会发布内容。</p>
      </div>
      <div class="head-actions">
        <el-button :loading="running" type="primary" @click="run">立即检查</el-button>
        <el-button :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-table v-loading="loading" :data="rows" size="small" empty-text="还没有检查记录">
      <el-table-column label="时间" width="170">
        <template #default="{ row }">{{ formatTime(row.checked_at) }}</template>
      </el-table-column>
      <el-table-column label="结果" width="90">
        <template #default="{ row }">
          <el-tag :type="row.status === 'ok' ? 'success' : 'danger'" size="small">
            {{ row.status === 'ok' ? '通过' : '异常' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="summary" label="摘要" show-overflow-tooltip />
      <el-table-column label="操作" width="90" align="right">
        <template #default="{ row }">
          <el-button link @click="openDetail(row)">详情</el-button>
        </template>
      </el-table-column>
    </el-table>

    <section class="export-check">
      <h3>导出对账</h3>
      <p class="muted">
        对比数据库内容与 export 目录下的文件。数据库是事实源，文件缺失或被手工改过都会列出来。
      </p>
      <div class="head-actions">
        <el-button :loading="exportLoading" @click="checkExports">重新检查</el-button>
        <el-button type="primary" :disabled="exportIssues.length === 0" :loading="exportFixing" @click="fixExports">
          按数据库重写
        </el-button>
      </div>
      <p v-if="exportChecked !== null" class="muted">
        已检查 {{ exportChecked }} 份内容，{{ exportIssues.length }} 处不一致
      </p>
      <el-table v-if="exportIssues.length > 0" :data="exportIssues" size="small">
        <el-table-column prop="appId" label="应用" width="140" />
        <el-table-column prop="type" label="类型" width="140" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'missing' ? 'danger' : 'warning'" size="small">
              {{ row.status === 'missing' ? '文件缺失' : '内容不一致' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="file" label="文件" show-overflow-tooltip />
      </el-table>
    </section>

    <el-dialog v-model="detailVisible" title="检查详情" width="720px">
      <p class="muted">
        线上版本 {{ detail?.currentVersion ?? '未知' }}，GitHub 最新 {{ detail?.latestVersion ?? '未检查' }}
      </p>
      <el-table :data="detail?.checks ?? []" size="small">
        <el-table-column prop="name" label="检查项" width="140" />
        <el-table-column prop="status" label="结果" width="90" />
        <el-table-column prop="detail" label="说明" show-overflow-tooltip />
      </el-table>
      <ul v-if="detail?.issues?.length" class="preflight-issues">
        <li v-for="(issue, index) in detail.issues" :key="index">{{ issue.path }}：{{ issue.message }}</li>
      </ul>
      <template #footer>
        <el-button type="primary" @click="detailVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>
