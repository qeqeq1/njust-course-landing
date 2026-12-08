import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Windows 上并发写 vitest 的 SSR 缓存会偶发 EPERM，改为串行执行文件。
    fileParallelism: false,
  },
})
