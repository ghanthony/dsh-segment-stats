// dsh-segment-stats — Host 半
// 只读会话日志文件重算；注册 /api/segment-stats/overview 路由给浏览器半。
// 不走 sessionQuery.readSession：它每次都做全量重放校验，331 个会话要几十秒到几分钟。
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { Worker } from 'node:worker_threads'
import { buildDaily, parseCalls, splitSegments, dayKey, decodeMultiFrame } from './core.js'

export const name = 'dsh-segment-stats'
export const inject = ['timer', 'connection']

const ROUTE_PATH = '/api/segment-stats/overview'
const ROUTE_METHOD = 'segment-stats/overview'
const ROUTE_PROGRESS_PATH = '/api/segment-stats/progress'
const ROUTE_PROGRESS_METHOD = 'segment-stats/progress'
const CACHE_MS = 10 * 60 * 1000
const tag = '[dsh-segment-stats]'

export function apply(ctx, config = {}) {
  const connection = ctx.get('connection')

  let cache = null
  let inflight = null
  let progress = null
  // 逐会话缓存：key = 日志文件路径，value = { stamp, calls, compaction, id }
  const fileCache = new Map()

  function sessionsRoot() {
    const home = process.env.DSH_HOME || join(os.homedir(), '.dsh')
    return join(home, 'sessions')
  }

  function listLogFiles(onlyId) {
    const root = sessionsRoot()
    const out = []
    let workspaces = []
    try { workspaces = readdirSync(root) } catch { return out }
    for (const ws of workspaces) {
      let sessions = []
      try { sessions = readdirSync(join(root, ws)) } catch { continue }
      for (const sid of sessions) {
        if (onlyId && sid !== onlyId) continue
        const file = join(root, ws, sid, 'session.v4.jsonl.zstd')
        let st
        try { st = statSync(file) } catch { continue }
        out.push({ id: sid, file, mtimeMs: st.mtimeMs, size: st.size })
      }
    }
    return out
  }

  // 并发解析：把文件分给多个 worker 线程。
  // zstd 解压与 JSON 解析都是同步阻塞的，单线程里怎么排队都省不了时间。
  async function collectSessions(onlyId, onProgress) {
    const files = listLogFiles(onlyId)
    const sessions = []
    const coverage = { total: files.length, ok: 0, failed: 0, reused: 0, parsed: 0, compactionEvents: 0 }

    // 先落缓存命中的，只把「新文件或已变更文件」交给 worker
    const pending = []
    for (const f of files) {
      const stamp = f.mtimeMs + ':' + f.size
      const entry = fileCache.get(f.file)
      if (entry && entry.stamp === stamp) {
        coverage.reused++
        coverage.ok++
        coverage.compactionEvents += entry.compaction || 0
        if (entry.calls.length) sessions.push({ id: f.id, calls: entry.calls, depth: 0 })
      } else {
        pending.push(f)
      }
    }
    if (onProgress) onProgress(coverage.reused, files.length)

    if (pending.length > 0) {
      const results = await runWorkers(pending, files.length, coverage.reused, onProgress)
      for (const r of results) {
        if (!r.ok) { coverage.failed++; continue }
        const stamp = r.stamp
        const entry = { stamp, id: r.id, calls: r.calls, compaction: r.compactionEvents }
        fileCache.set(r.file, entry)
        coverage.parsed++
        coverage.ok++
        coverage.compactionEvents += entry.compaction || 0
        if (entry.calls.length) sessions.push({ id: r.id, calls: entry.calls, depth: 0 })
      }
    }
    return { sessions, coverage }
  }

  // worker 池：每个 worker 一次领一个文件，回来后再领下一个
  function runWorkers(pending, total, alreadyDone, onProgress) {
    const size = Math.max(1, Math.min(8, os.cpus().length))
    const workerFile = new URL('./parse-worker.js', import.meta.url)
    return new Promise((resolve) => {
      const results = []
      let next = 0
      let finished = 0
      let active = 0
      const workers = []
      const doneAll = () => {
        for (const w of workers) { try { w.terminate() } catch { /* ignore */ } }
        resolve(results)
      }
      const feed = (w) => {
        if (next >= pending.length) return false
        const f = pending[next++]
        active++
        w.postMessage(f.file)
        w.__current = f
        return true
      }
      for (let i = 0; i < size && i <= pending.length; i++) {
        const w = new Worker(workerFile, { type: 'module' })
        workers.push(w)
        w.on('message', (msg) => {
          const f = w.__current
          results.push({ ...msg, file: f.file, id: f.id, stamp: f.mtimeMs + ':' + f.size })
          active--
          finished++
          if (onProgress && (finished % 5 === 0 || finished === pending.length)) onProgress(alreadyDone + finished, total)
          if (!feed(w) && finished >= pending.length) doneAll()
        })
        w.on('error', (err) => {
          const f = w.__current
          if (f) results.push({ file: f.file, id: f.id, stamp: f.mtimeMs + ':' + f.size, ok: false, error: String(err?.message ?? err) })
          active--
          finished++
          if (!feed(w) && finished >= pending.length) doneAll()
        })
        if (!feed(w)) { /* 没有更多文件 */ }
      }
      if (pending.length === 0) doneAll()
    })
  }

  async function buildOverview(options) {
    const now = Date.now()
    const signature = JSON.stringify(options)
    if (cache && now - cache.builtAt < CACHE_MS && cache.signature === signature) return cache.value
    if (inflight && inflight.signature === signature) return inflight.promise
    const promise = (async () => {
      const { sessions, coverage } = await collectSessions(options.sessionId || null, (done, total) => {
        progress = { kind: options.sessionId ? 'session' : 'global', done, total, at: Date.now() }
      })
      const days = buildDaily(sessions, options)
      const recentDays = options.recentDays ?? 7
      const recent = days.slice(-recentDays)
      const totals = days.reduce((acc, d) => {
        acc.calls += d.calls
        acc.segments += d.segments
        acc.tokens += d.tokens
        acc.cost += d.cost
        return acc
      }, { calls: 0, segments: 0, tokens: 0, cost: 0 })
      const value = {
        options,
        sessionId: options.sessionId || null,
        coverage,
        days,
        recent,
        totals: {
          ...totals,
          headRatio: totals.calls ? totals.segments / totals.calls : null,
          avgLength: totals.segments ? totals.calls / totals.segments : null,
          per100M: totals.tokens ? totals.cost / totals.tokens * 1e8 : null,
        },
        builtAt: now,
      }
      cache = { builtAt: now, signature, value }
      return value
    })()
    inflight = { signature, promise }
    promise.finally(() => { if (inflight && inflight.promise === promise) inflight = null })
    return promise
  }

  let options = {
    dropThreshold: Number(config.dropThreshold) || 10000,
    idleMinutes: Number(config.idleMinutes) || 30,
    recentDays: Number(config.recentDays) || 7,
    sessionId: null,
    prices: config.prices && typeof config.prices === 'object' ? config.prices : {},
  }
  const configOptions = { ...options }

  // 预热：启动后立刻算一次全局结果，用户点开设置页直接命中缓存
  let warmed = false
  function warmUp() {
    if (warmed) return
    warmed = true
    const startedAt = Date.now()
    buildOverview({ ...configOptions })
      .then((v) => console.log(tag, '预热完成 ' + (Date.now() - startedAt) + 'ms · ' + v.coverage.ok + ' 会话 · ' + v.totals.calls + ' 次调用'))
      .catch((err) => console.warn(tag, '预热失败:', String(err?.message ?? err)))
  }
  const warmTimer = ctx.setTimeout ? ctx.setTimeout(warmUp, 3000) : null

  const disposeRpc = connection && connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const message = await request.json().catch(() => undefined)
      if (!message || message.type !== 'client-request' || typeof message.rpcId !== 'string') {
        return new Response('bad request', { status: 400 })
      }
      const respond = (result) => Response.json({ type: 'server-response', rpcId: message.rpcId, result })
      if (message.method !== ROUTE_METHOD) {
        return respond({ ok: false, error: { code: 'bad-request', message: 'unknown endpoint: ' + String(message.method) } })
      }
      try {
        const payload = message.payload ?? {}
        options = { ...configOptions }
        if (typeof payload.dropThreshold === 'number') options.dropThreshold = payload.dropThreshold
        if (typeof payload.idleMinutes === 'number') options.idleMinutes = payload.idleMinutes
        if (typeof payload.recentDays === 'number') options.recentDays = payload.recentDays
        options.sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : null
        if (payload.prices && typeof payload.prices === 'object') options.prices = payload.prices
        if (payload.refresh === true) {
          // 只有显式刷新才清缓存：文件级缓存仍然复用未变更的日志
          cache = null
        }
        const value = await buildOverview(options)
        return respond({ ok: true, value, progress })
      } catch (err) {
        return respond({ ok: false, error: { code: 'internal', message: String(err?.message ?? err) } })
      }
    },
  })

  // 进度查询：轻量独立路由，主请求算得久时前端靠它显示「扫描到哪了」
  const disposeProgress = connection && connection.fetch.register({
    path: ROUTE_PROGRESS_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const message = await request.json().catch(() => undefined)
      if (!message || message.type !== 'client-request' || typeof message.rpcId !== 'string') {
        return new Response('bad request', { status: 400 })
      }
      const respond = (result) => Response.json({ type: 'server-response', rpcId: message.rpcId, result })
      if (message.method !== ROUTE_PROGRESS_METHOD) {
        return respond({ ok: false, error: { code: 'bad-request', message: 'unknown endpoint' } })
      }
      return respond({ ok: true, value: { progress, busy: Boolean(inflight), cached: Boolean(cache) } })
    },
  })

  ctx.effect(() => () => {
    if (typeof disposeRpc === 'function') disposeRpc()
    if (typeof disposeProgress === 'function') disposeProgress()
    if (typeof warmTimer === 'function') warmTimer()
    cache = null
    inflight = null
    fileCache.clear()
  })

  console.log(tag, 'boot: route=' + ROUTE_PATH + ' connection=' + Boolean(connection) + ' root=' + sessionsRoot())
}

export { buildDaily, parseCalls, splitSegments, dayKey }
