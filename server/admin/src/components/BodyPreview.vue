<script setup lang="ts">
import { computed } from 'vue'
import type { FieldNode } from '../config'

const props = defineProps<{ fields: FieldNode[]; body: any }>()

interface Row {
  label: string
  value: string
  depth: number
}

const rows = computed<Row[]>(() => {
  const out: Row[] = []
  walk(props.fields, props.body ?? {}, 0, out)
  return out
})

function walk(nodes: FieldNode[], data: any, depth: number, out: Row[]): void {
  for (const node of nodes) {
    const value = data?.[node.key]
    if (node.kind === 'scalar') {
      out.push({ label: node.label, value: format(value, node.type), depth })
      continue
    }

    if (node.kind === 'object') {
      out.push({ label: node.label, value: '', depth })
      walk(node.fields, value ?? {}, depth + 1, out)
      continue
    }

    const list = Array.isArray(value) ? value : []
    out.push({ label: node.label, value: `${list.length} 项`, depth })
    list.forEach((item, index) => {
      if (Array.isArray(node.item)) {
        out.push({ label: `第 ${index + 1} 项`, value: '', depth: depth + 1 })
        walk(node.item, item ?? {}, depth + 2, out)
      } else {
        out.push({
          label: `第 ${index + 1} 项`,
          value: format(item, node.item.type),
          depth: depth + 1,
        })
      }
    })
  }
}

function format(value: unknown, type?: string): string {
  if (value === undefined || value === null || value === '') return '（空）'
  if (type === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
</script>

<template>
  <el-table :data="rows" size="small" class="preview-table" empty-text="没有内容">
    <el-table-column label="字段" width="180">
      <template #default="{ row }">
        <span :style="{ paddingLeft: `${row.depth * 14}px` }">{{ row.label }}</span>
      </template>
    </el-table-column>
    <el-table-column label="值">
      <template #default="{ row }">
        <span class="preview-value">{{ row.value }}</span>
      </template>
    </el-table-column>
  </el-table>
</template>

<style scoped>
.preview-value {
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
