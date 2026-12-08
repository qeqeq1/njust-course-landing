<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api, ApiError } from './api'
import ContentEditor from './components/ContentEditor.vue'
import AuditView from './components/AuditView.vue'
import StatsView from './components/StatsView.vue'
import ReleaseChecksView from './components/ReleaseChecksView.vue'
import TypesView from './components/TypesView.vue'
import type { AppRecord } from './types'

const loggedIn = ref(false)
const currentUser = ref('')
const username = ref('admin')
const password = ref('')
const loginLoading = ref(false)
const loginError = ref('')

const apps = ref<AppRecord[]>([])
const activeAppId = ref('')
const previousAppId = ref('')
const editorDirty = ref(false)
const menuKey = ref(0)
const active = ref<string>('')
const esaConfigured = ref(false)

const activeApp = computed(() => apps.value.find((item) => item.id === activeAppId.value) ?? null)
const types = computed(() => activeApp.value?.types ?? [])

const appDialog = ref(false)
const appForm = ref({ id: '', name: '', description: '' })
const appError = ref('')

const settingsVisible = ref(false)
const settingsForm = ref<{
  releaseSource: 'github' | 'self'
  githubRepo: string
  mirrorTemplate: string
  githubProxyTemplate: string
  verifyGithubDownload: boolean
}>({
  releaseSource: 'github',
  githubRepo: '',
  mirrorTemplate: '',
  githubProxyTemplate: '',
  verifyGithubDownload: false,
})
const settingsError = ref('')

const accountVisible = ref(false)
const accountForm = ref({ username: '', currentPassword: '', password: '' })
const accountError = ref('')


async function loadApps(selectType?: string): Promise<void> {
  apps.value = await api.listApps()
  if (!apps.value.some((item) => item.id === activeAppId.value)) {
    activeAppId.value = apps.value[0]?.id ?? ''
  }
  previousAppId.value = activeAppId.value
  const current = apps.value.find((item) => item.id === activeAppId.value)
  if (selectType) active.value = selectType
  else if (
    !current?.types.some((item) => item.type === active.value) &&
    !['audit', 'stats', 'checks', 'types'].includes(active.value)
  ) {
    active.value = current?.types[0]?.type ?? ''
  }
}

// 切入别的类型或应用前，先确认未保存的修改。
async function guardUnsaved(): Promise<boolean> {
  if (!editorDirty.value) return true
  try {
    await ElMessageBox.confirm('当前内容有未保存的修改，继续会丢失这些修改。', '未保存的修改', {
      type: 'warning',
      confirmButtonText: '放弃修改',
      cancelButtonText: '留在当前页',
    })
    editorDirty.value = false
    return true
  } catch {
    return false
  }
}

async function selectMenu(key: string): Promise<void> {
  if (key === active.value) return
  if (!(await guardUnsaved())) {
    // 取消时重建菜单，把高亮恢复到当前页
    menuKey.value += 1
    return
  }
  active.value = key
}

async function changeApp(next: string): Promise<void> {
  if (!(await guardUnsaved())) {
    activeAppId.value = previousAppId.value
    return
  }
  previousAppId.value = next
  await loadApps()
}

async function login(): Promise<void> {
  if (!password.value) {
    loginError.value = '请输入密码'
    return
  }
  loginLoading.value = true
  loginError.value = ''
  try {
    const result = await api.login(username.value.trim(), password.value)
    currentUser.value = result.username
    loggedIn.value = true
    password.value = ''
    await loadApps()
    ElMessage.success('登录成功')
  } catch (error) {
    loginError.value =
      error instanceof ApiError && error.status === 401 ? '用户名或密码错误' : '无法登录，请检查服务状态'
  } finally {
    loginLoading.value = false
  }
}

async function logout(): Promise<void> {
  try {
    await api.logout()
  } catch {
    // 忽略登出错误
  }
  loggedIn.value = false
  apps.value = []
  active.value = ''
}

function openSettings(): void {
  const app = activeApp.value
  if (!app) return
  settingsForm.value = {
    releaseSource: app.releaseSource ?? 'github',
    githubRepo: app.githubRepo ?? '',
    mirrorTemplate: app.mirrorTemplate ?? '',
    githubProxyTemplate: app.githubProxyTemplate ?? '',
    verifyGithubDownload: app.verifyGithubDownload ?? false,
  }
  settingsError.value = ''
  settingsVisible.value = true
}

async function saveSettings(): Promise<void> {
  settingsError.value = ''
  try {
    await api.updateApp(activeAppId.value, {
      releaseSource: settingsForm.value.releaseSource,
      githubRepo: settingsForm.value.githubRepo.trim() || null,
      mirrorTemplate: settingsForm.value.mirrorTemplate.trim() || null,
      githubProxyTemplate: settingsForm.value.githubProxyTemplate.trim() || null,
      verifyGithubDownload: settingsForm.value.verifyGithubDownload,
    })
    settingsVisible.value = false
    await loadApps()
    ElMessage.success('应用设置已保存')
  } catch (error) {
    settingsError.value = error instanceof ApiError ? error.message : String(error)
  }
}

function openAccount(): void {
  accountForm.value = { username: currentUser.value, currentPassword: '', password: '' }
  accountError.value = ''
  accountVisible.value = true
}

async function saveAccount(): Promise<void> {
  accountError.value = ''
  try {
    await api.updateAccount({
      currentPassword: accountForm.value.currentPassword,
      username: accountForm.value.username.trim() || undefined,
      password: accountForm.value.password || undefined,
    })
    accountVisible.value = false
    ElMessage.success('账号已修改，请重新登录')
    loggedIn.value = false
    apps.value = []
    active.value = ''
  } catch (error) {
    accountError.value = error instanceof ApiError ? error.message : String(error)
  }
}

async function createApp(): Promise<void> {
  appError.value = ''
  try {
    const record = await api.createApp({
      id: appForm.value.id.trim(),
      name: appForm.value.name.trim(),
      description: appForm.value.description.trim() || undefined,
    })
    appDialog.value = false
    appForm.value = { id: '', name: '', description: '' }
    await loadApps()
    activeAppId.value = record.id
    ElMessage.success('应用已创建')
  } catch (error) {
    appError.value = error instanceof ApiError ? error.message : String(error)
  }
}

function handleExpired(): void {
  if (!loggedIn.value) return
  loggedIn.value = false
  apps.value = []
  active.value = ''
  ElMessage.warning('登录已过期，请重新登录')
}

onMounted(async () => {
  window.addEventListener('content-auth-expired', handleExpired)
  try {
    const session = await api.session()
    if (session.authenticated) {
      loggedIn.value = true
      currentUser.value = session.username ?? ''
      await loadApps()
    }
  } catch {
    // 未登录
  }
  try {
    const health = await api.health()
    esaConfigured.value = health.esaConfigured
  } catch {
    // 健康检查失败不影响使用
  }
})

onUnmounted(() => {
  window.removeEventListener('content-auth-expired', handleExpired)
})
</script>

<template>
  <div v-if="!loggedIn" class="login-wrap">
    <el-card class="login-card">
      <h1>梨课程 · 内容后台</h1>
      <p class="muted">使用管理员账号登录，登录态保存在 HttpOnly Cookie 中。</p>
      <el-input v-model="username" placeholder="用户名" size="large" class="login-input" />
      <el-input
        v-model="password"
        type="password"
        show-password
        placeholder="密码"
        size="large"
        class="login-input"
        @keyup.enter="login"
      />
      <p v-if="loginError" class="login-error">{{ loginError }}</p>
      <el-button type="primary" size="large" :loading="loginLoading" class="login-button" @click="login">
        登录
      </el-button>
    </el-card>
  </div>

  <el-container v-else class="layout">
    <el-aside width="230px" class="aside">
      <div class="brand">梨课程 · 内容后台</div>

      <div class="app-row">
        <el-select v-model="activeAppId" size="small" class="app-select" @change="changeApp">
          <el-option v-for="item in apps" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
        <el-button size="small" @click="appDialog = true">新建</el-button>
      </div>

      <el-menu :key="`${active}-${menuKey}`" :default-active="active" class="menu" @select="selectMenu">
        <el-menu-item-group title="内容">
          <el-menu-item v-for="item in types" :key="item.type" :index="item.type">
            {{ item.label }}
          </el-menu-item>
        </el-menu-item-group>

        <el-menu-item-group title="应用">
          <el-menu-item index="types">内容类型</el-menu-item>
          <el-menu-item index="checks">发版检查</el-menu-item>
          <el-menu-item index="stats">访问统计</el-menu-item>
        </el-menu-item-group>

        <el-menu-item-group title="系统">
          <el-menu-item index="audit">审计日志</el-menu-item>
        </el-menu-item-group>
      </el-menu>

      <div class="aside-foot">
        <p class="muted small">{{ esaConfigured ? 'ESA 刷新已配置' : 'ESA 刷新未配置' }}</p>
        <div class="aside-links">
          <el-button link @click="openSettings">应用设置</el-button>
          <el-button link @click="openAccount">账号</el-button>
          <el-button link @click="logout">退出</el-button>
        </div>
      </div>
    </el-aside>

    <el-main class="main">
      <ContentEditor
        v-if="active && !['audit', 'stats', 'checks', 'types'].includes(active)"
        :key="`${activeAppId}-${active}`"
        :app="activeAppId"
        :type="active"
        @dirty="editorDirty = $event"
      />
      <AuditView v-else-if="active === 'audit'" :app="activeAppId" />
      <StatsView v-else-if="active === 'stats'" :app="activeAppId" />
      <ReleaseChecksView v-else-if="active === 'checks'" :app="activeAppId" />
      <TypesView v-else-if="active === 'types'" :app="activeAppId" @changed="loadApps()" />
      <el-empty v-else description="这个应用还没有内容类型，先新建一个" />
    </el-main>

    <el-dialog v-model="accountVisible" title="账号设置" width="440px">
      <el-form label-position="top">
        <el-form-item label="用户名">
          <el-input v-model="accountForm.username" />
        </el-form-item>
        <el-form-item label="当前密码">
          <el-input v-model="accountForm.currentPassword" type="password" show-password />
        </el-form-item>
        <el-form-item label="新密码（留空则不修改）">
          <el-input v-model="accountForm.password" type="password" show-password placeholder="至少 8 位" />
        </el-form-item>
      </el-form>
      <p class="muted">修改成功后所有会话失效，需要用新账号重新登录。</p>
      <p v-if="accountError" class="json-error">{{ accountError }}</p>
      <template #footer>
        <el-button @click="accountVisible = false">取消</el-button>
        <el-button type="primary" @click="saveAccount">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="settingsVisible" title="应用设置" width="480px">
      <el-form label-position="top">
        <el-form-item label="发布来源">
          <el-select v-model="settingsForm.releaseSource" style="width: 100%">
            <el-option label="GitHub Release（比对仓库资源）" value="github" />
            <el-option label="自分发（只比对 CDN 文件）" value="self" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="settingsForm.releaseSource === 'github'" label="GitHub 仓库">
          <el-input v-model="settingsForm.githubRepo" placeholder="owner/repo，例如 simpleClover/NJUSTSchedule" />
        </el-form-item>
        <el-form-item label="加速镜像模板（可选）">
          <el-input
            v-model="settingsForm.mirrorTemplate"
            placeholder="https://mirror.example.com/releases/{version}/{file}"
          />
        </el-form-item>
        <p class="muted">镜像地址支持 {version}、{tag}、{file} 占位符；预检会校验镜像文件与 sha256 一致。</p>

        <el-form-item label="GitHub 访问代理（可选）">
          <el-input
            v-model="settingsForm.githubProxyTemplate"
            placeholder="https://ghproxy.example.com/{url}"
          />
        </el-form-item>
        <p class="muted">
          只影响后台访问 GitHub，不影响用户下载。模板里的 {url} 会替换成完整的 GitHub 地址，用于查询 Release 与下载安装包。
        </p>

        <el-form-item label="从 GitHub 下载安装包核对哈希">
          <el-switch v-model="settingsForm.verifyGithubDownload" />
        </el-form-item>
        <p class="muted">开启后会实际下载 Release 里的安装包并计算 sha256，文件较大时较慢，建议配合代理使用。</p>
        <p class="muted">
          GitHub 模式会比对 Release 的资源大小与 sha256；自分发模式跳过 GitHub，只校验 CDN 上的文件与哈希。
        </p>
      </el-form>
      <p v-if="settingsError" class="json-error">{{ settingsError }}</p>
      <template #footer>
        <el-button @click="settingsVisible = false">取消</el-button>
        <el-button type="primary" @click="saveSettings">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="appDialog" title="新建应用" width="460px">
      <el-form label-position="top">
        <el-form-item label="应用标识">
          <el-input v-model="appForm.id" placeholder="小写字母、数字与连字符，例如 campus-map" />
        </el-form-item>
        <el-form-item label="显示名称">
          <el-input v-model="appForm.name" placeholder="例如 校园地图" />
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="appForm.description" />
        </el-form-item>
      </el-form>
      <p v-if="appError" class="json-error">{{ appError }}</p>
      <template #footer>
        <el-button @click="appDialog = false">取消</el-button>
        <el-button type="primary" @click="createApp">创建</el-button>
      </template>
    </el-dialog>

 </el-container>
</template>
