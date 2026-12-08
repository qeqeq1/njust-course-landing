<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api, ApiError } from '../api'
import FieldManager from './FieldManager.vue'
import type { TypeDef } from '../types'

const props = defineProps<{ app: string }>()
const emit = defineEmits<{ changed: [] }>()

const types = ref<TypeDef[]>([])
const loading = ref(false)

const fieldVisible = ref(false)
const editing = ref<TypeDef | null>(null)

const createVisible = ref(false)
const createForm = ref({ type: '', label: '', description: '' })
const createError = ref('')

async function load(): Promise<void> {
  loading.value = true
  try {
    types.value = await api.listTypes(props.app)
  } catch (error) {
    if (error instanceof ApiError) ElMessage.error(error.message)
  } finally {
    loading.value = false
  }
}

function openFields(item: TypeDef): void {
  editing.value = item
  fieldVisible.value = true
}

async function createType(): Promise<void> {
  createError.value = ''
  try {
    await api.createType(props.app, {
      type: createForm.value.type.trim(),
      label: createForm.value.label.trim(),
      description: createForm.value.description.trim() || undefined,
    })
    createVisible.value = false
    createForm.value = { type: '', label: '', description: '' }
    await load()
    emit('changed')
    ElMessage.success('类型已创建，接下来添加字段')
  } catch (error) {
    createError.value = error instanceof ApiError ? error.message : String(error)
  }
}

async function removeType(item: TypeDef): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除类型「${item.label}」后，表单与校验会一并移除；已发布文件不会自动删除。`,
      '删除类型',
      { type: 'warning' },
    )
  } catch {
    return
  }
  try {
    await api.deleteType(props.app, item.type)
    await load()
    emit('changed')
    ElMessage.success('类型已删除')
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : String(error))
  }
}

async function afterFieldsUpdated(): Promise<void> {
  await load()
  emit('changed')
  if (editing.value) {
    const fresh = types.value.find((item) => item.type === editing.value?.type)
    if (fresh) editing.value = fresh
  }
}

onMounted(load)
watch(() => props.app, load)
</script>

<template>
  <div class="editor">
    <header class="editor-head">
      <div>
        <h2>内容类型</h2>
        <p class="muted">类型决定表单与校验。字段在这里维护，内容编辑页只管填内容。</p>
      </div>
      <div class="head-actions">
        <el-button type="primary" @click="createVisible = true">新建类型</el-button>
        <el-button :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-table v-loading="loading" :data="types" size="small" empty-text="还没有类型">
      <el-table-column prop="label" label="名称" min-width="140" />
      <el-table-column prop="type" label="标识" min-width="150" />
      <el-table-column label="来源" width="100">
        <template #default="{ row }">
          <el-tag size="small" :type="row.builtin ? 'info' : 'success'">
            {{ row.builtin ? '内置' : '自定义' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="字段数" width="90">
        <template #default="{ row }">{{ row.fields.length }}</template>
      </el-table-column>
      <el-table-column label="操作" width="150" align="right">
        <template #default="{ row }">
          <el-button link @click="openFields(row)">字段</el-button>
          <el-button v-if="!row.builtin" link type="danger" @click="removeType(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="fieldVisible" :title="`字段管理 · ${editing?.label ?? ''}`" width="900px">
      <FieldManager v-if="editing" :app="app" :type-def="editing" @updated="afterFieldsUpdated" />
    </el-dialog>

    <el-dialog v-model="createVisible" title="新建内容类型" width="460px">
      <el-form label-position="top">
        <el-form-item label="类型标识">
          <el-input v-model="createForm.type" placeholder="小写字母、数字与下划线，例如 campus_map" />
        </el-form-item>
        <el-form-item label="显示名称">
          <el-input v-model="createForm.label" placeholder="例如 校园地图" />
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="createForm.description" />
        </el-form-item>
      </el-form>
      <p v-if="createError" class="json-error">{{ createError }}</p>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" @click="createType">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>
