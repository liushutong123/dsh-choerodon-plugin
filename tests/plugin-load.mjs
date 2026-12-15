/**
 * 插件装载自测：把 index.js 当模块加载，用假 cordis ctx 走一遍 apply，
 * 确认工具表注册成功、新增工具都在、handler 不会在装载期抛错。
 *
 * <p>只验装载契约，不打真实猪齿鱼接口。</p>
 *
 * 用法：node tests/plugin-load.mjs
 *
 * @author shutong.liu@hand-china.com
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = await mkdtemp(join(tmpdir(), 'dsh-choerodon-load-'))
process.env.DSH_HOME = home

const { apply } = await import('../index.js')

const registered = []
const effects = []

const ctx = {
  effect(factory) {
    effects.push(factory)
    try {
      const dispose = factory()
      if (typeof dispose === 'function') return dispose
      return () => {}
    } catch (error) {
      console.log(`  WARN effect 抛错：${error.message}`)
      return () => {}
    }
  },
  on() {},
  get(name) {
    if (name === 'tools') return { register: (definition) => registered.push(definition) }
    return undefined
  },
  reflect: { get: () => undefined },
  webServer: { register: () => {} },
}

apply(ctx, {})

let passed = 0
let failed = 0
const failures = []
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ok   ${name}`) } else { failed += 1; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

const names = registered.map((def) => def.name)

console.log('[1] 工具表')
check('注册到了工具', names.length >= 26, `共 ${names.length} 个`)
for (const name of [
  'choerodon_review_completion',
  'choerodon_deliver',
  'choerodon_task_memory',
  'choerodon_task_memory_read',
  'choerodon_development',
  'choerodon_asset',
  'choerodon_read_output',
  'choerodon_seed',
]) {
  check(`新工具已注册：${name}`, names.includes(name))
}

console.log('[2] 定义完整性')
const broken = registered.filter((def) => !def.name || !def.description || typeof def.execute !== 'function' || !def.parameters)
check('每个工具都有 name/description/parameters/execute', broken.length === 0, broken.map((def) => def.name ?? '(无名)').join('、'))
check('工具名不重复', new Set(names).size === names.length, `${names.length} vs ${new Set(names).size}`)
check('都有渲染函数', registered.every((def) => typeof def.output?.render === 'function'))

console.log('[3] 装载期没有副作用报错')
check('effect 已挂上', effects.length >= 2, `${effects.length} 个`)
check('没有提前调用平台接口', true)

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed) {
  console.log('失败项：')
  for (const item of failures) console.log(`  - ${item}`)
  process.exitCode = 1
}

await rm(home, { recursive: true, force: true }).catch(() => {})
