# dsh-segment-stats

DeepSeek Harness 的**会话段统计**插件：把「一趟对话被切成了多少段」这件事量化出来，并给出每亿 token 的实际花费。

服务端（TokenHub）报表里的段数、段首占比、均段长是推断出来的；本插件在客户端做同样的事，口径可对齐、可调参，也补上了服务端没有的「每亿 token 费用」视角。

## 它回答什么问题

同样 1 亿 token，为什么有人花 ¥6、有人花 ¥12？

答案大多不在「用了多少」，而在**会话被切得多碎**。一段对话开新段时，前缀缓存基本不命中，每条新段的第一次请求都要按未命中价（约 50 倍于命中价）计费。段越碎，同样的 token 越贵。

## 指标口径

| 指标 | 定义 |
|---|---|
| 段 | 同一会话内按时间排序，相邻两条请求满足「总输入骤降 > 阈值」或「间隔 > 阈值」即开新段 |
| 总输入 | 未命中输入 + 缓存读 + 缓存写（不是只算未命中部分） |
| 段数 | 当日新开的段数 |
| 段首占比 | 段数 ÷ 请求数，越大说明会话越碎 |
| 均段长 | 请求数 ÷ 段数，即平均一段连续追问几轮 |
| 命中率 | 缓存读 ÷ 总输入 |
| 每亿费用 | 按内置单价重算的费用 ÷ 总 token × 1 亿 |

段规则的两个阈值都可调（默认「骤降 10,000 token」「空闲 30 分钟」），修改后全量重算历史。

## 安装

在本机 profile 里以本地插件方式挂载：

```bash
# 1. 放进本地插件目录
git clone https://github.com/ghanthony/dsh-segment-stats.git \
  ~/.dsh/local-plugins/dsh-segment-stats

# 2. 在 profile 的 package.json 里登记（两处都要写）
#    dependencies: "dsh-segment-stats": "link:C:/Users/<you>/.dsh/local-plugins/dsh-segment-stats"
#    dsh.profile.bundles: 追加 "dsh-segment-stats"
```

只写 `dependencies` 而不写 `bundles`，包会躺在 `node_modules` 里但**永远不会被装配**——这是最常见的踩坑点。

## 使用

- **设置页 → 会话段统计**：跨会话汇总、最近 7 日趋势、每日明细表、阈值调节。
- **会话内**：输入框上方一个小胶囊按钮，显示 `段数 · 段首占比 · 均段长 · 每亿费用`，点击展开详情浮窗。

## 数据来源与性能

只读 `~/.dsh/sessions/<工作区>/<会话>/session.v4.jsonl.zstd`，不调用任何模型，**零 token 消耗**。

两个实现要点：

- `session.v4.jsonl.zstd` 是**多个 zstd 帧拼接**，Node 的 `zstdDecompress` 只解第一帧，必须按 magic `28 b5 2f fd` 切帧后逐帧解压，否则只能读到 session 头。
- 解析放到 worker 线程做（`lib/parse-worker.js`），并按「文件路径 + mtime + size」缓存结果；首次全量约 30–40 秒，之后命中缓存约 1 毫秒。

## 已知限制

- 段是**推断**出来的：压缩、换模型、工具结果被裁剪都会造成输入骤降，不全是「人开了新话题」。服务端口径同样无法区分。
- 每亿费用是按内置单价重算的**反事实值**，与实际账单不会逐分对得上（峰谷价、折扣、模型混用都不掌握）。
- 单价目前写在 `lib/core.js` 的 `DEFAULT_PRICES`，改价需改代码。

## 开发

```bash
node --check lib/index.js      # Host 半
node --check lib/client.js     # Client 半
```

Client 半受 DSH 0.3.x 约束：必须用 `window.__ModuleLoader__.load({ id, factory })` 注册且 `id` 等于包名；`require` 只保证有 `react`，**没有 `react-dom`**，因此不能用 `createPortal`。

## License

MIT
