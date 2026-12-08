<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { api, ApiError } from '../api'
import type { AuditEntry } from '../types'

const props = defineProps<{ app: string }>()

const rows = ref<AuditEntry[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  loading.value = true
  try {
    rows.value = await api.audit(100, props.app)
  } catch (error) {
    if (error instanceof ApiError) {
      // 401 时由外层登录态处理
      console.warn(error.message)
    }
  } finally {
    loading.value = false
  }
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

function summary(row: AuditEntry): string {
  if (!row.diff) return ''
  try {
    const parsed = JSON.parse(row.diff) as { added?: string[]; removed?: string[]; changed?: string[] }
    const parts: string[] = []
    if (parsed.added?.length) parts.push(`新增 ${parsed.added.join('、')}`)
    if (parsed.removed?.length) parts.push(`删除 ${parsed.removed.join('、')}`)
    if (parsed.changed?.length) parts.push(`修改 ${parsed.changed.join('、')}`)
    return parts.join('，') || '无字段变化'
  } catch {
    return row.diff
  }
}

onMounted(load)
watch(() => props.app, load)
</script>

<template>
  <div class="editor">
    <header class="editor-head">
      <div>
        <h2>审计日志</h2>
        <p class="muted">最近 100 条发布与回滚记录。</p>
      </div>
      <div class="head-actions">
        <el-button :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-table v-loading="loading" :data="rows" size="small" empty-text="暂无记录">
      <el-table-column label="时间" width="180">
        <template #default="{ row }">{{ formatTime(row.ts) }}</template>
      </el-table-column>
      <el-table-column prop="action" label="动作" width="90" />
      <el-table-column prop="type" label="类型" width="140" />
      <el-table-column label="变更" min-width="220">
        <template #default="{ row }">{{ summary(row) }}</template>
      </el-table-column>
      <el-table-column prop="ip" label="来源" width="140" />
    </el-table>
  </div>
</template>
