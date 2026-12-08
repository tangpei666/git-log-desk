'use strict';

const fs = require('node:fs/promises');
const vscode = require('vscode');
const { run, getRefs, parseFileChanges } = require('./git');
const { compareLocal, getWorkspace } = require('./workspace');
const { createRef, performCommitAction } = require('./actions');

async function chooseBranchAction(entry, current, hasHead) {
  const item = (action, label, description) => ({ action, label, description });
  const group = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
  const local = entry.kind === 'heads';
  const remote = entry.kind === 'remotes';
  const active = entry.id === current;
  const items = [item('history', '查看分支历史'), group('签出和创建')];
  if (!active) items.push(item('switch', '签出', remote ? '创建并签出跟踪分支' : entry.kind === 'tags' ? '分离 HEAD' : undefined));
  if (local && !active && entry.remoteRef) items.push(item('switchUpdate', '签出并更新…', '仅快进'));
  items.push(item('new', '从此处新建分支…'), item('worktree', '从此处新建工作树…', '分离 HEAD'));
  items.push(group('比较和整合'), item('compareWork', '与工作区比较'));
  if (hasHead && !active) items.push(item('compareHead', '与当前分支比较'));
  if (current && !active && entry.kind !== 'tags') {
    items.push(item('merge', '合并到当前分支…'), item('rebase', '将当前分支变基到此处…'));
    if (local) items.push(item('switchRebase', '签出并变基到当前分支…'));
  }
  if (local) {
    items.push(group('同步和管理'));
    if (active && entry.remoteRef) items.push(item('pull', '更新当前分支…', '仅快进'));
    items.push(item('push', '推送此分支…'), item('rename', '重命名…'));
    if (!active) items.push(item('delete', '删除本地分支…', 'Git 检查是否已合并'));
  }
  return (await vscode.window.showQuickPick(items, { title: entry.name, placeHolder: '选择分支操作' }))?.action;
}

async function chooseFileComparison(git, root, entry, againstWorktree) {
  const status = await getWorkspace(git, root);
  const destination = againstWorktree ? '工作区' : status.branch || 'HEAD';
  if (!againstWorktree && !status.head) throw new Error('当前分支还没有提交。');
  const files = againstWorktree
    ? await compareLocal(git, root, entry.hash, status)
    : parseFileChanges(await run(git, root, ['diff', '--no-ext-diff', '--name-status', '-z', '-M', entry.hash, status.head, '--']));
  if (!files.length) {
    vscode.window.showInformationMessage('没有文件差异。');
    return;
  }
  const title = entry.name + ' → ' + destination;
  const choice = await vscode.window.showQuickPick(files.map((file) => ({
    label: file.file, description: file.status, detail: file.original !== file.file ? '原路径 ' + file.original : undefined, file,
  })), { title, placeHolder: '选择要对比的文件（' + files.length + '）', matchOnDetail: true });
  if (choice) return { file: choice.file, destination: againstWorktree ? '' : status.head, title };
}

async function confirm(label, detail) {
  return (await vscode.window.showWarningMessage(label + '？', { modal: true, detail }, label)) === label;
}

async function performBranchAction(git, root, picked, action) {
  const info = await getRefs(git, root);
  const entry = info.refs.find(({ id }) => id === picked.id);
  if (!entry || entry.hash !== picked.hash) throw new Error('所选分支已经变化，请刷新后再试。');
  if (action === 'new') return createRef(git, root, 'branch', entry.hash);
  if (action === 'rebase') return performCommitAction(git, root, action, entry.hash);
  if (action === 'worktree') {
    const folders = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
      title: '选择新工作树使用的空目录', openLabel: '创建工作树' });
    if (!folders?.length) return;
    const folder = folders[0].fsPath;
    if ((await fs.readdir(folder)).length) throw new Error('请选择空目录。');
    await run(git, root, ['worktree', 'add', '--detach', '--', folder, entry.hash]);
    return '已创建工作树 ' + folder;
  }
  if (action === 'rename') {
    const name = await vscode.window.showInputBox({ title: '重命名分支', value: entry.name });
    if (!name?.trim() || name.trim() === entry.name) return;
    await run(git, root, ['branch', '-m', '--', entry.name, name.trim()]);
    return '已重命名为 ' + name.trim();
  }
  if (action === 'delete') {
    if (!await confirm('删除本地分支', '删除 ' + entry.name + '。Git 会拒绝删除未合并的分支。')) return;
    await run(git, root, ['branch', '-d', '--', entry.name]);
    return '已删除本地分支 ' + entry.name;
  }
  const status = await getWorkspace(git, root);
  if (status.operation || status.conflicts.length) throw new Error('请先完成当前 Git 操作。');
  if (action !== 'switch' && (status.staged.length || status.unstaged.length)) {
    throw new Error('请先提交或储藏当前改动。');
  }
  const switchArgs = entry.kind === 'heads' ? ['switch', '--', entry.name]
    : entry.kind === 'remotes' ? ['switch', '--track', '--', entry.id]
      : ['switch', '--detach', entry.hash];
  if (action === 'merge') {
    if (!status.branch || !await confirm('合并分支', '将 ' + entry.name + ' 合并到 ' + status.branch + '。')) return;
    await run(git, root, ['merge', '--no-edit', entry.hash]);
    return '已合并 ' + entry.name;
  }
  if (action === 'switchRebase') {
    if (!status.head || !await confirm('签出并变基', '签出 ' + entry.name + '，并将其变基到 ' + status.branch + '。')) return;
    await run(git, root, switchArgs);
    await run(git, root, ['-c', 'core.editor=true', 'rebase', '--no-autostash', '--rebase-merges', status.head]);
    return '已签出并变基 ' + entry.name;
  }
  if (action === 'pull' || action === 'switchUpdate') {
    if (!entry.remote || !entry.remoteRef || !await confirm('更新分支', '从 ' + entry.remote + ' 更新 ' + entry.name + '，仅快进。')) return;
    if (action === 'pull' && status.branch !== entry.name) throw new Error('当前分支已改变，请重新打开分支菜单。');
    if (action === 'switchUpdate') await run(git, root, switchArgs);
    await run(git, root, ['pull', '--ff-only', '--no-rebase', '--', entry.remote, entry.remoteRef]);
    return '已更新 ' + entry.name;
  }
  if (action === 'switch') {
    await run(git, root, switchArgs);
    return '已签出 ' + entry.name;
  }
}

module.exports = { chooseBranchAction, chooseFileComparison, performBranchAction };
