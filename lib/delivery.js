/**
 * 工作项写回的三段式：prepare → commit → reconcile。
 *
 * <p>裸调 {@code PUT} 的问题不是写不进去，而是写完之后你不知道写没写进去：响应断在服务端落库之后，
 * 模型看不到结果就会重试，于是同一张单被流转两次、同一条评论发两遍。这里把「准备」和「提交」
 * 拆开：准备阶段锁住版本号与目标状态，提交阶段的错误按「服务端明确拒绝」与「结果未知」两类处理，
 * 未知的一律不许重试，只能回查。</p>
 *
 * <p>评论幂等靠正文里的 marker。marker 用本插件的名字，同时认 Harness 写下的旧 marker，
 * 这样两边交叉用过的工作项也能回查。</p>
 *
 * @author shutong.liu@hand-china.com
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 服务端明确拒绝的状态码：这些情况请求没有生效，可以安全地重新准备。 */
const REJECTED_STATUS = new Set([400, 401, 403, 409, 422])
/** prepare 到 commit 的窗口。留 5 分钟：人在敲确认时手速再慢也够，过期的版本号不该再信。 */
const PREPARE_TTL = 5 * 60 * 1000
/** 评论回查最多翻多少页；超过就当查不到，宁可让用户去线上确认，也不无限翻。 */
const MAX_COMMENT_PAGES = 100
const MAX_TEXT = 16000

export const MARKER_PREFIX = 'DSH 交付记录'
const LEGACY_MARKER = 'Harness 交付记录'

const KINDS = new Set(['comment', 'status'])

export function markerOf(writeId) {
  return `${MARKER_PREFIX} · ${writeId}`
}

/**
 * 写回账本。文件独立于 state.json：登录态与交付记录分开落盘，
 * 一边损坏不牵连另一边。
 */
export class DeliveryLedger {
  constructor(dir) {
    this.dir = dir
    this.book = new Map()
    this.ready = this.load()
  }

  file() {
    return join(this.dir, 'deliveries.json')
  }

  async load() {
    await mkdir(this.dir, { recursive: true })
    try {
      const raw = await readFile(this.file(), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        for (const [issueId, value] of Object.entries(parsed)) {
          if (Array.isArray(value?.writes)) this.book.set(issueId, value.writes.slice(-40))
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }

  async persist() {
    await mkdir(this.dir, { recursive: true })
    const target = this.file()
    const temp = `${target}.${randomUUID()}.tmp`
    const plain = Object.fromEntries([...this.book].map(([issueId, writes]) => [issueId, { writes }]))
    await writeFile(temp, JSON.stringify(plain, null, 2), { mode: 0o600 })
    await rename(temp, target)
  }

  writesOf(issueId) {
    return this.book.get(issueId) ?? []
  }

  find(issueId, writeId) {
    return this.writesOf(issueId).find((write) => write.id === writeId)
  }

  async put(issueId, write) {
    const writes = [...this.writesOf(issueId), write].slice(-40)
    this.book.set(issueId, writes)
    await this.persist()
    return write
  }

  async patch(issueId, writeId, changes) {
    const writes = this.writesOf(issueId).map((write) => (write.id === writeId ? { ...write, ...changes } : write))
    this.book.set(issueId, writes)
    await this.persist()
    return this.find(issueId, writeId)
  }
}

/**
 * 准备一次写回。
 *
 * @param {DeliveryLedger} ledger
 * @param {{issue: Function}} client 需要 issue(id) → {detail, transitions}
 * @param {object} input {issueId, kind, text, version, expectedStatusId, statusName, goalId}
 */
export async function prepareWrite(ledger, client, input = {}) {
  await ledger.ready
  const issueId = String(input.issueId ?? '').trim()
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(issueId)) throw new Error('工作项标识无效')

  const kind = String(input.kind ?? 'comment')
  if (!KINDS.has(kind)) throw new Error('写回类型只能是 comment 或 status')

  const body = String(input.text ?? '').trim()
  if (body.length > MAX_TEXT) throw new Error(`写回内容最多 ${MAX_TEXT} 字`)
  if (body.includes('\0')) throw new Error('写回内容包含非法字符')
  if (kind === 'comment' && !body) throw new Error('交付评论不能为空')

  const pending = ledger.writesOf(issueId).filter((write) => write.state === 'sending' || write.state === 'uncertain')
  if (pending.length) {
    const last = pending.at(-1)
    throw new Error(
      `上一笔写回（${last.id} / ${last.kind}）结果还没核实，不能直接重试。` +
        `先调用 action=reconcile 带上 writeId ${last.id}；确认线上没有生效再 allowRetry=true 重新准备。`,
    )
  }

  const current = await client.issue(issueId)
  const detail = current.detail ?? {}
  // 版本号与状态只在调用方显式给出时才比对：多数场景由 prepare 现取基线，
  // 模型不必（也不该）自己抄 objectVersionNumber。
  if (Number.isFinite(Number(input.version)) && detail.version !== undefined && Number(input.version) !== Number(detail.version)) {
    throw new Error(`工作项已被修改（当前版本 ${detail.version}，请求版本 ${input.version}），请刷新后重新确认`)
  }
  if (detail.statusId !== undefined && input.expectedStatusId && String(input.expectedStatusId) !== String(detail.statusId)) {
    throw new Error(`工作项状态已变化（当前 ${detail.statusName}），请重新确认要流转到哪个状态`)
  }

  let statusName = ''
  if (kind === 'status') {
    const wanted = String(input.statusName ?? '').trim()
    if (!wanted) throw new Error('改状态需要给 statusName，例如「待测试」')
    const target = (current.transitions ?? []).find((item) => item.name === wanted)
    if (!target) {
      const options = (current.transitions ?? []).map((item) => item.name).join('、')
      throw new Error(`「${detail.statusName}」不能流转到「${wanted}」${options ? `；可选：${options}` : ''}`)
    }
    if (String(target.statusId) === String(detail.statusId)) throw new Error(`当前已经是「${wanted}」，无需流转`)
    if (target.auditRequired && !body) throw new Error(`流转到「${wanted}」需要填写审批说明`)
    statusName = target.name
  }

  const write = {
    id: randomUUID().slice(0, 12),
    issueId,
    issueNum: detail.num ?? '',
    kind,
    state: 'prepared',
    text: body,
    version: detail.version,
    expectedStatusId: detail.statusId,
    statusName,
    goalId: input.goalId ? String(input.goalId).slice(0, 64) : undefined,
    createdAt: Date.now(),
    expiresAt: Date.now() + PREPARE_TTL,
  }
  await ledger.put(issueId, write)
  return {
    ...write,
    hint:
      kind === 'status'
        ? `准备就绪：${detail.statusName} → ${statusName}。确认后调用 action=commit 带 writeId ${write.id}；${Math.round(PREPARE_TTL / 60000)} 分钟内有效。`
        : `准备就绪：交付评论 ${body.length} 字。确认后调用 action=commit 带 writeId ${write.id}；${Math.round(PREPARE_TTL / 60000)} 分钟内有效。`,
  }
}

/**
 * 提交一次已准备的写回。
 *
 * <p>错误分两类：服务端 4xx 属于明确拒绝，请求没生效，标 failed；超时、5xx、连接中断一律标
 * uncertain 并禁止重试——这些情况下服务端可能已经落库。</p>
 */
export async function commitWrite(ledger, client, input = {}) {
  await ledger.ready
  const issueId = String(input.issueId ?? '').trim()
  const write = ledger.find(issueId, String(input.writeId ?? '').trim())
  if (!write) throw new Error('没有这笔写回，请先 action=prepare')
  if (write.state !== 'prepared') {
    throw new Error(`这笔写回当前是 ${write.state}，不能再次提交；需要核实用 action=reconcile`)
  }
  if (write.expiresAt && Date.now() > write.expiresAt) {
    await ledger.patch(issueId, write.id, { state: 'failed', error: '准备已过期，请重新准备' })
    throw new Error('准备已超过 5 分钟，工作项可能已被别人改过，请重新 prepare')
  }

  await ledger.patch(issueId, write.id, { state: 'sending' })

  const body =
    write.kind === 'comment'
      ? `${write.text}\n\n<p>${markerOf(write.id)}</p>`
      : write.text

  try {
    if (write.kind === 'comment') {
      const result = await client.addComment({ issueId, body, markdown: true })
      const commentId = String(result?.commentId ?? '')
      await ledger.patch(issueId, write.id, { state: 'done', commentId, at: Date.now() })
      return { ...ledger.find(issueId, write.id), hint: '评论已写入并带幂等标记，重复提交会被回查挡住。' }
    }
    const result = await client.changeStatus({ issueId, status: write.statusName, comment: write.text })
    const statusId = String(result?.statusId ?? '')
    const nextState = statusId && String(statusId) !== String(write.expectedStatusId) ? 'done' : 'uncertain'
    await ledger.patch(issueId, write.id, {
      state: nextState,
      statusId,
      at: Date.now(),
      error: nextState === 'uncertain' ? '提交返回成功但状态未见变化，请用 action=reconcile 核实' : undefined,
    })
    return ledger.find(issueId, write.id)
  } catch (error) {
    const message = error instanceof Error ? error.message : '写回失败'
    const status = Number((/HTTP (\d{3})/.exec(message) ?? [])[1]) || 0
    const rejected = REJECTED_STATUS.has(status) || /登录已(失效|过期)/.test(message)
    await ledger.patch(issueId, write.id, {
      state: rejected ? 'failed' : 'uncertain',
      error: rejected ? message : `${message}（结果未知，先回查再决定是否重试）`,
      at: Date.now(),
    })
    return ledger.find(issueId, write.id)
  }
}

/**
 * 回查一笔结果未知的写回。
 *
 * <p>按 kind 分别取证：状态看服务端当前状态 id；评论按 marker 翻页找。
 * 找不到且调用方明确说「我已在线核对、没有生效」时，才允许置 failed 以解除阻塞。</p>
 */
export async function reconcileWrite(ledger, client, input = {}) {
  await ledger.ready
  const issueId = String(input.issueId ?? '').trim()
  const write = ledger.find(issueId, String(input.writeId ?? '').trim())
  if (!write) throw new Error('没有这笔写回')
  if (write.state === 'done') return { ...write, verified: true, hint: '这笔写回已确认生效。' }
  if (write.state !== 'sending' && write.state !== 'uncertain') {
    throw new Error(`这笔写回当前是 ${write.state}，不需要回查`)
  }

  let verified = false
  let commentId

  if (write.kind === 'status') {
    if (!write.statusId) {
      const current = await client.issue(issueId)
      verified = String(current?.detail?.statusName ?? '') === String(write.statusName ?? '')
    } else {
      const current = await client.issue(issueId)
      verified = String(current?.detail?.statusId ?? '') === String(write.statusId)
    }
  } else {
    commentId = await findComment(client, issueId, write.id)
    verified = Boolean(commentId)
  }

  if (verified) {
    return ledger.patch(issueId, write.id, { state: 'done', commentId, error: undefined, at: Date.now() })
  }
  if (input.allowRetry === true) {
    return ledger.patch(issueId, write.id, {
      state: 'failed',
      error: '用户已在线上核对，确认未生效；可以重新 prepare',
      at: Date.now(),
    })
  }
  return ledger.patch(issueId, write.id, {
    state: 'uncertain',
    error:
      write.kind === 'status'
        ? '线上状态与目标不一致，可能没生效，也可能被别人改回；请到网页确认后再调 reconcile 带 allowRetry=true'
        : '评论翻页没找到幂等标记；请到网页确认那条评论是否已发出，再决定 allowRetry',
    at: Date.now(),
  })
}

/** 按 marker 翻页找评论，认本插件与 Harness 两套前缀。 */
async function findComment(client, issueId, writeId) {
  const marks = [markerOf(writeId), `${LEGACY_MARKER} · ${writeId}`]
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const result = await client.commentPage(issueId, page)
    const items = Array.isArray(result?.items) ? result.items : []
    const hit = items.find((item) => marks.some((mark) => String(item?.text ?? '').includes(mark)))
    if (hit) return String(hit.id ?? '')
    if (!result?.hasMore || !items.length) return undefined
  }
  return undefined
}

/** 未核实的写回：给面板与提示词一个明确的阻塞信号。 */
export function pendingWrites(ledger, issueId) {
  return ledger.writesOf(issueId).filter((write) => write.state === 'sending' || write.state === 'uncertain')
}
