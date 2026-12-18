/**
 * 会话提示词自测：种子数据段按「是否自动配置」拼进工作方式约定，且不把凭据写进 prompt。
 *
 * 用法：node tests/seed-prompt.mjs
 *
 * @author shutong.liu@hand-china.com
 */
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = await mkdtemp(join(tmpdir(), 'dsh-choerodon-prompt-'))
process.env.DSH_HOME = home

const dataDir = join(home, 'choerodon-harness')
await mkdir(dataDir, { recursive: true })
await writeFile(join(dataDir, 'test-environments.json'), JSON.stringify({
  version: 1,
  items: [
    {
      id: 'env_demo',
      name: '本地测试环境',
      baseUrl: 'http://127.0.0.1:9999/gtw',
      authMode: 'password',
      username: 'seed-user',
      password: 'seed-pass-123',
      organizationId: 0,
      createdAt: Date.now(),
    },
  ],
}, null, 2), 'utf8')

const { ChoerodonPlugin } = await import('../index.js')
const ctx = {
  effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {} },
  on() {},
  get: () => undefined,
  reflect: { get: () => undefined },
  webServer: { register: () => () => {} },
}
const plugin = new ChoerodonPlugin(ctx, {})

let passed = 0
let failed = 0
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ok   ${name}`) }
  else { failed += 1; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

const text = (promptOptions) => plugin.workStyleTail(plugin.promptOptionsOf(promptOptions)).then((lines) => lines.join('\n'))

console.log('[1] 选项归一')
const options = plugin.promptOptionsOf({ testEnvId: 'env_demo', seedAuto: true })
check('testEnvId 已归一', options.testEnvId === 'env_demo')
check('seedAuto 是布尔', options.seedAuto === true)
check('未勾选时 seedAuto 为 false', plugin.promptOptionsOf({}).seedAuto === false)

console.log('[2] 自动配置 + 已选测试环境')
const auto = await text({ testEnvId: 'env_demo', seedAuto: true })
check('带上环境名', auto.includes('本地测试环境'))
check('带上网关地址', auto.includes('127.0.0.1:9999/gtw'))
check('写明自动配置已开启', auto.includes('自动配置已开启'))
check('指明用 choerodon_seed', auto.includes('choerodon_seed'))
check('先 save 再 plan 后 apply', auto.includes('action="save"') && auto.includes('action="plan"') && auto.includes('action="apply"'))
check('写明残差为 0 才算完成', auto.includes('residual'))
check('说明结构化数据包包含 lov 与 imp', auto.includes('"kind":"lov"') && auto.includes('"kind":"imp"'))
check('不需要逐次确认', auto.includes('不用再问我'))
check('要求数据包保存到项目 docs', auto.includes('docs') && auto.includes('dir='))
check('不泄露账号', !auto.includes('seed-user'))
check('不泄露密码', !auto.includes('seed-pass-123'))

console.log('[3] 未开启自动配置')
const manual = await text({ testEnvId: 'env_demo', seedAuto: false })
check('写明未开启自动配置', manual.includes('未开启自动配置'))
check('要求保存结构化种子数据包', manual.includes('结构化种子数据包') && manual.includes('action="save"'))
check('要求数据包保存到项目 docs', manual.includes('docs') && manual.includes('dir='))
check('提示到测试环境页手动执行', manual.includes('测试环境 → 种子数据'))
check('不要求 apply 落库', !manual.includes('action="apply"'))
check('固定段仍在', manual.includes('## 工作方式约定'))

console.log('[4] 开启自动配置但没选测试环境')
const noEnv = await text({ seedAuto: true })
check('说明无法自动落库', noEnv.includes('没有选择测试环境') || noEnv.includes('无法自动落库'))
check('仍要求输出结构化数据包', noEnv.includes('结构化种子数据包') && noEnv.includes('action="save"'))

console.log('[5] 测试环境已不存在')
const ghost = await text({ testEnvId: 'env_gone', seedAuto: true })
check('提示环境已不存在', ghost.includes('已不存在'))
check('不声称会自动落库', ghost.includes('没有选择测试环境') || ghost.includes('无法自动落库'))

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) process.exitCode = 1
await rm(home, { recursive: true, force: true }).catch(() => {})
