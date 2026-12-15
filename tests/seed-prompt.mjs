/**
 * 会话提示词自测：种子数据段要按选项拼进工作方式约定，且不把凭据写进 prompt。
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
const options = plugin.promptOptionsOf({ seedEnvId: 'env_demo', seedSpec: '1. X（x）', seedApply: true })
check('seedEnvId 已归一', options.seedEnvId === 'env_demo')
check('seedApply 是布尔', options.seedApply === true)

console.log('[2] 选了去处')
const withSeed = await text({ seedEnvId: 'env_demo', seedSpec: '1. HFINS.DEMO（示例）\n值 | 含义\nA | 甲' })
check('带上环境名', withSeed.includes('本地测试环境'))
check('带上网关地址', withSeed.includes('127.0.0.1:9999/gtw'))
check('带上值集前缀', withSeed.includes('/hpfm/v1/0'))
check('指明用 choerodon_seed 先 plan', withSeed.includes('choerodon_seed') && withSeed.includes('action="plan"'))
check('写明残差为 0 才算完成', withSeed.includes('residual'))
check('规格正文进 prompt', withSeed.includes('HFINS.DEMO'))
check('不泄露账号', !withSeed.includes('seed-user'))
check('不泄露密码', !withSeed.includes('seed-pass-123'))

console.log('[3] 没选去处')
const withoutSeed = await text({})
check('明说本次不写环境', withoutSeed.includes('【种子数据】本次没有指定去处'))
check('固定段仍在', withoutSeed.includes('## 工作方式约定'))

console.log('[4] 选了不存在的去处')
const ghost = await text({ seedEnvId: 'env_gone' })
check('提示重新选择', ghost.includes('已不存在'))

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) process.exitCode = 1
await rm(home, { recursive: true, force: true }).catch(() => {})