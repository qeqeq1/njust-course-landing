<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api } from '../api'

interface ReleaseAsset {
  name: string
  size: number
  digest: string | null
  url: string
}

interface ReleaseItem {
  tag: string
  name: string
  prerelease: boolean
  draft: boolean
  publishedAt: string | null
  assets: ReleaseAsset[]
}

const props = defineProps<{
  app: string
  version: string
  fileName: string
  mirrorTemplate: string | null
  githubRepo: string | null
  modelValue: string
}>()

const emit = defineEmits<{ apply: [url: string] }>()

const mode = ref<'github' | 'mirror' | 'manual'>('github')
const releases = ref<ReleaseItem[]>([])
const loading = ref(false)
const tag = ref('')
const assetName = ref('')
const manual = ref(props.modelValue ?? '')
const mirrorTemplate = ref(props.mirrorTemplate ?? '')

const currentRelease = computed(() => releases.value.find((item) => item.tag === tag.value) ?? null)
const currentAsset = computed(() => currentRelease.value?.assets.find((item) => item.name === assetName.value) ?? null)

const generated = computed(() => {
  if (mode.value === 'github') return currentAsset.value?.url ?? ''
  if (mode.value === 'manual') return manual.value.trim()

  const template = mirrorTemplate.value.trim()
  if (!template) return ''
  const version = props.version || tag.value
  return template
    .replace(/\{version\}/g, version)
    .replace(/\{tag\}/g, version.startsWith('v') ? version : `v${version}`)
    .replace(/\{file\}/g, assetName.value || props.fileName || 'app-release.apk')
})

async function load(): Promise<void> {
  if (!props.githubRepo) {
    mode.value = mirrorTemplate.value ? 'mirror' : 'manual'
    return
  }
  if (releases.value.length > 0) return

  mode.value = 'github'
  loading.value = true
  try {
    releases.value = await api.releases(props.app)
    const preferred = releases.value.find((item) => item.tag === props.version) ?? releases.value.find((item) => !item.draft && !item.prerelease) ?? releases.value[0]
    if (preferred) {
      tag.value = preferred.tag
      assetName.value =
        preferred.assets.find((item) => item.name === props.fileName)?.name ?? preferred.assets[0]?.name ?? ''
    }
  } catch (error) {
    ElMessage.warning('无法获取 Release 列表，可以改用镜像或手动填写')
    mode.value = mirrorTemplate.value ? 'mirror' : 'manual'
  } finally {
    loading.value = false
  }
}

function apply(): void {
  const url = generated.value
  if (!url) {
    ElMessage.error('还没有生成可用的地址')
    return
  }
  emit('apply', url)
  ElMessage.success('已填入下载地址，保存草稿后生效')
}

// 应用配置是异步拿到的，等 githubRepo 到位后再拉 Release 列表。
watch(
  () => props.githubRepo,
  (value) => {
    if (value) load()
    else mode.value = mirrorTemplate.value ? 'mirror' : 'manual'
  },
  { immediate: true },
)

watch(
  () => props.mirrorTemplate,
  (value) => {
    if (value) mirrorTemplate.value = value
  },
  { immediate: true },
)
</script>

<template>
  <div class="release-picker">
    <div class="release-picker-head">
      <span class="block-title">下载地址</span>
      <el-radio-group v-model="mode" size="small">
        <el-radio-button value="github">GitHub Release</el-radio-button>
        <el-radio-button value="mirror">自建镜像</el-radio-button>
        <el-radio-button value="manual">手动填写</el-radio-button>
      </el-radio-group>
    </div>

    <div v-if="mode === 'github'" class="release-row">
      <el-select v-model="tag" :loading="loading" placeholder="选择 Release" class="release-select">
        <el-option
          v-for="item in releases"
          :key="item.tag"
          :label="`${item.tag}${item.prerelease ? '（预发布）' : ''}`"
          :value="item.tag"
        />
      </el-select>
      <el-select v-model="assetName" placeholder="选择安装包" class="release-select">
        <el-option v-for="item in currentRelease?.assets ?? []" :key="item.name" :label="item.name" :value="item.name" />
      </el-select>
    </div>

    <div v-else-if="mode === 'mirror'" class="release-row">
      <el-input v-model="mirrorTemplate" placeholder="镜像模板，例如 https://mirror.example.com/{version}/{file}" />
      <el-input v-model="assetName" placeholder="文件名，默认 app-release.apk" class="release-file" />
    </div>

    <el-input v-else v-model="manual" placeholder="https://…/app-release.apk" />

    <div class="release-preview">
      <code>{{ generated || '尚未生成地址' }}</code>
      <el-button size="small" type="primary" @click="apply">使用此地址</el-button>
    </div>
    <p class="muted">
      当前已填：{{ modelValue || '空' }}。来源只是生成地址，发布前仍会经过预检。
    </p>
  </div>
</template>

<style scoped>
.release-picker {
  background: #fff;
  border-radius: 14px;
  padding: 16px 20px;
  margin-bottom: 16px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.05);
}
.release-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.release-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.release-select {
  flex: 1;
  min-width: 220px;
}
.release-file {
  max-width: 220px;
}
.release-preview {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
  flex-wrap: wrap;
}
.release-preview code {
  font-size: 12px;
  background: #f5f5f7;
  border-radius: 8px;
  padding: 8px 10px;
  word-break: break-all;
  flex: 1;
  min-width: 220px;
}
</style>
