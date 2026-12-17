# Git Log Desk

**像 JetBrains 一样看 Git 历史。**

从 JetBrains IDE 转到 VS Code，却一直想念它的 Git 工具窗口？Git Log Desk 把分支树、提交图、组合筛选、原生 Diff、Blame、Stash 和待推送预览搬进了 VS Code 的「源代码管理」侧栏。纯本地读取，免费开源。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.95-007ACC)
![Release](https://img.shields.io/github/v/release/tangpei666/git-log-desk)
![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)

[⬇ 下载最新版](../../releases/latest) · [为什么用它](#为什么用它) · [功能](#功能) · [开发与二次开发](#开发与二次开发) · [English](README.en.md)

## 为什么用它

VS Code 的 Git 功能不缺，但历史浏览、分支树、筛选、Blame 和 Stash 往往分散在几个视图里。Git Log Desk 把它们整合成一个 JetBrains 风格的侧栏工作台：

- **一个侧栏看全**：工作区改动、提交消息、分支树、提交图、Stash 都在同一个地方。
- **JetBrains 式提交图**：分支轨道、HEAD 标记、待推送高亮，筛选后仍保持父子关系。
- **组合筛选**：作者、分支、日期、路径、提交说明、哈希可以叠加使用。
- **原生 Diff**：点提交、点文件直接在 VS Code 差异编辑器里打开，不另开窗口。
- **行级 Blame**：右键行号即可查看每行最后修改人和时间。
- **本地优先**：不登录、不经过第三方服务，只调用你本机的 Git；会定时自动 fetch 更新远程分支，push 仍需你主动确认。

## 适合谁

- 从 IntelliJ IDEA、WebStorm、PyCharm 转到 VS Code，怀念 JetBrains Git 工具窗口的开发者
- 觉得 VS Code 的 Git 历史视图不够顺手，又不想装一堆插件的人
- 想要一个打开即用的本地 Git 工作台，而不是另一个复杂 Git 客户端的人

## 安装

### 从 GitHub Releases 安装（推荐）

1. 打开 [最新版本](../../releases/latest)，下载 `git-log-desk-<version>.vsix`。
2. 在终端安装：

   ```bash
   code --install-extension git-log-desk-<version>.vsix
   ```

   也可以在 VS Code 扩展视图右上角的 `...` 菜单中选择「从 VSIX 安装...」。

要求 VS Code 1.95 或更高版本，并已安装 Git。扩展优先使用 VS Code 内置 Git 扩展的路径，不可用时回退到 `PATH` 中的 `git`。

### 从源码运行

```bash
git clone https://github.com/tangpei666/git-log-desk.git
cd git-log-desk
code .
```

在 VS Code 中按 `F5` 启动扩展开发宿主。

## 功能

在 VS Code 的「源代码管理」里打开「Git Log Desk 工作台」。工作台从上到下是工作区文件、提交消息和分支入口。要展开完整的提交图，可点击「打开历史」，或在命令面板运行 **Git Log Desk: 打开提交历史**。

- 当前分支在分支树中整行高亮，分支名旁会用 ↑/↓ 显示待推送和待拉取的提交数。打开工作台、窗口重新获得焦点、每 3 分钟以及点击「刷新」时会自动执行 `git fetch` 更新远程分支。侧栏双击分支会打开编辑器工作台，切换到对应仓库并定位、选中该分支。在历史页单击分支可筛选，右键或点省略号可进行签出、建立分支或工作树、比较、合并、变基、按上游快进更新、推送、重命名和删除本地分支。顶部的分支名也可打开当前分支的操作菜单。
- 工作区显示「未选择」「已选择」和冲突文件，未跟踪文件在最下方单独分组。新增用绿色，修改用蓝色，删除用灰色，未跟踪用红色。勾选将改动加入本次提交。支持全选、全部取消和按住 Shift 点击复选框连选。开启「树形」后按目录显示，也可整组勾选。再点一次回到列表。
- 在本地工作区内，点击文件名可高亮选中，Ctrl 点选、Shift 连选、Ctrl+A 选中当前展开的文件。按 Delete 或点击「删除…」，确认后把高亮选中的文件移到回收站。双击文件名或按 Enter 查看差异。右键文件可打开文件、查看差异、定位到文件位置、在系统文件夹中显示、复制相对/完整路径、选入或取消选择、回滚单个文件以及删除到回收站。
- 工作台顶部的「待推送」会打开弹窗。查看当前分支或从其他本地分支的「推送…」打开，可看到远程目标和待推送提交。选择全部改动或单条提交后，可按目录或路径查看文件。点文件可打开差异。预览使用已抓取的远程记录。
- 「提交并推送…」先创建本地提交，再打开同一个预览。关闭预览会保留本地提交。实际推送需要在预览页单独确认。
- 删除文件单独显示在改动列表上方，按「未选择」和「已选择」区分，可折叠。点文件可查看删除前的内容。
- 「储藏所选」将已勾选的改动保存到 Git stash。展开顶部「储藏」后，点击条目可查看保存的文件和差异。点击「弹出」会恢复该条储藏和它的选择状态；如果暂存状态无法恢复，会自动改为仅恢复文件改动。弹出冲突时 Git 会保留该条储藏。
- 每条储藏支持单独删除，确认后只移除该条记录。
- 文件保存、增删、重命名后会自动刷新工作区。也可以用「刷新改动」手动读取最新状态。
- 拖动侧栏中「改动文件」下方的分隔条可调整「分支与标签」高度。分隔条也支持键盘方向键。
- 「回滚」打开目录树。可选择文件或整个目录。默认保留新增文件的本地副本。回滚会确认具体文件，工作区有冲突时需先解决冲突。
- 提交历史支持组合使用作者、分支、起止日期、文件路径、提交说明和哈希。作者可直接输入姓名或邮箱，也可选取输入建议。日期依据提交时间（本地时区）。路径以仓库根目录为起点。
- 提交图用不同颜色区分分支轨道，HEAD 用空心圆标记，待推送到上游分支的提交用琥珀色标记。筛选时仍会连接可见的父子提交，短虚线表示父提交未出现在当前列表。
- 提交列表支持 Ctrl/Cmd 点击多选、Shift 连选、Ctrl+A 全选和 Esc 清除。多选后可右键或点击「操作所选」批量复制哈希、按顺序拣选或还原提交；合并提交需要单条操作。
- 点一条提交可查看变更文件。点文件会在同一编辑区打开差异标签，顶部可以切回 Git Log Desk。合并提交按第一父提交比较。
- 右键编辑器行号，选择「切换 Git 追溯注解」，可在代码左侧查看每行最后修改的日期和作者。悬停可查看提交说明和历史路径，点击提交哈希可打开该文件当次改动的差异。未提交的行会标记为「未提交」。
- 右键单条提交可与工作区比较、复制哈希、新建分支或标签、拣选、还原、签出、变基或重置。
- 使用本机 Git。历史、筛选和差异都在本地读取。更新或推送使用现有 Git 远程配置。

## 开发与二次开发

项目是纯 CommonJS JavaScript，没有构建步骤，也没有运行时 npm 依赖。参考 [CONTRIBUTING.md](CONTRIBUTING.md) 了解贡献流程。

```bash
git clone https://github.com/tangpei666/git-log-desk.git
cd git-log-desk
code .
```

按 `F5` 启动扩展开发宿主，在宿主窗口中打开任意 Git 仓库即可调试。修改代码后按 `Ctrl+R` 重新加载扩展。

打包成 VSIX：

```bash
npm run package
```

生成的文件位于仓库根目录，安装方式：

```bash
code --install-extension git-log-desk-<version>.vsix
```

### 目录结构

| 路径 | 作用 |
| --- | --- |
| `extension.js` | 扩展激活入口、命令注册、Webview 与消息处理 |
| `git.js` | 调用本机 Git 命令、解析引用和文件变更 |
| `workspace.js` | 工作区改动、提交、差异和回滚 |
| `branches.js` | 分支树和分支操作 |
| `actions.js` | 提交、签出、合并、变基、拣选、重置等动作 |
| `stash.js` | 储藏读取、弹出和删除 |
| `blame.js` | 行号追溯注解 |
| `push-data.js` / `push-preview.js` | 待推送数据与预览页 |
| `media/` | Webview 前端：`desk.js`、`desk.css`、`commit-graph.js`、`file-status.js` |

## 发布新版本

1. 更新 `package.json` 中的 `version` 和 `CHANGELOG.md`。
2. 提交改动并打标签：

   ```bash
   git tag v0.7.6
   git push origin main --tags
   ```

3. GitHub Actions 会自动打包 VSIX，并创建带附件的 Release。工作流定义见 [.github/workflows/release.yml](.github/workflows/release.yml)。

## 上架 VS Code Marketplace（可选）

如果希望别人在扩展市场直接搜索安装：

1. 在 [Azure DevOps](https://dev.azure.com) 创建 Personal Access Token（Marketplace → Manage）。
2. 在 [Marketplace 管理页](https://marketplace.visualstudio.com/manage) 创建 publisher，并把 `package.json` 的 `publisher` 改成该 ID。
3. 登录并发布：

   ```bash
   npx @vscode/vsce login <publisher-id>
   npx @vscode/vsce publish
   ```

## 支持这个项目

如果 Git Log Desk 帮你找回了 JetBrains 的 Git 手感，欢迎点个 Star，或把它分享给同样从 JetBrains 转到 VS Code 的朋友。遇到问题、想要新功能，直接开 Issue。

## 许可证

[MIT](LICENSE)。可以自由使用、修改、分发和商业使用，保留版权声明即可。
