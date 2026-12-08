<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api, ApiError } from '../api'
import type { FieldNode } from '../config'
import type { TypeDef } from '../types'
import { useMediaQuery } from '../useMediaQuery'

const props = defineProps<{ app: string; typeDef: TypeDef }>()
const emit = defineEmits<{ updated: [] }>()

const mobile = useMediaQuery('(max-width: 768px)')
const fields = ref<FieldNode[]>([])
const saving = ref(false)
const jsonVisible = ref(false)
const jsonText = ref('')
const jsonError = ref('')
const addVisible = ref(false)
const addForm = ref({ key: '', label: '', type: 'string', required: false })
const addError = ref('')

const scalarTypes = ['string', 'text', 'number', 'boolean', 'url', 'datetime', 'date', 'select']

function reset(): void {
  fields.value = JSON.parse(JSON.stringify(props.typeDef.fields)) as FieldNode[]
}

watch(() => props.typeDef, reset, { immediate: true })

const summary = computed(() => `${fields.value.length} 个顶层字段`)

function move(index: number, delta: number): void {
  const target = index + delta
  if (target < 0 || target >= fields.value.length) return
  const [item] = fields.value.splice(index, 1)
  fields.value.splice(target, 0, item!)
}

function requiredOf(row: FieldNode): boolean {
  return row.kind === 'scalar' ? Boolean(row.required) : false
}

function setRequired(row: FieldNode, value: boolean): void {
  if (row.kind === 'scalar') row.required = value
}

function remove(index: number): void {
  fields.value.splice(index, 1)
}

function addField(): void {
  const key = addForm.value.key.trim()
  const label = addForm.value.label.trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    addError.value = '字段名只能包含字母、数字与下划线，且不能以数字开头'
    return
  }
  if (fields.value.some((field) => field.key === key)) {
    addError.value = '字段名已存在'
    return
  }
  if (!label) {
    addError.value = '显示名称不能为空'
    return
  }

  fields.value.push({
    kind: 'scalar',
    key,
    label,
    type: addForm.value.type as any,
    required: addForm.value.required,
    span: addForm.value.type === 'text' ? 24 : 12,
    options:
      addForm.value.type === 'select'
        ? [
            { label: '选项一', value: 'a' },
            { label: '选项二', value: 'b' },
          ]
        : undefined,
  })

  addForm.value = { key: '', label: '', type: 'string', required: false }
  addError.value = ''
  addVisible.value = false
}

function openJson(): void {
  jsonText.value = JSON.stringify(fields.value, null, 2)
  jsonError.value = ''
  jsonVisible.value = true
}

function applyJson(): void {
  try {
    const parsed = JSON.parse(jsonText.value)
    if (!Array.isArray(parsed)) throw new Error('必须是字段数组')
    fields.value = parsed as FieldNode[]
    jsonVisible.value = false
    ElMessage.success('已应用，保存后由服务端校验')
  } catch (error) {
    jsonError.value = error instanceof Error ? error.message : String(error)
  }
}

async function save(): Promise<void> {
  saving.value = true
  try {
    await api.updateType(props.app, props.typeDef.type, { fields: fields.value })
    ElMessage.success('字段已保存')
    emit('updated')
  } catch (error) {
    if (error instanceof ApiError) ElMessage.error(error.message)
    else ElMessage.error(String(error))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="field-manager">
    <p class="muted">
      顶层字段可以直接改名与排序。数组、嵌套结构请用「JSON 编辑」，保存时由服务端校验。注意：改字段名等同于新字段，旧内容里的值不会再显示；删除字段也不会删数据，只是表单不再展示。
    </p>

    <div class="field-toolbar">
      <el-button size="small" type="primary" @click="addVisible = true">新增字段</el-button>
      <el-button size="small" @click="openJson">JSON 编辑</el-button>
      <span class="muted">{{ summary }}</span>
    </div>

    <div v-if="mobile" class="field-cards">
      <div v-for="(row, index) in fields" :key="index" class="field-card">
        <div class="field-card-head">
          <span class="muted">第 {{ index + 1 }} 项 · {{ row.kind === 'scalar' ? row.type : row.kind }}</span>
          <span>
            <el-button link size="small" :disabled="index === 0" @click="move(index, -1)">上移</el-button>
            <el-button link size="small" :disabled="index === fields.length - 1" @click="move(index, 1)">下移</el-button>
            <el-button link type="danger" size="small" @click="remove(index)">删除</el-button>
          </span>
        </div>
        <el-input v-model="row.label" size="small" placeholder="显示名称" :disabled="row.kind !== 'scalar'" />
        <el-input
          v-model="row.key"
          size="small"
          placeholder="字段名"
          class="field-card-key"
          :disabled="row.kind !== 'scalar'"
        />
        <div class="field-card-required">
          <span class="muted">必填</span>
          <el-switch
            :model-value="requiredOf(row)"
            size="small"
            :disabled="row.kind !== 'scalar'"
            @update:model-value="(value: boolean) => setRequired(row, value)"
          />
        </div>
      </div>
      <p v-if="!fields.length" class="muted">还没有字段</p>
    </div>

    <el-table v-else :data="fields" size="small" empty-text="还没有字段">
      <el-table-column label="显示名称" min-width="140">
        <template #default="{ row }">
          <el-input v-model="row.label" size="small" :disabled="row.kind !== 'scalar'" />
        </template>
      </el-table-column>
      <el-table-column label="字段名" min-width="140">
        <template #default="{ row }">
          <el-input v-model="row.key" size="small" :disabled="row.kind !== 'scalar'" />
        </template>
      </el-table-column>
      <el-table-column label="类型" width="110">
        <template #default="{ row }">
          <span class="muted">{{ row.kind === 'scalar' ? row.type : row.kind }}</span>
        </template>
      </el-table-column>
      <el-table-column label="必填" width="70">
        <template #default="{ row }">
          <el-switch v-model="row.required" size="small" :disabled="row.kind !== 'scalar'" />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="200" align="right">
        <template #default="{ $index }">
          <el-button link size="small" :disabled="$index === 0" @click="move($index, -1)">上移</el-button>
          <el-button link size="small" :disabled="$index === fields.length - 1" @click="move($index, 1)">下移</el-button>
          <el-button link type="danger" size="small" @click="remove($index)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="field-footer">
      <el-button size="small" :loading="saving" type="primary" @click="save">保存字段</el-button>
    </div>

    <el-dialog v-model="addVisible" title="新增字段" width="460px">
      <el-form label-position="top">
        <el-form-item label="字段名">
          <el-input v-model="addForm.key" placeholder="例如 minSupportedVersion" />
        </el-form-item>
        <el-form-item label="显示名称">
          <el-input v-model="addForm.label" placeholder="例如 最低支持版本" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="addForm.type" style="width: 100%">
            <el-option v-for="item in scalarTypes" :key="item" :label="item" :value="item" />
          </el-select>
        </el-form-item>
        <el-form-item label="必填">
          <el-switch v-model="addForm.required" />
        </el-form-item>
      </el-form>
      <p v-if="addError" class="json-error">{{ addError }}</p>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" @click="addField">添加</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="jsonVisible" title="字段定义 JSON" size="560px">
      <p class="muted">结构与后端一致。新增的嵌套字段同样会持久保存并参与校验。</p>
      <el-input v-model="jsonText" type="textarea" :rows="22" class="json-area" />
      <p v-if="jsonError" class="json-error">{{ jsonError }}</p>
      <template #footer>
        <el-button @click="jsonVisible = false">取消</el-button>
        <el-button type="primary" @click="applyJson">应用</el-button>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.field-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0;
  flex-wrap: wrap;
}

.field-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field-card {
  border: 1px solid #ebeef5;
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.field-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.field-card-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.field-card-required {
  display: flex;
  align-items: center;
  gap: 10px;
}
.field-footer {
  margin-top: 12px;
}
</style>
