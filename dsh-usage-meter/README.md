# dsh-usage-meter

在会话输入框工具行的右下角、模型选择器之前，显示一个跟随当前模型变化的用量圆环。

- 圆环颜色：环内进度取最紧的配额窗口（DeepSeek 官方模型下是满环），环色按占比变化：< 80% 绿、80–95% 琥珀、≥ 95% 红；DeepSeek 官方模型下环为品牌色。
- 右上角小点与文字里的 `峰/谷` 表示峰谷时段：琥珀色 = 峰时（标准价），绿色 = 谷时（半价）。
- 点击圆环或展开后的一行才弹出详情：余额明细、5 小时 / 每周 / 每月配额与重置倒计时、套餐与账户、峰谷切换时刻与时段表。
- 按输入框工具行的宽度（而不是窗口宽度）逐级收起：先余额，再「月」「周」，再进度条与标签；收起态始终只显示圆环。
- 读取失败时最后一次的数据仍显示但会变淡并带 `!` 标记，详情里写明失败原因；未配置、读取失败、暂无数据在行上分别显示为「未配置」「读取失败」「暂无数据」。
- 弹层打开后获得焦点，Esc 只关闭弹层不会触发输入框的 Esc 行为，关闭后焦点回到这一行。

## 显示方式（跟随当前会话的模型）

圆环平时只占 30px；鼠标悬停或键盘聚焦时拉长成一行，移开即收回；点击弹出详情。

| 当前模型 | 收起（圆环） | 悬停/聚焦展开 | 点击详情 |
| --- | --- | --- | --- |
| DeepSeek 官方（provider 以 `deepseek` 开头） | 圆环内 `¥`，满环；右上角小点按峰谷着色 | `DS ¥2.11  [谷]` | 全部信息（余额 + 配额 + 峰谷） |
| Command Code（`commandcode` / `command-code`） | 圆环进度取最紧的窗口，环内显示该百分比，环色按占比（绿 < 80%、琥珀 80–95%、红 ≥ 95%），小点按峰谷着色 | `5h ▬ 12%  周 ▬ 41%  月 ▬ 61%  [谷]` | 全部信息（余额 + 配额 + 峰谷） |
| 其他 provider | 不显示 | — | — |

峰谷小点：琥珀色 = 峰时（标准价），绿色 = 谷时（半价）。

## 数据来源

| 来源 | 内容 | 获取方式 |
| --- | --- | --- |
| DeepSeek 官方 | 账户余额（总额 / 赠金 / 充值） | `GET https://api.deepseek.com/user/balance`，凭据 `DEEPSEEK_API_KEY` |
| Command Code | 5 小时 / 每周窗口、每月额度、套餐、官方用量 | ① 已安装 Command Code provider 插件的宿主服务 `commandcodeUsage`（首选）；② 配置的用量命令；③ 直接请求 `/alpha/whoami`、`/alpha/billing/credits`、`/alpha/billing/subscriptions` |

Command Code 的「5 小时 / 每周」是滚动窗口（`used / cap`），「每月」由套餐月额度减去剩余额度得出；官方没有给出任一窗口时不画百分比，避免把「未上报」画成 100%。
provider 会同时上报 `monthlyReported` / `purchasedReported` / `freeReported` 标记，未上报的额度按「未知」显示而不是 0。

峰谷时段默认按 Command Code 的按时定价表：**UTC 周一至周五 01–04、06–10**，即北京时间 09:00–12:00、14:00–18:00；周末全天为谷时。DeepSeek 官方夜间优惠（00:30–08:30 北京时间）在详情里作为说明文字显示。

## 配置

宿主插件行 `usage-meter` 的 `config`（可写在 profile 的 `cordis.patch.yml`，无需声明 schema，缺省字段取 `index.js` 的 `DEFAULT_OPTIONS`）：

```yaml
- id: usage-meter
  name: 'dsh-usage-meter'
  config:
    refreshMs: 60000            # 轮询间隔，下限 15000
    requestTimeoutMs: 8000      # 单次 HTTP 请求预算
    deepseek:
      enabled: true
      keyRef: DEEPSEEK_API_KEY  # 凭据引用（credentials 服务优先，其次进程环境变量）
      baseURL: https://api.deepseek.com
    commandcode:
      enabled: true
      mode: auto                # auto | service | command | http
      keyRefs: [COMMAND_CODE_API_KEY, COMMANDCODE_API_KEY]
      apiBase: https://api.commandcode.ai
      command: ''               # mode 为 command 或 auto 时执行的命令，stdout 需为 JSON
      timeoutMs: 20000
    peak:
      utcHourRanges: [[1, 4], [6, 10]]
      weekdaysOnly: true
```

`commandcode.command` 的输出可以是三种形状之一，便于把任意 CLI 接进来：

1. 插件自己的规范形状：`{ "fiveHour": { "used": 12, "cap": 100 }, "weekly": {...}, "monthly": {...}, "plan": {...} }`
2. provider 报告形状：`{ "credits": {...}, "plan": {...}, "usage": {...}, "account": {...} }`
3. 多账号载荷：`{ "accounts": [ { "active": true, "report": { ... } } ] }`

示例：`command: 'commandcode usage --json'`，或任何把 `curl` 结果原样打印的脚本。

## 边界与说明

- 只在 Web 客户端出现；宿主半只注册一条 `POST /api-usage-meter` 路由，不落盘、不写会话事件。
- **不调用模型、不消耗 token**：插件只读取账户/计费端点（DeepSeek `/user/balance`、Command Code 的 `/alpha/*`，经 provider 服务或直连），不发起任何 LLM 请求，也不向模型上下文、工具列表或会话日志写入任何内容；当前会话选的是其他厂商模型时圆环不显示，轮询也会停止。
- 余额与配额在宿主内存中缓存一个 `refreshMs`，详情里的「刷新」会强制重取（最快 5 秒一次）。
- Command Code 被拒绝（`invalid-key` / `service-unavailable` / `invalid-response` / `network`）时详情会指出具体原因并列出失败的端点。
- 插件停用后这一行、弹层和轮询一并消失，不再发出任何请求。
- 尚未配置凭据时不显示数字，点击后详情会指出缺少哪个凭据引用。

## 文件

- `index.js` — 宿主半：路由、凭据解析、三个数据源与缓存、峰谷计算。
- `client.js` — 客户端半：`conversation.input.right` 上的用量条与详情弹层（portal 到 body）。
- `cordis.patch.yml` — 挂载 `usage-meter` 行。
- `locale/*.json` — 插件页标题与说明；`docs/` — 详情页图片。
