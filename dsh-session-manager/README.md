# dsh-session-manager

[![npm version](https://img.shields.io/badge/version-0.1.0-blue)](https://github.com/popdup/dsh)
[![node](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen)](https://nodejs.org/)

**一款 [DeepSeek Harness 插件](https://www.deepseek.com/harness/)，为全部会话提供一站式集中管理：批量归档、批量恢复、本地隐藏。**

> 工作区越开越多、会话越积越长，左栏列表越来越难翻？`dsh-session-manager` 在左栏「插件」分组（与 **自动化任务 / 上下文洞察 / 代码评审** 同级）提供一个 **会话管理** 入口，点开即全屏管理面板，把工作区的全部持久化会话集中到一个视图里统一处理。

## 功能总览

| 入口 | 功能 |
| --- | --- |
| **全部会话一览** | 跨工作区列出所有持久化会话（含已归档），展示标题、运行状态、工作目录、所属工作区、最近活动时间。 |
| **排序与分组** | 按最近活动 / 创建时间 / 项目 / 工作区 / 标题排序（本地记忆），并可一键「按项目分组」显示——组头带计数，组内按当前排序。 |
| **批量归档 / 批量恢复** | 勾选多行后一键归档或恢复；归档写入 `workspaceRegistry` 的全局归档集（即工作区侧栏的官方「隐藏」机制），运行中的任务会被停止；恢复把会话放回原位置。 |
| **隐藏 / 恢复隐藏** | 隐藏 = 写入工作区归档集 + 本插件记忆清单，**侧栏等外部界面同时不可见**；「已隐藏」标签列出全部隐藏项，「恢复隐藏 (N)」或单行「恢复」一键还原（同时清除记忆）。 |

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

然后使用 `dsh web` 启动 Web UI。无需构建，也无需重启。

## 使用方法

1. 在左栏「插件」分组点击 **会话管理**（排序 45，与「代码评审」等插件页同款入口）。
2. 面板内按最近活动 / 创建时间 / 项目 / 工作区 / 标题排序，或勾选「按项目分组」。
3. 勾选多行后点击 **归档** / **恢复** 执行批量操作；运行中的任务归档时会被自动停止。
4. 单行 **隐藏** 让会话从侧栏与本面板同时消失；切到「已隐藏」标签可查看并一键 **恢复隐藏 (N)**。
5. 排序方式与隐藏清单均为本地记忆，重启后保留。

## 结构

- `index.js` — Host 半。单一路由 `POST /api-session-manager`（`list` / `archive` / `unarchive`），数据来自 `sessionQuery` 与 `workspaceRegistry`，标题与最近活动时间经内存缓存折叠自会话日志。
- `client.js` — Client 半。按 `sidebar.panellist` + `main` 插槽对（与「代码评审」等插件页同款）注册左栏「插件」分组的「会话管理」入口（id `session-manager`，排序 45），点击打开全屏管理面板；层叠图标为内置 SVG，主题变量风格与会话页一致。
- `cordis.patch.yml` — bundle patch，把插件自身挂载进 Harness。

## 注意事项

- **归档即官方隐藏** — 归档走的是工作区侧栏的官方归档集（`workspaceRegistry`），因此归档后侧栏同样不可见，恢复后回到原位置。
- **运行中的任务** — 归档会停止仍在运行的会话任务；恢复不会自动重启任务。
- **本地记忆** — 排序偏好与「隐藏」清单存储在插件本地记忆中，清除插件数据会同时清除隐藏清单（会话本身不受影响）。
- **兼容性** — 需要 Node.js ≥ 22.5，与 `@deepseek-ai/dsh` Web 客户端的 `sidebar.panellist` 插件插槽机制配合工作。

## 验证

详见 [VERIFY.md](VERIFY.md)。

## 许可证

[MIT](https://opensource.org/licenses/MIT)
