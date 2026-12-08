/**
 * 完成度复核：给「做完了」一个可核对的判据。
 *
 * <p>Harness 的做法是另起一次模型判定，代价是多一轮推理。这里换成规则闸门：证据由调用方从真实工具
 * 结果里抄（命令 + 退出码 + 产物路径），复核只校验证据自身的成立条件，不采信任何自述。
 * 好处是确定、可重放、零额外模型调用；代价是调用方必须老老实实抄工具结果——而这正是要约束的行为。</p>
 *
 * @author shutong.liu@hand-china.com
 */

/** 一次复核最少要有的硬证据条数：没有这些，「完成」就只是说法。 */
const MIN_VERIFIED = 1
const MAX_ITEMS = 40
const MAX_TEXT = 400

const COMPLETE = 'complete'
const PENDING = 'pending'

function listOf(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_ITEMS).map((item) => (item && typeof item === 'object' ? item : {}))
}

function text(value, max = MAX_TEXT) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * 复核一轮工作是否完成。
 *
 * @param {object} input
 * @param {string} input.issue 工作项编号，仅用于回填提示
 * @param {Array<{text?: string, command?: string, exitCode?: number}>} input.checks 实际跑过的验证
 * @param {Array<{kind?: string, ref?: string, note?: string}>} input.evidence 其它证据（文件、提交、评论）
 * @param {string[]} [input.completed] 本轮完成项
 * @param {string[]} [input.files] 本轮改动的关键文件
 * @param {boolean} [input.publishWorkItem] 是否写回工作项
 * @param {string} [input.scopeNote] 用户对本轮范围的额外约束，如「只改本地」
 */
export function reviewCompletion(input = {}) {
  const checks = listOf(input.checks).map((item) => ({
    text: text(item.text),
    command: text(item.command, 300),
    // null / undefined 必须留成「没跑过」。直接 Number() 会把 null 变成 0，
    // 那等于把「没验证」当成「验证通过」，整个闸门就废了。
    exitCode:
      item.exitCode === null || item.exitCode === undefined || item.exitCode === ''
        ? null
        : Number.isFinite(Number(item.exitCode))
          ? Number(item.exitCode)
          : null,
  }))
  const evidence = listOf(input.evidence).map((item) => ({
    kind: text(item.kind, 40) || 'other',
    ref: text(item.ref, 300),
    note: text(item.note),
  }))
  const completed = (Array.isArray(input.completed) ? input.completed : []).map((v) => text(v)).filter(Boolean).slice(0, MAX_ITEMS)
  const files = (Array.isArray(input.files) ? input.files : []).map((v) => text(v, 200)).filter(Boolean).slice(0, MAX_ITEMS)

  const passed = checks.filter((item) => item.exitCode === 0 && (item.text || item.command))
  const failed = checks.filter((item) => item.exitCode !== null && item.exitCode !== 0)
  const unrun = checks.filter((item) => item.exitCode === null)
  const usableEvidence = evidence.filter((item) => item.ref || item.note)

  const blockers = []
  if (!completed.length) blockers.push('没有列出本轮完成的内容')
  if (passed.length < MIN_VERIFIED && !usableEvidence.length) {
    blockers.push('没有一条真实通过的验证（命令 + exitCode=0）或可用证据（文件 / 提交 / 评论）')
  }
  if (failed.length) {
    // 失败过但后来复验通过的，按「同一 text 出现 exitCode=0」认；否则算未完成
    const retested = failed.filter((item) => passed.some((ok) => ok.text && ok.text === item.text))
    const stillFailing = failed.filter((item) => !retested.includes(item))
    if (stillFailing.length) {
      blockers.push(`这些验证仍失败，未复验通过：${stillFailing.map((item) => item.text || item.command).join('；')}`)
    }
  }
  if (unrun.length) blockers.push(`这些验证没给退出码，无法判定：${unrun.map((item) => item.text || item.command).join('；')}`)

  const decision = blockers.length ? PENDING : COMPLETE
  const publish = input.publishWorkItem !== false && decision === COMPLETE

  return {
    decision,
    issue: text(input.issue, 40),
    reason: decision === COMPLETE ? '证据齐全：有真实通过的验证或可核对产物' : blockers.join('；'),
    blockers,
    publishWorkItem: publish,
    skipWriteBack: input.publishWorkItem === false,
    completed,
    files,
    checks: [...passed, ...failed.map((item) => ({ ...item, failed: true }))],
    evidenceIds: usableEvidence.map((item) => `${item.kind}:${item.ref || item.note}`),
    comment: decision === COMPLETE ? commentMarkdown({ completed, files, passed, evidence: usableEvidence }) : '',
    guidance:
      decision === COMPLETE
        ? publish
          ? '可以交付：调用 choerodon_deliver（action=prepare → commit）把结果写回工作项。'
          : '可以交付，但按用户要求跳过工作项写回。'
        : '还不能声称完成：补齐真实验证，或如实说明剩下哪一步没做。计划、自述、只读浏览都不能当作完成依据。',
  }
}

function commentMarkdown({ completed, files, passed, evidence }) {
  const lines = ['### 交付说明', '']
  if (completed.length) {
    lines.push('**本轮完成**')
    for (const item of completed) lines.push(`- ${item}`)
    lines.push('')
  }
  if (passed.length) {
    lines.push('**验证**')
    for (const item of passed) lines.push(`- ${item.text || item.command}（exitCode=0）`)
    lines.push('')
  }
  if (files.length) {
    lines.push('**关键文件**')
    for (const item of files) lines.push(`- ${item}`)
    lines.push('')
  }
  const extras = evidence.filter((item) => item.kind !== 'check')
  if (extras.length) {
    lines.push('**产物**')
    for (const item of extras) lines.push(`- ${item.kind}：${item.ref || item.note}`)
    lines.push('')
  }
  return lines.join('\n').trim()
}
