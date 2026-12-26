# dsh-community-guard · 社区插件体检

只针对 **DSH 社区插件** 的轻量检测插件：**模型侧装前体检工具 → 只查 5 条宿主安全规则 → 清爽管理 → 一键快照回滚 + 非原生插件闲置提醒**。

## 为什么做这个

市面上的能力披露插件（例如 `dsh-trust-check`）把「会读写文件 / 会联网 / 有 shell」全部摊开成「需确认」，装完了才审计，容易刷屏而且拦不住核心配置被改坏。

`dsh-community-guard` 只回答一个问题：**这个社区插件装进来，会不会把 DSH 宿主的配置搞坏、让宿主崩掉？**

## 范围（刻意收窄）

- ✅ 管：来自 DSH 社区索引或 npm 的**社区插件**。
- ❌ 不管：`@deepseek-ai/*` 官方 bundle（交给 DSH 自带插件管理器）。
- ❌ 不管：通过 `xmarket` / `plugin-bridge` 从 Claude Code、Codex、Qoder 等 Agent 生态导入的插件（由导入工具自身的检测机制负责）。

## 只查 5 条

| 规则 | 触发结论 |
| --- | --- |
| `cordis.patch.yml` 覆盖或禁用 DSH 核心条目 / 官方核心 bundle | 🔴 红线 |
| 声明 `preinstall` / `install` / `postinstall` 安装脚本 | 🔴 红线 |
| `engines.dsh` 与当前 DSH 版本不兼容（含 `pluginMarket` 兼容性结论） | 🔴 红线 |
| 入口文件缺失，或 `cordis.patch.yml` 语法损坏无法解析 | 🔴 红线 |
| 覆盖了非核心条目、声明 `prepare` 脚本、依赖来源待确认的 `inject` 服务 | 🟡 提示 |

结论只有三档：**🟢 可以安装 / 🟡 看一眼 / 🔴 别装**（模型安装工具默认拦截红线，只有用户明确同意时才传 `force: true` 放行）。

## 给会话模型用的装前工具

设置页不再放「装前预览」输入框，而是直接向会话模型注册两个工具（模型可见、用户可在会话里直接指挥）：

- **`community_guard_check`**：输入 `spec`（包名 / `pkg@version` / 本地目录绝对路径）、`dir` 或 `query`（搜社区索引），内存解包做 5 项体检，返回结论、证据与解析后的 `spec`。你只需对模型说「帮我查一下 xxx 能不能装」。
- **`community_guard_install`**：输入 `spec`（可选 `force`），安装前强制再跑一次体检，`red` 默认拒绝；通过后自动备份快照再安装启用。

## 安装

在本仓库目录执行（或通过插件管理器添加本地目录）：

```bash
dsh plugin add ./dsh-community-guard
```

或者加入 profile 的 `package.json` `dsh.profile.bundles` 后重启 DSH。

安装后打开 **设置 → 社区插件体检**（左侧盾牌图标）。

## 安全设计

- **装前预览不碰磁盘**：tarball 在内存里解包（防路径穿越、限 32 MB、限文件数），只读 `package.json` 和 `cordis.patch.yml`，**绝不执行任何代码或 `!!js` 表达式**。
- **快照兜底**：通过本插件安装前，自动把 profile 的 `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml` 备份到 `~/.dsh/community-guard/snapshots/<时间戳>/`，最多保留最近 10 份。随时可在「快照回滚」页恢复（恢复后重启 DSH 生效）。
- **自我与核心保护**：不能在本页停用体检插件自己，也不能操作 `@deepseek-ai/*` 官方插件。
- **离线配置**：开关只存于 `~/.dsh/community-guard/config.json`，不写宿主 `cordis.patch.yml`。

## 闲置插件提醒（超过 7 天未使用）

- **统计范围**：所有非 `@deepseek-ai/*` 的第三方插件（包含社区插件和跨 Agent 导入的插件，排除本插件自身）。
- **统计信号**（全部走公开事件，不改宿主内部字段）：
  - `llm/stream`：按 provider ID 归属，统计模型调用次数与最近使用时间；
  - `tools/post-execute`：通过扫描本机插件源码中字面量 `name: 'xxx'` 与当前 `ctx.tools.getAll()` 交叉归属工具，统计工具调用次数与最近使用时间。
- **提醒规则**：超过 7 天未检测到上述使用，或者（新装插件有 7 天宽限期）开始统计满 7 天仍从未调用，就在「社区插件体检」页顶部横幅和「闲置提醒」标签页提醒你。
- **绝不自动关闭**：每条插件提供「关闭插件」「我还在用」「不再提醒」三个按钮，完全由你决定。数据保存在 `~/.dsh/community-guard/usage.json`。
- **诚实边界**：纯界面皮肤或后台服务插件在公开事件流里没有专属的使用信号，它们的闲置提醒只作参考，你可以对它们点「不再提醒」。

## 局限（诚实说明）

- 静态检查只能**大幅降低**把宿主搞坏的概率，不能保证运行时逻辑 100% 不出 bug——所以保留了快照回滚作为最后一道保险。
- 模型工具提供装前检查与安全安装，但模型若直接调用宿主原生 `plugin_manager` 工具安装，本插件不会拦截（未挂私有内部钩子）。
