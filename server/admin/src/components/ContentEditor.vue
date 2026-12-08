<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import FieldEditor from './FieldEditor.vue'
import BodyPreview from './BodyPreview.vue'
import ReleaseUrlPicker from './ReleaseUrlPicker.vue'
import { api, ApiError } from '../api'
import { collectLabels, prepareBody } from '../config'
import { diffValues, type DiffEntry } from '../diff'
import type {
  AppRecord,
  DocumentDetail,
  PreflightCheck,
  PreflightIssue,
  PreflightReport,
  RevisionDetail,
} from '../types'

const props = defineProps<{ app: string; type: string }>()
const emit = defineEmits<{ (event: 'dirty', value: boolean): void }>()

const loading = ref(false)
const saving = ref(false)
const publishing = ref(false)
const detail = ref<DocumentDetail | null>(null)
const appRecord = ref<AppRecord | null>(null)
const body = ref<Record<string, any>>({})
const dirty = ref(false)

const fields = computed(() => detail.value?.fields ?? [])
const isRelease = computed(() => props.type === 'package_info' || props.type === 'latest')
const downloadKey = computed(() =>
  fields.value.some((item) => item.key === 'download_url') ? 'download_url' : 'downloadUrl',
)
const formFields = computed(() =>
  isRelease.value ? fields.value.filter((item) => item.key !== downloadKey.value) : fields.value,
)
const downloadUrl = computed(() => String((body.value as any)?.[downloadKey.value] ?? ''))
const labels = computed(() => collectLabels(fields.value))
const document = computed(() => detail.value?.document ?? null)
const draft = computed(() => detail.value?.draft ?? null)
const baseRevision = computed(() => document.value?.revision ?? 0)
const hasChanges = computed(() => Boolean(draft.value) || dirty.value)

const publishVisible = ref(false)
const publishNote = ref('')
const publishDiff = ref<DiffEntry[]>([])

const preflightVisible = ref(false)
const preflightRunning = ref(false)
const lastPreflightJobId = ref('')
const preflightMode = ref<'check' | 'block'>('block')
const preflightIssues = ref<PreflightIssue[]>([])
const preflightChecks = ref<PreflightCheck[]>([])
const pendingNote = ref('')

const jsonVisible = ref(false)
const jsonText = ref('')
const jsonError = ref('')

const previewVisible = ref(false)
const previewTab = ref('content')
const previewData = ref<RevisionDetail | null>(null)
const previewDiff = ref<DiffEntry[]>([])

function clone<T>(value: T): T {
  return structuredClone(value)
}

function formatTime(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [data, apps] = await Promise.all([api.getDocument(props.app, props.type), api.listApps()])
    detail.value = data
    appRecord.value = apps.find((item) => item.id === props.app) ?? null
    const source = data.draft?.body ?? data.document?.body ?? {}
    body.value = prepareBody(props.type, clone(source)) as Record<string, any>
    dirty.value = false
  } catch (error) {
    showError(error)
  } finally {
    loading.value = false
  }
}

function setField(key: string, value: unknown): void {
  body.value[key] = value
  dirty.value = true
}

async function save(): Promise<void> {
  saving.value = true
  try {
    await api.saveDraft(props.app, props.type, body.value, baseRevision.value)
    ElMessage.success('草稿已保存')
    await load()
  } catch (error) {
    showError(error)
  } finally {
    saving.value = false
  }
}

function openPublish(): void {
  publishDiff.value = diffValues(document.value?.body ?? {}, body.value, labels.value)
  publishNote.value = ''
  publishVisible.value = true
}

async function confirmPublish(force = false, note = ''): Promise<void> {
  publishing.value = true
  try {
    const jobId = force ? undefined : lastPreflightJobId.value || undefined
    const result = await api.publish(props.app, props.type, note || undefined, force, jobId)
    publishVisible.value = false
    preflightVisible.value = false
    ElMessage.success(`已发布 r${result.revision}${result.forced ? '（强制）' : ''}`)

    if (result.export.status === 'failed') {
      ElMessage.error(`内容已提交，但导出失败：${result.export.message ?? '未知原因'}`)
    }
    if (result.purge.status === 'skipped') {
      ElMessage.info(`CDN 未刷新：${result.purge.detail}`)
    }
    await load()
  } catch (error) {
    if (error instanceof ApiError && error.code === 'PRECHECK_FAILED') {
      const details = error.details as { issues?: PreflightIssue[]; checks?: PreflightCheck[] } | null
      preflightIssues.value = details?.issues ?? []
      preflightChecks.value = details?.checks ?? []
      pendingNote.value = note
      preflightMode.value = 'block'
      publishVisible.value = false
      preflightVisible.value = true
      return
    }
    showError(error)
  } finally {
    publishing.value = false
  }
}

// 预检在服务端后台执行：开启下载校验时要一两分钟，同步请求会被网关掐断。
async function pollPreflight(jobId: string): Promise<PreflightReport | null> {
  const deadline = Date.now() + 5 * 60 * 1000
  while (Date.now() < deadline) {
    const job = await api.job<PreflightReport>(jobId)
    if (job.status === 'done') return job.result
    if (job.status === 'failed') {
      ElMessage.error(`预检任务失败：${job.error ?? '未知原因'}`)
      return null
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  ElMessage.error('预检超时，请稍后重试')
  return null
}

async function runPreflight(): Promise<void> {
  if (preflightRunning.value) return
  preflightRunning.value = true
  try {
    const { jobId } = await api.startPreflight(props.app, props.type)
    const report = await pollPreflight(jobId)
    if (!report) return
    lastPreflightJobId.value = jobId
    preflightChecks.value = report.checks
    preflightIssues.value = [...report.validation, ...report.issues]
    preflightMode.value = 'check'
    preflightVisible.value = true
  } catch (error) {
    showError(error)
  } finally {
    preflightRunning.value = false
  }
}

async function forcePublish(): Promise<void> {
  const version = String(body.value.version ?? '')
  if (!version) {
    ElMessage.error('内容里没有版本号，无法强制发布')
    return
  }

  try {
    await ElMessageBox.prompt(`预检未通过。请输入版本号 ${version} 确认强制发布。`, '强制发布确认', {
      confirmButtonText: '确认强制发布',
      cancelButtonText: '取消',
      inputPattern: new RegExp(`^${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      inputErrorMessage: `请输入 ${version}`,
      type: 'warning',
    })
  } catch {
    return
  }

  await confirmPublish(true, pendingNote.value)
}

async function discard(): Promise<void> {
  try {
    await ElMessageBox.confirm('放弃草稿后，未发布的修改会丢失。', '撤销草稿', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.discardDraft(props.app, props.type)
    ElMessage.success('草稿已撤销')
    await load()
  } catch (error) {
    showError(error)
  }
}

async function openPreview(revision: number): Promise<void> {
  try {
    const data = await api.getRevision(props.app, props.type, revision)
    previewData.value = data
    previewDiff.value = diffValues(data.body, document.value?.body ?? {}, labels.value)
    previewTab.value = 'content'
    previewVisible.value = true
  } catch (error) {
    showError(error)
  }
}

async function rollback(revision: number): Promise<void> {
  try {
    await ElMessageBox.confirm(`将把 r${revision} 的内容重新发布为新版本，历史不会删除。`, '回滚', {
      type: 'warning',
    })
  } catch {
    return
  }
  try {
    const result = await api.rollback(props.app, props.type, revision)
    ElMessage.success(`已回滚并发布为 r${result.revision}`)
    await load()
  } catch (error) {
    showError(error)
  }
}

async function retryExport(): Promise<void> {
  try {
    const result = await api.retryExport(props.app, props.type)
    if (result.status === 'ok') ElMessage.success('导出成功')
    else ElMessage.error(`导出失败：${result.message ?? '未知原因'}`)
  } catch (error) {
    showError(error)
  }
}

function openJson(): void {
  jsonText.value = JSON.stringify(body.value, null, 2)
  jsonError.value = ''
  jsonVisible.value = true
}

function applyJson(): void {
  try {
    const parsed = JSON.parse(jsonText.value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象')
    body.value = parsed
    dirty.value = true
    jsonVisible.value = false
    ElMessage.success('已应用，保存草稿后由服务端校验')
  } catch (error) {
    jsonError.value = error instanceof Error ? error.message : String(error)
  }
}

function showError(error: unknown): void {
  if (error instanceof ApiError) {
    if (Array.isArray(error.details) && error.details.length > 0) {
      const lines = (error.details as PreflightIssue[])
        .slice(0, 5)
        .map((item) => `${item.path}：${item.message}`)
        .join('\n')
      ElMessageBox.alert(lines, error.message, { type: 'error' })
      return
    }
    ElMessage.error(`${error.message}（${error.code}）`)
    return
  }
  ElMessage.error(error instanceof Error ? error.message : String(error))
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}

onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  void load()
})

onUnmounted(() => {
  window.removeEventListener('beforeunload', beforeUnload)
})

watch(() => [props.app, props.type], load)

// 有未保存修改时通知外层，切换内容前二次确认。
watch(dirty, (value) => emit('dirty', value))
</script>

<template>
  <div v-loading="loading" class="editor">
    <header class="editor-head">
      <div>
        <h2>{{ detail?.label ?? type }}</h2>
        <p class="muted">
      {{ detail?.builtin ? '内置类型' : '自定义类型' }}，字段在「内容类型」页维护。
    </p>
      </div>
      <div class="head-actions">
        <el-tag v-if="hasChanges" type="warning" effect="plain">有未发布修改</el-tag>
        <el-button :loading="preflightRunning" @click="runPreflight">预检</el-button>
        <el-button @click="openJson">高级模式</el-button>
        <el-button v-if="draft" @click="discard">撤销草稿</el-button>
        <el-button :loading="saving" @click="save">保存草稿</el-button>
        <el-button type="primary" :loading="publishing" @click="openPublish">发布</el-button>
      </div>
    </header>

    <div class="editor-meta">
      <span>{{ document ? `当前版本 r${document.revision}` : '尚未发布' }}</span>
      <span v-if="document">更新于 {{ formatTime(document.updatedAt) }}</span>
      <span v-if="draft" class="draft-note">草稿保存于 {{ formatTime(draft.updatedAt) }}</span>
    </div>

    <ReleaseUrlPicker
      v-if="isRelease"
      :app="app"
      :version="String(body.version ?? '')"
      :file-name="String(body.file_name ?? 'app-release.apk')"
      :mirror-template="appRecord?.mirrorTemplate ?? null"
      :github-repo="appRecord?.githubRepo ?? null"
      :model-value="downloadUrl"
      @apply="(url) => setField(downloadKey, url)"
    />

    <el-form label-position="top" class="editor-form" @submit.prevent>
      <el-row :gutter="16">
        <el-col v-for="node in formFields" :key="node.key" :span="node.kind === 'scalar' ? (node.span ?? 12) : 24">
          <FieldEditor
            :node="node"
            :model-value="(body as any)?.[node.key]"
            @update:model-value="(value) => setField(node.key, value)"
          />
        </el-col>
      </el-row>
    </el-form>

    <section class="history">
      <h3>发布历史</h3>
      <el-table :data="detail?.revisions ?? []" size="small" empty-text="暂无历史">
        <el-table-column prop="revision" label="版本" width="80">
          <template #default="{ row }">r{{ row.revision }}</template>
        </el-table-column>
        <el-table-column prop="createdAt" label="时间" width="180">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column prop="note" label="说明" show-overflow-tooltip />
        <el-table-column label="操作" width="150" align="right">
          <template #default="{ row }">
            <el-button link @click="openPreview(row.revision)">预览</el-button>
            <el-button link type="primary" @click="rollback(row.revision)">回滚</el-button>
          </template>
        </el-table-column>
      </el-table>
    </section>

    <el-dialog v-model="publishVisible" title="发布确认" width="720px">
      <p v-if="publishDiff.length === 0" class="muted">内容与线上一致，没有检测到变化。</p>
      <el-table v-else :data="publishDiff" size="small" max-height="360">
        <el-table-column prop="label" label="字段" width="160" />
        <el-table-column prop="before" label="原值" show-overflow-tooltip />
        <el-table-column prop="after" label="新值" show-overflow-tooltip />
      </el-table>

      <el-input v-model="publishNote" class="publish-note" placeholder="发布说明，可留空" />

      <template #footer>
        <el-button @click="publishVisible = false">取消</el-button>
        <el-button type="primary" :loading="publishing" @click="confirmPublish(false, publishNote)">确认发布</el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="preflightVisible"
      :title="preflightMode === 'check' ? '预检结果' : '发版预检未通过'"
      width="760px"
    >
      <el-alert
        v-if="preflightMode === 'check' && preflightIssues.length === 0"
        type="success"
        :closable="false"
        show-icon
        title="预检通过：CDN 与 GitHub 的版本、大小、哈希一致"
      />
      <el-alert v-else type="error" :closable="false" show-icon title="直接发布可能导致用户下载失败" />
      <el-table :data="preflightChecks" size="small" class="preflight-table">
        <el-table-column prop="name" label="检查项" width="140" />
        <el-table-column prop="status" label="结果" width="90" />
        <el-table-column prop="detail" label="说明" show-overflow-tooltip />
      </el-table>
      <ul class="preflight-issues">
        <li v-for="(issue, index) in preflightIssues" :key="index">
          {{ issue.path }}：{{ issue.message }}
        </li>
      </ul>
      <template #footer>
        <template v-if="preflightMode === 'check'">
          <el-button type="primary" @click="preflightVisible = false">关闭</el-button>
        </template>
        <template v-else>
          <el-button @click="preflightVisible = false">取消</el-button>
          <el-button type="danger" @click="forcePublish">仍然发布</el-button>
        </template>
      </template>
    </el-dialog>

    <el-dialog v-model="previewVisible" :title="`预览 r${previewData?.revision ?? ''}`" width="760px">
      <p class="muted">
        {{ formatTime(previewData?.createdAt) }}
        <span v-if="previewData?.note">· {{ previewData.note }}</span>
      </p>
      <el-tabs v-model="previewTab">
        <el-tab-pane label="内容" name="content">
          <BodyPreview :fields="fields" :body="previewData?.body" />
        </el-tab-pane>
        <el-tab-pane label="与当前对比" name="diff">
          <p v-if="previewDiff.length === 0" class="muted">与当前版本一致。</p>
          <el-table v-else :data="previewDiff" size="small" max-height="360">
            <el-table-column prop="label" label="字段" width="150" />
            <el-table-column prop="before" label="该版本" show-overflow-tooltip />
            <el-table-column prop="after" label="当前版本" show-overflow-tooltip />
          </el-table>
        </el-tab-pane>
      </el-tabs>
      <template #footer>
        <el-button @click="previewVisible = false">关闭</el-button>
        <el-button type="primary" @click="previewData && rollback(previewData.revision)">回滚到此版本</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="jsonVisible" title="原始 JSON（高级模式）" size="560px">
      <p class="muted">这里的修改不经过前端表单，保存草稿时由服务端校验。</p>
      <el-input v-model="jsonText" type="textarea" :rows="22" class="json-area" />
      <p v-if="jsonError" class="json-error">{{ jsonError }}</p>
      <template #footer>
        <el-button @click="jsonVisible = false">取消</el-button>
        <el-button type="primary" @click="applyJson">应用</el-button>
      </template>
    </el-drawer>

    <el-button v-if="draft" link class="export-retry" @click="retryExport">导出失败？重新导出</el-button>
  </div>
</template>
