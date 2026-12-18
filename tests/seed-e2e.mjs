/**
 * 种子数据端到端自测：本地假 HFINS 网关 + 插件 HTTP 路由，真跑 plan → apply → 回读。
 *
 * <p>验证：① 种子去处取自「测试环境」登记；② plan 不写数据；③ apply 幂等且残差归零；
 * ④ 目标环境多出来的明细/列只报告不删；⑤ 结构化种子数据包覆盖值集（lov）与导入模板（imp），
 * 并覆盖带网关前缀的地址（token 地址不能用 new URL('/...', base) 丢前缀）。</p>
 *
 * 用法：node tests/seed-e2e.mjs
 *
 * @author shutong.liu@hand-china.com
 */
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, readdir, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = await mkdtemp(join(tmpdir(), 'dsh-choerodon-seed-'))
process.env.DSH_HOME = home

const store = { header: null, values: [] }
let nextId = 1000

const imp = { headers: [], linesByTarget: new Map(), nextId: 7000 }
const jobStore = {
  jobs: [],
  executors: [{ executorCode: 'DEMO_EXECUTOR', executorId: '=EXECUTOR==', objectVersionNumber: 1 }],
  nextId: 1,
}
const paramStore = { defs: [], values: [], nextId: 1 }
const evtStore = { events: [], nextId: 1 }
const codeStore = { rules: [], nextId: 1 }
const nextImpId = (prefix) => `=${prefix}${(imp.nextId += 1)}==`
const impRow = (header) => {
  const { _targets: targets, ...rest } = header
  return rest
}

const json = (res, code, payload) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

const readJson = async (req) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

const gateway = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname.startsWith('/gtw') ? url.pathname.slice(4) : url.pathname
  if (path === '/oauth/oauth/token') return json(res, 200, { access_token: 'stub-token', expires_in: 3600 })
  if (path === '/hpfm/v1/0/lov-headers' && req.method === 'GET') {
    const code = (url.searchParams.get('lovCode') ?? '').toUpperCase()
    const hit = store.header && store.header.lovCode.toUpperCase().includes(code) ? [store.header] : []
    return json(res, 200, { content: hit, totalElements: hit.length })
  }
  if (/^\/hpfm\/v1\/0\/lov-headers\/\d+\/values$/.test(path) && req.method === 'GET') {
    const page = Number(url.searchParams.get('page') ?? 0)
    return json(res, 200, { content: page === 0 ? store.values : [], totalElements: store.values.length })
  }
  if (/^\/hpfm\/v1\/0\/lov-headers\/\d+$/.test(path) && req.method === 'GET') {
    return store.header ? json(res, 200, store.header) : json(res, 404, { failed: true, message: '没有这个值集' })
  }
  if (path === '/hpfm/v1/0/lov-headers' && req.method === 'POST') {
    const body = await readJson(req)
    if (store.header) return json(res, 200, { failed: true, message: 'lovCode 已存在（duplicate）' })
    store.header = { ...body, lovId: nextId += 1, objectVersionNumber: 1 }
    return json(res, 200, store.header)
  }
  if (path === '/hpfm/v1/0/lov-headers' && req.method === 'PUT') {
    const body = await readJson(req)
    store.header = { ...body, lovId: store.header?.lovId ?? (nextId += 1), objectVersionNumber: (store.header?.objectVersionNumber ?? 0) + 1 }
    return json(res, 200, store.header)
  }
  if (path === '/hpfm/v1/0/lov-values' && req.method === 'POST') {
    const body = await readJson(req)
    const row = { ...body, lovValueId: nextId += 1, objectVersionNumber: 1 }
    store.values.push(row)
    return json(res, 200, row)
  }
  if (path === '/hpfm/v1/0/lov-values' && req.method === 'PUT') {
    const body = await readJson(req)
    const at = store.values.findIndex((row) => row.value === body.value)
    if (at < 0) return json(res, 200, { failed: true, message: '没有这个值' })
    store.values[at] = { ...body, objectVersionNumber: (store.values[at].objectVersionNumber ?? 0) + 1 }
    return json(res, 200, store.values[at])
  }
  if (path === '/himp/v1/template-headers' && req.method === 'GET') {
    const code = (url.searchParams.get('templateCode') ?? '').toUpperCase()
    const hit = imp.headers.filter((row) => row.templateCode.toUpperCase().includes(code))
    return json(res, 200, { content: hit.map(impRow), totalElements: hit.length })
  }
  if (path.startsWith('/himp/v1/template-headers/') && req.method === 'GET') {
    const encId = decodeURIComponent(path.slice('/himp/v1/template-headers/'.length))
    const header = imp.headers.find((row) => row.id === encId)
    if (!header) return json(res, 404, { failed: true, message: '没有这个模板' })
    return json(res, 200, {
      ...impRow(header),
      templateTargetList: header._targets.map((target) => ({ ...target, headerId: header.id })),
    })
  }
  if (path === '/himp/v1/template-headers' && req.method === 'POST') {
    const body = await readJson(req)
    if (imp.headers.some((row) => row.templateCode === body.templateCode)) {
      return json(res, 200, { failed: true, message: 'templateCode 已存在（duplicate）' })
    }
    const header = {
      ...body,
      id: nextImpId('h'),
      objectVersionNumber: 1,
      _targets: (body.templateTargetList ?? []).map((target) => ({
        ...target,
        id: nextImpId('t'),
        objectVersionNumber: 1,
      })),
    }
    delete header.templateTargetList
    imp.headers.push(header)
    return json(res, 200, impRow(header))
  }
  if (path === '/himp/v1/template-headers' && req.method === 'PUT') {
    const body = await readJson(req)
    const header = imp.headers.find((row) => row.templateCode === body.templateCode)
    if (!header) return json(res, 404, { failed: true, message: '没有这个模板' })
    for (const [key, value] of Object.entries(body)) {
      if (key === 'templateTargetList' || key === 'id' || key === '_targets') continue
      header[key] = value
    }
    const incoming = body.templateTargetList ?? []
    const merged = []
    for (const target of incoming) {
      const existing = header._targets.find((row) => row.sheetIndex === target.sheetIndex)
      if (existing) {
        Object.assign(existing, { ...target, id: existing.id, objectVersionNumber: (existing.objectVersionNumber ?? 0) + 1 })
        merged.push(existing)
      } else {
        merged.push({ ...target, id: nextImpId('t'), objectVersionNumber: 1 })
      }
    }
    for (const target of header._targets) {
      if (!incoming.some((row) => row.sheetIndex === target.sheetIndex)) merged.push(target)
    }
    header._targets = merged
    header.objectVersionNumber = (header.objectVersionNumber ?? 0) + 1
    return json(res, 200, impRow(header))
  }
  if (path === '/himp/v1/template-lines' && req.method === 'GET') {
    const targetId = url.searchParams.get('targetId') ?? ''
    const rows = imp.linesByTarget.get(targetId) ?? []
    const page = Number(url.searchParams.get('page') ?? 0)
    return json(res, 200, { content: page === 0 ? rows : [], totalElements: rows.length })
  }
  if (path === '/himp/v1/template-lines' && req.method === 'POST') {
    const body = await readJson(req)
    if (!imp.linesByTarget.has(body.targetId)) imp.linesByTarget.set(body.targetId, [])
    const row = { ...body, id: nextImpId('l'), objectVersionNumber: 1 }
    imp.linesByTarget.get(body.targetId).push(row)
    return json(res, 200, row)
  }
  if (path === '/himp/v1/template-lines' && req.method === 'PUT') {
    const body = await readJson(req)
    const rows = imp.linesByTarget.get(body.targetId) ?? []
    const at = rows.findIndex((row) => row.columnIndex === body.columnIndex)
    if (at < 0) return json(res, 200, { failed: true, message: '没有这个列' })
    rows[at] = { ...body, id: rows[at].id, objectVersionNumber: (rows[at].objectVersionNumber ?? 0) + 1 }
    return json(res, 200, rows[at])
  }
  if (path === '/hsdr/v1/executors' && req.method === 'GET') {
    return json(res, 200, { content: jobStore.executors, totalElements: jobStore.executors.length })
  }
  if (path === '/hsdr/v1/job-info' && req.method === 'GET') {
    return json(res, 200, { content: jobStore.jobs.map((row) => ({ ...row })), totalElements: jobStore.jobs.length })
  }
  if (path.startsWith('/hsdr/v1/job-info/') && req.method === 'GET') {
    const encId = decodeURIComponent(path.slice('/hsdr/v1/job-info/'.length))
    const job = jobStore.jobs.find((row) => row.jobId === encId)
    return job ? json(res, 200, job) : json(res, 404, { failed: true, message: '没有这个任务' })
  }
  if (path === '/hsdr/v1/job-info' && req.method === 'POST') {
    const body = await readJson(req)
    if (jobStore.jobs.some((row) => row.jobCode === body.jobCode)) return json(res, 200, { failed: true, message: 'jobCode 已存在' })
    const row = { ...body, jobId: `=job${jobStore.nextId++}==`, objectVersionNumber: 1, jobStatus: 'NORMAL' }
    jobStore.jobs.push(row)
    return json(res, 200, row)
  }
  if (path === '/hsdr/v1/job-info' && req.method === 'PUT') {
    const body = await readJson(req)
    const at = jobStore.jobs.findIndex((row) => row.jobCode === body.jobCode)
    if (at < 0) return json(res, 404, { failed: true, message: '没有这个任务' })
    jobStore.jobs[at] = { ...jobStore.jobs[at], ...body, objectVersionNumber: jobStore.jobs[at].objectVersionNumber + 1 }
    return json(res, 200, jobStore.jobs[at])
  }
  if (/^\/hfbs\/v1\/\d+\/parameters$/.test(path) && req.method === 'GET') {
    const code = url.searchParams.get('parameterCode') ?? ''
    const hit = paramStore.defs.filter((row) => !code || row.parameterCode.includes(code))
    return json(res, 200, { content: hit, totalElements: hit.length })
  }
  if (/^\/hfbs\/v1\/\d+\/parameters$/.test(path) && req.method === 'POST') {
    const body = await readJson(req)
    let current = body.parameterId ? paramStore.defs.find((row) => row.parameterId === body.parameterId) : null
    if (!current) current = paramStore.defs.find((row) => row.parameterCode === body.parameterCode)
    if (current) {
      Object.assign(current, body, { parameterId: current.parameterId, objectVersionNumber: current.objectVersionNumber + 1 })
      return json(res, 200, current)
    }
    const created = { ...body, parameterId: `=param${paramStore.nextId++}==`, objectVersionNumber: 1 }
    paramStore.defs.push(created)
    if (created.defaultValueCode) {
      paramStore.values.push({
        parameterCode: created.parameterCode, levelCode: 'SYSTEM', levelValue: '1', valueCode: created.defaultValueCode,
        valueName: created.defaultValueCode, parameterType: created.parameterType, paramValueSource: created.paramValueSource,
        tenantId: created.tenantId ?? 0, parameterValueId: `=pv${paramStore.nextId++}==`, objectVersionNumber: 1,
      })
    }
    return json(res, 200, created)
  }
  if (/^\/hfbs\/v1\/\d+\/parameter-value$/.test(path) && req.method === 'GET') {
    const code = url.searchParams.get('parameterCode')
    const levelCode = url.searchParams.get('levelCode')
    const levelValue = url.searchParams.get('levelValue')
    if (!code || !levelCode || !levelValue) {
      return json(res, 200, { failed: true, message: '参数值查询必须带 parameterCode+levelCode+levelValue' })
    }
    const hit = paramStore.values.filter((row) => row.parameterCode === code
      && row.levelCode === levelCode && row.levelValue === levelValue)
    return json(res, 200, { content: hit, totalElements: hit.length })
  }
  if (/^\/hfbs\/v1\/\d+\/parameter-value$/.test(path) && req.method === 'POST') {
    const body = await readJson(req)
    if (!Array.isArray(body)) return json(res, 200, { failed: true, message: 'parameter-value POST 只收 JSON 数组' })
    const saved = []
    for (const item of body) {
      let row = item.parameterValueId
        ? paramStore.values.find((value) => value.parameterValueId === item.parameterValueId)
        : paramStore.values.find((value) => value.parameterCode === item.parameterCode
          && value.levelCode === item.levelCode && value.levelValue === item.levelValue)
      if (row) {
        Object.assign(row, item, { objectVersionNumber: (row.objectVersionNumber ?? 0) + 1 })
      } else {
        row = { ...item, parameterValueId: `=pv${paramStore.nextId++}==`, objectVersionNumber: 1 }
        paramStore.values.push(row)
      }
      saved.push(row)
    }
    return json(res, 200, saved)
  }
  if (path === '/hpfm/v1/0/events' && req.method === 'GET') {
    const code = url.searchParams.get('eventCode') ?? ''
    const hit = evtStore.events.filter((evt) => !code || evt.header.eventCode.includes(code))
    return json(res, 200, { content: hit.map((evt) => ({ ...evt.header, eventId: evt.id })), totalElements: hit.length })
  }
  if (path.startsWith('/hpfm/v1/0/events/') && path.endsWith('/rules') && (req.method === 'POST' || req.method === 'PUT')) {
    const encId = decodeURIComponent(path.slice('/hpfm/v1/0/events/'.length, -'/rules'.length))
    const evt = evtStore.events.find((row) => row.id === encId)
    if (!evt) return json(res, 404, { failed: true, message: '没有这个事件' })
    const body = await readJson(req)
    if (req.method === 'POST') {
      if (evt.rules.some((row) => Number(row.orderSeq) === Number(body.orderSeq))) {
        return json(res, 200, { failed: true, message: 'orderSeq 已存在' })
      }
      const row = { ...body, eventRuleId: `=rule${evtStore.nextId++}==`, objectVersionNumber: 1 }
      evt.rules.push(row)
      return json(res, 200, row)
    }
    const at = evt.rules.findIndex((row) => Number(row.orderSeq) === Number(body.orderSeq))
    if (at < 0) return json(res, 200, { failed: true, message: '没有这个规则行' })
    evt.rules[at] = { ...evt.rules[at], ...body, objectVersionNumber: (evt.rules[at].objectVersionNumber ?? 0) + 1 }
    return json(res, 200, evt.rules[at])
  }
  if (path.startsWith('/hpfm/v1/0/events/') && req.method === 'GET') {
    const encId = decodeURIComponent(path.slice('/hpfm/v1/0/events/'.length))
    const evt = evtStore.events.find((row) => row.id === encId)
    if (!evt) return json(res, 404, { failed: true, message: '没有这个事件' })
    return json(res, 200, { ...evt.header, eventId: evt.id, ruleList: evt.rules })
  }
  if (path === '/hpfm/v1/0/events' && req.method === 'POST') {
    const body = await readJson(req)
    if (evtStore.events.some((evt) => evt.header.eventCode === body.eventCode)) {
      return json(res, 200, { failed: true, message: 'eventCode 已存在' })
    }
    const id = `=evt${evtStore.nextId++}==`
    const evt = { id, header: { ...body, eventId: id, objectVersionNumber: 1 }, rules: [] }
    evtStore.events.push(evt)
    return json(res, 200, evt.header)
  }
  if (path === '/hpfm/v1/0/events' && req.method === 'PUT') {
    const body = await readJson(req)
    const evt = evtStore.events.find((row) => row.header.eventCode === body.eventCode || row.id === body.eventId)
    if (!evt) return json(res, 404, { failed: true, message: '没有这个事件' })
    evt.header = { ...evt.header, ...body, eventId: evt.id, objectVersionNumber: (evt.header.objectVersionNumber ?? 0) + 1 }
    return json(res, 200, evt.header)
  }
  if (path === '/hpfm/v1/0/code-rule' && req.method === 'GET') {
    return json(res, 200, {
      content: codeStore.rules.map((rule) => ({ ...rule.header, ruleId: rule.id })),
      totalElements: codeStore.rules.length,
    })
  }
  if (path === '/hpfm/v1/0/code-rule' && req.method === 'POST') {
    const body = await readJson(req)
    const rule = body.ruleId
      ? codeStore.rules.find((row) => row.id === body.ruleId)
      : codeStore.rules.find((row) => row.header.ruleCode === body.ruleCode)
    if (rule) {
      rule.header = { ...rule.header, ...body, ruleId: rule.id, objectVersionNumber: (rule.header.objectVersionNumber ?? 0) + 1 }
      return json(res, 200, { ...rule.header, ruleId: rule.id })
    }
    const id = `=code${codeStore.nextId++}==`
    const distId = `=dist${codeStore.nextId++}==`
    const created = {
      id,
      header: { ...body, ruleId: id, objectVersionNumber: 1 },
      dists: [{
        ruleDistId: distId, ruleId: id, levelCode: 'GLOBAL', levelValue: 'GLOBAL', levelCodeName: 'GLOBAL',
        enabledFlag: 0, tenantId: 0, objectVersionNumber: 1, details: [],
      }],
    }
    codeStore.rules.push(created)
    return json(res, 200, { ...created.header, ruleId: id })
  }
  if (path.startsWith('/hpfm/v1/0/code-rule/') && req.method === 'GET') {
    const encId = decodeURIComponent(path.slice('/hpfm/v1/0/code-rule/'.length))
    const rule = codeStore.rules.find((row) => row.id === encId)
    if (!rule) return json(res, 404, { failed: true, message: '没有这个编码规则' })
    return json(res, 200, {
      ...rule.header,
      ruleId: rule.id,
      codeRuleDistDTOList: {
        content: rule.dists.map(({ details: _details, ...rest }) => rest),
        totalElements: rule.dists.length,
      },
    })
  }
  if (path === '/hpfm/v1/0/code-rule-dist' && req.method === 'POST') {
    const body = await readJson(req)
    const rule = codeStore.rules.find((row) => row.id === body.ruleId)
    if (!rule) return json(res, 404, { failed: true, message: '没有这个编码规则' })
    let dist = body.ruleDistId ? rule.dists.find((row) => row.ruleDistId === body.ruleDistId) : null
    if (!dist) {
      const existing = rule.dists.find((row) => row.levelCode === body.levelCode && row.levelValue === body.levelValue)
      if (existing) return json(res, 200, { failed: true, message: 'error.data_exists' })
      const { details: _details, ...cleanBody } = body
      const created = { ...cleanBody, ruleDistId: `=dist${codeStore.nextId++}==`, objectVersionNumber: 1 }
      rule.dists.push({ ...created, details: [] })
      return json(res, 200, created)
    }
    const { details: _details, ...cleanBody } = body
    Object.assign(dist, cleanBody, { ruleDistId: dist.ruleDistId, objectVersionNumber: (dist.objectVersionNumber ?? 0) + 1 })
    return json(res, 200, { ...dist, details: undefined })
  }
  if (path.startsWith('/hpfm/v1/0/code-rule-detail/') && req.method === 'GET') {
    const encDist = decodeURIComponent(path.slice('/hpfm/v1/0/code-rule-detail/'.length))
    const dist = codeStore.rules.flatMap((rule) => rule.dists).find((row) => row.ruleDistId === encDist)
    if (!dist) return json(res, 404, { failed: true, message: '没有这个层级' })
    return json(res, 200, { ...dist, codeRuleDetailDTOList: dist.details })
  }
  if (path === '/hpfm/v1/0/code-rule-detail' && req.method === 'POST') {
    const body = await readJson(req)
    const dist = codeStore.rules.flatMap((rule) => rule.dists).find((row) => row.ruleDistId === body.ruleDistId)
    if (!dist) return json(res, 404, { failed: true, message: '没有这个层级' })
    let detail = body.ruleDetailId ? dist.details.find((row) => row.ruleDetailId === body.ruleDetailId) : null
    if (!detail) detail = dist.details.find((row) => Number(row.orderSeq) === Number(body.orderSeq))
    if (detail) {
      Object.assign(detail, body, {
        ruleDetailId: detail.ruleDetailId,
        objectVersionNumber: (detail.objectVersionNumber ?? 0) + 1,
      })
      return json(res, 200, detail)
    }
    const created = { ...body, ruleDetailId: `=det${codeStore.nextId++}==`, objectVersionNumber: 1 }
    dist.details.push(created)
    return json(res, 200, created)
  }
  return json(res, 404, { failed: true, message: `stub 没有这条路由 ${req.method} ${path}` })
})

await new Promise((done) => gateway.listen(0, '127.0.0.1', done))
const baseUrl = `http://127.0.0.1:${gateway.address().port}/gtw`

const { apply } = await import('../index.js')
const tools = []
let handler = null
const ctx = {
  effect(factory) {
    const dispose = factory()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  on() {},
  get(name) {
    if (name === 'tools') return { register: (definition) => tools.push(definition) }
    return undefined
  },
  reflect: { get: () => undefined },
  webServer: {
    register(route) {
      if (route.path === '/choerodon') handler = route.handler
      return () => {}
    },
  },
}
apply(ctx, {})

/** 打一次插件自己的 HTTP 路由，返回解析后的 JSON。 */
const call = async (method, path, body) => {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = `/choerodon${path}`
  req.headers = { host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' }
  const outcome = await new Promise((done) => {
    const res = {
      statusCode: 200,
      headersSent: false,
      writeHead(code) { this.statusCode = code; this.headersSent = true },
      setHeader() {},
      end(payload) { done({ status: this.statusCode, payload: payload ? JSON.parse(payload) : null }) },
    }
    try { handler(req, res) } catch (error) { done({ status: 500, payload: { message: error.message } }) }
  })
  return outcome
}

let passed = 0
let failed = 0
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ok   ${name}`) }
  else { failed += 1; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

console.log('[1] 种子去处来自测试环境登记')
const saved = await call('POST', '/test-environments', {
  name: '本地假环境',
  baseUrl,
  authMode: 'password',
  username: 'u',
  password: 'p',
  organizationId: 0,
})
check('环境已保存', saved.status === 200 && Boolean(saved.payload?.item?.id), JSON.stringify(saved.payload))
const envId = saved.payload.item.id
check('organizationId 已回显', saved.payload.item.organizationId === 0)
check('明文密码不下发', saved.payload.item.password === undefined)

const targets = await call('GET', '/seed/targets')
check('值集种子去处能取到该环境', targets.payload?.items?.some((row) => row.id === envId && row.ready))
check('值得写的环境才标 ready', targets.payload.items.find((row) => row.id === envId).ready === true)

const spec = `1. HFINS.CSH_MATCH_SOURCE_TYPE（组来源）
值 | 含义 | 描述 | 排序
AI | AI 推荐 | AI 推荐 | 10
SYSTEM | 系统匹配 | 系统匹配 | 20
MANUAL | 人工建组 | 人工建组 | 30
`
console.log('[2] plan 只对比')
const plan1 = await call('POST', '/seed/plan', { envId, specText: spec })
check('plan 成功', plan1.status === 200 && plan1.payload?.plans?.length === 1, JSON.stringify(plan1.payload?.errors))
check('plan 报 1 头新建 + 3 明细新建', plan1.payload.plans[0].header.action === 'create' && plan1.payload.residual === 4)
check('plan 没写数据', store.header === null && store.values.length === 0)
check('plan 落了 report.md', plan1.payload.snapshot.files.includes('report.md'))

console.log('[3] apply 写入 + 回读残差')
const apply1 = await call('POST', '/seed/apply', { envId, specText: spec, confirm: true })
check('不带 confirm 被拒', (await call('POST', '/seed/apply', { envId, specText: spec })).status === 500)
check('apply 残差为 0', apply1.payload?.residual === 0, JSON.stringify(apply1.payload?.errors))
check('值集头已建', store.header?.lovCode === 'HFINS.CSH_MATCH_SOURCE_TYPE')
check('三条明细已落库', store.values.length === 3, `实际 ${store.values.length}`)
check('明细带目标环境的 lovId', store.values.every((row) => row.lovId === store.header.lovId))

console.log('[4] 幂等')
const apply2 = await call('POST', '/seed/apply', { envId, specText: spec, confirm: true })
check('第二次残差仍为 0', apply2.payload?.residual === 0)
check('明细没有重复', store.values.length === 3, `实际 ${store.values.length}`)

console.log('[5] 更新与 extras')
const changed = spec.replace('AI | AI 推荐 | AI 推荐 | 10', 'AI | AI 推荐（新） | AI 推荐 | 10')
store.values.push({ value: 'LEGACY', meaning: '遗留', orderSeq: 90, lovId: store.header.lovId, lovCode: store.header.lovCode, lovValueId: 9999 })
const apply3 = await call('POST', '/seed/apply', { envId, specText: changed, confirm: true })
check('更新后残差为 0', apply3.payload?.residual === 0)
check('只更新了含义', store.values.find((row) => row.value === 'AI').meaning === 'AI 推荐（新）')
check('目标多出的明细没被删', store.values.some((row) => row.value === 'LEGACY'))
check('报告里写明 extras 只报告', apply3.payload.report.includes('目标多出'))

console.log('[6] 规格错误定位')
const bad = await call('POST', '/seed/plan', { envId, specText: '值集没写头\nA | B | C | 1' })
check('缺值集头会报行号', bad.status === 500 && bad.payload.message.includes('第 1 行'), bad.payload?.message)

console.log('[7] 结构化种子数据包（lov + imp）')
const docsDir = join(home, 'repo', 'docs', '25-seed-test')
const bundle = {
  version: 1,
  items: [
    {
      kind: 'lov',
      lovCode: 'HFINS.CSH_MATCH_SOURCE_TYPE',
      lovName: '组来源',
      lovTypeCode: 'IDP',
      description: '组来源',
      values: [
        { value: 'AI', meaning: 'AI 推荐（新）', description: 'AI 推荐', orderSeq: 10 },
        { value: 'SYSTEM', meaning: '系统匹配', description: '系统匹配', orderSeq: 20 },
        { value: 'MANUAL', meaning: '人工建组', description: '人工建组', orderSeq: 30 },
      ],
    },
    {
      kind: 'imp',
      templateCode: 'RA.CUX_PAY_INFO_DETAIL',
      templateName: '付款信息导入模板',
      templateType: 'C',
      description: '测试种子数据',
      targets: [
        {
          sheetIndex: 1,
          sheetName: '明细',
          lines: [
            { columnIndex: 1, columnCode: 'PAY_NO', columnName: '付款单号', columnType: 'String' },
            { columnIndex: 2, columnCode: 'AMOUNT', columnName: '金额', columnType: 'Decimal', length: 20 },
          ],
        },
      ],
    },
  ],
}
const noDocs = await call('POST', '/seed/bundles/save', { bundle, name: 'demo-seed' })
check('不在 docs 下保存被拒', noDocs.status === 500 && noDocs.payload.message.includes('docs'), noDocs.payload?.message)
const savedBundle = await call('POST', '/seed/bundles/save', { bundle, name: 'demo-seed', dir: docsDir })
check('数据包已保存', savedBundle.payload?.ok === true && savedBundle.payload.name === 'demo-seed.json', JSON.stringify(savedBundle.payload))
check('数据包落在项目 docs 目录', savedBundle.payload?.path === join(docsDir, 'demo-seed.json'), savedBundle.payload?.path)
check('保存摘要统计 lov/imp', savedBundle.payload?.summary?.lov === 1 && savedBundle.payload?.summary?.imp === 1)
check('保存摘要统计列数', savedBundle.payload?.summary?.items?.find((row) => row.kind === 'imp')?.columns === 2)
const bundleStat = await stat(savedBundle.payload.path)
check('数据包文件落盘', bundleStat.size > 0)
const listed = await call('GET', '/seed/bundles')
check('数据包能列出', listed.payload?.items?.some((row) => row.name === 'demo-seed.json'))
const loaded = await call('GET', '/seed/bundle?name=demo-seed.json')
check('数据包能读回', loaded.payload?.bundle?.items?.length === 2)

const badBundle = await call('POST', '/seed/bundles/save', { bundle: { items: [{ kind: 'unknown', code: 'X' }] } })
check('不支持的配置类型被拒', badBundle.status === 500 && badBundle.payload.message.includes('不支持的种子配置类型'), badBundle.payload?.message)

const planBundle = await call('POST', '/seed/plan', { envId, bundle })
check('bundle plan 成功', planBundle.status === 200 && planBundle.payload?.plans?.length === 2, JSON.stringify(planBundle.payload?.errors))
const impPlan = planBundle.payload.plans.find((row) => row.kind === 'imp')
check('imp plan 报头+页+2 列新建', impPlan?.header?.action === 'create' && impPlan?.targets?.[0]?.lines?.create?.length === 2 && impPlan?.residual === 4, JSON.stringify(impPlan))
check('imp plan 没写数据', imp.headers.length === 0 && imp.linesByTarget.size === 0)
check('bundle plan 总残差含 imp', planBundle.payload.residual === 4, String(planBundle.payload.residual))

const applyBundle = await call('POST', '/seed/apply', { envId, bundle, confirm: true })
check('bundle apply 残差为 0', applyBundle.payload?.residual === 0, JSON.stringify(applyBundle.payload?.errors))
check('导入模板头已建', imp.headers.length === 1 && imp.headers[0].templateCode === 'RA.CUX_PAY_INFO_DETAIL')
const impTargetId = imp.headers[0]._targets[0].id
check('Sheet 页已建并带加密 id', Boolean(impTargetId) && imp.linesByTarget.get(impTargetId)?.length === 2, `lines=${imp.linesByTarget.get(impTargetId)?.length}`)
const applyBundle2 = await call('POST', '/seed/apply', { envId, bundle, confirm: true })
check('bundle 二次幂等残差 0', applyBundle2.payload?.residual === 0)
check('列没有重复', imp.linesByTarget.get(impTargetId)?.length === 2)

console.log('[8] 导入模板更新与 extras')
imp.linesByTarget.get(impTargetId).push({
  targetId: impTargetId, columnIndex: 99, columnCode: 'LEGACY', columnName: '遗留列',
  columnType: 'String', id: '=legacy==', objectVersionNumber: 1,
})
const bundleChanged = structuredClone(bundle)
bundleChanged.items[1].targets[0].lines[1].columnName = '金额（元）'
const planChanged = await call('POST', '/seed/plan', { envId, bundle: bundleChanged })
const impPlanChanged = planChanged.payload.plans.find((row) => row.kind === 'imp')
check('imp plan 报 1 列更新', impPlanChanged?.targets?.[0]?.lines?.update?.length === 1, JSON.stringify(impPlanChanged))
check('imp plan 报 extras 只报告', impPlanChanged?.targets?.[0]?.lines?.extras?.length === 1)
const applyChanged = await call('POST', '/seed/apply', { envId, bundle: bundleChanged, confirm: true })
check('imp 更新后残差为 0', applyChanged.payload?.residual === 0, JSON.stringify(applyChanged.payload?.errors))
const lines = imp.linesByTarget.get(impTargetId)
check('列已更新', lines.find((row) => row.columnIndex === 2)?.columnName === '金额（元）')
check('目标多出的列没被删', lines.some((row) => row.columnIndex === 99) && lines.length === 3)

console.log('[8b] 其余配置类别：job / param / evt / code')
const bundle2 = {
  version: 1,
  items: [
    {
      kind: 'job',
      jobCode: 'DEMO.SEED_JOB',
      executorCode: 'DEMO_EXECUTOR',
      glueType: 'SIMPLE',
      jobHandler: 'demoJobHandler',
      jobCron: '0 0/5 * * * ?',
      cycleFlag: 1,
      serial: 0,
      initFlag: 0,
      tenantId: 0,
      description: '种子任务',
    },
    {
      kind: 'param',
      parameterCode: 'DEMO_SEED_PARAM',
      parameterName: '种子参数',
      parameterType: 'BASIC_MANAGEMENT',
      paramValueSource: 'NUMERIC',
      defaultValueCode: '10',
      parameterLevel: 'SYSTEM',
      userChangeableFlag: 1,
      userVisibleFlag: 1,
      description: '种子参数',
      values: [{ levelCode: 'SYSTEM', levelValue: '1', valueCode: '48' }],
    },
    {
      kind: 'evt',
      eventCode: 'DEMO.SEED_EVENT',
      eventDescription: '种子事件',
      enabledFlag: 1,
      rules: [{
        orderSeq: 1, syncFlag: 0, callType: 'M', beanName: 'demoBean', methodName: 'handle',
        matchingRule: '1==1', resultFlag: 0, enabledFlag: 1, ruleDescription: '主规则',
      }],
    },
    {
      kind: 'code',
      ruleCode: 'DEMO_SEED_CODE',
      ruleName: '种子编码规则',
      description: '种子编码规则',
      dists: [{
        levelCode: 'GLOBAL',
        levelValue: 'GLOBAL',
        enabledFlag: 1,
        description: '全局',
        details: [
          { orderSeq: 1, fieldType: 'CONSTANT', fieldValue: 'DEMO', encryptedFlag: 0 },
          { orderSeq: 2, fieldType: 'DATE', dateMask: 'yyyyMM', encryptedFlag: 0 },
          { orderSeq: 3, fieldType: 'SEQUENCE', seqLength: 4, startValue: 1, resetFrequency: 'MONTH', encryptedFlag: 0 },
        ],
      }],
    },
  ],
}
const savedKinds = await call('POST', '/seed/bundles/save', { bundle: bundle2, name: 'all-kinds', dir: docsDir })
check('全类别数据包已保存', savedKinds.payload?.ok === true
  && savedKinds.payload?.summary?.job === 1 && savedKinds.payload?.summary?.param === 1
  && savedKinds.payload?.summary?.evt === 1 && savedKinds.payload?.summary?.code === 1, JSON.stringify(savedKinds.payload))
const planKinds = await call('POST', '/seed/plan', { envId, bundle: bundle2 })
check('全类别 plan 成功', planKinds.status === 200 && planKinds.payload?.plans?.length === 4, JSON.stringify(planKinds.payload?.errors))
const kinds = new Set((planKinds.payload?.plans ?? []).map((row) => row.kind))
check('plan 覆盖四类', kinds.has('job') && kinds.has('param') && kinds.has('evt') && kinds.has('code'))
check('plan 没写数据', jobStore.jobs.length === 0 && paramStore.defs.length === 0
  && evtStore.events.length === 0 && codeStore.rules.length === 0)
check('plan 残差合计正确', planKinds.payload?.residual === 10, String(planKinds.payload?.residual))
const applyKinds = await call('POST', '/seed/apply', { envId, bundle: bundle2, confirm: true })
check('全类别 apply 残差为 0', applyKinds.payload?.residual === 0, JSON.stringify(applyKinds.payload?.errors))
check('调度任务已建并解析执行器', jobStore.jobs.length === 1 && jobStore.jobs[0].executorId === '=EXECUTOR==')
check('参数定义与值已写', paramStore.defs.length === 1
  && paramStore.values.find((row) => row.parameterCode === 'DEMO_SEED_PARAM')?.valueCode === '48')
check('事件与规则行已写', evtStore.events.length === 1 && evtStore.events[0].rules.length === 1)
const codeRule = codeStore.rules[0]
check('编码规则头与层级已写', codeStore.rules.length === 1 && codeRule.dists.length === 1)
check('编码规则自动建层级已对齐', codeRule.dists[0].enabledFlag === 1 && codeRule.dists[0].description === '全局')
check('编码规则段已写', codeRule.dists[0].details.length === 3)
const apply2Again = await call('POST', '/seed/apply', { envId, bundle: bundle2, confirm: true })
check('全类别二次幂等残差 0', apply2Again.payload?.residual === 0, JSON.stringify(apply2Again.payload?.errors))
check('全类别二次幂等数量不变', jobStore.jobs.length === 1 && paramStore.defs.length === 1
  && evtStore.events.length === 1 && codeStore.rules.length === 1 && codeRule.dists[0].details.length === 3)

const bundle2Changed = structuredClone(bundle2)
bundle2Changed.items[1].values[0].valueCode = '64'
bundle2Changed.items[2].rules[0].methodName = 'handle2'
bundle2Changed.items[3].dists[0].details[0].fieldValue = 'DEMO2'
const plan2Changed = await call('POST', '/seed/plan', { envId, bundle: bundle2Changed })
check('参数值/事件规则/编码规则段变更被识别', plan2Changed.payload?.residual === 3, String(plan2Changed.payload?.residual))
const apply2Changed = await call('POST', '/seed/apply', { envId, bundle: bundle2Changed, confirm: true })
check('变更后 apply 残差为 0', apply2Changed.payload?.residual === 0, JSON.stringify(apply2Changed.payload?.errors))
check('参数值已更新', paramStore.values.find((row) => row.parameterCode === 'DEMO_SEED_PARAM')?.valueCode === '64')
check('事件规则已更新', evtStore.events[0].rules[0].methodName === 'handle2')
check('编码规则段已更新', codeRule.dists[0].details.find((row) => row.orderSeq === 1)?.fieldValue === 'DEMO2')

console.log('[9] 用已保存数据包执行')
const planByName = await call('POST', '/seed/plan', { envId, name: 'demo-seed.json' })
check('按数据包名 plan 成功', planByName.status === 200 && planByName.payload?.plans?.length === 2, JSON.stringify(planByName.payload?.errors))

console.log('[10] 快照')
const seedRoot = join(home, 'choerodon-harness', 'seed')
const dirs = (await readdir(seedRoot)).filter((name) => name !== 'bundles')
check('快照目录已生成', dirs.length >= 3, `${dirs.length} 个`)
const latest = dirs.sort().reverse()[0]
const report = await readFile(join(seedRoot, latest, 'report.md'), 'utf8')
check('快照里有报告正文', report.includes('种子数据落地报告'))

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) process.exitCode = 1
gateway.close()
await rm(home, { recursive: true, force: true }).catch(() => {})
