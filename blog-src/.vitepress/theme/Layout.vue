<script setup lang="ts">
import { computed } from 'vue'
import { useData, withBase } from 'vitepress'
import PostList from './PostList.vue'
import { formatDateText, toIsoDate } from '../utils'

const { frontmatter, page } = useData()

const isPost = computed(() => page.value.relativePath.startsWith('posts/'))
const isHome = computed(() => page.value.relativePath === 'index.md')
const isNotFound = computed(() => page.value.isNotFound === true)

const dateText = computed(() => formatDateText(frontmatter.value.date))
const isoDate = computed(() => toIsoDate(frontmatter.value.date))
const version = computed(() => (frontmatter.value.version ? String(frontmatter.value.version) : ''))

const tags = computed<string[]>(() => {
  const value = frontmatter.value.tags
  if (!value) return []
  return Array.isArray(value) ? value.map(String) : [String(value)]
})
</script>

<template>
  <div class="site">
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="https://m.njust.store/">
          <img class="brand-mark" :src="withBase('/favicon.png')" width="22" height="22" alt="" />
          <span class="brand-name">梨课程</span>
        </a>
        <nav class="site-nav" aria-label="站点导航">
          <a href="https://m.njust.store/">首页</a>
          <a :href="withBase('/')" class="is-current" aria-current="page">博客</a>
        </nav>
      </div>
    </header>

    <main class="page">
      <div class="wrap">
        <div v-if="isNotFound" class="not-found">
          <p class="eyebrow">404</p>
          <h1 class="blog-title">页面不存在。</h1>
          <p class="blog-sub">这个地址下没有内容，可能已经移动或删除。</p>
          <p class="not-found-action">
            <a class="btn-link" :href="withBase('/')">返回博客</a>
          </p>
        </div>

        <template v-else-if="isPost">
          <a class="back-link" :href="withBase('/')">
            <span class="back-arrow" aria-hidden="true">←</span>
            全部文章
          </a>
          <article class="post">
            <header class="post-head">
              <h1 class="post-title">{{ frontmatter.title }}</h1>
              <p v-if="version || dateText || tags.length" class="post-meta">
                <span v-if="version" class="tag tag--version">v{{ version }}</span>
                <time v-if="dateText" :datetime="isoDate">{{ dateText }}</time>
                <span v-for="tag in tags" :key="tag" class="tag">{{ tag }}</span>
              </p>
            </header>
            <div class="prose">
              <Content />
            </div>
          </article>
        </template>

        <template v-else>
          <Content />
          <PostList v-if="isHome" />
        </template>
      </div>
    </main>

    <footer class="site-footer">
      <p class="footer-text">
        一切信息请以<a href="https://jwc.njust.edu.cn" target="_blank" rel="noopener">教务处官网</a>为准。本软件为第三方辅助工具，数据完全来源于
        NJUST 教务处，仅供参考。
      </p>
      <div class="footer-divider"></div>
      <p class="footer-text">Copyright &copy; 2026 梨课程，为 NJUST 学子而生。保留所有权利。</p>
      <p class="footer-text footer-meta">
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener">津ICP备2023000212号-3</a>
        <span class="footer-sep">|</span>
        <a href="https://m.njust.store/terms.html" target="_blank" rel="noopener">服务条款</a>
        <span class="footer-sep">|</span>
        <a href="https://m.njust.store/privacy.html" target="_blank" rel="noopener">隐私政策</a>
        <span class="footer-sep">|</span>
        <a :href="withBase('/feed.xml')">RSS</a>
      </p>
    </footer>
  </div>
</template>
