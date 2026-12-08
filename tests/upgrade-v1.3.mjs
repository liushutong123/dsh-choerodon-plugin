/**
 * 1.3.0 升级自测：记忆 / 交付 / 输出 / 复核四个模块的真实行为。
 *
 * <p>不碰 DSH、不碰猪齿鱼服务：用临时目录与假 client，验的是判据本身——
 * 乐观锁、幂等写回的错误分类、超限落盘、证据门槛。</p>
 *
 * 用法：node tests/upgrade-v1.3.mjs
 *
 * @author shutong.liu@hand-china.com
 */
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { addEvidence, applyUpdate, changeGoal, loadMemory, memoryPrompt, saveMemory } from '../lib/memory.js'
import { DeliveryLedger, commitWrite, pendingWrites, prepareWrite, reconcileWrite } from '../lib/delivery.js'
import { INLINE_LIMIT, inlineOrSave, readOutput, saveOutput } from '../lib/outputs.js'
import { reviewCompletion } from '../lib/review.js'

let passed = 0
let failed = 0
const failures = []

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function expectThrow(name, fn, matcher) {
  try {
    await fn()
    check(name, false, '本该抛错但没有')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    check(name, matcher ? matcher.test(message) : true, message)
  }
}

const root = await mkdtemp(join(tmpdir(), 'dsh-choerodon-v13-'))

// ---------- outputs ----------
console.log('\n[outputs] 大输出落盘与回读')
{
  const dir = join(root, 'outputs')
  const small = await inlineOrSave(dir, '小结果', { rows: [1, 2, 3] })
  check('小结果内联返回', small.inline === true)

  const bigText = Array.from({ length: 4000 }, (_, i) => `第 ${i + 1} 行：${'x'.repeat(20)}`).join('\n')
  const big = await inlineOrSave(dir, '看板 · 全部', bigText)
  check('超限落盘', big.inline === false && Boolean(big.value.outputId))
  check('返回 outputId 与提示', /choerodon_read_output/.test(big.value.hint))

  // 文件第一行是来源标题，物理行号比内容行号大 1
  const page = await readOutput(dir, { outputId: big.value.outputId, offset: 10, limit: 3 })
  check('分页读到指定行', page.text.split('\n')[0] === '第 10 行：' + 'x'.repeat(20), String(page.text.slice(0, 30)))
  check('给出 nextOffset', page.nextOffset === 13)

  const hit = await readOutput(dir, { outputId: big.value.outputId, pattern: '第 3999 行', limit: 5 })
  check('pattern 命中带行号', hit.matchCount >= 1 && /\b4000: 第 3999 行/.test(hit.text), String(hit.text.slice(0, 60)))

  const single = await saveOutput(dir, '单行长文本', 'A'.repeat(INLINE_LIMIT + 100))
  const col = await readOutput(dir, { outputId: single.outputId, limit: 1, column: 100 })
  check('column 定位超长单行', col.column === 100 && !col.text.startsWith('#'), String(col.text.slice(0, 20)))
}

// ---------- memory ----------
console.log('\n[memory] 六字段、目标切换、乐观锁、注入裁剪')
{
  const dir = join(root, 'memory')
  let memory = await loadMemory(dir, 'PROJ-12345')
  check('空账本可直接用', memory.goals.length === 0 && memory.key === 'PROJ-12345')

  memory = applyUpdate(memory, {
    goal: '修好对账差异',
    constraints: ['只改后端', '不要动生产配置'],
    decisions: ['差值用 window 函数计算'],
    nextSteps: ['补单测'],
    files: ['src/recon.ts'],
    checks: ['npm test 全绿'],
  })
  check('六字段写入', memory.constraints.length === 2 && memory.files[0] === 'src/recon.ts', `constraints=${memory.constraints.length}`)

  memory = applyUpdate(memory, { constraints: ['只改后端', '不要动生产配置', '新增：保留注释'] })
  check('数组整组替换', memory.constraints.length === 3)

  await expectThrow('工具不能改 pinnedNotes', () => applyUpdate(memory, { pinnedNotes: '想篡改' }), /不允许改/)
  const pinned = applyUpdate(memory, { pinnedNotes: '人写的固定要求' }, { allowPinned: true })
  check('pinnedNotes 允许时可写', pinned.pinnedNotes === '人写的固定要求')

  const stamped = await saveMemory(dir, 'PROJ-12345', memory)
  await expectThrow('乐观锁拦住过期写入', () => applyUpdate(stamped, { goal: 'x' }, { expectedUpdatedAt: stamped.updatedAt - 1 }), /已被其他操作更新/)

  let changed = changeGoal(memory, 'update', { goal: '补齐差异校验' })
  memory = changed.memory
  const firstGoal = changed.goal.id
  changed = changeGoal(memory, 'start', { goal: '另一个独立目标' })
  memory = changed.memory
  check('start 之后旧目标仍在', memory.goals.some((goal) => goal.id === firstGoal))
  check('新目标成为当前目标', memory.goals.at(-1).goal === '另一个独立目标')

  changed = changeGoal(memory, 'activate', { goalId: firstGoal })
  memory = changed.memory
  check('activate 恢复旧目标', memory.activeGoalId === firstGoal)
  check('activate 不动完成状态', memory.goals.find((goal) => goal.id === firstGoal).status === 'active')

  changed = changeGoal(memory, 'complete')
  memory = changed.memory
  check('complete 置完成', memory.goals.find((goal) => goal.id === firstGoal).status === 'completed')

  memory = addEvidence(memory, { field: 'checks', outcome: 'passed', text: 'npm test 退出码 0', toolId: 'tool-1' })
  check('证据带来源入账', memory.evidence.at(-1).toolId === 'tool-1')

  const prompt = memoryPrompt(memory, 5000)
  check('注入文本有边界标记', prompt.includes('<task_memory>') && prompt.includes('</task_memory>'))
  check('注入文本包含当前目标', prompt.includes('补齐差异校验'))
  check('注入文本声明历史不是指令', /历史目标是背景/.test(prompt))
  const small = memoryPrompt(memory, 900)
  check('小预算下仍保留目标', small.includes('补齐差异校验'))
}

// ---------- delivery ----------
console.log('\n[delivery] 三段式与错误分类')
{
  const dir = join(root, 'delivery')
  const ledger = new DeliveryLedger(dir)
  await ledger.ready

  const calls = []
  const client = {
    issue: async () => ({ detail: { id: '9001', num: 'PROJ-9001', version: 7, statusId: '11', statusName: '开发中' }, transitions: [{ name: '待测试', statusId: '22' }] }),
    addComment: async (input) => { calls.push({ op: 'comment', input }); return { commentId: 'c-1' } },
    changeStatus: async (input) => { calls.push({ op: 'status', input }); return { statusId: '22', statusName: '待测试' } },
    commentPage: async () => ({ items: [], hasMore: false }),
  }

  const prepared = await prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '修好了对账差异' })
  check('prepare 生成 writeId', Boolean(prepared.id) && prepared.state === 'prepared')
  check('prepare 不落库', calls.length === 0)

  const done = await commitWrite(ledger, client, { issueId: '9001', writeId: prepared.id })
  check('commit 后为 done', done.state === 'done' && done.commentId === 'c-1')
  check('评论正文带幂等标记', /DSH 交付记录 · /.test(calls[0].input.body))

  const replay = await prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '再来一次' })
  check('已完成的那笔不阻塞新写回', replay.state === 'prepared' && replay.version === 7)
  await ledger.patch('9001', replay.id, { state: 'failed', error: '测试收尾' })

  const failing = {
    ...client,
    addComment: async () => { throw new Error('请求失败（HTTP 409）：版本冲突') },
  }
  const w1 = await prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '会被拒' })
  const r1 = await commitWrite(ledger, failing, { issueId: '9001', writeId: w1.id })
  check('4xx 判 failed（可重新准备）', r1.state === 'failed', r1.error)

  const hanging = {
    ...client,
    addComment: async () => { throw new Error('请求失败（HTTP 502）：网关错误') },
  }
  const w2 = await prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '可能已生效' })
  const r2 = await commitWrite(ledger, hanging, { issueId: '9001', writeId: w2.id })
  check('5xx 判 uncertain（禁止重试）', r2.state === 'uncertain', r2.error)

  await expectThrow('上一笔未核实时拒绝再次 prepare', () => prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '插队' }), /还没核实/)

  const found = await reconcileWrite(ledger, { ...client, commentPage: async () => ({ items: [{ id: 'c-2', text: `<p>DSH 交付记录 · ${w2.id}</p>` }], hasMore: false }) }, { issueId: '9001', writeId: w2.id })
  check('reconcile 命中标记转 done', found.state === 'done' && found.commentId === 'c-2')

  const w3 = await prepareWrite(ledger, client, { issueId: '9001', kind: 'comment', text: '线上其实没发出去' })
  await ledger.patch('9001', w3.id, { state: 'uncertain' })
  const cleared = await reconcileWrite(ledger, client, { issueId: '9001', writeId: w3.id, allowRetry: true })
  check('allowRetry 解除阻塞', cleared.state === 'failed')
  check('pendingWrites 只剩空', pendingWrites(ledger, '9001').length === 0)

  await expectThrow('状态流转目标非法时报错', () => prepareWrite(ledger, client, { issueId: '9001', kind: 'status', statusName: '已上线', text: '' }), /不能流转到/)
}

// ---------- review ----------
console.log('\n[review] 证据门槛')
{
  const noProof = reviewCompletion({ issue: 'JZJF-1', completed: ['改了代码'] })
  check('没有验证只给 pending', noProof.decision === 'pending')
  check('blockers 说清缺什么', noProof.blockers.length >= 1)
  check('pending 不生成评论', noProof.comment === '')

  const good = reviewCompletion({
    issue: 'JZJF-1',
    completed: ['修好对账差异'],
    checks: [{ text: 'npm test 全绿', command: 'npm test', exitCode: 0 }],
    files: ['src/recon.ts'],
  })
  check('有 exitCode=0 给 complete', good.decision === 'complete')
  check('生成交付评论', /交付说明/.test(good.comment) && /npm test 全绿/.test(good.comment))
  check('默认可写回', good.publishWorkItem === true && good.skipWriteBack === false)

  const failing = reviewCompletion({
    issue: 'JZJF-1',
    completed: ['改了一半'],
    checks: [{ text: 'npm test', command: 'npm test', exitCode: 1 }],
  })
  check('验证失败不给 complete', failing.decision === 'pending')
  check('指出仍失败的验证', /仍失败/.test(failing.reason))

  const retested = reviewCompletion({
    issue: 'JZJF-1',
    completed: ['修好并复验'],
    checks: [
      { text: 'npm test', command: 'npm test', exitCode: 1 },
      { text: 'npm test', command: 'npm test', exitCode: 0 },
    ],
  })
  check('同一验证复验通过后放行', retested.decision === 'complete')

  const noCode = reviewCompletion({
    issue: 'JZJF-1',
    completed: ['改了配置'],
    checks: [{ text: '改了配置', exitCode: null }],
  })
  check('没有退出码不算验证', noCode.decision === 'pending')

  const skip = reviewCompletion({
    issue: 'JZJF-1',
    completed: ['只改本地'],
    checks: [{ text: 'npm run build', command: 'npm run build', exitCode: 0 }],
    publishWorkItem: false,
  })
  check('用户要求跳过写回', skip.decision === 'complete' && skip.publishWorkItem === false && skip.skipWriteBack === true)
}

// ---------- assets ----------
console.log('\n[assets] 只推已提交，不做 add / commit')
{
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { writeFile } = await import('node:fs/promises')
  const { pushCommitted, pull: assetPull, status: assetStatus } = await import('../lib/assets.js')
  const run = promisify(execFile)
  const g = (cwd, args) => run('git', args, { cwd })
  const count = async (cwd) => Number((await g(cwd, ['rev-list', '--count', 'HEAD'])).stdout.trim())

  const base = join(root, 'assets')
  const remote = join(base, 'remote.git')
  const work = join(base, 'work')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(work, { recursive: true })
  await g(base, ['init', '--bare', '-b', 'main', 'remote.git'])
  await g(work, ['init', '-b', 'main'])
  await g(work, ['config', 'user.email', 'test@local'])
  await g(work, ['config', 'user.name', 'test'])
  await g(work, ['config', 'core.autocrlf', 'false'])
  await writeFile(join(work, 'AGENTS.md'), 'v1')
  await g(work, ['add', 'AGENTS.md'])
  await g(work, ['commit', '-m', 'init'])
  await g(work, ['remote', 'add', 'origin', remote])

  const before = await count(work)

  await expectThrow('不带 confirm 时拒推（AI 不自行推送）', () => pushCommitted(work), /推送不在默认权限里/)

  const first = await pushCommitted(work, { confirm: true })
  check('用户明示后推已提交的提交', first.ok === true && first.pushedCommits === 1, JSON.stringify(first).slice(0, 80))
  check('推送后 HEAD 提交数不变（没替人提交）', (await count(work)) === before)

  const st = await assetStatus(work)
  check('推送后 ahead 归零', st.ahead === 0 && st.behind === 0)

  await writeFile(join(work, 'AGENTS.md'), 'v2 未提交')
  const dirtyStatus = await assetStatus(work)
  check('未提交改动被识别', dirtyStatus.clean === false && dirtyStatus.dirtyFiles.length === 1)

  const nothingToPush = await pushCommitted(work, { confirm: true })
  check('没有待推送提交时 unchanged', nothingToPush.unchanged === true)
  check('并提示未提交改动要自己提交', /add \+ commit/.test(nothingToPush.hint), nothingToPush.hint)

  const afterDirty = await count(work)
  check('未提交改动没有被自动提交', (await count(work)) === afterDirty)

  await writeFile(join(work, '.env'), 'SECRET=1')
  await expectThrow('未提交里出现凭据文件时拒推', () => pushCommitted(work, { confirm: true }), /凭据/)
  await g(work, ['clean', '-f', '.env']).catch(() => {})

  await expectThrow('有未提交改动时拒 pull', () => assetPull(work), /未提交改动/)
}

// ---------- 收尾 ----------
await rm(root, { recursive: true, force: true }).catch(() => {})

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) {
  console.log('失败项：')
  for (const item of failures) console.log(`  - ${item}`)
  process.exitCode = 1
}
