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

export function collectLabels(nodes: FieldNode[], map: Record<string, string> = {}, prefix = ''): Record<string, string> {
  for (const node of nodes) {
    const path = prefix ? `${prefix}.${node.key}` : node.key
    map[path] = node.label
    map[node.key] = node.label
    if (node.kind === 'object') collectLabels(node.fields, map, path)
    if (node.kind === 'array') {
      if (Array.isArray(node.item)) collectLabels(node.item, map, `${path}[]`)
      else map[`${path}[]`] = node.item.label
    }
  }
  return map
}

export function labelFor(path: string, labels: Record<string, string>): string {
  const clean = path.replace(/\[\d+\]/g, '[]')
  return labels[clean] ?? clean.split('.').pop() ?? clean
}

// 只保留确实需要改结构的内容，其余原样交给表单。
export function prepareBody(type: string, body: any): any {
  if (type === 'credits') {
    const sections = Array.isArray(body?.sections) ? body.sections : []
    return {
      ...body,
      sections: sections.map((section: any) => ({
        ...section,
        members: (Array.isArray(section?.members) ? section.members : []).map((member: any) =>
          typeof member === 'string' ? { name: member } : member,
        ),
      })),
    }
  }

  if (type === 'notice' && !Array.isArray(body?.items)) return { ...body, items: [] }
  if (type === 'semester_dates' && !Array.isArray(body?.semesters)) return { ...body, semesters: [] }
  if (type === 'common_links') {
    const groups = Array.isArray(body?.groups) ? body.groups : []
    return {
      ...body,
      groups: groups.map((group: any) => ({ ...group, links: Array.isArray(group?.links) ? group.links : [] })),
    }
  }

  return body
}
