import type { FieldNode } from './fields.js'

export interface SeedType {
  type: string
  label: string
  description: string
  fields: FieldNode[]
}

export const DEFAULT_APP_ID = 'njust-schedule'

function scalar(
  key: string,
  label: string,
  type: string,
  extra: Record<string, unknown> = {},
): FieldNode {
  return { kind: 'scalar', key, label, type, span: type === 'text' ? 24 : 12, ...extra } as FieldNode
}

function array(key: string, label: string, item: FieldNode[] | FieldNode, extra: Record<string, unknown> = {}): FieldNode {
  return { kind: 'array', key, label, item, addLabel: '新增一项', ...extra } as FieldNode
}

export const builtinTypes: SeedType[] = [
  {
    type: 'package_info',
    label: '更新信息',
    description: 'App 检查更新使用的版本指针。',
    fields: [
      scalar('version', '版本号', 'string', {
        required: true,
        placeholder: 'v1.2.1',
        pattern: '^v?\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$',
      }),
      scalar('versionCode', '构建号', 'number'),
      scalar('download_url', '下载地址', 'url', { span: 24 }),
      scalar('file_name', '文件名', 'string'),
      scalar('file_size', '文件大小（字节）', 'number'),
      scalar('sha256', 'SHA256', 'string', { span: 24 }),
      scalar('published_at', '发布时间', 'string'),
      scalar('url', '更新详情页', 'url'),
      scalar('force', '强制更新', 'boolean'),
      scalar('test', '测试版通道', 'boolean'),
      scalar('notes', '更新说明', 'text', { rows: 10, span: 24 }),
    ],
  },
  {
    type: 'latest',
    label: '落地页版本',
    description: '引导页读取的 latest.json，过渡期与更新信息保持一致。',
    fields: [
      scalar('version', '版本号', 'string', {
        required: true,
        pattern: '^v?\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$',
      }),
      scalar('name', '显示名称', 'string'),
      scalar('download_url', '下载地址', 'url', { span: 24, required: true }),
      scalar('file_name', '文件名', 'string'),
      scalar('file_size', '文件大小（字节）', 'number', { required: true }),
      scalar('sha256', 'SHA256', 'string', { span: 24, required: true }),
      scalar('published_at', '发布时间', 'string', { span: 24 }),
      scalar('updated_at', '更新时间', 'string', { span: 24 }),
    ],
  },
  {
    type: 'notice',
    label: '公告',
    description: 'App 启动时拉取的公告列表，支持版本区间与生效时间。',
    fields: [
      array('items', '公告列表', [
        scalar('id', '标识', 'string', { required: true }),
        scalar('title', '标题', 'string', { required: true }),
        scalar('level', '级别', 'select', {
          options: [
            { label: '普通', value: 'info' },
            { label: '强调', value: 'warning' },
          ],
        }),
        scalar('url', '详情链接', 'url'),
        scalar('minVersion', '最低版本', 'string'),
        scalar('maxVersion', '最高版本', 'string'),
        scalar('startAt', '生效时间', 'datetime'),
        scalar('endAt', '下线时间', 'datetime'),
        scalar('body', '正文', 'text', { rows: 4 }),
      ], { addLabel: '新增公告' }),
    ],
  },
  {
    type: 'semester_dates',
    label: '校历',
    description: '各学期第 1 周周一的日期。',
    fields: [
      scalar('updatedAt', '更新时间', 'date'),
      scalar('note', '备注', 'text', { rows: 3 }),
      array('semesters', '学期', [
        scalar('term', '学期', 'string', { required: true, placeholder: '2026-2027-1' }),
        scalar('name', '名称', 'string', { required: true }),
        scalar('startDate', '开学日期', 'date', { required: true }),
      ], { addLabel: '新增学期' }),
    ],
  },
  {
    type: 'common_links',
    label: '常用链接',
    description: 'App 内的常用链接分组。',
    fields: [
      scalar('version', '结构版本', 'number'),
      array('groups', '分组', [
        scalar('title', '分组标题', 'string', { required: true }),
        scalar('icon', '图标名', 'string'),
        array('links', '分组内链接', [
          scalar('title', '标题', 'string', { required: true }),
          scalar('url', '地址', 'url', { span: 24, required: true }),
        ], { addLabel: '新增链接' }),
      ], { addLabel: '新增分组' }),
    ],
  },
  {
    type: 'feature_flags',
    label: '功能开关',
    description: '远程功能开关与推广位。',
    fields: [
      scalar('baiduNetdisk', '百度网盘备份入口', 'boolean'),
      scalar('baiduPromo', '推广位开关', 'boolean'),
      scalar('baiduPromoText', '推广位文案', 'string', { span: 24 }),
      scalar('baiduPromoUrl', '推广位链接', 'url', { span: 24 }),
    ],
  },
  {
    type: 'credits',
    label: '感谢名单',
    description: '关于页的感谢名单。',
    fields: [
      array('sections', '分组', [
        scalar('title', '分组标题', 'string', { required: true }),
        array('members', '成员', [
          scalar('name', '名字', 'string', { required: true }),
          scalar('avatar', '头像地址', 'url'),
        ], { addLabel: '新增成员', allowString: true }),
      ], { addLabel: '新增分组' }),
    ],
  },
]
