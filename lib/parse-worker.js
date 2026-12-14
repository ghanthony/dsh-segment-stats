// dsh-segment-stats — 解析 worker
// 每个 worker 负责一批日志文件：解压（多帧 zstd）+ 解析为逐次调用记录。
// zstd 解压与 JSON 解析都是同步阻塞的，必须放到独立线程才能真正并行。
import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { decodeMultiFrame, parseCalls } from './core.js'

// 收到文件路径就解析并回传；由主线程控制分配节奏
parentPort.on('message', (file) => {
  try {
    const text = decodeMultiFrame(readFileSync(file))
    const parsed = parseCalls(text)
    parentPort.postMessage({ file, ok: true, calls: parsed.calls, compactionEvents: parsed.compactionEvents })
  } catch (err) {
    parentPort.postMessage({ file, ok: false, error: String(err?.message ?? err) })
  }
})
