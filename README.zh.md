# dsh-community-guard · 社区插件体检

只针对 **DSH 社区插件** 的轻量检测插件：**装前预览 → 只查 5 条宿主安全规则 → 清爽管理 → 一键快照回滚**。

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

结论只有三档：**🟢 可以安装 / 🟡 看一眼 / 🔴 别装**（默认拦截红线，可点「仍要安装」放行，或把全局开关切到「只提醒不拦截」）。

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

## 局限（诚实说明）

- 静态检查只能**大幅降低**把宿主搞坏的概率，不能保证运行时逻辑 100% 不出 bug——所以保留了快照回滚作为最后一道保险。
- 目前「安装前预览」发生在**本插件页面点击安装**之前；通过 DSH 自带市场页或其他渠道直接安装时，本插件不会拦截（未挂私有内部钩子）。
