/**
 * 开发自测（self check）：判断「这次改的东西能不能用」，不是「出一份测试报告」。
 *
 * 三条硬约束（写在代码里，防止以后又长成业务测试那一套）：
 * 1. 只回结论：pass / fail / skip 三态，skip 必须带原因，不许当通过算。不落任何报告文件。
 * 2. 校验对象是本次改动面（接口、路由、返回字段），不是需求覆盖度，也不生成用例表。
 * 3. 每条 check 都能单独重跑（--only），失败给的是复现命令，不是截图和措辞。
 *
 * 零第三方依赖：只用 Node 18+ 的 fetch / spawn / fs。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const DEFAULT_TIMEOUT = 15000
const VAR = /\$\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g

/** 环境变量占位符替换：配置里只写 ${HFINS_TOKEN}，真值留在环境里，spec 可以进仓库。 */
function fill(value, env) {
  if (typeof value === 'string') return value.replace(VAR, (m, k) => (env[k] === undefined ? m : String(env[k])))
  if (Array.isArray(value)) return value.map((v) => fill(v, env))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = fill(v, env)
    return out
  }
  return value
}

function logLine(logPath, entry) {
  if (!logPath) return
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch {}
}

function joinUrl(base, path) {
  if (!base) return path
  if (/^https?:\/\//i.test(path)) return path
  return base.replace(/\/+$/, '') + '/' + String(path).replace(/^\/+/, '')
}

/** a.b.0.c 取值；取不到返回 undefined，和「取到 null」区分开。 */
function pick(obj, path) {
  let cur = obj
  for (const seg of String(path).split('.')) {
    if (cur === null || cur === undefined) return undefined
    cur = Array.isArray(cur) ? cur[Number(seg)] : cur[seg]
  }
  return cur
}

function same(actual, expected) {
  if (actual === expected) return true
  if (actual === undefined || actual === null) return false
  if (typeof actual === 'object' || typeof expected === 'object') {
    return JSON.stringify(actual) === JSON.stringify(expected)
  }
  return String(actual) === String(expected)
}

async function fetchJson(url, init, timeout) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const started = Date.now()
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    const raw = await res.text()
    let json
    try {
      json = raw ? JSON.parse(raw) : undefined
    } catch {}
    return { status: res.status, raw, json, ms: Date.now() - started }
  } finally {
    clearTimeout(timer)
  }
}

/** http 探针：expect 命中算通过；negative 段是反向断言，缺了就等于没验。 */
async function probeHttp(check, ctx) {
  const env = ctx.env
  const rawPath = fill(check.path, env)
  const url = joinUrl(fill(ctx.baseUrl || check.baseUrl || '', env), rawPath)
  // 占位符没替换掉说明环境变量没配，这是「没验」不是「验挂了」，按 skip 处理。
  if (/\$\{/.test(url)) {
    return { status: 'skip', ms: 0, detail: `URL 里还有未解析的占位符：${url}` }
  }
  const init = {
    method: String(check.method || 'GET').toUpperCase(),
    headers: {
      'Content-Type': 'application/json',
      ...(check.headers ? fill(check.headers, env) : {}),
    },
  }
  if (check.body !== undefined) init.body = JSON.stringify(fill(check.body, env))

  const problems = []
  const res = await fetchJson(url, init, check.timeout || ctx.timeout || DEFAULT_TIMEOUT)
  const expect = check.expect || {}

  if (expect.status !== undefined) {
    const want = Array.isArray(expect.status) ? expect.status.map(Number) : [Number(expect.status)]
    if (!want.includes(res.status)) problems.push(`状态 ${res.status}，期望 ${want.join('/')}`)
  }
  for (const [path, want] of expect.json || []) {
    const actual = pick(res.json, path)
    if (!same(actual, want)) problems.push(`${path}=${JSON.stringify(actual)}，期望 ${JSON.stringify(want)}`)
  }
  for (const path of expect.jsonExists || []) {
    if (pick(res.json, path) === undefined) problems.push(`${path} 不存在`)
  }
  if (expect.bodyIncludes && !String(res.raw).includes(expect.bodyIncludes)) {
    problems.push(`响应不含「${expect.bodyIncludes}」`)
  }

  let negative
  if (check.negative) {
    const nInit = {
      method: init.method,
      headers: { ...init.headers, ...(check.negative.headers ? fill(check.negative.headers, env) : {}) },
    }
    const nBody = check.negative.body !== undefined ? check.negative.body : check.body
    if (nBody !== undefined) nInit.body = JSON.stringify(fill(nBody, env))
    const nRes = await fetchJson(url, nInit, check.timeout || ctx.timeout || DEFAULT_TIMEOUT)
    const nExpect = check.negative.expect || {}
    const nProblems = []
    if (nExpect.status !== undefined) {
      const want = Array.isArray(nExpect.status) ? nExpect.status.map(Number) : [Number(nExpect.status)]
      if (!want.includes(nRes.status)) nProblems.push(`反向断言状态 ${nRes.status}，期望 ${want.join('/')}`)
    }
    for (const [path, want] of nExpect.json || []) {
      const actual = pick(nRes.json, path)
      if (!same(actual, want)) nProblems.push(`反向 ${path}=${JSON.stringify(actual)}，期望 ${JSON.stringify(want)}`)
    }
    negative = { status: nRes.status, ok: nProblems.length === 0, problems: nProblems }
    problems.push(...nProblems.map((p) => `[反向] ${p}`))
  }

  return {
    status: problems.length ? 'fail' : 'pass',
    ms: res.ms,
    detail: problems.length ? problems.join('；') : `状态 ${res.status}`,
    evidence: { url, status: res.status, sample: String(res.raw).slice(0, 400), negative },
  }
}

function run(cmd, args, { cwd, timeout, env }) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...(env || {}) },
      shell: process.platform === 'win32',
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), timeout || 30000)
    child.stdout?.on('data', (d) => (stdout += d))
    child.stderr?.on('data', (d) => (stderr += d))
    child.on('error', (error) => {
      clearTimeout(timer)
      done({ code: -1, stdout, stderr: String(error?.message ?? error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr })
    })
  })
}

/**
 * ui 探针：复用插件自带的 scripts/cdp.mjs（tap 发真实鼠标事件、fill 走原生 setter），
 * 一条 step 一行命令，最后用 text/expect 判定。没有脚本就 skip，不假装通过。
 */
async function probeUi(check, ctx) {
  const script = ctx.uiScript
  if (!script || !existsSync(script)) {
    return { status: 'skip', ms: 0, detail: `没有浏览器驱动（${script || '未配置 uiScript'}）` }
  }
  if (!ctx.baseUrl && !check.baseUrl) {
    return { status: 'skip', ms: 0, detail: '没有 baseUrl，打不开页面' }
  }
  const base = ctx.baseUrl || check.baseUrl
  const env = ctx.env
  const steps = [[...(check.prelaunch || []), ]]
  const queue = []
  if (check.launch !== false) queue.push(['launch'])
  for (const step of check.steps || []) {
    const [cmd, ...args] = Array.isArray(step) ? step : String(step).split(' ')
    if (cmd === 'open') queue.push(['open', joinUrl(base, fill(args.join(' '), env))])
    else queue.push([cmd, ...args.map((a) => String(fill(a, env)))])
  }
  void steps

  const started = Date.now()
  const transcript = []
  for (const [cmd, ...args] of queue) {
    const r = await run(process.execPath, [script, cmd, ...args], { cwd: ctx.cwd, timeout: ctx.timeout || 30000 })
    transcript.push({ cmd, code: r.code, out: (r.stdout || r.stderr || '').trim().slice(0, 300) })
    if (r.code !== 0) {
      return {
        status: 'fail',
        ms: Date.now() - started,
        detail: `${cmd} 失败（exit ${r.code}）：${(r.stderr || r.stdout || '').trim().slice(0, 200) || '无输出'}`,
        evidence: { transcript },
      }
    }
  }

  const expect = check.expect || {}
  const problems = []
  if (expect.selector) {
    const r = await run(process.execPath, [script, 'text', fill(expect.selector, env)], { cwd: ctx.cwd, timeout: 15000 })
    const text = r.stdout.trim()
    transcript.push({ cmd: 'text', code: r.code, out: text.slice(0, 300) })
    if (r.code !== 0) problems.push(`读不到 ${expect.selector}`)
    else if (expect.text !== undefined && !text.includes(String(expect.text))) problems.push(`文本「${text.slice(0, 80)}」不含「${expect.text}」`)
  } else if (expect.text !== undefined) {
    const r = await run(process.execPath, [script, 'text', 'body'], { cwd: ctx.cwd, timeout: 15000 })
    const text = r.stdout.trim()
    transcript.push({ cmd: 'text body', code: r.code, out: text.slice(0, 300) })
    if (!text.includes(String(expect.text))) problems.push(`页面不含「${expect.text}」`)
  }

  return {
    status: problems.length ? 'fail' : 'pass',
    ms: Date.now() - started,
    detail: problems.length ? problems.join('；') : `走了 ${queue.length} 步`,
    evidence: { transcript },
  }
}

/** shell 探针：查命令行能看到的事实（curl、psql、git、mvn -q test 的一次性断言）。默认不启用。 */
async function probeShell(check, ctx) {
  if (!ctx.allowShell) return { status: 'skip', ms: 0, detail: 'spec 未开 allowShell' }
  const r = await run(check.command, [], { cwd: check.cwd || ctx.cwd, timeout: check.timeout || 60000, env: ctx.env })
  const expect = check.expect || {}
  const problems = []
  if (expect.code !== undefined && r.code !== Number(expect.code)) problems.push(`exit ${r.code}，期望 ${expect.code}`)
  if (expect.stdoutIncludes && !r.stdout.includes(expect.stdoutIncludes)) problems.push(`stdout 不含「${expect.stdoutIncludes}」`)
  return {
    status: problems.length ? 'fail' : 'pass',
    ms: 0,
    detail: problems.length ? problems.join('；') : `exit ${r.code}`,
    evidence: { stdout: r.stdout.slice(0, 500), stderr: r.stderr.slice(0, 300) },
  }
}

const PROBES = { http: probeHttp, ui: probeUi, shell: probeShell }

// diff → 候选探针在 generate-spec.mjs 里；从这里再导一次，插件侧只 import 一个模块。
export { planSelfCheck } from './generate-spec.mjs'

export function specPath(dir, name) {
  return join(dir, name.endsWith('.json') ? name : name + '.json')
}

export function loadSpec(file) {
  const abs = isAbsolute(file) ? file : resolve(process.cwd(), file)
  return { ...JSON.parse(readFileSync(abs, 'utf8')), file: abs }
}

export function listSpecs(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => join(dir, f))
}

/**
 * 跑一份 spec。不抛异常：任何异常都折成对应 check 的 fail，保证「一条挂了不影响其余」。
 * only: 只跑指定 id（失败后单独重跑那一条）。
 */
export async function runSelfCheck(spec, options = {}) {
  const env = { ...process.env, ...(options.env || {}) }
  const ctx = {
    baseUrl: options.baseUrl || spec.baseUrl,
    env,
    cwd: options.cwd || spec.cwd || process.cwd(),
    timeout: options.timeout,
    uiScript: options.uiScript || spec.uiScript,
    allowShell: options.allowShell ?? spec.allowShell === true,
  }
  const logPath = options.logPath
  const started = Date.now()
  const results = []
  const checks = (spec.checks || []).filter((c) => !options.only || c.id === options.only)

  for (const check of checks) {
    const probe = PROBES[check.type]
    const t0 = Date.now()
    let result
    if (!probe) {
      result = { status: 'skip', ms: 0, detail: `未知类型 ${check.type}` }
    } else {
      try {
        result = await probe(check, ctx)
      } catch (error) {
        result = { status: 'fail', ms: Date.now() - t0, detail: String(error?.message ?? error) }
      }
    }
    const row = { id: check.id || `${check.type}#${results.length + 1}`, type: check.type, ...result }
    results.push(row)
    logLine(logPath, { event: 'check', spec: spec.name, ...row })
  }

  const passed = results.filter((r) => r.status === 'pass').length
  const failed = results.filter((r) => r.status === 'fail').length
  const skipped = results.filter((r) => r.status === 'skip').length
  const verdict = failed ? 'FAIL' : passed ? 'PASS' : 'UNVERIFIED'

  const summary = {
    name: spec.name || 'unnamed',
    issue: spec.issue,
    env: spec.env,
    file: spec.file,
    verdict,
    total: results.length,
    passed,
    failed,
    skipped,
    ms: Date.now() - started,
    results,
    logPath,
  }
  summary.line = formatVerdict(summary)
  logLine(logPath, { event: 'verdict', ...summary, results: undefined })
  return summary
}

/** 一行结论：FAIL 直接把首失与复现命令摆出来，不看报告也能知道坏在哪。 */
export function formatVerdict(summary) {
  const { name, verdict, passed, total, skipped, ms } = summary
  const head = `${verdict} ${name} — ${passed}/${total} 通过${skipped ? `，${skipped} 跳过` : ''}（${(ms / 1000).toFixed(1)}s）`
  if (verdict !== 'FAIL') return head
  const first = summary.results.find((r) => r.status === 'fail')
  const specFile = summary.file || 'spec.json'
  return [head, `首失 ${first.id}（${first.type}）：${first.detail}`, `复现：node devcheck.js run --spec "${specFile}" --only ${first.id}`].join('\n')
}

/** 把跑过的 spec 存成可回归文件；已有同名则覆盖（同一路径只留最新一份，不做版本堆叠）。 */
export function saveSpec(dir, spec) {
  mkdirSync(dir, { recursive: true })
  const file = specPath(dir, spec.name || 'selfcheck')
  writeFileSync(file, JSON.stringify({ ...spec, savedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8')
  return file
}

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next && !next.startsWith('--')) {
        out[key] = next
        i += 1
      } else out[key] = true
    } else out._.push(a)
  }
  return out
}

async function cli() {
  const args = parseArgs(process.argv.slice(2))
  const cmd = args._[0]
  const logPath = args.log || process.env.DSH_DEVCHECK_LOG
  if (cmd === 'run') {
    const spec = loadSpec(args.spec)
    const summary = await runSelfCheck(spec, { only: args.only, logPath, baseUrl: args.baseUrl })
    console.log(summary.line)
    for (const r of summary.results) {
      console.log(`  [${r.status}] ${r.id} (${r.type}) ${r.detail}`)
    }
    process.exitCode = summary.verdict === 'FAIL' ? 1 : 0
    return
  }
  if (cmd === 'plan') {
    const { planSelfCheck } = await import('./generate-spec.mjs')
    const plan = await planSelfCheck({ cwd: args.cwd || process.cwd(), base: args.base || 'HEAD' })
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  console.log('用法：node devcheck.js run --spec <file> [--only id] | plan --cwd <dir> [--base HEAD~1]')
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
if (isMain) await cli()
