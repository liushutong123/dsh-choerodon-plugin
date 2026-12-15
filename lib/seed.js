/**
 * 种子数据：把「人随手写的值集清单」落到某个测试环境。
 *
 * <p>能力来源是 hfins-config-migration 插件的值集落地链路（lov_create.py），这里按 Node 重写，
 * 保留它四条不能丢的纪律：</p>
 * <ol>
 *   <li>按业务编码对齐：值集头用 lovCode、明细用 value；平台 ID（lovId/lovValueId/乐观锁版本号）
 *       一律以目标环境回读为准，绝不跨环境复用。</li>
 *   <li>先算差异再写：plan 是纯函数，写之前必须能看到「新建几条、更新几条、目标多出几条」。</li>
 *   <li>HTTP 200 不等于成功：HZERO 业务失败也回 200，失败信息在 body 的 failed/message 里。</li>
 *   <li>写完回读残差：残差不为 0 就是没做完，报告里必须留证据。</li>
 * </ol>
 *
 * <p>与 lov_create.py 的差异：本模块不删目标环境多余明细（extras 只报告），也不切值集类型
 * （IDP↔SQL/URL 属结构性变化，页面手工处理）。</p>
 *
 * @author shutong.liu@hand-china.com
 */

/** 值集头允许出现在规格里的字段：多一个都拒，避免「看着写进去了其实没写」。 */
const SPEC_HEADER_KEYS = ['lovCode', 'lovName', 'lovTypeCode', 'description', 'parentLovCode', 'values']
/** 头里参与「是否要更新」比对的字段。 */
const HEADER_SYNC_FIELDS = ['lovName', 'lovTypeCode', 'description', 'parentLovCode']
/** 明细里参与比对的字段；value 是键，不参与比对。 */
const VALUE_SYNC_FIELDS = ['meaning', 'orderSeq', 'description', 'tag', 'parentValue', 'startDateActive', 'endDateActive', 'enabledFlag']
/** 明细允许的字段，与平台 hpfm_lov_value 对齐。 */
const SPEC_VALUE_KEYS = ['value', 'meaning', 'orderSeq', 'description', 'tag', 'parentValue', 'startDateActive', 'endDateActive', 'enabledFlag']

/** 表头列名识别词：用户的叫法五花八门，能对上都认。 */
const SPEC_COLUMN_KEYWORDS = [
  { col: 'value', keys: ['值', '键', '编码', '值代码', '代码', 'code', 'val'] },
  { col: 'meaning', keys: ['含义', '名称', '标签', '显示', '文本', 'meaning', 'name', 'label', 'text'] },
  { col: 'description', keys: ['描述', '说明', '备注', '注释', 'desc', 'description', 'remark', 'note', 'comment'] },
  { col: 'orderSeq', keys: ['排序', '顺序', '序号', '排列', 'sort', 'order', 'seq', '#'] },
]

/** 空值归一：null/undefined 统一成空串，比较与落库都不带 "null" 字样。 */
function norm(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

function mapSpecColumn(cellText) {
  const cell = String(cellText || '').trim().toLowerCase()
  if (!cell) return null
  for (const { col, keys } of SPEC_COLUMN_KEYWORDS) {
    if (keys.some((key) => cell.includes(key))) return col
  }
  return null
}

/** 按优先级试各种分隔符，返回第一种能切出 ≥2 个非空格子的切法。 */
function splitSpecRow(line) {
  for (const delimiter of ['\t', '|', '；', ';', '，', ',', /\s{2,}/]) {
    const cells = line.split(delimiter).map((cell) => cell.trim().replace(/^["']+|["']+$/g, ''))
    if (cells.filter((cell) => cell !== '').length >= 2) return cells
  }
  return null
}

/** 表头整行缺失时按列数与末列形态推断列含义。 */
function inferSpecColumns(cells) {
  const filled = cells.filter((cell) => cell !== '')
  const numericLast = /^-?\d+(\.\d+)?$/.test(filled[filled.length - 1] ?? '')
  if (filled.length === 2) return ['value', 'meaning']
  if (filled.length === 3) return numericLast ? ['value', 'meaning', 'orderSeq'] : ['value', 'meaning', 'description']
  return ['value', 'meaning', 'description', 'orderSeq']
}

/** 值集头行：从一句话里抠出 lovCode 与可选中文名。 */
function parseGroupHeader(rawLine) {
  let rest = rawLine.trim().replace(/^[>\s#*•·—－-]+/, '')
  rest = rest.replace(/^[（(]?\d+[.、)）]\s*/, '')
  rest = rest.replace(/^(新增|新建)?值集[:：\s]*/, '')
  const parenName = rest.match(/[（(]([^（）()]*)[）)]/)
  const remainder = rest.replace(/[（(][^（）()]*[）)]/g, ' ')
  const tokens = [...remainder.matchAll(/[A-Za-z][A-Za-z0-9_.\-]*[A-Za-z0-9]|[A-Za-z]{3,}/g)]
    .map((match) => match[0])
    .filter((token) => token.length >= 3)
  if (tokens.length === 0) return null
  const dotted = tokens.filter((token) => /[._\-\d]/.test(token))
  const code = (dotted.length ? dotted : tokens)
    .slice()
    .sort((a, b) => b.length - a.length)[0]
    .toUpperCase()
  // 整行只有一个孤立单词时要求它「像编码」：含 . _ - 数字，或足够长。
  // 否则 hello / world 这种普通单词会被误认成值集编码。
  const bareTokenLine = !parenName && remainder.replace(/[^\w.\-]/g, '').trim().toUpperCase() === code
    && tokens.length === 1
  if (bareTokenLine && !/[._\-\d]/.test(code) && code.length < 6) return null
  let name = (parenName ? parenName[1] : remainder.replace(code, ' '))
    .replace(/[（）()【】[\]:：\-—~=，,、]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!name || name.toUpperCase() === code) name = code
  return { code, name }
}

/**
 * 把粘贴的表格文本解析成值集规格数组。
 *
 * <p>支持：Excel 直接复制的 Tab、竖线 |、全角｜、分号、逗号、连续两个以上空格；表头可选且列序任意；
 * 值集头写法宽松（`1. HFINS.XXX（名称）`、`CODE - 名称`、裸 CODE、markdown 标题）；一次可贴多组。
 * 解析不了的行逐条报「第 N 行」，绝不静默跳过。</p>
 *
 * @param {string} text 人粘贴的正文，或整段规格 JSON
 * @returns {{ specs: object[], errors: string[] }}
 */
export function parseSpecTable(text) {
  const errors = []
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed) return { specs: [], errors: ['规格文本为空'] }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      return { specs: Array.isArray(parsed) ? parsed : [parsed], errors }
    } catch (error) {
      return { specs: [], errors: [`不是合法 JSON，也不像表格文本：${error instanceof Error ? error.message : String(error)}`] }
    }
  }

  const blocks = []
  let current = null
  const lines = trimmed.split(/\r?\n/)

  const pushRow = (block, cells, lineNo, line) => {
    const columns = block.columns ?? inferSpecColumns(cells)
    if (!columns.includes('value')) {
      errors.push(`第 ${lineNo} 行：列含义无法识别（已跳过）——${line}`)
      return
    }
    const row = {}
    columns.forEach((col, index) => {
      if (col && cells[index] !== undefined && cells[index] !== '') row[col] = cells[index]
    })
    // 超出表头列数的格子通常是描述里带了分隔符：并回描述，不丢内容。
    const leftovers = cells.slice(columns.length).filter((cell) => cell !== '')
    if (leftovers.length) {
      const target = row.description !== undefined ? 'description' : 'meaning'
      row[target] = [row[target], ...leftovers].filter(Boolean).join(' ')
    }
    if (!row.value) {
      errors.push(`第 ${lineNo} 行：缺「值」列（已跳过）——${line}`)
      return
    }
    if (block.values.some((value) => value.value === row.value)) {
      errors.push(`第 ${lineNo} 行：值「${row.value}」在 ${block.lovCode} 里重复出现（仍会写入，注意核对）`)
    }
    if (!row.meaning) row.meaning = row.value
    if (row.orderSeq === undefined || !Number.isFinite(Number(row.orderSeq))) {
      block.seq += 10
      row.orderSeq = block.seq
    }
    block.values.push({
      value: row.value,
      meaning: row.meaning,
      description: row.description || row.meaning,
      orderSeq: Number(row.orderSeq),
    })
  }

  lines.forEach((rawLine, index) => {
    const lineNo = index + 1
    const line = rawLine.replace(/｜/g, '|').trim()
    if (!line) return
    if (/^[-=—－_~*\s.#|]+$/.test(line)) return

    const cells = splitSpecRow(line)

    if (!cells) {
      const header = parseGroupHeader(line)
      if (header) {
        current = { lovCode: header.code, lovName: header.name, values: [], columns: null, seq: 0 }
        blocks.push(current)
        return
      }
      if (current) {
        const tokens = line.split(/\s+/).filter(Boolean)
        if (tokens.length === 2
          || (tokens.length >= 3 && /^-?\d+(\.\d+)?$/.test(tokens[tokens.length - 1]))) {
          pushRow(current, tokens, lineNo, line)
          return
        }
      }
      errors.push(`第 ${lineNo} 行：无法识别（已跳过）——${line}。`
        + (current
          ? '多列请用 Tab、竖线 |、逗号、分号或连续两个以上空格分隔'
          : '值集头写成如「1. HFINS.XXX（名称）」或「HFINS.XXX 名称」'))
      return
    }

    if (!current) {
      errors.push(`第 ${lineNo} 行：出现在第一个值集头之前（已跳过）——${line}。先写一行值集编码，如「1. HFINS.XXX（名称）」`)
      return
    }

    if (!current.columns && cells.length >= 2) {
      const mapped = cells.map(mapSpecColumn)
      const useful = mapped.filter(Boolean)
      if (useful.includes('value') && useful.includes('meaning')) {
        const unknown = cells.filter((cell, index) => mapped[index] === null && cell !== '')
        if (unknown.length) errors.push(`第 ${lineNo} 行：表头列「${unknown.join(' / ')}」不认识（该列忽略）`)
        current.columns = mapped
        return
      }
    }

    pushRow(current, cells, lineNo, line)
  })

  const specs = blocks
    .filter((block) => block.values.length > 0)
    .map((block) => ({
      lovCode: block.lovCode,
      lovName: block.lovName,
      lovTypeCode: 'IDP',
      description: block.lovName,
      values: block.values,
    }))
  for (const block of blocks) {
    if (block.values.length === 0) errors.push(`值集 ${block.lovCode} 没有解析到任何值行（已整组跳过）`)
  }
  return { specs, errors }
}

/**
 * 校验并归一化单个值集规格。非法直接抛错，不做「宽容修正」——
 * 悄悄改掉用户的编码或类型，比报错更难查。
 *
 * @param {object} raw 规格对象
 * @returns {{header: object, values: object[]}}
 */
export function normalizeSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('规格必须是 JSON 对象')
  const unknown = Object.keys(raw).filter((key) => !SPEC_HEADER_KEYS.includes(key))
  if (unknown.length) throw new Error(`规格头含未知字段：${unknown.join('、')}（允许：${SPEC_HEADER_KEYS.join('、')}）`)
  for (const key of ['lovCode', 'lovName', 'lovTypeCode']) {
    if (!norm(raw[key])) throw new Error(`规格缺必填字段 ${key}`)
  }
  const lovCode = norm(raw.lovCode).toUpperCase()
  const lovTypeCode = norm(raw.lovTypeCode).toUpperCase()
  if (lovTypeCode !== 'IDP') throw new Error(`只支持独立值集（lovTypeCode=IDP），当前：${lovTypeCode}；SQL/URL 值集请到页面建`)
  const header = {
    lovCode,
    lovName: norm(raw.lovName),
    lovTypeCode,
    description: norm(raw.description) || null,
    parentLovCode: norm(raw.parentLovCode) || null,
  }
  const rawValues = raw.values ?? []
  if (!Array.isArray(rawValues)) throw new Error('values 必须是数组')
  const values = []
  const seen = new Set()
  rawValues.forEach((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`values[${index}] 必须是对象`)
    const bad = Object.keys(row).filter((key) => !SPEC_VALUE_KEYS.includes(key))
    if (bad.length) throw new Error(`values[${index}] 含未知字段：${bad.join('、')}（允许：${SPEC_VALUE_KEYS.join('、')}）`)
    const value = norm(row.value)
    if (!value) throw new Error(`values[${index}] 缺 value`)
    if (!norm(row.meaning)) throw new Error(`values[${index}]（${value}）缺 meaning`)
    if (row.orderSeq === undefined || row.orderSeq === null || !Number.isFinite(Number(row.orderSeq))) {
      throw new Error(`values[${index}]（${value}）orderSeq 必须是数字`)
    }
    if (seen.has(value)) throw new Error(`values 中 value 重复：${value}（同一值集内 value 唯一）`)
    seen.add(value)
    values.push({
      value,
      meaning: norm(row.meaning),
      orderSeq: Number(row.orderSeq),
      description: norm(row.description) || null,
      tag: norm(row.tag) || null,
      parentValue: norm(row.parentValue) || null,
      // 缺省视为启用：平台行数据默认 1，留空会让残差永远清不到零。
      enabledFlag: row.enabledFlag === undefined || row.enabledFlag === null ? 1 : Number(row.enabledFlag),
    })
  })
  return { header, values }
}

/** 值集接口前缀：站点级部署没有组织段，租户级带 organizationId。 */
export function prefixPath(org, site) {
  return site ? '/hpfm/v1' : `/hpfm/v1/${norm(org) || '0'}`
}

/** 只比对参与同步的字段，没给的字段不当成「空」去覆盖目标。 */
function pickSync(source, fields) {
  const out = {}
  for (const field of fields) {
    const value = source?.[field]
    out[field] = value === undefined || value === null ? '' : String(value)
  }
  return out
}

/** 分页拉全量：兼容 content/totalElements 与直接返回数组两种形态。 */
async function paged(api, path, { pageSize = 200, maxPages = 20 } = {}) {
  const rows = []
  for (let page = 0; page < maxPages; page += 1) {
    const join = path.includes('?') ? '&' : '?'
    const data = await api('GET', `${path}${join}page=${page}&size=${pageSize}`)
    const content = Array.isArray(data) ? data : (Array.isArray(data?.content) ? data.content : [])
    rows.push(...content)
    if (Array.isArray(data) || content.length < pageSize) break
  }
  return rows
}

/** 按编码查值集头。编码过滤是模糊匹配，精确判断在这里做。 */
async function findHeader(api, prefix, lovCode) {
  const rows = await paged(api, `${prefix}/lov-headers?lovCode=${encodeURIComponent(lovCode)}`)
  return rows.find((row) => norm(row.lovCode).toUpperCase() === lovCode) ?? null
}

/** 头详情：列表可能缺 customSql 等字段，更新要整行回传，所以再取一次。 */
async function headerDetail(api, prefix, lovId) {
  try {
    return await api('GET', `${prefix}/lov-headers/${encodeURIComponent(String(lovId))}`)
  } catch {
    return null
  }
}

/** 明细全量：必须用目标环境的 lovId。 */
async function pullValues(api, prefix, lovId) {
  return paged(api, `${prefix}/lov-headers/${encodeURIComponent(String(lovId))}/values`)
}

function planHeader(spec, existing) {
  if (!existing) return { action: 'create', changes: null }
  const targetType = norm(existing.lovTypeCode).toUpperCase()
  if (targetType && targetType !== spec.header.lovTypeCode) {
    throw new Error(`目标环境已有同编码值集 ${spec.header.lovCode}，类型是 ${targetType}，与规格 ${spec.header.lovTypeCode} 不符——`
      + '切换类型属结构性变化，请到页面手工处理')
  }
  const source = pickSync(spec.header, HEADER_SYNC_FIELDS)
  const target = pickSync(existing, HEADER_SYNC_FIELDS)
  const changes = {}
  for (const field of HEADER_SYNC_FIELDS) {
    if (source[field] !== target[field]) changes[field] = { spec: source[field], tgt: target[field] }
  }
  return { action: Object.keys(changes).length ? 'update' : 'same', changes: Object.keys(changes).length ? changes : null }
}

function planValues(specValues, existingValues) {
  const index = new Map()
  for (const row of existingValues ?? []) {
    const key = norm(row.value)
    if (key) index.set(key, row)
  }
  const plan = { create: [], update: [], same: 0, extras: [] }
  for (const value of specValues) {
    const target = index.get(value.value)
    if (!target) {
      plan.create.push(value)
      continue
    }
    const source = pickSync(value, VALUE_SYNC_FIELDS)
    const current = pickSync(target, VALUE_SYNC_FIELDS)
    const changes = {}
    for (const field of VALUE_SYNC_FIELDS) {
      if (source[field] !== current[field]) changes[field] = { spec: source[field], tgt: current[field] }
    }
    if (Object.keys(changes).length) plan.update.push({ value: value.value, row: value, existing: target, changes })
    else plan.same += 1
  }
  const specKeys = new Set(specValues.map((value) => value.value))
  plan.extras = [...index.entries()].filter(([key]) => !specKeys.has(key)).map(([, row]) => row)
  return plan
}

/**
 * 对比一个值集在目标环境的现状，产出差异清单（不写任何数据）。
 *
 * @param {object} options
 * @param {(method: string, path: string, body?: object) => Promise<any>} options.api 带认证的调用函数
 * @param {object} options.spec 已归一化的规格（normalizeSpec 的返回值）
 * @param {string} options.org organizationId
 * @param {boolean} options.site 是否站点级部署
 * @returns {Promise<object>} 差异清单
 */
export async function planLov({ api, spec, org, site }) {
  const prefix = prefixPath(org, site)
  const existing = await findHeader(api, prefix, spec.header.lovCode)
  const detail = existing ? (await headerDetail(api, prefix, existing.lovId)) ?? existing : null
  const values = detail ? await pullValues(api, prefix, detail.lovId) : []
  const headerPlan = planHeader(spec, detail)
  const valuePlan = planValues(spec.values, values)
  return {
    lovCode: spec.header.lovCode,
    lovName: spec.header.lovName,
    tenantId: Number(norm(org) || 0),
    prefix,
    lovId: detail?.lovId ?? null,
    header: headerPlan,
    values: valuePlan,
    residual: (headerPlan.action === 'same' ? 0 : 1) + valuePlan.create.length + valuePlan.update.length,
    extras: valuePlan.extras.map((row) => norm(row.value)),
  }
}

/** 写之后回读，数还有几件事没落下去；extras 不算残差（按设计不删）。 */
export function residualOf(plan) {
  let count = 0
  if (plan.header.action === 'create' || plan.header.action === 'update') count += 1
  count += plan.values.create.length + plan.values.update.length
  return count
}

function headerCreateBody(spec, org) {
  const body = {
    lovCode: spec.header.lovCode,
    tenantId: Number(norm(org) || 0),
    mustPageFlag: 1,
    publicFlag: 1,
    enabledFlag: 1,
  }
  for (const field of HEADER_SYNC_FIELDS) {
    if (spec.header[field]) body[field] = spec.header[field]
  }
  if (body.parentLovCode) body.parentTenantId = Number(norm(org) || 0)
  return body
}

function valueCreateBody(value, lovId, lovCode, org) {
  const body = { value: value.value, lovId, lovCode, tenantId: Number(norm(org) || 0) }
  for (const field of VALUE_SYNC_FIELDS) {
    if (value[field] !== null && value[field] !== undefined && value[field] !== '') body[field] = value[field]
  }
  return body
}

/**
 * 按差异清单执行写入（只增改，不删）。单条写失败不中断：逐条记进 log，成败按回读残差判定。
 *
 * @param {object} options 同 planLov，另加 plan
 * @returns {Promise<{log: object[], errors: string[], residual: number, after: object}>}
 */
export async function applyLov({ api, spec, plan, org, site }) {
  const prefix = prefixPath(org, site)
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }

  let lovId = plan.lovId
  if (plan.header.action !== 'same') {
    try {
      if (plan.header.action === 'create') {
        record('新建值集头', 'POST', `${prefix}/lov-headers`, headerCreateBody(spec, org))
        await api('POST', `${prefix}/lov-headers`, headerCreateBody(spec, org))
      } else {
        const current = await findHeader(api, prefix, spec.header.lovCode)
        const detail = current ? (await headerDetail(api, prefix, current.lovId)) ?? current : null
        if (!detail) throw new Error('目标环境的同名值集在写入前消失了，请重跑对比')
        const body = { ...detail }
        for (const field of HEADER_SYNC_FIELDS) {
          if (spec.header[field]) body[field] = spec.header[field]
        }
        record('更新值集头', 'PUT', `${prefix}/lov-headers`, body)
        await api('PUT', `${prefix}/lov-headers`, body)
      }
    } catch (error) {
      // 新建撞唯一键（并发或刚被人建过）时转成更新：这是幂等的关键一步。
      const message = error instanceof Error ? error.message : String(error)
      const retryable = plan.header.action === 'create' && /已存在|duplicate|unique|重复/i.test(message)
      record('新建冲突转更新', 'PUT', `${prefix}/lov-headers`, null, retryable ? null : message)
      if (retryable) {
        try {
          const current = await findHeader(api, prefix, spec.header.lovCode)
          const detail = current ? (await headerDetail(api, prefix, current.lovId)) ?? current : null
          if (!detail) throw new Error('转更新时仍找不到该值集')
          const body = { ...detail }
          for (const field of HEADER_SYNC_FIELDS) if (spec.header[field]) body[field] = spec.header[field]
          await api('PUT', `${prefix}/lov-headers`, body)
        } catch (second) {
          record('冲突转更新失败', 'PUT', `${prefix}/lov-headers`, null, second instanceof Error ? second.message : String(second))
        }
      }
    }
    const fresh = await findHeader(api, prefix, spec.header.lovCode)
    if (fresh) lovId = fresh.lovId
  }
  if (!lovId) throw new Error(`写入后仍找不到值集头 ${spec.header.lovCode}，先确认账号有 hpfm 值集维护权限`)

  for (const value of plan.values.create) {
    const body = valueCreateBody(value, lovId, spec.header.lovCode, org)
    try {
      record(`新建明细 ${value.value}`, 'POST', `${prefix}/lov-values`, body)
      await api('POST', `${prefix}/lov-values`, body)
    } catch (error) {
      record(`新建明细 ${value.value}`, 'POST', `${prefix}/lov-values`, body, error instanceof Error ? error.message : String(error))
    }
  }
  for (const row of plan.values.update) {
    const body = { ...row.existing, ...valueCreateBody(row.row, lovId, spec.header.lovCode, org) }
    try {
      record(`更新明细 ${row.value}`, 'PUT', `${prefix}/lov-values`, body)
      await api('PUT', `${prefix}/lov-values`, body)
    } catch (error) {
      record(`更新明细 ${row.value}`, 'PUT', `${prefix}/lov-values`, body, error instanceof Error ? error.message : String(error))
    }
  }

  const after = await planLov({ api, spec, org, site })
  return { log, errors, residual: residualOf(after), after }
}

/** 差异清单的文本版：工具结果与快照报告共用一份，别两处各写一套。 */
export function renderPlanReport({ env, org, site, plans, errors = [], executed = false, residual = null, log = [] }) {
  const lines = [`# 种子数据落地报告（值集）`, '']
  lines.push(`- 运行时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
  lines.push(`- 目标环境：${env?.name ?? '-'}（${env?.baseUrl ?? '-'}）`)
  lines.push(`- 接口前缀：${plans[0]?.prefix ?? prefixPath(org, site)}；阶段：${executed ? '已执行并回读' : '仅对比，未写'}`)
  lines.push('')
  for (const plan of plans) {
    lines.push(`## ${plan.lovCode}　${plan.lovName}`)
    const headerText = plan.header.action === 'create'
      ? '新建'
      : plan.header.action === 'same' ? '一致' : `更新（${Object.keys(plan.header.changes ?? {}).join('、')}）`
    lines.push(`- 值集头：${headerText}${plan.lovId ? `（lovId ${plan.lovId}）` : ''}`)
    lines.push(`- 明细：新建 ${plan.values.create.length}、更新 ${plan.values.update.length}、一致 ${plan.values.same}`
      + `、目标多出 ${plan.values.extras.length}（只报告不删）`)
    if (plan.values.create.length) {
      lines.push(`  - 待新建：${plan.values.create.map((row) => row.value).join('、')}`)
    }
    if (plan.values.update.length) {
      lines.push(`  - 待更新：${plan.values.update.map((row) => `${row.value}(${Object.keys(row.changes).join('/')})`).join('、')}`)
    }
    if (plan.values.extras.length) {
      lines.push(`  - 目标多出：${plan.values.extras.map((row) => row.value).join('、')}`)
    }
  }
  if (errors.length) {
    lines.push('', '## 解析提示')
    for (const error of errors) lines.push(`- ${error}`)
  }
  if (executed) {
    const failed = log.filter((row) => !row.ok)
    lines.push('', `## 执行结果：残差 ${residual ?? 0}`)
    lines.push(residual === 0 ? '- 回读残差为 0，目标环境已与规格一致。' : `- 仍有 ${residual} 项没落下去，按下面的失败项处理后可重跑（幂等）。`)
    if (failed.length) {
      lines.push('', '## 失败项')
      for (const row of failed) lines.push(`- ${row.action}：${row.error}`)
    }
  }
  return lines.join('\n')
}