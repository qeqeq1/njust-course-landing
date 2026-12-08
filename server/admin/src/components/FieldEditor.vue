<script setup lang="ts">
import { computed } from 'vue'
import type { FieldNode } from '../config'

defineOptions({ name: 'FieldEditor' })

const props = defineProps<{
  node: FieldNode
  modelValue: unknown
}>()

const emit = defineEmits<{ 'update:modelValue': [value: unknown] }>()

const list = computed<unknown[]>(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as unknown[]) : [],
)

const arrayFields = computed(() =>
  props.node.kind === 'array' && Array.isArray(props.node.item) ? props.node.item : null,
)

const scalarItem = computed(() =>
  props.node.kind === 'array' && !Array.isArray(props.node.item) ? props.node.item : null,
)

function commit(value: unknown): void {
  emit('update:modelValue', value)
}

function setKey(key: string, value: unknown): void {
  const base =
    props.modelValue && typeof props.modelValue === 'object'
      ? { ...(props.modelValue as Record<string, unknown>) }
      : {}
  base[key] = value
  commit(base)
}

function itemField(index: number, key: string, value: unknown): void {
  const next = [...list.value]
  const current = next[index]
  next[index] = { ...(current as Record<string, unknown>), [key]: value }
  commit(next)
}

function updateItem(index: number, value: unknown): void {
  const next = [...list.value]
  next[index] = value
  commit(next)
}

function addItem(): void {
  if (props.node.kind !== 'array') return
  let value: unknown = ''

  if (Array.isArray(props.node.item)) {
    const record: Record<string, unknown> = {}
    for (const field of props.node.item) {
      if (field.kind === 'scalar') {
        record[field.key] = field.type === 'boolean' ? false : ''
      }
    }
    value = record
  } else {
    const field = props.node.item
    value = field.type === 'boolean' ? false : field.type === 'number' ? 0 : ''
  }

  commit([...list.value, value])
}

function removeItem(index: number): void {
  const next = [...list.value]
  next.splice(index, 1)
  commit(next)
}

function move(index: number, delta: number): void {
  const target = index + delta
  if (target < 0 || target >= list.value.length) return
  const next = [...list.value]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  commit(next)
}

function textValue(): string {
  return props.modelValue === undefined || props.modelValue === null ? '' : String(props.modelValue)
}

function numberValue(): number | undefined {
  return typeof props.modelValue === 'number' ? props.modelValue : undefined
}

function boolValue(): boolean {
  return props.modelValue === true
}
</script>

<template>
  <template v-if="node.kind === 'scalar'">
    <el-form-item :label="node.label">
      <el-input
        v-if="node.type === 'string' || node.type === 'url'"
        :model-value="textValue()"
        :placeholder="node.placeholder"
        clearable
        @update:model-value="commit"
      />
      <el-input
        v-else-if="node.type === 'text'"
        type="textarea"
        :rows="node.rows ?? 4"
        :model-value="textValue()"
        :placeholder="node.placeholder"
        @update:model-value="commit"
      />
      <el-input-number
        v-else-if="node.type === 'number'"
        :model-value="numberValue()"
        :controls="false"
        style="width: 100%"
        @update:model-value="commit"
      />
      <el-switch v-else-if="node.type === 'boolean'" :model-value="boolValue()" @update:model-value="commit" />
      <el-date-picker
        v-else-if="node.type === 'datetime'"
        type="datetime"
        value-format="YYYY-MM-DDTHH:mm:ssZ"
        :model-value="textValue()"
        style="width: 100%"
        @update:model-value="commit"
      />
      <el-date-picker
        v-else-if="node.type === 'date'"
        type="date"
        value-format="YYYY-MM-DD"
        :model-value="textValue()"
        style="width: 100%"
        @update:model-value="commit"
      />
      <el-select
        v-else-if="node.type === 'select'"
        :model-value="textValue()"
        style="width: 100%"
        clearable
        @update:model-value="commit"
      >
        <el-option v-for="option in node.options" :key="option.value" :label="option.label" :value="option.value" />
      </el-select>
      <div v-if="node.help" class="field-help">{{ node.help }}</div>
    </el-form-item>
  </template>

  <template v-else-if="node.kind === 'object'">
    <div class="object-block">
      <div class="block-title">{{ node.label }}</div>
      <el-row :gutter="16">
        <el-col
          v-for="child in node.fields"
          :key="child.key"
          :span="child.kind === 'scalar' ? (child.span ?? 12) : 24"
        >
          <FieldEditor
            :node="child"
            :model-value="(modelValue as any)?.[child.key]"
            @update:model-value="(value) => setKey(child.key, value)"
          />
        </el-col>
      </el-row>
    </div>
  </template>

  <template v-else>
    <div class="array-block">
      <div class="array-head">
        <span class="block-title">{{ node.label }}</span>
        <el-button size="small" type="primary" plain @click="addItem">{{ node.addLabel }}</el-button>
      </div>
      <p v-if="node.help" class="field-help">{{ node.help }}</p>
      <p v-if="!list.length" class="array-empty">暂无内容</p>
      <div v-for="(item, index) in list" :key="index" class="array-item">
        <div class="array-item-head">
          <span class="array-index">第 {{ index + 1 }} 项</span>
          <span class="array-actions">
            <el-button link size="small" :disabled="index === 0" @click="move(index, -1)">上移</el-button>
            <el-button link size="small" :disabled="index === list.length - 1" @click="move(index, 1)">下移</el-button>
            <el-button link type="danger" size="small" @click="removeItem(index)">删除</el-button>
          </span>
        </div>
        <el-row v-if="arrayFields" :gutter="16">
          <el-col
            v-for="child in arrayFields"
            :key="child.key"
            :span="child.kind === 'scalar' ? (child.span ?? 12) : 24"
          >
            <FieldEditor
              :node="child"
              :model-value="(item as any)?.[child.key]"
              @update:model-value="(value) => itemField(index, child.key, value)"
            />
          </el-col>
        </el-row>
        <FieldEditor
          v-else-if="scalarItem"
          :node="scalarItem"
          :model-value="item"
          @update:model-value="(value) => updateItem(index, value)"
        />
      </div>
    </div>
  </template>
</template>
