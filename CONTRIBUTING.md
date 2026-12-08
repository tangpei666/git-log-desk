# 参与贡献

欢迎提交 Issue 和 Pull Request。这个项目保持简单：纯 CommonJS JavaScript，没有构建步骤，也没有运行时依赖。

## 开发环境

- VS Code 1.95 或更高版本
- Node.js 20 或更高版本（仅用于打包和语法检查）
- 本机可用的 `git`

## 本地调试

```bash
git clone https://github.com/YOUR_GITHUB_USERNAME/git-log-desk.git
cd git-log-desk
code .
```

在 VS Code 中按 `F5`，会启动「扩展开发宿主」窗口。在新窗口里打开一个 Git 仓库即可调试。

不需要 `npm install`，也没有编译步骤。修改 `.js` 或 `media/` 下的文件后，在扩展开发宿主窗口中按 `Ctrl+R` 重新加载即可。

## 目录结构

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

## 打包

```bash
npm run package
```

会在仓库根目录生成 `git-log-desk-<version>.vsix`。安装：

```bash
code --install-extension git-log-desk-<version>.vsix
```

## 提交 PR

- 先开 Issue 描述要解决的问题，较大的改动请先讨论。
- 保持现有代码风格：CommonJS、两空格缩进、单引号、分号；界面文案使用中文。
- 不要引入运行时 npm 依赖，除非有充分理由并在 PR 中说明。
- 在真实的 Git 仓库中手动验证受影响的流程，并在 PR 描述中写明验证步骤。
- 用户可见的改动请更新 `CHANGELOG.md`。
