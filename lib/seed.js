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

/** 导入模板（hzero-import himp，站点级 /himp/v1）：头 / Sheet 页 / 列三级的允许字段。 */
const IMP_HEADER_KEYS = [
  'kind', 'templateCode', 'templateName', 'templateType', 'prefixPatch', 'description', 'templateUrl',
  'enabledFlag', 'fragmentFlag', 'batchCheckFlag', 'parseMode', 'fileFormat', 'tenantId', 'targets', 'sheets',
]
const IMP_HEADER_SYNC_FIELDS = [
  'templateName', 'templateType', 'prefixPatch', 'description', 'templateUrl',
  'enabledFlag', 'fragmentFlag', 'batchCheckFlag', 'parseMode', 'fileFormat',
]
const IMP_TARGET_KEYS = ['sheetIndex', 'sheetName', 'startLine', 'enabledFlag', 'datasourceCode', 'tableName', 'ruleScriptCode', 'lines', 'columns']
const IMP_TARGET_SYNC_FIELDS = ['sheetName', 'startLine', 'enabledFlag', 'datasourceCode', 'tableName', 'ruleScriptCode']
const IMP_LINE_KEYS = [
  'columnIndex', 'columnCode', 'columnName', 'columnType', 'sampleData', 'description',
  'formatMask', 'bucket', 'directory', 'length', 'maxValue', 'minValue', 'validateSet',
  'regularExpression', 'nullableFlag', 'validateFlag', 'changeDataFlag', 'enabledFlag',
]
const IMP_LINE_SYNC_FIELDS = [
  'columnCode', 'columnName', 'columnType', 'sampleData', 'description', 'formatMask',
  'bucket', 'directory', 'length', 'maxValue', 'minValue', 'validateSet',
  'regularExpression', 'nullableFlag', 'validateFlag', 'changeDataFlag', 'enabledFlag',
]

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
 * 解析结构化种子数据包（插件统一格式）或旧的表格文本。
 *
 * <p>结构化包：`{ version: 1, items: [{ kind: "lov", ... }, { kind: "imp", ... }] }`；
 * 兼容单对象、数组与不带 kind 的旧值集 JSON。表格文本按值集解析。</p>
 *
 * @param {string|object} input 文本（JSON / 表格）或已解析的对象
 * @returns {{ items: object[], errors: string[] }}
 */
export function parseSeedBundle(input) {
  const errors = []
  let parsed = input
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) return { items: [], errors: ['种子数据为空'] }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch (error) {
        return { items: [], errors: [`不是合法 JSON，也不像值集表格：${error instanceof Error ? error.message : String(error)}`] }
      }
    } else {
      const table = parseSpecTable(trimmed)
      return { items: table.specs.map((spec) => ({ kind: 'lov', ...spec })), errors: table.errors }
    }
  }
  if (!parsed || typeof parsed !== 'object') return { items: [], errors: ['种子数据必须是对象、数组或粘贴文本'] }
  const rawItems = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : [parsed])
  const items = rawItems.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`items[${index}] 必须是对象`)
      return null
    }
    let kind = norm(raw.kind).toLowerCase()
    if (!kind) {
      if (raw.ruleCode) kind = 'code'
      else if (raw.eventCode) kind = 'evt'
      else if (raw.jobCode) kind = 'job'
      else if (raw.parameterCode) kind = 'param'
      else if (raw.templateCode || raw.targets || raw.sheets) kind = 'imp'
      else kind = 'lov'
    }
    const aliases = {
      'lov-spec': 'lov', lovspec: 'lov', 'import-template': 'imp', import: 'imp',
      'scheduler-job': 'job', scheduler: 'job', parameter: 'param', 'param-def': 'param',
      event: 'evt', 'event-rule': 'evt', 'code-rule': 'code', coderule: 'code',
    }
    if (aliases[kind]) kind = aliases[kind]
    return { ...raw, kind }
  }).filter(Boolean)
  if (!items.length) errors.push('种子数据包里没有任何配置项')
  return { items, errors }
}

function normImpNumber(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

/**
 * 校验并归一化导入模板规格（模板头 + Sheet 页 + 列）。
 *
 * <p>对齐键：header 用 templateCode，页用 sheetIndex，列用 columnIndex。平台 ID 不进入规格，
 * 写入时按目标环境回读值补齐，避免把源环境的加密 id 带过去。</p>
 *
 * @param {object} raw 规格对象
 * @returns {{ header: object, targets: {target: object, lines: object[]}[] }}
 */
export function normalizeImpSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('导入模板规格必须是 JSON 对象')
  const unknown = Object.keys(raw).filter((key) => !IMP_HEADER_KEYS.includes(key))
  if (unknown.length) throw new Error(`导入模板规格含未知字段：${unknown.join('、')}`)
  const templateCode = norm(raw.templateCode)
  const templateName = norm(raw.templateName)
  if (!templateCode) throw new Error('导入模板规格缺必填字段 templateCode')
  if (!templateName) throw new Error(`导入模板 ${templateCode} 缺必填字段 templateName`)
  const templateType = norm(raw.templateType).toUpperCase() || 'C'
  if (!['C', 'S'].includes(templateType)) throw new Error(`导入模板 ${templateCode} 的 templateType 只能是 C 或 S`)
  const header = {
    templateCode,
    templateName,
    templateType,
    prefixPatch: norm(raw.prefixPatch) || null,
    description: norm(raw.description) || null,
    templateUrl: norm(raw.templateUrl) || null,
    enabledFlag: normImpNumber(raw.enabledFlag, 1),
    fragmentFlag: normImpNumber(raw.fragmentFlag, 0),
    batchCheckFlag: normImpNumber(raw.batchCheckFlag, 0),
    parseMode: norm(raw.parseMode) || null,
    fileFormat: Array.isArray(raw.fileFormat) ? raw.fileFormat.join(',') : (norm(raw.fileFormat) || null),
    tenantId: normImpNumber(raw.tenantId, 0),
  }
  const rawTargets = raw.targets ?? raw.sheets
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) throw new Error(`导入模板 ${templateCode} 需要 targets（Sheet 页数组）`)
  const seenSheets = new Set()
  const targets = rawTargets.map((rawTarget, targetIndex) => {
    if (!rawTarget || typeof rawTarget !== 'object' || Array.isArray(rawTarget)) {
      throw new Error(`${templateCode} targets[${targetIndex}] 必须是对象`)
    }
    const badTarget = Object.keys(rawTarget).filter((key) => !IMP_TARGET_KEYS.includes(key))
    if (badTarget.length) throw new Error(`${templateCode} targets[${targetIndex}] 含未知字段：${badTarget.join('、')}`)
    const sheetIndex = normImpNumber(rawTarget.sheetIndex, NaN)
    if (!Number.isFinite(sheetIndex)) throw new Error(`${templateCode} targets[${targetIndex}] 缺 sheetIndex`)
    if (seenSheets.has(sheetIndex)) throw new Error(`${templateCode} 的 sheetIndex 重复：${sheetIndex}`)
    seenSheets.add(sheetIndex)
    const target = {
      sheetIndex,
      sheetName: norm(rawTarget.sheetName) || `Sheet${sheetIndex}`,
      startLine: normImpNumber(rawTarget.startLine, 1),
      enabledFlag: normImpNumber(rawTarget.enabledFlag, 1),
      datasourceCode: norm(rawTarget.datasourceCode) || null,
      tableName: norm(rawTarget.tableName) || null,
      ruleScriptCode: norm(rawTarget.ruleScriptCode) || null,
    }
    const rawLines = rawTarget.lines ?? rawTarget.columns ?? []
    if (!Array.isArray(rawLines)) throw new Error(`${templateCode} Sheet${sheetIndex} 的 lines 必须是数组`)
    const seenColumns = new Set()
    const lines = rawLines.map((rawLine, lineIndex) => {
      if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
        throw new Error(`${templateCode} Sheet${sheetIndex} lines[${lineIndex}] 必须是对象`)
      }
      const badLine = Object.keys(rawLine).filter((key) => !IMP_LINE_KEYS.includes(key))
      if (badLine.length) throw new Error(`${templateCode} Sheet${sheetIndex} lines[${lineIndex}] 含未知字段：${badLine.join('、')}`)
      const columnIndex = normImpNumber(rawLine.columnIndex, NaN)
      if (!Number.isFinite(columnIndex)) throw new Error(`${templateCode} Sheet${sheetIndex} lines[${lineIndex}] 缺 columnIndex`)
      if (seenColumns.has(columnIndex)) throw new Error(`${templateCode} Sheet${sheetIndex} 的 columnIndex 重复：${columnIndex}`)
      seenColumns.add(columnIndex)
      const columnCode = norm(rawLine.columnCode)
      const columnName = norm(rawLine.columnName)
      if (!columnCode) throw new Error(`${templateCode} Sheet${sheetIndex} 列${columnIndex} 缺 columnCode`)
      if (!columnName) throw new Error(`${templateCode} Sheet${sheetIndex} 列${columnIndex} 缺 columnName`)
      const line = {
        columnIndex,
        columnCode,
        columnName,
        columnType: norm(rawLine.columnType) || 'String',
        sampleData: norm(rawLine.sampleData) || null,
        description: norm(rawLine.description) || null,
        formatMask: norm(rawLine.formatMask) || null,
        bucket: norm(rawLine.bucket) || null,
        directory: norm(rawLine.directory) || null,
        length: rawLine.length === undefined || rawLine.length === null || rawLine.length === '' ? null : normImpNumber(rawLine.length, 0),
        maxValue: rawLine.maxValue === undefined || rawLine.maxValue === null || rawLine.maxValue === '' ? null : normImpNumber(rawLine.maxValue, 0),
        minValue: rawLine.minValue === undefined || rawLine.minValue === null || rawLine.minValue === '' ? null : normImpNumber(rawLine.minValue, 0),
        validateSet: norm(rawLine.validateSet) || null,
        regularExpression: norm(rawLine.regularExpression) || null,
        nullableFlag: normImpNumber(rawLine.nullableFlag, 1),
        validateFlag: normImpNumber(rawLine.validateFlag, 0),
        changeDataFlag: normImpNumber(rawLine.changeDataFlag, 0),
        enabledFlag: normImpNumber(rawLine.enabledFlag, 1),
      }
      return line
    })
    return { target, lines }
  })
  return { header, targets }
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
  const unknown = Object.keys(raw).filter((key) => key !== 'kind' && !SPEC_HEADER_KEYS.includes(key))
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

/**
 * 写完回读残差：平台列表查询有短暂延迟（实测值集刚写完时偶尔读到旧快照），
 * 残差非 0 时重试几次再下结论，避免把已写成功的配置误报成失败。
 */
async function stablePlan(compute, attempts = 3, delayMs = 350) {
  let last = await compute()
  for (let index = 1; index < attempts && last.residual > 0; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    last = await compute()
  }
  return last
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
    kind: 'lov',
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

  const after = await stablePlan(() => planLov({ api, spec, org, site }))
  return { log, errors, residual: residualOf(after), after }
}

/** 导入模板统一走站点级路由，路径不带组织段。 */
function impPathOf() {
  return '/himp/v1'
}

async function findImpHeader(api, templateCode) {
  const rows = await paged(api, `${impPathOf()}/template-headers?templateCode=${encodeURIComponent(templateCode)}`)
  return rows.find((row) => norm(row.templateCode).toUpperCase() === templateCode.toUpperCase()) ?? null
}

async function impHeaderDetail(api, encId) {
  try {
    return await api('GET', `${impPathOf()}/template-headers/${encodeURIComponent(String(encId))}`)
  } catch {
    return null
  }
}

async function pullImpLines(api, encTargetId) {
  return paged(api, `${impPathOf()}/template-lines?targetId=${encodeURIComponent(String(encTargetId))}`)
}

/** 拉一个模板的完整现状：头详情 + 每页的列。 */
async function pullImpTemplate(api, row) {
  if (!row) return null
  const detail = norm(row.id) ? await impHeaderDetail(api, row.id) : null
  const header = { ...row, ...(detail ?? {}) }
  const rawTargets = Array.isArray(header.templateTargetList) ? header.templateTargetList : []
  const targets = []
  for (const target of rawTargets) {
    const lines = norm(target.id) ? await pullImpLines(api, target.id) : []
    targets.push({ target, lines })
  }
  delete header.templateTargetList
  return { header, targets }
}

function pickImpFields(source, fields) {
  const out = {}
  for (const field of fields) {
    const value = source?.[field]
    out[field] = value === undefined || value === null ? '' : String(value)
  }
  return out
}

/** 导入模板字段对比：数值列按数值比、fileFormat 按集合比，空值统一成空串。 */
function impFieldChanges(source, target, fields, { fileFormat = false } = {}) {
  const left = pickImpFields(source, fields)
  const right = pickImpFields(target, fields)
  const changes = {}
  for (const field of fields) {
    if (fileFormat && field === 'fileFormat') {
      const a = left[field].split(',').map((item) => item.trim()).filter(Boolean).sort().join(',')
      const b = right[field].split(',').map((item) => item.trim()).filter(Boolean).sort().join(',')
      if (a !== b) changes[field] = { spec: left[field], tgt: right[field] }
      continue
    }
    if (field === 'maxValue' || field === 'minValue' || field === 'length') {
      const a = left[field] === '' ? '' : String(Number(left[field]))
      const b = right[field] === '' ? '' : String(Number(right[field]))
      if (a !== b) changes[field] = { spec: left[field], tgt: right[field] }
      continue
    }
    if (left[field] !== right[field]) changes[field] = { spec: left[field], tgt: right[field] }
  }
  return changes
}

function indexByInt(rows, key) {
  const map = new Map()
  for (const row of rows ?? []) {
    const value = Number(row?.[key])
    if (Number.isFinite(value)) map.set(value, row)
  }
  return map
}

/**
 * 对比导入模板在目标环境的现状，产出差异清单（不写任何数据）。
 *
 * @param {object} options
 * @param {(method: string, path: string, body?: object) => Promise<any>} options.api 带认证的调用函数
 * @param {object} options.spec normalizeImpSpec 的返回值
 * @returns {Promise<object>}
 */
export async function planImp({ api, spec }) {
  const listRow = await findImpHeader(api, spec.header.templateCode)
  const current = listRow ? await pullImpTemplate(api, listRow) : null
  let headerPlan
  if (!current) {
    headerPlan = { action: 'create', changes: null }
  } else {
    const targetType = norm(current.header.templateType).toUpperCase()
    if (targetType && targetType !== spec.header.templateType) {
      throw new Error(`目标环境已有同编码导入模板 ${spec.header.templateCode}，类型是 ${targetType}，与规格 ${spec.header.templateType} 不符——`
        + '客户端/服务端模板切换属结构性变化，请到页面手工处理')
    }
    const changes = impFieldChanges(spec.header, current.header, IMP_HEADER_SYNC_FIELDS, { fileFormat: true })
    headerPlan = { action: Object.keys(changes).length ? 'update' : 'same', changes: Object.keys(changes).length ? changes : null }
  }
  const existingTargets = indexByInt(current?.targets?.map((row) => row.target), 'sheetIndex')
  const targetPlans = []
  let residual = headerPlan.action === 'same' ? 0 : 1
  for (const wanted of spec.targets) {
    const found = existingTargets.get(wanted.target.sheetIndex)
    let targetPlan
    let linesPlan
    if (!found) {
      targetPlan = { action: 'create', changes: null }
      linesPlan = { create: wanted.lines, update: [], same: 0, extras: [] }
    } else {
      const changes = impFieldChanges(wanted.target, found, IMP_TARGET_SYNC_FIELDS)
      targetPlan = { action: Object.keys(changes).length ? 'update' : 'same', changes: Object.keys(changes).length ? changes : null }
      const existingLines = indexByInt(
        current.targets.find((row) => row.target === found)?.lines ?? [],
        'columnIndex',
      )
      linesPlan = { create: [], update: [], same: 0, extras: [] }
      for (const line of wanted.lines) {
        const currentLine = existingLines.get(line.columnIndex)
        if (!currentLine) {
          linesPlan.create.push(line)
          continue
        }
        const changesLine = impFieldChanges(line, currentLine, IMP_LINE_SYNC_FIELDS)
        if (Object.keys(changesLine).length) {
          linesPlan.update.push({ columnIndex: line.columnIndex, row: line, existing: currentLine, changes: changesLine })
        } else {
          linesPlan.same += 1
        }
      }
      const wantedColumns = new Set(wanted.lines.map((line) => line.columnIndex))
      linesPlan.extras = [...existingLines.entries()]
        .filter(([key]) => !wantedColumns.has(key))
        .map(([, row]) => row)
    }
    residual += (targetPlan.action === 'same' ? 0 : 1) + linesPlan.create.length + linesPlan.update.length
    targetPlans.push({
      sheetIndex: wanted.target.sheetIndex,
      sheetName: wanted.target.sheetName,
      action: targetPlan.action,
      changes: targetPlan.changes,
      lines: linesPlan,
    })
  }
  return {
    kind: 'imp',
    templateCode: spec.header.templateCode,
    templateName: spec.header.templateName,
    id: listRow?.id ?? null,
    header: headerPlan,
    targets: targetPlans,
    residual,
    extras: targetPlans.flatMap((target) => target.lines.extras.map((row) => `${target.sheetIndex}:${row.columnIndex}`)),
  }
}

/** 导入模板回读残差：只数需要写却没落下去的项，extras 不算。 */
export function residualOfImp(plan) {
  let count = 0
  if (plan.header.action === 'create' || plan.header.action === 'update') count += 1
  for (const target of plan.targets ?? []) {
    if (target.action === 'create' || target.action === 'update') count += 1
    count += target.lines.create.length + target.lines.update.length
  }
  return count
}

function impHeaderBody(spec, existing) {
  const body = existing ? { ...existing } : { templateCode: spec.header.templateCode, tenantId: spec.header.tenantId ?? 0 }
  for (const field of IMP_HEADER_SYNC_FIELDS) {
    body[field] = spec.header[field] ?? null
  }
  body.templateCode = spec.header.templateCode
  if (body.tenantId === undefined || body.tenantId === null) body.tenantId = spec.header.tenantId ?? 0
  delete body.templateTargetList
  return body
}

function impTargetBody(target, existing, headerId, tenantId = 0) {
  const body = existing ? { ...existing } : { sheetIndex: target.sheetIndex, tenantId }
  for (const field of IMP_TARGET_SYNC_FIELDS) {
    body[field] = target[field] ?? null
  }
  body.sheetIndex = target.sheetIndex
  if (body.tenantId === undefined || body.tenantId === null) body.tenantId = tenantId
  if (body.id && headerId) body.headerId = headerId
  delete body.lines
  delete body.columns
  return body
}

function impLineBody(line, existing, encTargetId, tenantId = 0) {
  const body = existing ? { ...existing } : { targetId: encTargetId, columnIndex: line.columnIndex, tenantId }
  for (const field of IMP_LINE_SYNC_FIELDS) {
    body[field] = line[field] ?? null
  }
  body.columnIndex = line.columnIndex
  if (!existing) body.targetId = encTargetId
  return body
}

/**
 * 按差异清单写入导入模板（只增改，不删列）。写序：头（带页）→ 回读拿页加密 id → 逐列写 → 回读残差。
 *
 * @param {object} options 同 planImp，另加 plan
 * @returns {Promise<{log: object[], errors: string[], residual: number, after: object}>}
 */
export async function applyImp({ api, spec, plan }) {
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }
  const headerPath = `${impPathOf()}/template-headers`
  const linePath = `${impPathOf()}/template-lines`
  let current = null
  try {
    if (plan.header.action === 'create') {
      const body = impHeaderBody(spec, null)
      body.templateTargetList = spec.targets.map((wanted) => impTargetBody(wanted.target, null, null, spec.header.tenantId))
      record('新建导入模板头', 'POST', headerPath, body)
      await api('POST', headerPath, body)
    } else if (plan.header.action === 'update') {
      const listRow = await findImpHeader(api, spec.header.templateCode)
      current = listRow ? await pullImpTemplate(api, listRow) : null
      if (!current) throw new Error('目标环境的同名导入模板在写入前消失了，请重跑对比')
      const body = impHeaderBody(spec, current.header)
      const existingTargets = indexByInt(current.targets.map((row) => row.target), 'sheetIndex')
      const wantedIndexes = new Set(spec.targets.map((wanted) => wanted.target.sheetIndex))
      const merged = spec.targets.map((wanted) => impTargetBody(
        wanted.target,
        existingTargets.get(wanted.target.sheetIndex),
        current.header.id,
        spec.header.tenantId,
      ))
      for (const existingRow of current.targets) {
        const index = Number(existingRow.target.sheetIndex)
        if (!wantedIndexes.has(index)) merged.push(existingRow.target)
      }
      body.templateTargetList = merged
      record('更新导入模板头', 'PUT', headerPath, body)
      await api('PUT', headerPath, body)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const retryable = plan.header.action === 'create' && /已存在|duplicate|unique|重复/i.test(message)
    record('新建冲突转更新', 'PUT', headerPath, null, retryable ? null : message)
    if (retryable) {
      try {
        const listRow = await findImpHeader(api, spec.header.templateCode)
        current = listRow ? await pullImpTemplate(api, listRow) : null
        if (!current) throw new Error('转更新时仍找不到该导入模板')
        const body = impHeaderBody(spec, current.header)
        const existingTargets = indexByInt(current.targets.map((row) => row.target), 'sheetIndex')
        body.templateTargetList = spec.targets.map((wanted) => impTargetBody(
          wanted.target,
          existingTargets.get(wanted.target.sheetIndex),
          current.header.id,
          spec.header.tenantId,
        ))
        await api('PUT', headerPath, body)
      } catch (second) {
        record('冲突转更新失败', 'PUT', headerPath, null, second instanceof Error ? second.message : String(second))
      }
    }
  }
  const freshList = await findImpHeader(api, spec.header.templateCode)
  const fresh = freshList ? await pullImpTemplate(api, freshList) : null
  if (!fresh) throw new Error(`写入后仍找不到导入模板 ${spec.header.templateCode}，先确认账号有导入模板维护权限`)
  const freshTargets = indexByInt(fresh.targets.map((row) => row.target), 'sheetIndex')
  for (const wanted of spec.targets) {
    const target = freshTargets.get(wanted.target.sheetIndex)
    const encTargetId = norm(target?.id)
    if (!encTargetId) {
      record(`Sheet${wanted.target.sheetIndex} 写入跳过`, 'POST', linePath, null, '目标环境拿不到该页的加密 id，列未写')
      continue
    }
    const currentLines = indexByInt(
      fresh.targets.find((row) => row.target === target)?.lines ?? [],
      'columnIndex',
    )
    for (const line of wanted.lines) {
      const existing = currentLines.get(line.columnIndex)
      const body = impLineBody(line, null, encTargetId, spec.header.tenantId)
      const path = linePath
      try {
        if (!existing) {
          record(`新建列 Sheet${wanted.target.sheetIndex} 列${line.columnIndex} ${line.columnCode}`, 'POST', path, body)
          await api('POST', path, body)
        } else {
          const changesLine = impFieldChanges(line, existing, IMP_LINE_SYNC_FIELDS)
          if (Object.keys(changesLine).length) {
            const updateBody = impLineBody(line, existing, encTargetId, spec.header.tenantId)
            record(`更新列 Sheet${wanted.target.sheetIndex} 列${line.columnIndex} ${line.columnCode}`, 'PUT', path, updateBody)
            await api('PUT', path, updateBody)
          }
        }
      } catch (error) {
        record(`写列 Sheet${wanted.target.sheetIndex} 列${line.columnIndex} ${line.columnCode}`, existing ? 'PUT' : 'POST', path, body,
          error instanceof Error ? error.message : String(error))
      }
    }
  }
  const after = await stablePlan(() => planImp({ api, spec }))
  return { log, errors, residual: residualOfImp(after), after }
}

const JOB_PATH = '/hsdr/v1/job-info'
const EXECUTOR_PATH = '/hsdr/v1/executors'
const JOB_SYNC_FIELDS = [
  'executorCode', 'jobCron', 'description', 'jobParam', 'alarmEmail',
  'executorStrategy', 'failStrategy', 'strategyParam', 'glueType',
  'jobHandler', 'cycleFlag', 'serial', 'expandParam', 'initFlag',
  'logStrategy', 'contextStrategy', 'startDate', 'endDate', 'tenantId',
]
const JOB_INT_FIELDS = new Set(['cycleFlag', 'serial', 'initFlag'])
const JOB_DATE_FIELDS = new Set(['startDate', 'endDate'])
const JOB_KEYS = ['kind', 'jobCode', ...JOB_SYNC_FIELDS]

function normJobCompare(field, value) {
  const text = norm(value)
  if (text === '') return ''
  if (JOB_INT_FIELDS.has(field)) {
    const parsed = Number(text)
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : text
  }
  if (JOB_DATE_FIELDS.has(field)) return text.slice(0, 10)
  return text
}

function pickJobFields(row, { forBody = false } = {}) {
  const out = {}
  for (const field of JOB_SYNC_FIELDS) {
    if (!forBody) {
      out[field] = normJobCompare(field, row?.[field])
      continue
    }
    const text = norm(row?.[field])
    if (text === '') out[field] = null
    else if (JOB_INT_FIELDS.has(field) && Number.isFinite(Number(text))) out[field] = Math.trunc(Number(text))
    else out[field] = text
  }
  return out
}

function fieldChanges(source, target, fields, normalizer) {
  const changes = {}
  for (const field of fields) {
    const left = normalizer(field, source?.[field])
    const right = normalizer(field, target?.[field])
    if (left !== right) changes[field] = { spec: left, tgt: right }
  }
  return changes
}

/** 校验调度任务规格：键 jobCode，必填 executorCode；数值/日期字段归一，未知字段直接拒。 */
export function normalizeJobSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('调度任务规格必须是 JSON 对象')
  const unknown = Object.keys(raw).filter((key) => !JOB_KEYS.includes(key))
  if (unknown.length) throw new Error(`调度任务规格含未知字段：${unknown.join('、')}`)
  const jobCode = norm(raw.jobCode)
  const executorCode = norm(raw.executorCode)
  if (!jobCode) throw new Error('调度任务规格缺必填字段 jobCode')
  if (!executorCode) throw new Error(`调度任务 ${jobCode} 缺必填字段 executorCode`)
  const spec = { jobCode, ...pickJobFields({ ...raw, executorCode }) }
  if (spec.tenantId === '') spec.tenantId = '0'
  return spec
}

/** 按 jobCode 对比目标环境调度任务（不写）；创建前按 executorCode 解析目标执行器，换执行器直接拒。 */
export async function planJob({ api, spec }) {
  const listRows = await paged(api, JOB_PATH, { pageSize: 1000 })
  const listRow = listRows.find((row) => norm(row.jobCode) === spec.jobCode)
  let current = null
  if (listRow) {
    const detail = norm(listRow.jobId)
      ? await api('GET', `${JOB_PATH}/${encodeURIComponent(norm(listRow.jobId))}`).catch(() => null)
      : null
    current = { ...listRow, ...(detail ?? {}) }
  }
  const executors = await paged(api, EXECUTOR_PATH, { pageSize: 500 })
  const executor = executors.find((row) => norm(row.executorCode) === spec.executorCode) ?? null
  if (current) {
    if (norm(current.tenantId) && norm(current.tenantId) !== '0') {
      throw new Error(`目标环境任务 ${spec.jobCode} 的 tenantId=${norm(current.tenantId)}，当前仅支持站点级任务`)
    }
    const targetExecutor = norm(current.executorCode)
    if (targetExecutor && targetExecutor !== spec.executorCode) {
      throw new Error(`调度任务 ${spec.jobCode} 执行器编码不一致（目标 ${targetExecutor} / 规格 ${spec.executorCode}），换执行器属结构性变化，请人工处理`)
    }
  } else if (!executor) {
    throw new Error(`目标环境缺少执行器 ${spec.executorCode}，先启动对应业务服务让它自动注册`)
  }
  const changes = current
    ? fieldChanges(spec, current, JOB_SYNC_FIELDS, (field, value) => normJobCompare(field, value))
    : null
  const action = !current ? 'create' : Object.keys(changes).length ? 'update' : 'same'
  return {
    kind: 'job',
    jobCode: spec.jobCode,
    jobName: spec.description || spec.jobCode,
    action,
    changes,
    executorCode: spec.executorCode,
    executorId: current ? current.executorId ?? null : executor?.executorId ?? null,
    hasCron: Boolean(spec.jobCron),
    residual: action === 'same' ? 0 : 1,
  }
}

/** 按 plan 新建/更新调度任务并回读残差；创建 body 的 executorId 取目标环境解析值。 */
export async function applyJob({ api, spec, plan }) {
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }
  if (plan.action !== 'same') {
    try {
      const listRows = await paged(api, JOB_PATH, { pageSize: 1000 })
      const listRow = listRows.find((row) => norm(row.jobCode) === spec.jobCode)
      if (!listRow) {
        const executors = await paged(api, EXECUTOR_PATH, { pageSize: 500 })
        const executor = executors.find((row) => norm(row.executorCode) === spec.executorCode)
        if (!executor?.executorId) throw new Error(`目标环境缺少执行器 ${spec.executorCode}`)
        const body = {
          jobCode: spec.jobCode,
          executorId: executor.executorId,
          ...pickJobFields(spec, { forBody: true }),
        }
        record('新建调度任务', 'POST', JOB_PATH, body)
        await api('POST', JOB_PATH, body)
      } else {
        const detail = norm(listRow.jobId)
          ? await api('GET', `${JOB_PATH}/${encodeURIComponent(norm(listRow.jobId))}`).catch(() => null)
          : null
        const current = { ...listRow, ...(detail ?? {}) }
        const body = { ...current, ...pickJobFields(spec, { forBody: true }), jobCode: spec.jobCode }
        record('更新调度任务', 'PUT', JOB_PATH, body)
        await api('PUT', JOB_PATH, body)
      }
    } catch (error) {
      record('写入调度任务', 'POST', JOB_PATH, null, error instanceof Error ? error.message : String(error))
    }
  }
  const after = await stablePlan(() => planJob({ api, spec }))
  return { log, errors, residual: after.residual, after }
}

const PARAM_SYNC_FIELDS = [
  'parameterName', 'parameterType', 'paramValueSource', 'description',
  'defaultValueCode', 'userChangeableFlag', 'userVisibleFlag',
  'parameterLevel', 'startDateActive', 'encryptValueFlag',
]
const PARAM_FLAG_FIELDS = new Set(['userChangeableFlag', 'userVisibleFlag', 'encryptValueFlag'])
const PARAM_KEYS = ['kind', 'parameterCode', ...PARAM_SYNC_FIELDS, 'values']

function normParamValue(field, value) {
  if (value === true || value === 'true') return '1'
  if (value === false || value === 'false') return '0'
  const text = norm(value)
  if (text === '') return ''
  if (PARAM_FLAG_FIELDS.has(field)) {
    const parsed = Number(text)
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : text
  }
  if (field === 'startDateActive') return text.slice(0, 10)
  return text
}

function pickParamFields(row, { forBody = false } = {}) {
  const out = {}
  for (const field of PARAM_SYNC_FIELDS) {
    if (!forBody) {
      out[field] = normParamValue(field, row?.[field])
      continue
    }
    const rawValue = row?.[field]
    if (rawValue === undefined || rawValue === null || rawValue === '') {
      out[field] = null
      continue
    }
    if (PARAM_FLAG_FIELDS.has(field)) {
      const parsed = Number(rawValue)
      out[field] = Number.isFinite(parsed) ? Math.trunc(parsed) : rawValue
      continue
    }
    out[field] = norm(rawValue)
  }
  return out
}

/** 校验系统参数规格：键 parameterCode，必填 parameterName；可选 values 按 levelCode+levelValue 设值。 */
export function normalizeParamSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('系统参数规格必须是 JSON 对象')
  const unknown = Object.keys(raw).filter((key) => !PARAM_KEYS.includes(key))
  if (unknown.length) throw new Error(`系统参数规格含未知字段：${unknown.join('、')}`)
  const parameterCode = norm(raw.parameterCode)
  const parameterName = norm(raw.parameterName)
  if (!parameterCode) throw new Error('系统参数规格缺必填字段 parameterCode')
  if (!parameterName) throw new Error(`系统参数 ${parameterCode} 缺必填字段 parameterName`)
  const spec = { parameterCode, ...pickParamFields({ ...raw, parameterName }) }
  const rawValues = raw.values ?? []
  if (!Array.isArray(rawValues)) throw new Error(`系统参数 ${parameterCode} 的 values 必须是数组`)
  const seen = new Set()
  spec.values = rawValues.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`系统参数 ${parameterCode} values[${index}] 必须是对象`)
    const bad = Object.keys(row).filter((key) => !['levelCode', 'levelValue', 'valueCode', 'valueName'].includes(key))
    if (bad.length) throw new Error(`系统参数 ${parameterCode} values[${index}] 含未知字段：${bad.join('、')}`)
    const levelCode = norm(row.levelCode) || 'SYSTEM'
    const levelValue = norm(row.levelValue) || '1'
    const valueCode = norm(row.valueCode)
    if (!valueCode) throw new Error(`系统参数 ${parameterCode} values[${index}] 缺 valueCode`)
    const key = `${levelCode}|${levelValue}`
    if (seen.has(key)) throw new Error(`系统参数 ${parameterCode} 的值层级重复：${key}`)
    seen.add(key)
    return { levelCode, levelValue, valueCode, valueName: norm(row.valueName) || valueCode }
  })
  return spec
}

async function paramPathPrefix(api, org) {
  const orgText = String(Number.isInteger(Number(org)) ? Number(org) : 0)
  return `/hfbs/v1/${orgText}`
}

async function fetchParamDefinition(api, prefix, parameterCode) {
  const rows = await paged(api, `${prefix}/parameters?parameterCode=${encodeURIComponent(parameterCode)}`, { pageSize: 1000 })
  return rows.find((row) => norm(row.parameterCode) === parameterCode) ?? null
}

async function fetchParamValueRow(api, prefix, parameterCode, levelCode, levelValue) {
  const path = `${prefix}/parameter-value?parameterCode=${encodeURIComponent(parameterCode)}`
    + `&levelCode=${encodeURIComponent(levelCode)}&levelValue=${encodeURIComponent(levelValue)}`
  const data = await api('GET', `${path}&page=0&size=10`)
  const rows = Array.isArray(data) ? data : (Array.isArray(data?.content) ? data.content : [])
  const matched = rows.filter((row) => norm(row.levelCode) === levelCode && norm(row.levelValue) === levelValue)
  if (matched.length > 1) throw new Error(`参数 ${parameterCode} 同一层级 ${levelCode}/${levelValue} 命中 ${matched.length} 行，请人工核查`)
  return matched[0] ?? null
}

/** 按 parameterCode 对比目标环境参数定义与显式参数值（不写）；值行查询必须带三参数。 */
export async function planParam({ api, spec, org }) {
  const prefix = await paramPathPrefix(api, org)
  const current = await fetchParamDefinition(api, prefix, spec.parameterCode)
  const changes = current
    ? fieldChanges(spec, current, PARAM_SYNC_FIELDS, (field, value) => normParamValue(field, value))
    : null
  const action = !current ? 'create' : Object.keys(changes).length ? 'update' : 'same'
  const valuePlans = []
  let residual = action === 'same' ? 0 : 1
  for (const wanted of spec.values) {
    const existing = await fetchParamValueRow(api, prefix, spec.parameterCode, wanted.levelCode, wanted.levelValue)
    if (!existing) {
      valuePlans.push({ ...wanted, action: 'create', existing: null })
      residual += 1
      continue
    }
    if (norm(existing.valueCode) !== wanted.valueCode) {
      valuePlans.push({ ...wanted, action: 'update', existing, changes: { valueCode: { spec: wanted.valueCode, tgt: norm(existing.valueCode) } } })
      residual += 1
    } else {
      valuePlans.push({ ...wanted, action: 'same', existing })
    }
  }
  return {
    kind: 'param',
    parameterCode: spec.parameterCode,
    parameterName: spec.parameterName,
    action,
    changes,
    values: valuePlans,
    residual,
  }
}

/** 按 plan 写参数定义（singleSave）与显式参数值（POST 只收数组）后回读残差。 */
export async function applyParam({ api, spec, plan, org }) {
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }
  const prefix = await paramPathPrefix(api, org)
  const orgNum = Number(String(prefix).split('/').pop()) || 0
  if (plan.action !== 'same') {
    try {
      const current = await fetchParamDefinition(api, prefix, spec.parameterCode)
      let body = {
        parameterCode: spec.parameterCode,
        tenantId: orgNum,
        ...pickParamFields(spec, { forBody: true }),
      }
      if (current) body = { ...current, ...body }
      record(plan.action === 'create' ? '新建系统参数定义' : '更新系统参数定义', 'POST', `${prefix}/parameters`, body)
      await api('POST', `${prefix}/parameters`, body)
    } catch (error) {
      record('写入系统参数定义', 'POST', `${prefix}/parameters`, null, error instanceof Error ? error.message : String(error))
    }
  }
  for (const valuePlan of plan.values.filter((row) => row.action !== 'same')) {
    try {
      const definition = await fetchParamDefinition(api, prefix, spec.parameterCode)
      if (!definition) throw new Error(`写入参数值前找不到定义 ${spec.parameterCode}`)
      const existing = await fetchParamValueRow(api, prefix, spec.parameterCode, valuePlan.levelCode, valuePlan.levelValue)
      const base = {
        parameterCode: spec.parameterCode,
        levelCode: valuePlan.levelCode,
        levelValue: valuePlan.levelValue,
        valueCode: valuePlan.valueCode,
        valueName: valuePlan.valueName || valuePlan.valueCode,
        tenantId: orgNum,
      }
      let body
      if (existing) {
        body = { ...existing, ...base }
      } else {
        body = { ...base }
        for (const key of ['parameterType', 'paramValueSource', 'lovCode']) {
          if (definition[key] !== undefined && definition[key] !== null && definition[key] !== '') body[key] = definition[key]
        }
      }
      record(`写参数值 ${spec.parameterCode}@${valuePlan.levelCode}`, 'POST', `${prefix}/parameter-value`, [body])
      await api('POST', `${prefix}/parameter-value`, [body])
    } catch (error) {
      record(`写参数值 ${spec.parameterCode}@${valuePlan.levelCode}`, 'POST', `${prefix}/parameter-value`, null,
        error instanceof Error ? error.message : String(error))
    }
  }
  const after = await stablePlan(() => planParam({ api, spec, org }))
  return { log, errors, residual: after.residual, after }
}

const EVENT_PATH = '/hpfm/v1/0/events'
const EVENT_SYNC_FIELDS = ['eventDescription', 'enabledFlag']
const RULE_SYNC_FIELDS = [
  'syncFlag', 'callType', 'beanName', 'methodName', 'apiUrl',
  'apiMethod', 'serverCode', 'messageCode', 'matchingRule',
  'resultFlag', 'enabledFlag', 'ruleDescription',
]
const RULE_INT_FIELDS = new Set(['syncFlag', 'resultFlag', 'enabledFlag', 'orderSeq'])

function normEvtCompare(field, value) {
  const text = norm(value)
  if (text === '') return ''
  if (RULE_INT_FIELDS.has(field) || field === 'enabledFlag') {
    const parsed = Number(text)
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : text
  }
  return text
}

function pickEvtFields(row, fields, { forBody = false } = {}) {
  const out = {}
  for (const field of fields) {
    if (!forBody) {
      out[field] = normEvtCompare(field, row?.[field])
      continue
    }
    const text = norm(row?.[field])
    if (text === '') out[field] = null
    else if (RULE_INT_FIELDS.has(field) && Number.isFinite(Number(text))) out[field] = Math.trunc(Number(text))
    else out[field] = text
  }
  return out
}

/** 校验事件规则规格：键 eventCode，规则行按 orderSeq 对齐，callType 只接受 M/A/W。 */
export function normalizeEvtSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('事件规则规格必须是 JSON 对象')
  const allowed = ['kind', 'eventCode', 'eventDescription', 'enabledFlag', 'rules']
  const unknown = Object.keys(raw).filter((key) => !allowed.includes(key))
  if (unknown.length) throw new Error(`事件规则规格含未知字段：${unknown.join('、')}`)
  const eventCode = norm(raw.eventCode)
  if (!eventCode) throw new Error('事件规则规格缺必填字段 eventCode')
  const header = {
    eventCode,
    ...pickEvtFields({
      eventDescription: raw.eventDescription ?? eventCode,
      enabledFlag: raw.enabledFlag === undefined ? 1 : raw.enabledFlag,
    }, EVENT_SYNC_FIELDS),
  }
  const rawRules = raw.rules ?? []
  if (!Array.isArray(rawRules)) throw new Error(`事件 ${eventCode} 的 rules 必须是数组`)
  const seen = new Set()
  const rules = rawRules.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`事件 ${eventCode} rules[${index}] 必须是对象`)
    const bad = Object.keys(row).filter((key) => key !== 'orderSeq' && !RULE_SYNC_FIELDS.includes(key))
    if (bad.length) throw new Error(`事件 ${eventCode} rules[${index}] 含未知字段：${bad.join('、')}`)
    const orderSeq = Number(row.orderSeq)
    if (!Number.isFinite(orderSeq)) throw new Error(`事件 ${eventCode} rules[${index}] 缺数字 orderSeq`)
    if (seen.has(orderSeq)) throw new Error(`事件 ${eventCode} 的规则行 orderSeq 重复：${orderSeq}`)
    seen.add(orderSeq)
    const callType = norm(row.callType).toUpperCase()
    if (callType && !['M', 'A', 'W'].includes(callType)) throw new Error(`事件 ${eventCode} 规则行 orderSeq=${orderSeq} 的 callType 只能是 M/A/W`)
    return {
      orderSeq,
      ...pickEvtFields({ ...row, callType: callType || row.callType }, RULE_SYNC_FIELDS),
    }
  })
  return { ...header, rules }
}

async function fetchEventCurrent(api, eventCode) {
  const listRows = await paged(api, `${EVENT_PATH}?eventCode=${encodeURIComponent(eventCode)}`, { pageSize: 500 })
  const listRow = listRows.find((row) => norm(row.eventCode) === eventCode)
  if (!listRow) return null
  const detail = norm(listRow.eventId)
    ? await api('GET', `${EVENT_PATH}/${encodeURIComponent(norm(listRow.eventId))}`).catch(() => null)
    : null
  const header = { ...listRow, ...(detail ?? {}) }
  const rules = Array.isArray(header.ruleList) ? header.ruleList : []
  delete header.ruleList
  return { header, rules }
}

/** 按 eventCode 对比事件头与规则行（不写）；目标多出的规则行只报告不删。 */
export async function planEvt({ api, spec }) {
  const current = await fetchEventCurrent(api, spec.eventCode)
  if (current && norm(current.header.tenantId) && norm(current.header.tenantId) !== '0') {
    throw new Error(`目标环境事件 ${spec.eventCode} 的 tenantId=${norm(current.header.tenantId)}，当前仅支持租户 0 事件`)
  }
  const headerChanges = current
    ? fieldChanges(spec, current.header, EVENT_SYNC_FIELDS, (field, value) => normEvtCompare(field, value))
    : null
  const currentRules = new Map()
  for (const row of current?.rules ?? []) {
    currentRules.set(Number(row.orderSeq), row)
  }
  const rulePlans = []
  let residual = !current || Object.keys(headerChanges ?? {}).length ? 1 : 0
  for (const wanted of spec.rules) {
    const existing = currentRules.get(wanted.orderSeq)
    if (!existing) {
      rulePlans.push({ orderSeq: wanted.orderSeq, action: 'create', row: wanted, existing: null, changes: null })
      residual += 1
      continue
    }
    const changes = fieldChanges(wanted, existing, RULE_SYNC_FIELDS, (field, value) => normEvtCompare(field, value))
    if (Object.keys(changes).length) {
      rulePlans.push({ orderSeq: wanted.orderSeq, action: 'update', row: wanted, existing, changes })
      residual += 1
    } else {
      rulePlans.push({ orderSeq: wanted.orderSeq, action: 'same', row: wanted, existing, changes: null })
    }
  }
  const wantedSeqs = new Set(spec.rules.map((row) => row.orderSeq))
  const extras = (current?.rules ?? []).filter((row) => !wantedSeqs.has(Number(row.orderSeq)))
  return {
    kind: 'evt',
    eventCode: spec.eventCode,
    eventDescription: spec.eventDescription,
    header: {
      action: !current ? 'create' : Object.keys(headerChanges ?? {}).length ? 'update' : 'same',
      changes: headerChanges,
      eventId: current?.header?.eventId ?? null,
    },
    rulePlans,
    extras,
    residual,
  }
}

/** 按 plan 写事件头（新建 POST / 更新 PUT）与规则行（路径带 eventId）后回读残差。 */
export async function applyEvt({ api, spec, plan }) {
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }
  try {
    const current = await fetchEventCurrent(api, spec.eventCode)
    if (!current) {
      const body = { eventCode: spec.eventCode, tenantId: 0, ...pickEvtFields(spec, EVENT_SYNC_FIELDS, { forBody: true }) }
      record('新建事件头', 'POST', EVENT_PATH, body)
      await api('POST', EVENT_PATH, body)
    } else if (Object.keys(plan.header.changes ?? {}).length) {
      const body = { ...current.header, ...pickEvtFields(spec, EVENT_SYNC_FIELDS, { forBody: true }), eventCode: spec.eventCode }
      record('更新事件头', 'PUT', EVENT_PATH, body)
      await api('PUT', EVENT_PATH, body)
    }
  } catch (error) {
    record('写入事件头', 'POST', EVENT_PATH, null, error instanceof Error ? error.message : String(error))
  }
  const fresh = await fetchEventCurrent(api, spec.eventCode)
  if (!fresh?.header?.eventId) {
    record('写事件规则', 'POST', `${EVENT_PATH}/rules`, null, '回读不到事件头 eventId，规则行未写')
  } else {
    const encEventId = norm(fresh.header.eventId)
    const rulesPath = `${EVENT_PATH}/${encodeURIComponent(encEventId)}/rules`
    const currentRules = new Map(fresh.rules.map((row) => [Number(row.orderSeq), row]))
    for (const rulePlan of plan.rulePlans.filter((row) => row.action !== 'same')) {
      const existing = currentRules.get(rulePlan.orderSeq)
      try {
        if (existing) {
          const body = { ...existing, ...pickEvtFields(rulePlan.row, RULE_SYNC_FIELDS, { forBody: true }), orderSeq: rulePlan.orderSeq }
          record(`更新规则行 ${spec.eventCode} orderSeq=${rulePlan.orderSeq}`, 'PUT', rulesPath, body)
          await api('PUT', rulesPath, body)
        } else {
          const body = {
            eventId: encEventId,
            tenantId: 0,
            orderSeq: rulePlan.orderSeq,
            ...pickEvtFields(rulePlan.row, RULE_SYNC_FIELDS, { forBody: true }),
          }
          record(`新建规则行 ${spec.eventCode} orderSeq=${rulePlan.orderSeq}`, 'POST', rulesPath, body)
          await api('POST', rulesPath, body)
        }
      } catch (error) {
        record(`写规则行 ${spec.eventCode} orderSeq=${rulePlan.orderSeq}`, existing ? 'PUT' : 'POST', rulesPath, null,
          error instanceof Error ? error.message : String(error))
      }
    }
  }
  const after = await stablePlan(() => planEvt({ api, spec }))
  return { log, errors, residual: after.residual, after }
}

const CODE_RULE_PATH = '/hpfm/v1/0/code-rule'
const CODE_DIST_PATH = '/hpfm/v1/0/code-rule-dist'
const CODE_DETAIL_PATH = '/hpfm/v1/0/code-rule-detail'
const CODE_HEAD_SYNC_FIELDS = ['ruleName', 'description']
const CODE_DIST_SYNC_FIELDS = ['enabledFlag', 'description']
const CODE_DETAIL_SYNC_FIELDS = [
  'fieldType', 'fieldValue', 'dateMask', 'resetFrequency',
  'seqLength', 'startValue', 'encryptedFlag',
]
const CODE_INT_FIELDS = new Set(['enabledFlag', 'orderSeq', 'seqLength', 'startValue', 'encryptedFlag'])

function normCodeValue(field, value) {
  const text = norm(value)
  if (text === '') return ''
  if (CODE_INT_FIELDS.has(field)) {
    const parsed = Number(text)
    return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : text
  }
  return text
}

function pickCodeFields(row, fields, { forBody = false } = {}) {
  const out = {}
  for (const field of fields) {
    if (!forBody) {
      out[field] = normCodeValue(field, row?.[field])
      continue
    }
    const text = norm(row?.[field])
    if (text === '') out[field] = null
    else if (CODE_INT_FIELDS.has(field) && Number.isFinite(Number(text))) out[field] = Math.trunc(Number(text))
    else out[field] = text
  }
  return out
}

/** 校验编码规则规格：ruleCode → 层级 levelCode+levelValue → 规则段 orderSeq 三级键。 */
export function normalizeCodeSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('编码规则规格必须是 JSON 对象')
  const allowed = ['kind', 'ruleCode', 'ruleName', 'description', 'ruleLevel', 'dists', 'levels']
  const unknown = Object.keys(raw).filter((key) => !allowed.includes(key))
  if (unknown.length) throw new Error(`编码规则规格含未知字段：${unknown.join('、')}`)
  const ruleCode = norm(raw.ruleCode)
  const ruleName = norm(raw.ruleName)
  if (!ruleCode) throw new Error('编码规则规格缺必填字段 ruleCode')
  if (!ruleName) throw new Error(`编码规则 ${ruleCode} 缺必填字段 ruleName`)
  const rawDists = raw.dists ?? raw.levels ?? []
  if (!Array.isArray(rawDists) || rawDists.length === 0) throw new Error(`编码规则 ${ruleCode} 需要 dists（层级数组）`)
  const seenDist = new Set()
  const dists = rawDists.map((dist, distIndex) => {
    if (!dist || typeof dist !== 'object' || Array.isArray(dist)) throw new Error(`编码规则 ${ruleCode} dists[${distIndex}] 必须是对象`)
    const badDist = Object.keys(dist).filter((key) => !['levelCode', 'levelValue', 'enabledFlag', 'description', 'details', 'segments'].includes(key))
    if (badDist.length) throw new Error(`编码规则 ${ruleCode} dists[${distIndex}] 含未知字段：${badDist.join('、')}`)
    const levelCode = norm(dist.levelCode)
    if (!levelCode) throw new Error(`编码规则 ${ruleCode} dists[${distIndex}] 缺 levelCode`)
    const levelValue = norm(dist.levelValue) || (levelCode === 'GLOBAL' ? 'GLOBAL' : '')
    const key = `${levelCode}|${levelValue}`
    if (seenDist.has(key)) throw new Error(`编码规则 ${ruleCode} 的层级重复：${key}`)
    seenDist.add(key)
    const rawDetails = dist.details ?? dist.segments ?? []
    if (!Array.isArray(rawDetails)) throw new Error(`编码规则 ${ruleCode} ${key} 的 details 必须是数组`)
    const seenSeq = new Set()
    const details = rawDetails.map((detail, detailIndex) => {
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
        throw new Error(`编码规则 ${ruleCode} ${key} details[${detailIndex}] 必须是对象`)
      }
      const badDetail = Object.keys(detail).filter((field) => field !== 'orderSeq' && !CODE_DETAIL_SYNC_FIELDS.includes(field))
      if (badDetail.length) throw new Error(`编码规则 ${ruleCode} ${key} details[${detailIndex}] 含未知字段：${badDetail.join('、')}`)
      const orderSeq = Number(detail.orderSeq)
      if (!Number.isFinite(orderSeq)) throw new Error(`编码规则 ${ruleCode} ${key} details[${detailIndex}] 缺数字 orderSeq`)
      if (seenSeq.has(orderSeq)) throw new Error(`编码规则 ${ruleCode} ${key} 的规则段 orderSeq 重复：${orderSeq}`)
      seenSeq.add(orderSeq)
      if (!norm(detail.fieldType)) throw new Error(`编码规则 ${ruleCode} ${key} 段 orderSeq=${orderSeq} 缺 fieldType`)
      return {
        orderSeq,
        ...pickCodeFields(detail, CODE_DETAIL_SYNC_FIELDS),
      }
    })
    return {
      levelCode,
      levelValue,
      ...pickCodeFields({ enabledFlag: dist.enabledFlag === undefined ? 1 : dist.enabledFlag, description: dist.description ?? null }, CODE_DIST_SYNC_FIELDS),
      details,
    }
  })
  return {
    ruleCode,
    ruleName,
    description: norm(raw.description) || null,
    ruleLevel: norm(raw.ruleLevel).toUpperCase() || null,
    dists,
  }
}

function unwrapCodeDistPage(detail) {
  const raw = detail?.codeRuleDistDTOList
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') {
    const rows = Array.isArray(raw.content) ? raw.content : []
    const total = raw.totalElements
    if (total !== undefined && total !== null && Number(total) > rows.length) {
      throw new Error(`编码规则层级被分页截断（total=${total} 实得 ${rows.length}），请人工处理`)
    }
    return rows
  }
  return []
}

function distKey(row) {
  return `${norm(row?.levelCode)}|${norm(row?.levelValue)}`
}

async function fetchCodeRuleDetail(api, encRuleId) {
  return api('GET', `${CODE_RULE_PATH}/${encodeURIComponent(String(encRuleId))}`)
}

async function fetchCodeDistDetails(api, encDistId) {
  const resp = await api('GET', `${CODE_DETAIL_PATH}/${encodeURIComponent(String(encDistId))}`)
  return Array.isArray(resp?.codeRuleDetailDTOList) ? resp.codeRuleDetailDTOList : []
}

async function fetchCodeCurrent(api, ruleCode) {
  const rows = await paged(api, CODE_RULE_PATH, { pageSize: 500 })
  const listRow = rows.find((row) => norm(row.ruleCode) === ruleCode)
  if (!listRow) return null
  const detail = norm(listRow.ruleId)
    ? await api('GET', `${CODE_RULE_PATH}/${encodeURIComponent(norm(listRow.ruleId))}`).catch(() => null)
    : null
  const header = { ...listRow, ...(detail ?? {}) }
  const distRows = unwrapCodeDistPage(header)
  delete header.codeRuleDistDTOList
  const dists = new Map()
  for (const distRow of distRows) {
    const encDistId = norm(distRow.ruleDistId)
    const details = encDistId ? await fetchCodeDistDetails(api, encDistId).catch(() => []) : []
    dists.set(distKey(distRow), { dist: distRow, details })
  }
  return { header, dists }
}

/** 三级对比编码规则（不写）；层级分页截断、ruleLevel 不一致直接报错，运行态字段不参与对比。 */
export async function planCode({ api, spec }) {
  const current = await fetchCodeCurrent(api, spec.ruleCode)
  if (current && norm(current.header.tenantId) && norm(current.header.tenantId) !== '0') {
    throw new Error(`目标环境编码规则 ${spec.ruleCode} 的 tenantId=${norm(current.header.tenantId)}，当前仅支持租户 0`)
  }
  if (current && spec.ruleLevel && norm(current.header.ruleLevel) && norm(current.header.ruleLevel).toUpperCase() !== spec.ruleLevel) {
    throw new Error(`编码规则 ${spec.ruleCode} 两端 ruleLevel 不一致（规格 ${spec.ruleLevel} / 目标 ${norm(current.header.ruleLevel)}），结构性差异请人工处理`)
  }
  const headChanges = current
    ? fieldChanges(spec, current.header, CODE_HEAD_SYNC_FIELDS, (field, value) => normCodeValue(field, value))
    : null
  const distPlans = []
  let residual = !current || Object.keys(headChanges ?? {}).length ? 1 : 0
  for (const wanted of spec.dists) {
    const key = `${wanted.levelCode}|${wanted.levelValue}`
    const found = current?.dists.get(key) ?? null
    const distChanges = found
      ? fieldChanges(wanted, found.dist, CODE_DIST_SYNC_FIELDS, (field, value) => normCodeValue(field, value))
      : null
    const existingDetails = new Map()
    for (const detail of found?.details ?? []) existingDetails.set(Number(detail.orderSeq), detail)
    const detailPlans = []
    let detailDirty = 0
    for (const detail of wanted.details) {
      const existing = existingDetails.get(detail.orderSeq)
      if (!existing) {
        detailPlans.push({ orderSeq: detail.orderSeq, action: 'create', row: detail, existing: null, changes: null })
        detailDirty += 1
        continue
      }
      const changes = fieldChanges(detail, existing, CODE_DETAIL_SYNC_FIELDS, (field, value) => normCodeValue(field, value))
      if (Object.keys(changes).length) {
        detailPlans.push({ orderSeq: detail.orderSeq, action: 'update', row: detail, existing, changes })
        detailDirty += 1
      } else {
        detailPlans.push({ orderSeq: detail.orderSeq, action: 'same', row: detail, existing, changes: null })
      }
    }
    const wantedSeqs = new Set(wanted.details.map((row) => row.orderSeq))
    const extras = (found?.details ?? []).filter((row) => !wantedSeqs.has(Number(row.orderSeq)))
    const distAction = !found ? 'create' : (Object.keys(distChanges).length || detailDirty ? 'update' : 'same')
    residual += (!found || Object.keys(distChanges).length ? 1 : 0) + detailDirty
    distPlans.push({
      levelCode: wanted.levelCode,
      levelValue: wanted.levelValue,
      action: distAction,
      changes: distChanges,
      detailPlans,
      extras,
    })
  }
  return {
    kind: 'code',
    ruleCode: spec.ruleCode,
    ruleName: spec.ruleName,
    header: {
      action: !current ? 'create' : Object.keys(headChanges ?? {}).length ? 'update' : 'same',
      changes: headChanges,
      ruleId: current?.header?.ruleId ?? null,
    },
    dists: distPlans,
    residual,
  }
}

/** 三级写编码规则后回读残差；新建头会自动生成 GLOBAL 层级，这里回读后对齐其同步字段。 */
export async function applyCode({ api, spec, plan }) {
  const log = []
  const errors = []
  const record = (action, method, path, body, error) => {
    log.push({ action, method, path, body, ok: !error, error: error ? String(error) : '' })
    if (error) errors.push(`${action}：${error}`)
  }
  let encRuleId = null
  try {
    const current = await fetchCodeCurrent(api, spec.ruleCode)
    let body
    if (!current) {
      body = { ruleCode: spec.ruleCode, tenantId: 0, ...pickCodeFields(spec, CODE_HEAD_SYNC_FIELDS, { forBody: true }) }
      record('新建编码规则头', 'POST', CODE_RULE_PATH, body)
      await api('POST', CODE_RULE_PATH, body)
    } else if (Object.keys(plan.header.changes ?? {}).length) {
      body = { ...current.header, ...pickCodeFields(spec, CODE_HEAD_SYNC_FIELDS, { forBody: true }), ruleCode: spec.ruleCode }
      record('更新编码规则头', 'POST', CODE_RULE_PATH, body)
      await api('POST', CODE_RULE_PATH, body)
    }
  } catch (error) {
    record('写入编码规则头', 'POST', CODE_RULE_PATH, null, error instanceof Error ? error.message : String(error))
  }
  const fresh = await fetchCodeCurrent(api, spec.ruleCode)
  encRuleId = norm(fresh?.header?.ruleId)
  if (!encRuleId) {
    record('写编码规则层级', 'POST', CODE_DIST_PATH, null, '回读不到编码规则 ruleId，层级与规则段未写')
  } else {
    for (const distPlan of plan.dists.filter((row) => row.action !== 'same')) {
      const key = `${distPlan.levelCode}|${distPlan.levelValue}`
      try {
        const wanted = spec.dists.find((row) => `${row.levelCode}|${row.levelValue}` === key)
        const freshNow = await fetchCodeCurrent(api, spec.ruleCode)
        let existing = freshNow?.dists?.get(key) ?? null
        if (!existing) {
          const distBody = {
            ruleId: encRuleId,
            levelCode: distPlan.levelCode,
            levelValue: distPlan.levelValue,
            levelCodeName: distPlan.levelCode,
            tenantId: 0,
            ...pickCodeFields(wanted, CODE_DIST_SYNC_FIELDS, { forBody: true }),
          }
          record(`新建编码规则层级 ${spec.ruleCode} ${key}`, 'POST', CODE_DIST_PATH, distBody)
          await api('POST', CODE_DIST_PATH, distBody).catch((error) => {
            record(`新建编码规则层级 ${spec.ruleCode} ${key}`, 'POST', CODE_DIST_PATH, distBody, error instanceof Error ? error.message : String(error))
          })
          const again = await fetchCodeCurrent(api, spec.ruleCode)
          existing = again?.dists?.get(key) ?? null
        }
        if (existing) {
          const distChanges = fieldChanges(wanted, existing.dist, CODE_DIST_SYNC_FIELDS,
            (field, value) => normCodeValue(field, value))
          if (Object.keys(distChanges).length) {
            const alignBody = {
              ...existing.dist,
              ...pickCodeFields(wanted, CODE_DIST_SYNC_FIELDS, { forBody: true }),
            }
            delete alignBody.details
            record(`对齐编码规则层级 ${spec.ruleCode} ${key}`, 'POST', CODE_DIST_PATH, alignBody)
            await api('POST', CODE_DIST_PATH, alignBody)
          }
        }
        if (!existing) {
          record(`写编码规则层级 ${spec.ruleCode} ${key}`, 'POST', CODE_DIST_PATH, null, '拿不到层级 ruleDistId，规则段未写')
          continue
        }
        const encDistId = norm(existing.dist.ruleDistId)
        if (!encDistId) {
          record(`写编码规则段 ${spec.ruleCode} ${key}`, 'POST', CODE_DETAIL_PATH, null, '拿不到层级 ruleDistId，规则段未写')
          continue
        }
        const latestDetails = existing.details?.length
          ? existing.details
          : await fetchCodeDistDetails(api, encDistId).catch(() => [])
        const detailIndex = new Map(latestDetails.map((row) => [Number(row.orderSeq), row]))
        for (const detailPlan of distPlan.detailPlans.filter((row) => row.action !== 'same')) {
          const wantedDetail = detailPlan.row
          const targetDetail = detailIndex.get(detailPlan.orderSeq)
          const detailBody = targetDetail
            ? { ...targetDetail, ...pickCodeFields(wantedDetail, CODE_DETAIL_SYNC_FIELDS, { forBody: true }), orderSeq: detailPlan.orderSeq }
            : {
                ruleDistId: encDistId,
                orderSeq: detailPlan.orderSeq,
                tenantId: 0,
                ...pickCodeFields(wantedDetail, CODE_DETAIL_SYNC_FIELDS, { forBody: true }),
              }
          record(`${targetDetail ? '更新' : '新建'}编码规则段 ${spec.ruleCode} ${key} #${detailPlan.orderSeq}`, 'POST', CODE_DETAIL_PATH, detailBody)
          await api('POST', CODE_DETAIL_PATH, detailBody)
        }
      } catch (error) {
        record(`写入编码规则层级 ${spec.ruleCode} ${key}`, 'POST', CODE_DIST_PATH, null,
          error instanceof Error ? error.message : String(error))
      }
    }
  }
  const after = await stablePlan(() => planCode({ api, spec }))
  return { log, errors, residual: after.residual, after }
}

/** 差异清单的文本版：工具结果与快照报告共用一份，别两处各写一套。 */
export function renderPlanReport({ env, org, site, plans, errors = [], executed = false, residual = null, log = [] }) {
  const lines = [`# 种子数据落地报告`, '']
  lines.push(`- 运行时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
  lines.push(`- 目标环境：${env?.name ?? '-'}（${env?.baseUrl ?? '-'}）`)
  lines.push(`- 接口前缀：${plans[0]?.prefix ?? prefixPath(org, site)}；阶段：${executed ? '已执行并回读' : '仅对比，未写'}`)
  lines.push('')
  for (const plan of plans) {
    if (plan.kind === 'imp') {
      const headerText = plan.header.action === 'create'
        ? '新建'
        : plan.header.action === 'same' ? '一致' : `更新（${Object.keys(plan.header.changes ?? {}).join('、')}）`
      lines.push(`## 导入模板 ${plan.templateCode}　${plan.templateName}`)
      lines.push(`- 模板头：${headerText}${plan.id ? `（id ${plan.id}）` : ''}`)
      for (const target of plan.targets) {
        const targetText = target.action === 'create'
          ? '新建'
          : target.action === 'same' ? '一致' : `更新（${Object.keys(target.changes ?? {}).join('、')}）`
        lines.push(`- Sheet${target.sheetIndex}（${target.sheetName}）：${targetText}；`
          + `列 新建 ${target.lines.create.length}、更新 ${target.lines.update.length}、一致 ${target.lines.same}、`
          + `目标多出 ${target.lines.extras.length}（只报告不删）`)
        if (target.lines.create.length) {
          lines.push(`  - 待新建列：${target.lines.create.map((row) => `${row.columnIndex}:${row.columnCode}`).join('、')}`)
        }
        if (target.lines.update.length) {
          lines.push(`  - 待更新列：${target.lines.update.map((row) => `${row.columnIndex}:${row.row.columnCode}(${Object.keys(row.changes).join('/')})`).join('、')}`)
        }
        if (target.lines.extras.length) {
          lines.push(`  - 目标多出列：${target.lines.extras.map((row) => `${row.columnIndex}:${row.columnCode}`).join('、')}`)
        }
      }
      continue
    }
    if (plan.kind === 'job') {
      const actionText = plan.action === 'create' ? '新建' : plan.action === 'same' ? '一致' : `更新（${Object.keys(plan.changes ?? {}).join('、')}）`
      lines.push(`## 调度任务 ${plan.jobCode}　${plan.jobName}`)
      lines.push(`- 任务：${actionText}；执行器 ${plan.executorCode}`)
      if (plan.hasCron) lines.push('- 注意：任务带 jobCron，落库后到点会执行')
      for (const [field, change] of Object.entries(plan.changes ?? {})) {
        lines.push(`  - ${field}：${change.spec || '（空）'} ← ${change.tgt || '（空）'}`)
      }
      lines.push(`- 残差：${plan.residual}`)
      continue
    }
    if (plan.kind === 'param') {
      const actionText = plan.action === 'create' ? '新建' : plan.action === 'same' ? '一致' : `更新（${Object.keys(plan.changes ?? {}).join('、')}）`
      lines.push(`## 系统参数 ${plan.parameterCode}　${plan.parameterName}`)
      lines.push(`- 参数定义：${actionText}`)
      if (plan.values?.length) {
        lines.push(`- 参数值：新建 ${plan.values.filter((row) => row.action === 'create').length}、`
          + `更新 ${plan.values.filter((row) => row.action === 'update').length}、一致 ${plan.values.filter((row) => row.action === 'same').length}`)
        for (const row of plan.values.filter((item) => item.action !== 'same')) {
          lines.push(`  - ${row.levelCode}/${row.levelValue}：${row.action === 'create' ? '新建' : '更新'}为 ${row.valueCode}`)
        }
      }
      lines.push(`- 残差：${plan.residual}`)
      continue
    }
    if (plan.kind === 'evt') {
      const headText = plan.header.action === 'create' ? '新建' : plan.header.action === 'same' ? '一致' : `更新（${Object.keys(plan.header.changes ?? {}).join('、')}）`
      const creates = plan.rulePlans.filter((row) => row.action === 'create')
      const updates = plan.rulePlans.filter((row) => row.action === 'update')
      const same = plan.rulePlans.filter((row) => row.action === 'same')
      lines.push(`## 事件规则 ${plan.eventCode}　${plan.eventDescription}`)
      lines.push(`- 事件头：${headText}`)
      lines.push(`- 规则行：新建 ${creates.length}、更新 ${updates.length}、一致 ${same.length}、目标多出 ${plan.extras.length}（只报告不删）`)
      if (creates.length) lines.push(`  - 待新建：orderSeq ${creates.map((row) => row.orderSeq).join('、')}`)
      if (updates.length) lines.push(`  - 待更新：${updates.map((row) => `orderSeq ${row.orderSeq}(${Object.keys(row.changes).join('/')})`).join('、')}`)
      lines.push(`- 残差：${plan.residual}`)
      continue
    }
    if (plan.kind === 'code') {
      const headText = plan.header.action === 'create' ? '新建' : plan.header.action === 'same' ? '一致' : `更新（${Object.keys(plan.header.changes ?? {}).join('、')}）`
      lines.push(`## 编码规则 ${plan.ruleCode}　${plan.ruleName}`)
      lines.push(`- 规则头：${headText}`)
      for (const dist of plan.dists) {
        const distText = dist.action === 'create' ? '新建' : dist.action === 'same' ? '一致' : '更新'
        const creates = dist.detailPlans.filter((row) => row.action === 'create')
        const updates = dist.detailPlans.filter((row) => row.action === 'update')
        const same = dist.detailPlans.filter((row) => row.action === 'same')
        lines.push(`- 层级 ${dist.levelCode}/${dist.levelValue}：${distText}；规则段 新建 ${creates.length}、更新 ${updates.length}、一致 ${same.length}、目标多出 ${dist.extras.length}（只报告不删）`)
        if (creates.length) lines.push(`  - 待新建段：orderSeq ${creates.map((row) => row.orderSeq).join('、')}`)
        if (updates.length) lines.push(`  - 待更新段：${updates.map((row) => `orderSeq ${row.orderSeq}(${Object.keys(row.changes).join('/')})`).join('、')}`)
      }
      lines.push(`- 残差：${plan.residual}`)
      continue
    }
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
