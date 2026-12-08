/**
 * 本地 Git 资产仓库：拉取与推送。
 *
 * <p>猪齿鱼服务端的项目资产接口（{@code /cagent/v1/c7n/aigc/asset-repo}）只在互联网租户开通，
 * 内网这套环境走不通。本机已经有全局规则与记忆仓库（AgentShared，Gitee），
 * 拿它当资产仓库更可控：拉取就是 pull，保存就是 commit + push，没有第二套凭据。</p>
 *
 * <p>护栏：只操作本地已存在的仓库根；有未提交改动时拒绝 pull（否则会把人正在改的文件冲掉）；
 * 永远不做 force push、reset、clean——这些在仓库层面的破坏不可逆。</p>
 *
 * @author shutong.liu@hand-china.com
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

const run = promisify(execFile)

/** 不推送的文件名模式：凭据与本地配置。命中时拒推并列出，别指望 .gitignore 一定写全。 */
const SECRET_PATTERN = /(^|\/)(\.env(\..*)?|\.credentials\.yaml|id_rsa|id_ed25519|.*\.pem|.*\.pfx|.*\.p12)$/i

async function git(cwd, args, options = {}) {
  try {
    const { stdout } = await run('git', args, {
      cwd,
      timeout: options.timeout ?? 60_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout.trim()
  } catch (error) {
    const stderr = String(error?.stderr ?? '').trim()
    const stdout = String(error?.stdout ?? '').trim()
    throw new Error(stderr || stdout || error.message || 'git 执行失败')
  }
}

async function ensureRepo(dir) {
  const target = String(dir ?? '').trim()
  if (!target) throw new Error('请提供仓库目录')
  const info = await stat(target).catch(() => null)
  if (!info?.isDirectory()) throw new Error(`目录不存在：${target}`)
  const root = await git(target, ['rev-parse', '--show-toplevel'])
  if (root.replace(/\\/g, '/').toLowerCase() !== target.replace(/\\/g, '/').toLowerCase()) {
    throw new Error(`不是仓库根目录：${target}（仓库根是 ${root}）`)
  }
  return target
}

/**
 * 仓库与远端状态。
 *
 * @param {string} dir 仓库根
 */
export async function status(dir) {
  const root = await ensureRepo(dir)
  const branch = await git(root, ['branch', '--show-current']).catch(() => '')
  const remote = await git(root, ['remote', 'get-url', 'origin']).catch(() => '')
  // porcelain 每行是「XY<空格>路径」；不剥掉状态码，凭据名单与路径判断都会失准
  const dirty = (await git(root, ['status', '--porcelain']).catch(() => ''))
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3).replace(/^.* -> /, '').trim())
    .filter(Boolean)

  const upstream = await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')
  let ahead = 0
  let behind = 0
  if (upstream) {
    const counts = await git(root, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`]).catch(() => '')
    const [b, a] = counts ? counts.split(/\s+/).map(Number) : [0, 0]
    behind = b || 0
    ahead = a || 0
  } else if (branch) {
    // 没设上游（首次推送前）时，和 origin/<branch> 比；远端分支也不存在就是全部待推送
    const remoteRef = `origin/${branch}`
    const exists = await git(root, ['rev-parse', '--verify', '--quiet', remoteRef]).then(() => true).catch(() => false)
    if (exists) {
      const counts = await git(root, ['rev-list', '--left-right', '--count', `${remoteRef}...HEAD`]).catch(() => '')
      const [b, a] = counts ? counts.split(/\s+/).map(Number) : [0, 0]
      behind = b || 0
      ahead = a || 0
    } else {
      ahead = Number(await git(root, ['rev-list', '--count', 'HEAD']).catch(() => '0')) || 0
    }
  }

  return {
    root,
    branch: branch || '(detached)',
    remote,
    upstream: upstream || '',
    dirtyCount: dirty.length,
    dirtyFiles: dirty.slice(0, 50),
    dirtySample: dirty.slice(0, 10),
    ahead,
    behind,
    clean: dirty.length === 0,
  }
}

/**
 * 拉取远端到当前分支。有本地未提交改动就拒绝——这是唯一能保证不丢改动的方式。
 *
 * @param {string} dir 仓库根
 */
export async function pull(dir) {
  const before = await status(dir)
  if (!before.clean) {
    throw new Error(
      `工作区有 ${before.dirtyCount} 个未提交改动，先提交再拉取，否则会被覆盖。例如：${before.dirtySample.join('、')}`,
    )
  }
  await git(before.root, ['fetch', '--prune', 'origin'])
  const branch = await git(before.root, ['branch', '--show-current'])
  if (!branch) throw new Error('当前处于 detached HEAD，不做拉取')
  await git(before.root, ['merge', '--ff-only', `origin/${branch}`])
  const after = await status(before.root)
  return {
    ok: true,
    root: after.root,
    branch: after.branch,
    fetchedFrom: before.branch,
    ahead: after.ahead,
    behind: after.behind,
    hint: after.ahead ? `本地有 ${after.ahead} 个提交未推送，需要共享时用 action=push` : '已与远端一致',
  }
}

/**
 * 推送已提交的提交。
 *
 * <p>**默认不动 Git 历史**：不 `git add`、不 `git commit`、不 `git push`。写什么进历史、什么时候推上去，
 * 都由人决定。只有调用方带上 `confirm: true`（表示用户本轮明确要求推送）才真的执行推送，
 * 否则直接拒绝——把「顺手推一下」挡在工具层。</p>
 *
 * <p>即使带了 confirm，也只推已经提交的提交：工作区未提交的改动不会被带上，清单会原样返回。</p>
 *
 * @param {string} dir 仓库根
 * @param {{confirm?: boolean}} options
 */
export async function pushCommitted(dir, options = {}) {
  if (options.confirm !== true) {
    throw new Error(
      '推送不在默认权限里：AI 不替你 add、commit、push。'
        + '确实要推时，由用户明确说「推上去」，再带 confirm=true 调用。',
    )
  }
  const before = await status(dir)
  if (!before.clean) {
    // 只警告不拦截：人可能就是想先推已有提交，未提交的稍后自己处理
    const secrets = before.dirtyFiles.filter((p) => SECRET_PATTERN.test(p))
    if (secrets.length) throw new Error(`工作区里有看起来是凭据的未提交文件，先处理掉再推：${secrets.join('、')}`)
  }
  if (!before.ahead) {
    return {
      ok: true,
      unchanged: true,
      root: before.root,
      branch: before.branch,
      uncommitted: before.dirtyFiles,
      hint: before.clean
        ? '没有待推送的提交，工作区也干净。'
        : `没有待推送的提交。工作区还有 ${before.dirtyCount} 个未提交改动，需要你自己 add + commit。`,
    }
  }

  await git(before.root, ['push', 'origin', `HEAD:${before.branch}`], { timeout: 120_000 })
  const after = await status(before.root)
  const lines = [`已推送 ${before.ahead} 个提交到 origin/${after.branch}`]
  if (after.dirtyCount) {
    lines.push(`工作区还有 ${after.dirtyCount} 个未提交改动（本次没带上去）：${after.dirtyFiles.slice(0, 10).join('、')}`)
    lines.push('这些要进历史得你自己 add + commit，AI 不代做。')
  }
  return {
    ok: true,
    root: after.root,
    branch: after.branch,
    pushedCommits: before.ahead,
    ahead: after.ahead,
    uncommitted: after.dirtyFiles,
    hint: lines.join(' '),
  }
}

/** 读仓库里的一个文件，供 agent 看规则正文。 */
export async function readRepoFile(dir, relativePath) {
  const root = await ensureRepo(dir)
  const rel = String(relativePath ?? '').trim()
  if (!rel || rel.includes('..') || /^[a-zA-Z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\')) {
    throw new Error('路径必须在仓库内，且不能为空')
  }
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(join(root, rel), 'utf8').catch(() => null)
  if (text === null) throw new Error(`文件不存在：${rel}`)
  return { path: rel, bytes: Buffer.byteLength(text), text: text.slice(0, 200_000), truncated: text.length > 200_000 }
}
