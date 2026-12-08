<script setup lang="ts">
import { withBase } from 'vitepress'
import { data as posts } from '../data/posts.data'
</script>

<template>
  <div v-if="posts.length" class="post-list">
    <a v-for="post in posts" :key="post.url" class="post-item" :href="withBase(post.url)">
      <time v-if="post.dateText" class="post-item-date" :datetime="post.iso">{{ post.dateText }}</time>
      <h2 class="post-item-title">{{ post.title }}</h2>
      <p v-if="post.summary" class="post-item-summary">{{ post.summary }}</p>
    </a>
  </div>
  <p v-else class="post-empty">暂无文章。</p>
</template>
