/**
 * 值集种子端到端自测：本地假 HFINS 网关 + 插件 HTTP 路由，真跑 plan → apply → 回读。
 *
 * <p>验证四件事：① 种子的去处取自「测试环境」登记；② plan 不写数据；③ apply 幂等且残差归零；
 * ④ 目标环境多出来的明细只报告不删。</p>
 *
 * 用法：node tests/seed-e2e.mjs
 *
 * @author shutong.liu@hand-china.com
 */
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = await mkdtemp(join(tmpdir(), 'dsh-choerodon-seed-'))
process.env.DSH_HOME = home

const store = { header: null, values: [] }
let nextId = 1000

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
  const path = url.pathname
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
  return json(res, 404, { failed: true, message: `stub 没有这条路由 ${req.method} ${path}` })
})

await new Promise((done) => gateway.listen(0, '127.0.0.1', done))
const baseUrl = `http://127.0.0.1:${gateway.address().port}`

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

console.log('[7] 快照')
const seedRoot = join(home, 'choerodon-harness', 'seed')
const dirs = await readdir(seedRoot)
check('快照目录已生成', dirs.length >= 3, `${dirs.length} 个`)
const latest = dirs.sort().reverse()[0]
const report = await readFile(join(seedRoot, latest, 'report.md'), 'utf8')
check('快照里有报告正文', report.includes('种子数据落地报告'))

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) process.exitCode = 1
gateway.close()
await rm(home, { recursive: true, force: true }).catch(() => {})
