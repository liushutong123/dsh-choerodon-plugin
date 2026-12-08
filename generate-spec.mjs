/**
 * 从 git diff 里抠出「这次改动了哪些可验证的面」：后端接口路径、前端路由、DTO 字段。
 * 只做候选，不猜业务语义——猜错的探针比没有探针更浪费时间。
 *
 * 用法：
 *   node generate-spec.mjs --cwd <repo> [--base HEAD~1]  → stdout 输出 JSON
 *   node generate-spec.mjs --cwd <repo> --base WORK       → 比对工作区未提交改动
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join as joinPath } from 'node:path'

const MAPPING = /@(Get|Post|Put|Delete|Patch)Mapping\s*\(\s*(?:value\s*=\s*)?["']([^"']+)["']/
const CLASS_MAPPING = /@RequestMapping\s*\(\s*(?:value\s*=\s*)?["']([^"']+)["']/
const FIELD = /^\s*(?:private|protected)\s+(?:final\s+)?([A-Za-z_][\w<>,.\[\]\s]*?)\s+([a-zA-Z_]\w*)\s*(?:=[^;]*)?;/
const FRONT_ROUTE = /(?:path|to)\s*:\s*['"]([^'"]+)['"]|history\.(?:push|replace)\(\s*['"]([^'"]+)['"]|<Route[^>]*path=['"]([^'"]+)['"]/

function git(cwd, args) {
  return new Promise((done) => {
    execFile('git', ['-C', cwd, ...args], { maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      done({ ok: !error, stdout: stdout || '', stderr: stderr || String(error?.message || '') })
    })
  })
}

/**
 * 类级 @RequestMapping 一般落在未改动的行里，diff 抓不到，只能回文件里捞。
 * 取 class 声明之前最后一个 @RequestMapping；捞不到就返回空串，路径按方法级算。
 */
function classMappingOf(cwd, file, cache) {
  if (cache.has(file)) return cache.get(file)
  let found = ''
  try {
    const abs = joinPath(cwd, file)
    if (existsSync(abs)) {
      const src = readFileSync(abs, 'utf8')
      const cls = src.search(/\bclass\s+/)
      const head = cls >= 0 ? src.slice(0, cls) : src
      const all = [...head.matchAll(/@RequestMapping\s*\(\s*(?:value\s*=\s*)?["']([^"']+)["']/g)]
      if (all.length) found = all[all.length - 1][1].replace(/\/+$/, '')
    }
  } catch {}
  cache.set(file, found)
  return found
}

function kindOf(file) {
  if (/\.java$/.test(file)) return 'java'
  if (/\.(tsx?|jsx?|vue)$/.test(file)) return 'front'
  if (/\.(sql|xml)$/.test(file)) return 'data'
  return 'other'
}

export async function planSelfCheck({ cwd, base = 'HEAD', limit = 40 }) {
  const args = base === 'WORK' ? ['diff', '--unified=0'] : ['diff', '--unified=0', base]
  const { ok, stdout, stderr } = await git(cwd, args)
  if (!ok) {
    return { ok: false, error: stderr.trim().slice(0, 400), candidates: [], hint: 'git diff 失败：确认 cwd 是仓库根、base 存在' }
  }

  const candidates = []
  const notes = []
  const classCache = new Map()
  let file = ''
  let classPath = ''
  let lineNo = 0

  for (const raw of stdout.split(/\r?\n/)) {
    if (raw.startsWith('+++ b/')) {
      file = raw.slice(6)
      classPath = ''
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw)
    if (hunk) {
      lineNo = Number(hunk[1])
      continue
    }
    if (!raw.startsWith('+') || raw.startsWith('+++')) continue
    const line = raw.slice(1)
    lineNo += 1
    if (!file) continue

    const kind = kindOf(file)
    if (kind === 'java') {
      const cls = CLASS_MAPPING.exec(line)
      if (cls) {
        classPath = cls[1].replace(/\/+$/, '')
        continue
      }
      const map = MAPPING.exec(line)
      if (map) {
        const method = map[1].toUpperCase()
        const prefix = classPath || classMappingOf(cwd, file, classCache)
        const path = join(prefix, map[2])
        candidates.push({
          id: `${method.toLowerCase()}-${path.replace(/\W+/g, '-').replace(/^-|-$/g, '')}`,
          type: 'http',
          method,
          path,
          source: { file, line: lineNo },
          todo: '补 expect：状态码 + 至少一个返回字段；写一条 negative（必填缺省应 4xx）',
        })
        continue
      }
      const field = FIELD.exec(line)
      if (field && !/^(?:static|final|transient)/.test(line.trim().slice(8))) {
        notes.push({ kind: 'field', file, line: lineNo, type: field[1].trim(), name: field[2], hint: '字段变了就断言它：接口返回里有没有、值对不对' })
      }
    } else if (kind === 'front') {
      const route = FRONT_ROUTE.exec(line)
      if (route) {
        const path = route[1] || route[2] || route[3]
        if (path && path.startsWith('/')) {
          candidates.push({
            id: `ui-${path.replace(/\W+/g, '-').replace(/^-|-$/g, '')}`,
            type: 'ui',
            route: path,
            source: { file, line: lineNo },
            todo: '补 steps：open → 触发动作 tap → 断言 text；期望文案写页面上真出现的那句',
          })
        }
      }
    }
  }

  const unique = []
  const seen = new Set()
  for (const c of candidates) {
    const key = `${c.type}:${c.method || ''}:${c.path || c.route}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(c)
  }

  return {
    ok: true,
    base,
    scanned: { files: new Set(stdout.split(/\r?\n/).filter((l) => l.startsWith('+++ b/')).map((l) => l.slice(6))).size },
    candidates: unique.slice(0, limit),
    notes: notes.slice(0, limit),
    truncated: unique.length > limit,
  }
}

function join(a, b) {
  const left = a ? a.replace(/\/+$/, '') : ''
  const right = b ? b.replace(/^\/+/, '') : ''
  return '/' + [left.replace(/^\//, ''), right].filter(Boolean).join('/')
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
  }
  return out
}

if (process.argv[1] && process.argv[1].endsWith('generate-spec.mjs')) {
  const args = parseArgs(process.argv.slice(2))
  const plan = await planSelfCheck({ cwd: args.cwd || process.cwd(), base: args.base || 'HEAD' })
  console.log(JSON.stringify(plan, null, 2))
}
