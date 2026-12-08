/**
 * 大输出落盘与按需回读。
 *
 * <p>看板、搜索、操作记录这类结果在真实项目上动辄上万条（实测某租户 25 个状态合计 123053 条）。
 * 一次全塞进工具返回值，上下文立刻被撑满，模型后续几轮都在读旧数据。这里把超限结果整篇写进
 * {@code outputs/<id>.txt}，工具只回片段 + outputId，需要细节再调 choerodon_read_output 定位。</p>
 *
 * @author shutong.liu@hand-china.com
 */
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 超过这个字符数就落盘；一轮里几条中等查询仍走内联，不制造额外一跳。 */
export const INLINE_LIMIT = 24000
/** 单个输出文件上限，超出只留头部并标注截断。 */
const MAX_BYTES = 32 * 1024 * 1024
/** 保留总量与天数：超过任一条件就从最旧的开始删。 */
const KEEP_BYTES = 128 * 1024 * 1024
const KEEP_DAYS = 7
/** 预览取头部与尾部各一半：报错通常在尾部，字段说明通常在头部。 */
const PREVIEW_CHARS = 2000

const HEADER = (label) => `# ${label}\n`

/**
 * 把一段文本存成输出文件。
 *
 * @param {string} dir outputs 目录绝对路径
 * @param {string} label 人类可读来源，如「看板 · 全部状态」
 * @param {string} text 完整文本
 * @returns {Promise<{outputId: string, file: string, bytes: number, lines: number, truncated: boolean}>}
 */
export async function saveOutput(dir, label, text) {
  await mkdir(dir, { recursive: true })
  const body = String(text ?? '')
  const payload = Buffer.from(body, 'utf8')
  const truncated = payload.length > MAX_BYTES
  const kept = truncated ? payload.subarray(0, MAX_BYTES) : payload
  const outputId = randomUUID().replaceAll('-', '').slice(0, 24)
  const file = join(dir, `${outputId}.txt`)
  await writeFile(file, Buffer.concat([Buffer.from(HEADER(label), 'utf8'), kept]), { mode: 0o600 })
  await prune(dir)
  return {
    outputId,
    file,
    bytes: kept.length,
    lines: body.split('\n').length,
    truncated,
  }
}

/**
 * 超出内联上限就落盘，否则原样返回。
 *
 * @param {string} dir outputs 目录
 * @param {string} label 来源标签
 * @param {unknown} value 工具结果
 * @returns {Promise<{inline: true, value: unknown} | {inline: false, value: object}>}
 */
export async function inlineOrSave(dir, label, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (text.length <= INLINE_LIMIT) return { inline: true, value }
  const saved = await saveOutput(dir, label, text)
  return {
    inline: false,
    value: {
      truncated: true,
      outputId: saved.outputId,
      bytes: saved.bytes,
      lines: saved.lines,
      fileTooLarge: saved.truncated,
      preview: previewOf(text),
      hint: `完整结果已落盘（${saved.lines} 行 / ${saved.bytes} 字节）。用 choerodon_read_output({ outputId: "${saved.outputId}" }) 取细节，支持 offset/limit/column/pattern。`,
    },
  }
}

function previewOf(text) {
  if (text.length <= PREVIEW_CHARS) return text
  const half = Math.floor(PREVIEW_CHARS / 2)
  return `${text.slice(0, half)}\n…（中略 ${text.length - PREVIEW_CHARS} 字）…\n${text.slice(-half)}`
}

/**
 * 按输出 id 分页读取。
 *
 * <p>三种定位方式互斥优先级：pattern 命中行 → column 起始列 → offset 起始行。
 * 单行超长（压缩过的 JSON、合并成一行的日志）靠 column 继续，不必用终端整文件输出。</p>
 *
 * @param {string} dir outputs 目录
 * @param {{outputId?: string, offset?: number, limit?: number, column?: number, pattern?: string}} input
 * @returns {Promise<object>}
 */
export async function readOutput(dir, input = {}) {
  const outputId = String(input.outputId ?? '').trim()
  if (!/^[0-9a-f]{24}$/.test(outputId)) throw new Error('outputId 无效：应为 24 位十六进制')
  const file = join(dir, `${outputId}.txt`)
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('输出不存在或已按保留策略清理，请重新执行原来的查询')
    throw error
  }

  const lines = text.split('\n')
  const limit = clampInt(input.limit, 1, 2000, 400)
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : ''

  if (pattern) {
    if (pattern.length > 200) throw new Error('pattern 最多 200 字符')
    const hits = []
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes(pattern)) hits.push(i)
      if (hits.length > 500) break
    }
    const from = clampInt(input.offset, 0, Math.max(0, hits.length - 1), 0)
    const picked = hits.slice(from, from + limit)
    const body = picked.map((i) => `${i + 1}: ${lines[i]}`).join('\n')
    return {
      outputId,
      totalLines: lines.length,
      matchCount: hits.length,
      shown: picked.length,
      nextOffset: from + picked.length < hits.length ? from + picked.length : undefined,
      text: body || `没有命中 pattern：「${pattern}」`,
    }
  }

  const offset = clampInt(input.offset, 0, Math.max(0, lines.length - 1), 0)
  const slice = lines.slice(offset, offset + limit)
  const column = clampInt(input.column, 0, Number.MAX_SAFE_INTEGER, 0)
  const body = column > 0 ? slice.map((line) => line.slice(column)) : slice
  const more = offset + limit < lines.length
  return {
    outputId,
    totalLines: lines.length,
    shown: slice.length,
    offset,
    column,
    nextOffset: more ? offset + limit : undefined,
    text: body.join('\n'),
  }
}

function clampInt(value, min, max, fallback) {
  if (!Number.isSafeInteger(value)) return fallback
  return Math.min(Math.max(value, min), max)
}

/** 按总量与天数清理：被引用与否无从判断，统一按 mtime 从旧到新删。 */
async function prune(dir) {
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  const rows = []
  let total = 0
  for (const name of names) {
    if (!name.endsWith('.txt')) continue
    const file = join(dir, name)
    try {
      const info = await stat(file)
      rows.push({ file, mtime: info.mtimeMs, size: info.size })
      total += info.size
    } catch {}
  }
  const deadline = Date.now() - KEEP_DAYS * 24 * 3600 * 1000
  rows.sort((a, b) => a.mtime - b.mtime)
  for (const row of rows) {
    if (total <= KEEP_BYTES && row.mtime >= deadline) break
    try {
      await unlink(row.file)
      total -= row.size
    } catch {}
  }
}
