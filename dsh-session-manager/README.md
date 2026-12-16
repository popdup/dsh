# dsh-session-manager

**一款 [DeepSeek Harness 插件](https://www.deepseek.com/harness/)，把工作区的全部会话收进一个面板：批量归档 / 恢复 / 隐藏、拖拽迁移项目、点开会话看简报。**

> 在左栏「插件」分组（与 **自动化任务 / 上下文洞察 / 代码评审** 同级）增加 **会话管理** 入口，点开即全屏管理面板。会话越积越多、项目越开越杂时，这里是你唯一需要打开的列表。

## 功能总览

| 入口 | 功能 |
| --- | --- |
| **全部会话一览** | 跨工作区列出所有持久化会话（含已归档），展示标题、运行状态、工作目录、所属工作区、最近活动时间。 |
| **排序与分组** | 按最近活动 / 创建时间 / 项目 / 工作区 / 标题排序（本地记忆），并可一键「按项目分组」显示——组头带计数，组内按当前排序。 |
| **批量归档 / 批量恢复** | 勾选多行后一键归档或恢复；归档写入 `workspaceRegistry` 的全局归档集（即工作区侧栏的官方「隐藏」机制），运行中的任务会被停止；恢复把会话放回原位置。 |
| **隐藏 / 恢复隐藏** | 隐藏 = 写入工作区归档集 + 本插件记忆清单，**侧栏等外部界面同时不可见**；「已隐藏」标签列出全部隐藏项，「恢复隐藏 (N)」或单行「恢复」一键还原（同时清除记忆）。 |
| **拖拽迁移项目** | 在「按项目分组」视图里把会话拖到目标项目分组上（也可拖到另一个项目的会话行上），会话即落到该项目下管理；原会话归档、可恢复。 |
| **会话简报展开** | 点击任意会话行原地展开简报：项目目录、工作区、模型、轮次 / 步骤、Token 用量、工具分布、最近提问与最近对话；「← 返回」或 `Esc` 回到列表。 |

## 截图

![会话管理面板](dsm-view.png)

![按项目分组](dsm-grouped.png)

![批量选择](dsm-selected.png)

## 安装 / 更新

把本目录作为本地插件包安装到 DeepSeek Harness：

```sh
dsh plugin --profile web add /path/to/dsh-session-manager
```

或指定 npm 包名（发布后）：

```sh
dsh plugin --profile web add dsh-session-manager
```

然后使用 `dsh web` 启动 Web UI。Host 半的改动需要重启应用后生效，Client 半刷新页面即可。

## 使用方法

1. 在左栏「插件」分组点击 **会话管理**（排序 45，与「代码评审」等插件页同款入口）。
2. 面板内按最近活动 / 创建时间 / 项目 / 工作区 / 标题排序，或勾选「📁 按项目分组」。
3. 勾选多行后点击 **归档** / **恢复** 执行批量操作；运行中的任务归档时会被自动停止。
4. 单行 **隐藏** 让会话从侧栏与本面板同时消失；切到「已隐藏」标签可查看并一键 **恢复隐藏 (N)**。
5. **点击会话行**展开简报；「← 返回」或 `Esc` 回到列表。
6. **迁移项目**：在分组视图里把会话拖到目标项目分组上放开；或在简报页「移动到项目」中选择目标后点「迁移到该项目」。
7. 排序方式与隐藏清单均为本地记忆，重启后保留。

## 迁移项目的实现方式

DSH 的 `SessionHeader.cwd` 在会话创建时写死，工作区成员资格又按「header cwd == workspace.path」校验，因此**没有原地改 cwd 的接口**。本插件按「导入会话」插件的做法完成迁移：

1. 读取源会话的完整事件日志；
2. 用 `agents.create({ sessionId, meta: { cwd: <目标目录> }, seed: <完整日志>, agentOptions, setup })` 在目标项目下生成新会话，`setup` 里通过 `agentPresets.mount()` 绑定预设，保证迁移后的会话仍有工具；
3. `dispose()` 让它成为已存储会话，再用目标工作区的 `attachSession()` 记账；
4. 用 `archiveSession(id, { stopActivity: true })` 归档原会话（停止其运行中的任务），可随时在「已归档」中恢复。

若部署拒绝以完整日志作为 seed，会自动退回平台自身的 `observeSession().data.fork()` 路径（同样把 cwd 指向目标目录）。

## 结构

- `index.js` — Host 半。单一路由 `POST /api-session-manager`：`list` / `metadata` / `detail` / `archive` / `unarchive` / `move`。数据来自 `sessionQuery` 与 `workspaceRegistry`；`list` 通过 `readTitleSnapshots()` 批量折叠标题，不逐会话重放日志，只有无显式标题的可见行会由 `metadata` 在后台按需补齐；`detail` 按需读取单条完整日志生成简报；`move` 负责跨项目迁移。
- `client.js` — Client 半。按 `sidebar.panellist` + `main` 插槽对（与「代码评审」等插件页同款）注册左栏「插件」分组的「会话管理」入口（id `session-manager`，排序 45）；层叠图标为内置 SVG，主题变量风格与会话页一致。表格行可点击展开简报、可拖拽迁移，项目分组行是放置目标。
- `cordis.patch.yml` — bundle patch，把插件自身挂载进 Harness。

## 注意事项

- **归档即官方隐藏** — 归档走的是工作区侧栏的官方归档集（`workspaceRegistry`），因此归档后侧栏同样不可见，恢复后回到原位置。
- **迁移是「复制 + 归档」** — 新会话拥有独立日志，原会话保留在归档集合里可恢复；两者是同一段对话的两份记录。
- **运行中的任务** — 归档会停止仍在运行的会话任务；迁移也会在最后一步归档原会话，因此同样会停止它。
- **本地记忆** — 排序偏好与「隐藏」清单存储在插件本地记忆中，清除插件数据会同时清除隐藏清单（会话本身不受影响）。
- **兼容性** — 需要 Node.js ≥ 22.5，依赖 Host 的 `sessionQuery` / `workspaceRegistry` / `agents` / `agentPresets`（`sessionData` 仅作退回路径），与 `@deepseek-ai/dsh` Web 客户端的 `sidebar.panellist` 插槽机制配合工作。

## 验证

详见 [VERIFY.md](VERIFY.md)。

## 许可证

[MIT](https://opensource.org/licenses/MIT)
