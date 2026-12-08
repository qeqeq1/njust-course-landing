export type ScalarType =
  | 'string'
  | 'text'
  | 'number'
  | 'boolean'
  | 'url'
  | 'datetime'
  | 'date'
  | 'select'

export interface ScalarField {
  kind: 'scalar'
  key: string
  label: string
  type: ScalarType
  required?: boolean
  options?: Array<{ label: string; value: string }>
  placeholder?: string
  help?: string
  span?: number
  rows?: number
  pattern?: string
}

export interface ArrayField {
  kind: 'array'
  key: string
  label: string
  item: FieldNode[] | ScalarField
  required?: boolean
  help?: string
  addLabel?: string
  allowString?: boolean
}

export interface ObjectField {
  kind: 'object'
  key: string
  label: string
  fields: FieldNode[]
  help?: string
}

export type FieldNode = ScalarField | ArrayField | ObjectField

const keyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/

export class FieldConfigError extends Error {}

export function validateFieldConfig(nodes: unknown): FieldNode[] {
  if (!Array.isArray(nodes)) throw new FieldConfigError('fields 必须是数组')
  const seen = new Set<string>()
  return nodes.map((node) => normalizeNode(node, seen, 'fields'))
}

function normalizeNode(value: unknown, seen: Set<string>, path: string): FieldNode {
  if (!value || typeof value !== 'object') throw new FieldConfigError(`${path} 不是对象`)
  const node = value as Record<string, any>
  const key = String(node.key ?? '')
  const label = String(node.label ?? '')

  if (!keyPattern.test(key)) throw new FieldConfigError(`${path}.key 不合法：${key}`)
  if (!label.trim()) throw new FieldConfigError(`${path}.label 不能为空`)
  if (seen.has(key)) throw new FieldConfigError(`字段名重复：${key}`)

  if (node.kind === 'scalar') {
    const type = String(node.type ?? '')
    const allowed: ScalarType[] = [
      'string',
      'text',
      'number',
      'boolean',
      'url',
      'datetime',
      'date',
      'select',
    ]
    if (!allowed.includes(type as ScalarType)) {
      throw new FieldConfigError(`${path}.type 不支持：${type}`)
    }
    if (type === 'select') {
      if (!Array.isArray(node.options) || node.options.length === 0) {
        throw new FieldConfigError(`${path}.options 至少需要一项`)
      }
    }
    return {
      kind: 'scalar',
      key,
      label,
      type: type as ScalarType,
      required: node.required === true,
      options: Array.isArray(node.options)
        ? node.options.map((option: any) => ({ label: String(option.label), value: String(option.value) }))
        : undefined,
      placeholder: node.placeholder ? String(node.placeholder) : undefined,
      help: node.help ? String(node.help) : undefined,
      span: typeof node.span === 'number' ? node.span : undefined,
      rows: typeof node.rows === 'number' ? node.rows : undefined,
      pattern: node.pattern ? String(node.pattern) : undefined,
    }
  }

  if (node.kind === 'array') {
    const item = node.item
    if (Array.isArray(item)) {
      const childSeen = new Set<string>()
      return {
        kind: 'array',
        key,
        label,
        required: node.required === true,
        help: node.help ? String(node.help) : undefined,
        addLabel: node.addLabel ? String(node.addLabel) : undefined,
        allowString: node.allowString === true,
        item: item.map((child, index) => normalizeNode(child, childSeen, `${path}.item[${index}]`)),
      }
    }
    if (item && typeof item === 'object') {
      if ((item as any).kind !== 'scalar') {
        throw new FieldConfigError(`${path}.item 只支持标量字段或字段数组`)
      }
      return {
        kind: 'array',
        key,
        label,
        required: node.required === true,
        help: node.help ? String(node.help) : undefined,
        addLabel: node.addLabel ? String(node.addLabel) : undefined,
        allowString: node.allowString === true,
        item: normalizeNode(item, new Set(), `${path}.item`) as ScalarField,
      }
    }
    throw new FieldConfigError(`${path}.item 缺失`)
  }

  if (node.kind === 'object') {
    if (!Array.isArray(node.fields)) throw new FieldConfigError(`${path}.fields 必须是数组`)
    const childSeen = new Set<string>()
    return {
      kind: 'object',
      key,
      label,
      help: node.help ? String(node.help) : undefined,
      fields: node.fields.map((child, index) => normalizeNode(child, childSeen, `${path}.fields[${index}]`)),
    }
  }

  throw new FieldConfigError(`${path}.kind 不支持：${String(node.kind)}`)
}

// 由字段树生成 JSON Schema，结构校验与表单来自同一份定义。
export function buildSchema(nodes: FieldNode[], additionalProperties = true): object {
  return objectSchema(nodes, additionalProperties)
}

function objectSchema(nodes: FieldNode[], additionalProperties: boolean): object {
  const properties: Record<string, object> = {}
  const required: string[] = []

  for (const node of nodes) {
    properties[node.key] = nodeSchema(node)
    if (node.kind !== 'object' && node.required) required.push(node.key)
  }

  return {
    type: 'object',
    properties,
    required: required.length > 0 ? required : undefined,
    additionalProperties,
  }
}

function nodeSchema(node: FieldNode): object {
  if (node.kind === 'object') return objectSchema(node.fields, true)
  if (node.kind === 'array') {
    const items = Array.isArray(node.item) ? objectSchema(node.item, true) : nodeSchema(node.item)
    if (node.allowString) {
      return { type: 'array', items: { oneOf: [items, { type: 'string', minLength: 1 }] } }
    }
    return { type: 'array', items }
  }

  const base: Record<string, unknown> = {}
  switch (node.type) {
    case 'number':
      base.type = 'integer'
      break
    case 'boolean':
      base.type = 'boolean'
      break
    case 'date':
      base.type = 'string'
      base.pattern = '^\\d{4}-\\d{2}-\\d{2}$'
      break
    case 'datetime':
      base.type = 'string'
      base.pattern = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$'
      break
    case 'select':
      base.type = 'string'
      base.enum = (node.options ?? []).map((option) => option.value)
      break
    default:
      base.type = 'string'
      break
  }

  if (node.pattern) base.pattern = node.pattern
  return base
}
