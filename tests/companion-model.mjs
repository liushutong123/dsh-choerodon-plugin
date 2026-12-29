import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, ChoerodonPlugin } from '../index.js'

test('伙伴页选择模型、保存失败保留原值、切回默认', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const code = source.slice(source.indexOf('function CompanionTab('), source.indexOf('const HOST_FEATURES_NEEDED'))
  const models = ['a', 'b'].map(provider => ({ provider, model: 'same', name: '同名' }))
  const values = [{ models, ...models[0], pinned: false }]
  let index, picker, fail = false
  const calls = []
  const render = runInNewContext(`(${code.trim().split('/**\n     * 界面依赖')[0]})`, {
    useState(initial) {
      const i = index++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], next => { values[i] = typeof next === 'function' ? next(values[i]) : next }]
    },
    useRef: current => ({ current }), useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn,
    Button: 'button', Select: 'Select',
    h(tag, props) { if (tag === 'select' && props['aria-label'] === 'AI 伙伴模型') picker = props },
    async api(path, { body }) {
      calls.push([path, body.selection])
      if (fail) throw new Error('写入失败')
      return { pinned: !!body.selection, ...(body.selection ?? models[0]) }
    },
  })
  function view() {
    index = 0
    render({ state: { loggedIn: true } })
    assert.ok(picker, '没有 AI 伙伴模型选择器')
    return picker
  }
  assert.equal(view().value, '')
  await view().onChange({ target: { value: '1' } })
  assert.equal(view().value, '1')
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['/companion/model', { provider: 'b', model: 'same' }])
  fail = true
  await view().onChange({ target: { value: '' } })
  assert.equal(view().value, '1')
  fail = false
  await view().onChange({ target: { value: '' } })
  assert.equal(view().value, '')
  assert.equal(calls.at(-1)[1], null)
})

test('伙伴模型选择跨实例恢复，普通对话和工作项开工都使用所选路由', async t => {
  const root = await mkdtemp(join(tmpdir(), 'choerodon-companion-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    t.diagnostic(`隔离目录：${root}`)
  })
  const calls = []
  const fallback = { provider: 'a', model: 'shared' }
  const selected = { provider: 'b', model: 'shared' }
  const llm = {
    listProviders: () => [{ id: 'a' }, { id: 'b' }],
    listModels: async provider => [{ provider, id: 'shared', name: '模型', apiKey: 'private' }],
    async *stream({ provider, model }) {
      calls.push({ provider, model })
      yield { type: 'text-delta', text: 'ok' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  t.mock.method(ChoerodonPlugin.prototype, 'autoWire', async function () { this.state.token = 'fixture' })
  t.mock.method(ChoerodonPlugin.prototype, 'skillCatalog', async () => [])
  let handler
  const mount = () => apply({
    effect: fn => fn(), on() {}, webServer: { register(route) { handler = route.handler } },
    get: key => ({ llm, agentDefaultModel: { currentSelection: () => fallback } })[key],
  })
  mount()
  const server = createServer((req, res) => handler(req, res)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  async function request(path, body, status = 200) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/choerodon/companion/${path}`,
      body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
    const raw = await response.text()
    assert.equal(response.status, status, raw)
    return raw.startsWith('data:') ? raw.trim().split('\n\n').map(line => JSON.parse(line.slice(5))) : JSON.parse(raw)
  }
  const chat = () => request('chat', { messages: [{ role: 'user', content: 'hello' }] })
  assert.equal((await chat())[0].provider, 'a')
  await request('model', { selection: selected })
  mount()
  const info = await request('info')
  assert.equal(info.provider, 'b')
  assert.equal(info.models.length, 2)
  assert.ok(!JSON.stringify(info).includes('private'))
  assert.equal((await request('chat', { expectedModel: selected, messages: [{ role: 'user', content: 'hello' }] }))[0].provider, 'b')
  const events = await request('kickoff', { expectedModel: selected, issue: { num: 'TEST-1' } })
  assert.equal(events.find(e => e.t === 'meta')?.provider, 'b')
  assert.deepEqual(calls, [fallback, selected, selected])
  for (const path of ['chat', 'kickoff']) {
    const stale = await request(path, { expectedModel: fallback, issue: { num: 'TEST-1' }, messages: [{ role: 'user', content: 'stale' }] }, 409)
    assert.match(stale.message, /已变化/)
  }
  assert.equal(calls.length, 3)
  await request('model', { selection: { provider: 'b', model: 'unknown' } }, 400)
  await request('model', {}, 400)
  assert.equal((await request('info')).provider, 'b')
  const catalog = llm.listModels
  llm.listModels = async provider => {
    if (provider === 'b') throw new Error('private')
    return catalog(provider)
  }
  const partial = await request('info')
  assert.deepEqual(partial.models.map(row => row.provider), ['a'])
  assert.equal(partial.unavailable, true)
  assert.match((await chat())[0].message, /不可用/)
  assert.equal(calls.length, 3)
  assert.equal((await request('model', { selection: null })).pinned, false)
  assert.equal((await chat())[0].provider, 'a')
  assert.deepEqual(calls.at(-1), fallback)
  llm.listModels = catalog
  await request('model', { selection: selected })
  t.mock.method(ChoerodonPlugin.prototype, 'writeCompanionJson', async () => { throw new Error('private') })
  const failure = await request('model', { selection: null }, 500)
  assert.match(failure.message, /保存失败/)
  assert.equal((await request('info')).provider, 'b')
})
