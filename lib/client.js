// dsh-segment-stats — 浏览器半
// DSH 0.3.x 客户端约定：
//   1) 必须 window.__ModuleLoader__.load({ id: 包名, factory(require) {...} })
//   2) require 只保证有 'react'；没有 'react-dom'，所以不能用 createPortal
//   3) 浮层用 position:fixed + 点击事件坐标定位，不依赖任何 ref
//   4) 组件内任何异常都必须自己吞掉，否则插槽会整体崩溃（按钮会连浮层一起消失）
window.__ModuleLoader__.load({
  id: 'dsh-segment-stats',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const RPC_CHANNEL = '/api'
    const RPC_METHOD = 'segment-stats/overview'
    const RPC_PROGRESS = 'segment-stats/progress'

    const CSS = `
.ss-root{font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--dsh-text,#0f172a);padding:6px 0}
.ss-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.ss-head h2{font-size:16px;font-weight:700;margin:0}
.ss-sub{font-size:11.5px;color:#94a3b8}
.ss-ctl{display:flex;gap:14px;flex-wrap:wrap;align-items:flex-end;margin-bottom:14px}
.ss-ctl label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#64748b}
.ss-ctl input{width:130px;padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;font:inherit;background:var(--dsh-surface,#fff);color:inherit}
.ss-btn{padding:6px 14px;border:1px solid #cbd5e1;border-radius:6px;background:var(--dsh-surface,#fff);cursor:pointer;font:inherit;color:inherit}
.ss-btn:hover{background:#f1f5f9}
.ss-kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:12px}
.ss-card{border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;background:var(--dsh-surface,#fff)}
.ss-card i{display:block;font-style:normal;font-size:10.5px;color:#94a3b8}
.ss-card b{display:block;font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.3}
.ss-card small{font-size:10.5px;color:#64748b}
.ss-table{width:100%;border-collapse:collapse;font-size:12px}
.ss-table th{text-align:left;font-weight:600;color:#475569;padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;white-space:nowrap}
.ss-table td{padding:5px 8px;border-bottom:1px solid #f1f5f9;font-variant-numeric:tabular-nums}
.ss-table td.r,.ss-table th.r{text-align:right}
.ss-chart{width:100%;height:auto;display:block;margin:4px 0 6px}
.ss-note{font-size:11px;color:#94a3b8;margin-top:8px;line-height:1.7}
.ss-err{color:#dc2626;background:#fee2e2;border-radius:6px;padding:8px 10px;margin-bottom:10px;font-size:12px}
.ss-dock{display:flex;flex-direction:column;align-items:flex-start}
.ss-trigger{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #cbd5e1;border-radius:999px;background:var(--dsh-surface,#fff);color:#475569;font:11.5px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;cursor:pointer;font-variant-numeric:tabular-nums;white-space:nowrap;flex-wrap:nowrap}
.ss-trigger:hover{background:#f1f5f9;color:#0f172a}
.ss-dot{width:6px;height:6px;border-radius:50%;background:#dc2626;flex:none}
.ss-caret{opacity:.5;margin-left:2px}
.ss-anchor{position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:9999;pointer-events:none}
.ss-pop{position:absolute;box-sizing:border-box;width:440px;max-width:440px;max-height:70vh;overflow:auto;border:1px solid #cbd5e1;border-radius:12px;padding:12px 14px;background:var(--dsh-surface,#fff);box-shadow:0 8px 28px rgba(15,23,42,.18);pointer-events:auto;transform:translateY(-100%)}
.ss-pop .ss-table{font-size:11px;table-layout:fixed}
.ss-pop .ss-table th,.ss-pop .ss-table td{padding:4px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ss-pop .ss-kpi{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.ss-pop .ss-card b{font-size:16px}
.ss-pop-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.ss-pop-head h2{font-size:14px;font-weight:700;margin:0}
.ss-pop-head .ss-sub{margin-left:auto}
.ss-pop-x{border:0;background:transparent;font-size:15px;line-height:1;color:#94a3b8;cursor:pointer;padding:2px 6px}
.ss-pop-x:hover{color:#0f172a}
`

    const fmtPct = (v) => (v == null || Number.isNaN(v) ? '—' : (v * 100).toFixed(2) + '%')
    const fmtNum = (v, d = 1) => (v == null || Number.isNaN(v) ? '—' : v.toFixed(d))
    const fmtInt = (v) => (v == null ? '—' : Math.round(v).toLocaleString('zh-CN'))
    const fmtMoney = (v) => (v == null ? '—' : '¥' + v.toFixed(2))
    function fmtTokens(v) {
      if (v == null) return '—'
      if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B'
      if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M'
      if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'
      return String(Math.round(v))
    }

    function chartSvg(recent) {
      if (!recent || recent.length === 0) return '<p class="ss-sub">暂无数据</p>'
      const W = 760, H = 190, padL = 46, padR = 58, padT = 18, padB = 26
      const iw = W - padL - padR, ih = H - padT - padB
      const n = Math.max(recent.length, 2)
      const x = (i) => padL + (iw * i) / (n - 1)
      const ratios = recent.map((d) => (d.headRatio ?? 0) * 100)
      const lens = recent.map((d) => d.avgLength ?? 0)
      const rMax = Math.max(...ratios, 0.5)
      const lMax = Math.max(...lens, 1)
      const yR = (v) => padT + ih - (ih * v) / rMax
      const yL = (v) => padT + ih - (ih * v) / lMax
      const lineR = recent.map((d, i) => `${x(i).toFixed(1)},${yR(ratios[i]).toFixed(1)}`).join(' ')
      const lineL = recent.map((d, i) => `${x(i).toFixed(1)},${yL(lens[i]).toFixed(1)}`).join(' ')
      const dotsR = recent.map((d, i) => `<circle cx="${x(i).toFixed(1)}" cy="${yR(ratios[i]).toFixed(1)}" r="3" fill="#dc2626"/>`).join('')
      const dotsL = recent.map((d, i) => `<circle cx="${x(i).toFixed(1)}" cy="${yL(lens[i]).toFixed(1)}" r="3" fill="#1d4ed8"/>`).join('')
      const labels = recent.map((d, i) => `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9.5" fill="#94a3b8">${d.date.slice(5)}</text>`).join('')
      const grid = [0, 0.5, 1].map((f) => `<line x1="${padL}" y1="${(padT + ih * f).toFixed(1)}" x2="${W - padR}" y2="${(padT + ih * f).toFixed(1)}" stroke="#eef2f7"/>`).join('')
      return `<svg class="ss-chart" viewBox="0 0 ${W} ${H}" role="img">
${grid}
<text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="9" fill="#dc2626">${rMax.toFixed(1)}%</text>
<text x="${padL - 8}" y="${padT + ih + 4}" text-anchor="end" font-size="9" fill="#dc2626">0%</text>
<text x="${W - padR + 8}" y="${padT + 4}" font-size="9" fill="#1d4ed8">${lMax.toFixed(0)} 轮</text>
<polyline points="${lineR}" fill="none" stroke="#dc2626" stroke-width="1.8" opacity=".55"/>
<polyline points="${lineL}" fill="none" stroke="#1d4ed8" stroke-width="1.8" opacity=".55"/>
${dotsR}${dotsL}${labels}
<text x="${padL}" y="11" font-size="9.5" fill="#dc2626">■ 段首占比</text>
<text x="${padL + 70}" y="11" font-size="9.5" fill="#1d4ed8">■ 均段长</text>
</svg>`
    }

    function tableHtml(days) {
      if (!days || days.length === 0) return '<p class="ss-sub">暂无数据</p>'
      const body = days.slice().reverse().map((d) => `<tr>
<td title="${d.date}">${d.date.slice(5)}</td><td class="r">${fmtInt(d.calls)}</td><td class="r">${fmtInt(d.segments)}</td>
<td class="r">${fmtPct(d.headRatio)}</td><td class="r">${fmtNum(d.avgLength)}</td><td class="r">${fmtPct(d.hitRate)}</td>
<td class="r">${fmtTokens(d.tokens)}</td><td class="r">${fmtMoney(d.cost)}</td>
<td class="r">${d.per100M == null ? '—' : '¥' + d.per100M.toFixed(2)}</td></tr>`).join('')
      return `<table class="ss-table"><thead><tr>
<th>日期</th><th class="r">请求</th><th class="r">段数</th><th class="r">段首占比</th>
<th class="r">均段长</th><th class="r">命中率</th><th class="r">总token</th><th class="r">费用</th><th class="r">每亿费用</th>
</tr></thead><tbody>${body}</tbody></table>`
    }

    function kpiHtml(value) {
      const t = value && value.totals
      if (!t) return ''
      const cov = value.coverage
      return `
<div class="ss-card"><i>段首占比</i><b>${fmtPct(t.headRatio)}</b><small>${fmtInt(t.segments)} 段 / ${fmtInt(t.calls)} 请求</small></div>
<div class="ss-card"><i>均段长</i><b>${fmtNum(t.avgLength)} 轮</b><small>每段连续追问</small></div>
<div class="ss-card"><i>总 token</i><b>${fmtTokens(t.tokens)}</b><small>未缓存 + 输出 + 缓存读写</small></div>
<div class="ss-card"><i>每亿费用</i><b>${t.per100M == null ? '—' : '¥' + t.per100M.toFixed(2)}</b><small>按内置单价重算</small></div>
<div class="ss-card"><i>覆盖会话</i><b>${cov ? fmtInt(cov.ok) : '—'}</b><small>${cov ? `共 ${cov.total} · 失败 ${cov.failed}` : ''}</small></div>`
    }

    // 数据通道：优先 package 私有 RPC（/api 通道），失败也只降级不抛到大层
    async function callRpc(rpc, method, payload) {
      if (!rpc || typeof rpc.call !== 'function') throw new Error('数据通道不可用')
      const res = await rpc.call(RPC_CHANNEL, method, payload)
      if (res && res.ok === false) throw new Error(res?.error?.message || '请求失败')
      if (res && res.ok === true) return res.value
      return res
    }

    function Panel({ rpc, mode, sessionId }) {
      const [view, setView] = React.useState({ kpi: '', table: '', chart: '', status: '读取中…', error: '' })
      const [summary, setSummary] = React.useState('')
      const [open, setOpen] = React.useState(false)
      const [pos, setPos] = React.useState(null)
      const busyRef = React.useRef ? React.useRef(false) : { current: false }
      const [forceKey, setForceKey] = React.useState(0)

      React.useEffect(() => {
        let cancelled = false
        const busy = busyRef
        if (busy.current) return () => {}
        busy.current = true
        setView((p) => ({ ...p, status: '计算中…', error: '' }))
        const payload = { recentDays: 7 }
        if (forceKey > 0) payload.refresh = true
        if (mode === 'session') {
          if (!sessionId) {
            setView((p) => ({ ...p, status: '未关联会话' }))
            busy.current = false
            return () => {}
          }
          payload.sessionId = sessionId
        }
        callRpc(rpc, RPC_METHOD, payload)
          .then((value) => {
            if (cancelled) return
            const t = value && value.totals
            if (t && mode === 'session') {
              setSummary(`${fmtInt(t.segments)} · ${fmtPct(t.headRatio)} · ${fmtNum(t.avgLength)} · ${t.per100M == null ? '—' : '¥' + t.per100M.toFixed(2)}`)
            }
            setView({
              kpi: kpiHtml(value),
              table: tableHtml(value.days),
              chart: mode === 'global' ? chartSvg(value.recent) : '',
              error: '',
              status: '更新于 ' + new Date().toLocaleTimeString('zh-CN'),
            })
          })
          .catch((err) => {
            if (!cancelled) setView((p) => ({ ...p, error: String((err && err.message) || err), status: '读取失败' }))
          })
          .finally(() => { busy.current = false })
        return () => { cancelled = true }
      }, [rpc, mode, sessionId, forceKey])

      // 定位要相对「最近的定位祖先」而不是视口：
      // composer 的祖先可能带 transform，会让 position:fixed 以它为原点。
      const W = 440
      const onTrigger = (e) => {
        if (open) { setOpen(false); return }
        const btn = e && e.currentTarget
        if (!btn) { setPos({ left: 8, top: 8 }); setOpen(true); return }
        const r = btn.getBoundingClientRect()
        const op = btn.offsetParent || document.body
        const opr = op.getBoundingClientRect()
        const vw = window.innerWidth || 1200
        // 浮层底边贴按钮上沿 8px，左边缘与按钮对齐，并夹在视口内
        let left = r.left - opr.left + (op.scrollLeft || 0)
        let top = r.top - opr.top + (op.scrollTop || 0) - 20
        left = Math.max(8, Math.min(left, vw - W - 12))
        top = Math.max(8, top)
        setPos({ left, top })
        setOpen(true)
      }

      if (mode === 'global') {
        return h('div', { className: 'ss-root' },
          h('div', { className: 'ss-head' }, h('h2', null, '会话段统计'), h('span', { className: 'ss-sub' }, view.status)),
          h('div', { className: 'ss-ctl' },
            h('label', null, '骤降阈值（token）', h('input', { type: 'number', min: 0, step: 1000, defaultValue: 10000, 'data-ss': 'drop' })),
            h('label', null, '空闲阈值（分钟）', h('input', { type: 'number', min: 1, step: 1, defaultValue: 30, 'data-ss': 'idle' })),
            h('button', { className: 'ss-btn', type: 'button', onClick: () => setForceKey((k) => k + 1) }, '重新计算')),
          view.error ? h('div', { className: 'ss-err' }, view.error) : null,
          h('div', { className: 'ss-kpi', dangerouslySetInnerHTML: { __html: view.kpi } }),
          h('div', { className: 'ss-card', style: { marginBottom: 12 } },
            h('i', null, '最近 7 日趋势'),
            h('div', { dangerouslySetInnerHTML: { __html: view.chart } })),
          h('div', { className: 'ss-card' },
            h('i', null, '每日明细'),
            h('div', { dangerouslySetInnerHTML: { __html: view.table } })))
      }

      // 零尺寸锚点容器：固定定位、宽高为 0，浮层挂在里面，
      // 保证不参与 composer 的布局，因此不会挤压会话区和输入框。
      const popup = open
        ? h('div', { className: 'ss-anchor' },
          h('div', { className: 'ss-pop', style: pos || { left: 8, top: 8 } },
          h('div', { className: 'ss-pop-head' },
            h('h2', null, '本会话段统计'),
            h('span', { className: 'ss-sub' }, view.status),
            h('button', { className: 'ss-pop-x', type: 'button', 'aria-label': '关闭', onClick: () => setOpen(false) }, '×')),
          view.error ? h('div', { className: 'ss-err' }, view.error) : null,
          h('div', { className: 'ss-kpi', dangerouslySetInnerHTML: { __html: view.kpi } }),
          h('div', { className: 'ss-card' },
            h('i', null, '本会话逐日明细'),
            h('div', { dangerouslySetInnerHTML: { __html: view.table } }))))
        : null

      return h('div', { className: 'ss-dock' },
        h('button', {
          type: 'button',
          className: 'ss-trigger',
          title: open ? '收起' : '点开查看本会话段统计',
          'aria-expanded': open,
          onClick: onTrigger,
        },
          h('span', { className: 'ss-dot' }),
          summary || '段统计',
          open ? h('span', { className: 'ss-caret' }, '▾') : null),
        popup)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          const slots = ctx && typeof ctx.get === 'function' ? ctx.get('slots') : null
          if (!slots || typeof slots.inject !== 'function') return
          // connection 服务：新版通过 ctx.get 取，旧版可能直接挂在 ctx 上，两种都试
          const conn = (ctx && typeof ctx.get === 'function' ? ctx.get('connection') : null) || (ctx && ctx.connection) || null
          const rpc = conn && conn.rpc ? conn.rpc : null
          if (typeof document !== 'undefined') {
            const tag = document.createElement('style')
            tag.dataset.plugin = 'dsh-segment-stats'
            tag.textContent = CSS
            document.head.appendChild(tag)
            ctx.effect(() => () => { if (tag.isConnected) tag.remove() }, 'dsh-segment-stats: styles')
          }

          slots.inject('settings.section', () => slots.register(
            { name: 'settings.section', id: 'segment-stats', order: 30, label: () => '会话段统计' },
            () => h(Panel, { rpc, mode: 'global' }),
          ))

          slots.inject('conversation.composer.dock', () => slots.register(
            { name: 'conversation.composer.dock', id: 'segment-stats-inline', order: 8 },
            (props) => h(Panel, {
              rpc,
              mode: 'session',
              sessionId: (props && (props.sessionId || (props.session && props.session.id))) || null,
            }),
          ))
        } catch (err) {
          console.error('[dsh-segment-stats] client apply 失败', err)
        }
      },
    }
  },
})
