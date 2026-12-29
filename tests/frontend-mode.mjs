import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { ChoerodonPlugin } from '../index.js'

const plugin = Object.create(ChoerodonPlugin.prototype)
plugin.plainTestEnv = async id => id === 'qa' ? {
  name: '测试站', baseUrl: 'https://qa.example.invalid', authMode: 'password',
  database: { type: 'mysql', host: 'private-db' }, redis: { nodes: ['private-cache'] }, password: 'private-password',
} : null

test('前端按选定目录开发，验证与交付不携带后端资源或种子操作', async () => {
  const options = plugin.promptOptionsOf({ workMode: 'frontend', testEnvId: 'qa', seedAuto: true, autoDeliver: true })
  const kickoff = await plugin.issueKickoffText({ detail: { num: 'TEST-1', summary: '页面' }, worktreePath: 'web', promptOptions: options })
  assert.match(kickoff, /前端开发/)
  assert.match(kickoff, /package\.json/)
  assert.match(kickoff, /交互/)
  assert.match(kickoff, /截图/)
  assert.match(kickoff, /qa\.example\.invalid/)
  assert.match(kickoff, /choerodon_review_completion/)
  assert.match(kickoff, /choerodon_deliver/)
  assert.doesNotMatch(kickoff, /private-|hfins-front|不修改任何前端|choerodon_seed|数据库|Redis|种子数据/)
  assert.equal(options.seedAuto, false)
})

test('同一工单切换模式不串会话，老会话继续复用原键', async () => {
  const owner = Object.create(plugin)
  const base = { repoPath: 'repo', worktreePath: 'web', branch: 'uat', issueNum: 'TEST-1' }
  owner.state = { issueSessions: { 'repo|uat|TEST-1': 'legacy', 'repo|uat|TEST-1|frontend': 'web' } }
  owner.sessions = new Set(['legacy', 'web'])
  owner.ctx = { get: () => undefined }
  owner.sessionExists = async () => true
  owner.attachWorkspaceSession = async () => ({ workspaceId: 'w' })
  for (const [workMode, expected] of [[undefined, 'legacy'], ['frontend', 'web'], ['backend', 'legacy']]) {
    const result = await owner.createIssueSession({ ...base, promptOptions: owner.promptOptionsOf({ workMode }) })
    assert.equal(result.sessionId, expected)
    assert.equal(result.reused, true)
  }
})

test('默认和后端保持原开关，前端无可用环境时只做本地验证', async () => {
  const tail = async input => (await plugin.workStyleTail(plugin.promptOptionsOf(input))).join('\n')
  assert.equal(await tail({}), await tail({ workMode: 'backend' }))
  assert.match(await tail({}), /不修改任何前端代码/)
  const full = await tail({ modifyFrontend: true, testEnvId: 'qa', seedAuto: true })
  assert.match(full, /hfins-front/)
  assert.match(full, /自动配置已开启/)
  assert.match(await tail({ workMode: 'frontend' }), /mock 或本地方式/)
  assert.match(await tail({ workMode: 'frontend', testEnvId: 'missing' }), /环境已不存在/)
})

test('面板记住工作方式，建会话请求与工具契约均传递 workMode', async () => {
  const source = file => readFile(new URL(file, import.meta.url), 'utf8')
  const client = await source('../client.js')
  const host = await source('../index.js')
  const tool = host.slice(host.indexOf("name: 'choerodon_worktree'"), host.indexOf("name: 'choerodon_update'"))
  assert.ok(client.includes("localStorage.getItem('c7n.workMode')"))
  assert.ok(client.includes("localStorage.setItem('c7n.workMode'"))
  assert.ok(client.includes('workMode: payload.workMode'))
  assert.ok(tool.includes("enum: ['backend', 'frontend']"))
  assert.ok(tool.includes('workMode: args?.workMode'))
})

test('就地接单把前端模式带入系统提示、草稿和会话记录', async () => {
  const owner = Object.create(plugin)
  owner.state = {}
  owner.writeIssueContext = async () => ({ contextRelative: 'context.md' })
  owner.ensureFolders = owner.persist = async () => {}
  owner.bindIssueToSession = async () => ({})
  owner.exec = async () => ({ ok: true })
  owner.worktreePathOfBranch = async () => 'web'
  owner.createIssueSession = async ({ brief, kickoff, promptOptions }) => {
    for (const text of [brief, kickoff]) {
      assert.match(text, /前端开发/)
      assert.doesNotMatch(text, /choerodon_seed|hfins-front/)
    }
    return { sessionId: 'web-session', promptOptions }
  }
  const result = await owner.openFixedSession({ root: 'web', fixedBranch: 'uat', issueNum: 'TEST-1',
    detail: { detail: { num: 'TEST-1', summary: '页面' } }, input: { workMode: 'frontend' } })
  assert.equal(result.sessionId, 'web-session')
  assert.equal(owner.state.worktrees[0].promptOptions?.workMode, 'frontend')
  await assert.rejects(owner.openFixedSession({ root: 'web', fixedBranch: '' }), /分支名不合法/)
})
