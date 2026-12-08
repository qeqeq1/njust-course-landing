<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { api, ApiError } from '../api'

const props = defineProps<{ app: string }>()

const days = ref(7)
const loading = ref(false)
const total = ref(0)
const types = ref<Array<{ type: string; count: number; notModified: number; lastAt: string | null }>>([])
const daily = ref<Array<{ date: string; count: number }>>([])

function formatTime(value: string | null): string {
  if (!value) return '从未'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const data = await api.stats(props.app, days.value)
    total.value = data.total
    types.value = data.types
    daily.value = data.daily
  } catch (error) {
    if (error instanceof ApiError) console.warn(error.message)
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.app, load)
watch(days, load)
</script>

<template>
  <div class="editor">
    <header class="editor-head">
      <div>
        <h2>访问统计</h2>
        <p class="muted">
          只统计到达源站的请求，CDN 命中不会经过这里，因此这是「回源次数」，不是用户拉取总数。完整拉取量需要接入 ESA 访问日志。
        </p>
      </div>
      <div class="head-actions">
        <el-radio-group v-model="days" size="small">
          <el-radio-button :value="7">近 7 天</el-radio-button>
          <el-radio-button :value="30">近 30 天</el-radio-button>
        </el-radio-group>
        <el-button :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <div class="stat-cards">
      <div class="stat-card">
        <span class="stat-label">回源次数</span>
        <strong>{{ total }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">304 命中</span>
        <strong>{{ types.reduce((sum, item) => sum + item.notModified, 0) }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">有请求的类型</span>
        <strong>{{ types.length }}</strong>
      </div>
    </div>

    <el-table v-loading="loading" :data="types" size="small" empty-text="暂无请求记录">
      <el-table-column prop="type" label="内容类型" />
      <el-table-column prop="count" label="回源次数" width="120" />
      <el-table-column prop="notModified" label="304" width="100" />
      <el-table-column label="最近一次" width="200">
        <template #default="{ row }">{{ formatTime(row.lastAt) }}</template>
      </el-table-column>
    </el-table>

    <section class="history">
      <h3>每日回源</h3>
      <el-table :data="daily" size="small" empty-text="暂无数据">
        <el-table-column prop="date" label="日期" width="140" />
        <el-table-column prop="count" label="次数" />
      </el-table>
    </section>
  </div>
</template>

<style scoped>
.stat-cards {
  display: flex;
  gap: 12px;
  margin: 14px 0 18px;
  flex-wrap: wrap;
}
.stat-card {
  flex: 1;
  min-width: 160px;
  background: #fff;
  border-radius: 12px;
  padding: 16px 18px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.05);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stat-label {
  font-size: 12px;
  color: #86868b;
}
.stat-card strong {
  font-size: 26px;
  letter-spacing: -0.02em;
}
</style>
