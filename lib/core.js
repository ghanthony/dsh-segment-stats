// dsh-segment-stats — 会话段统计
// Host 半：读取会话日志 → 按「总输入骤降 / 间隔超时」推断会话段 → 按天聚合。
// 只读：不修改任何会话数据，不写回宿主持久化。
import { zstdDecompressSync } from 'node:zlib'

// ---------- 多帧 zstd 解码 ----------
// session.v4.jsonl.zstd 是多个独立 zstd 帧拼接。Node 的 zstdDecompress 只解第一帧，
// 必须按 magic (28 b5 2f fd) 切帧后逐帧解压再拼接，否则只能拿到 session 头记录。
export function decodeMultiFrame(buf) {
  const MAGIC0 = 0x28, MAGIC1 = 0xb5, MAGIC2 = 0x2f, MAGIC3 = 0xfd
  const starts = []
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === MAGIC0 && buf[i + 1] === MAGIC1 && buf[i + 2] === MAGIC2 && buf[i + 3] === MAGIC3) starts.push(i)
  }
  if (starts.length === 0) return ''
  starts.push(buf.length)
  const parts = []
  for (let k = 0; k < starts.length - 1; k++) {
    try { parts.push(zstdDecompressSync(buf.subarray(starts[k], starts[k + 1]))) } catch { /* 跳过坏帧 */ }
  }
  return Buffer.concat(parts).toString('utf8')
}

// ---------- 段规则 ----------
// 总输入 = 未命中输入(inputTokens) + 缓存读 + 缓存写。
// 相邻两条请求满足任一条件即开新段：
//   1) 前一条总输入 - 本条总输入 > dropThreshold（上下文被清空/重开）
//   2) 时间间隔 > idleMinutes（人离开后回来开启新任务）
export function splitSegments(calls, options = {}) {
  const dropThreshold = options.dropThreshold ?? 10000
  const idleMs = (options.idleMinutes ?? 30) * 60 * 1000
  const sorted = [...calls].sort((a, b) => a.at - b.at)
  const segments = []
  let prev = null
  for (const c of sorted) {
    const isHead = prev === null
      || (c.at - prev.at > idleMs)
      || (prev.total - c.total > dropThreshold)
    if (isHead) {
      segments.push({
        headAt: c.at,
        calls: 0,
        headMiss: c.miss + c.cacheWrite,
        headInput: c.total,
        why: prev === null ? 'first' : (c.at - prev.at > idleMs ? 'idle' : 'drop'),
      })
    }
    segments[segments.length - 1].calls++
    prev = c
  }
  return segments
}

// ---------- 指标 ----------
export function metricsForDay(dayCalls, segments, prices) {
  const calls = dayCalls.length
  const inputAll = dayCalls.reduce((s, c) => s + c.total, 0)
  const cacheRead = dayCalls.reduce((s, c) => s + c.cacheRead, 0)
  const tokens = dayCalls.reduce((s, c) => s + c.total + c.output, 0)
  const hitRate = inputAll > 0 ? cacheRead / inputAll : null
  const cost = dayCalls.reduce((s, c) => s + costOf(c, prices), 0)
  const per100M = tokens > 0 ? cost / tokens * 1e8 : null
  return {
    calls,
    segments: segments.length,
    headRatio: calls > 0 ? segments.length / calls : null,
    avgLength: segments.length > 0 ? calls / segments.length : null,
    hitRate,
    tokens,
    cost,
    per100M,
  }
}

// 单价（元 / 百万 token）：可按配置覆盖；缺省用 DeepSeek 空闲档，峰谷另算。
export const DEFAULT_PRICES = {
  cacheHit: 0.02,
  cacheMiss: 1.0,
  output: 4.0,
  peakMultiplier: 2,
  peakWindows: [[9, 12], [14, 18]],
}

function isPeak(at, prices) {
  const d = new Date(at)
  const dow = d.getDay()
  if (dow === 0 || dow === 6) return false
  const h = d.getHours()
  return prices.peakWindows.some(([from, to]) => h >= from && h < to)
}

function costOf(c, prices) {
  const mult = isPeak(c.at, prices) ? prices.peakMultiplier : 1
  return ((c.cacheRead * prices.cacheHit) + ((c.miss + c.cacheWrite) * prices.cacheMiss) + (c.output * prices.output)) / 1e6 * mult
}

// ---------- 日聚合 ----------
const DAY_MS = 86400000
const tzOffset = (d) => -d.getTimezoneOffset() * 60000
export const dayKey = (ms) => new Date(ms + tzOffset(new Date(ms))).toISOString().slice(0, 10)

export function buildDaily(sessions, options) {
  const prices = { ...DEFAULT_PRICES, ...(options.prices ?? {}) }
  const days = new Map()
  const get = (key) => {
    if (!days.has(key)) days.set(key, { date: key, calls: [], segments: [] })
    return days.get(key)
  }
  for (const s of sessions) {
    const segments = splitSegments(s.calls, options)
    for (const c of s.calls) get(dayKey(c.at)).calls.push(c)
    for (const seg of segments) get(dayKey(seg.headAt)).segments.push(seg)
  }
  const out = []
  for (const [date, v] of [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push({ date, ...metricsForDay(v.calls, v.segments, prices) })
  }
  return out
}

// 便捷：把一段日志文本解析成 calls 数组
export function parseCalls(text) {
  const calls = []
  let compactionEvents = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    // 预筛：工具结果等大对象的行没必要 JSON.parse。
    // 只对含目标类型标记的行做完整解析，能省掉大部分解析开销。
    if (!line.includes('"assistant/message"') && !line.includes('"compaction/')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec.type === 'compaction/summary' || rec.type === 'compaction/start') { compactionEvents++; continue }
    if (rec.type !== 'assistant/message') continue
    const u = rec.data?.usage
    if (!u) continue
    const at = rec.time
    if (!Number.isFinite(at)) continue
    const miss = Number(u.inputTokens) || 0
    const cacheRead = Number(u.cacheReadTokens) || 0
    const cacheWrite = Number(u.cacheWriteTokens) || 0
    const output = Number(u.outputTokens) || 0
    const total = miss + cacheRead + cacheWrite
    if (total + output === 0) continue
    calls.push({ at, miss, cacheRead, cacheWrite, output, total })
  }
  return { calls, compactionEvents }
}
