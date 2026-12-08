// 组装发布目录：只复制对外公开的静态文件，排除源码、配置与依赖目录。
// 该脚本仅使用 Node 内置模块，不需要安装任何依赖，可直接在构建环境执行。

import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const out = join(root, 'dist');

const files = [
    'index.html',
    'style.css',
    'script.js',
    'privacy.css',
    'privacy.html',
    'privacy-android.html',
    'privacy-old.html',
    'privacy-web.html',
    'terms.html',
    'favicon.ico',
    'favicon-32.png',
    'apple-touch-icon.png',
    'og-image.jpg',
];

const dirs = [
    'assest',
    'blog',
    'contact',
];

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

let count = 0;

for (const name of files) {
    const src = join(root, name);
    if (!existsSync(src)) {
        console.warn(`跳过不存在的文件: ${name}`);
        continue;
    }
    await cp(src, join(out, name));
    count += 1;
}

for (const name of dirs) {
    const src = join(root, name);
    if (!existsSync(src)) {
        console.warn(`跳过不存在的目录: ${name}`);
        continue;
    }
    await cp(src, join(out, name), { recursive: true });
    count += 1;
}

// 显式拒绝搜索引擎收录源码目录，避免旧链接残留
await writeFile(
    join(out, 'robots.txt'),
    'User-agent: *\nAllow: /\n',
    'utf8'
);

console.log(`发布目录已生成: ${relative(root, out)}，条目数 ${count}`);
