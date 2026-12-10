'use strict';

const vscode = require('vscode');
const { run, getCommitMeta } = require('./git');
const { getWorkspace } = require('./workspace');

const readActions = [
  { label: '与工作区比较', action: 'compare', description: '查看这个版本与当前文件的差异' },
  { label: '复制提交哈希', action: 'copy' },
];
const refActions = [
  { label: '从此提交新建分支…', action: 'branch' },
  { label: '在此提交新建标签…', action: 'tag' },
];
const historyActions = [
  { label: '拣选到当前分支…', action: 'cherry-pick' },
  { label: '还原此提交…', action: 'revert' },
  { label: '签出此修订…', action: 'checkout', description: '进入分离 HEAD' },
  { label: '将当前分支变基到此处…', action: 'rebase' },
  { label: '将当前分支重置到此处…', action: 'reset' },
];

async function chooseCommitAction(hash) {
  const separator = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
  return (await vscode.window.showQuickPick([
    ...readActions, separator('分支和标签'), ...refActions, separator('当前工作区或分支'), ...historyActions,
  ], { title: '提交操作 · ' + hash.slice(0, 12), placeHolder: '选择要执行的操作' }))?.action;
}

async function chooseMultiCommitAction(count) {
  return (await vscode.window.showQuickPick([
    { label: '复制所选提交哈希', action: 'copy', description: '每行一个哈希' },
    { label: '拣选所选提交到当前分支…', action: 'cherry-pick', description: '按从旧到新顺序应用' },
    { label: '还原所选提交…', action: 'revert', description: '按从新到旧顺序创建还原提交' },
  ], { title: '提交操作 · 已选择 ' + count + ' 条', placeHolder: '选择要执行的操作' }))?.action;
}

function checkAvailability(action, state, mode) {
  if (state.operation || state.conflicts.length) throw new Error('请先完成当前 Git 操作或解决冲突。');
  if (['cherry-pick', 'revert', 'reset', 'rebase'].includes(action) && !state.branch) {
    throw new Error('请先签出一个本地分支。');
  }
  if (['cherry-pick', 'revert', 'reset', 'rebase'].includes(action) && !state.head) {
    throw new Error('当前分支还没有提交。');
  }
  const needsClean = ['cherry-pick', 'revert', 'rebase', 'checkout'].includes(action) || mode === 'hard';
  if (needsClean && (state.staged.length || state.unstaged.length)) {
    throw new Error('工作区有改动。请先提交或储藏，再执行这项操作。');
  }
}

async function createRef(git, root, action, hash) {
  const isBranch = action === 'branch';
  const type = isBranch ? '分支' : '标签';
  const name = await vscode.window.showInputBox({
    title: '新建' + type + ' · ' + hash.slice(0, 12),
    prompt: isBranch ? '从所选提交创建分支' : '为所选提交创建本地标签',
    validateInput: async (input) => {
      const value = input.trim();
      if (!value) return '请输入' + type + '名。';
      if (value.startsWith('-')) return type + '名不能以连字符开头。';
      try {
        await run(git, root, ['check-ref-format', (isBranch ? 'refs/heads/' : 'refs/tags/') + value]);
      } catch {
        return '这不是有效的 Git ' + type + '名。';
      }
    },
  });
  if (!name) return;
  await run(git, root, [action, '--', name.trim(), hash]);
  return '已创建' + type + ' ' + name.trim();
}

async function performCommitAction(git, root, action, hash) {
  if (action === 'branch' || action === 'tag') return createRef(git, root, action, hash);
  if (!historyActions.some((entry) => entry.action === action)) return;
  const before = await getWorkspace(git, root);
  checkAvailability(action, before);
  const short = hash.slice(0, 12);
  let command;
  let label;
  let detail;
  let mode;
  const target = before.branch ? '分支 ' + before.branch : '当前工作区';
  if (action === 'checkout') {
    command = ['switch', '--detach', hash];
    label = '签出修订';
    detail = '切换到 ' + short + '，进入分离 HEAD。之后可以从该版本新建分支。';
  } else if (action === 'reset') {
    const choice = await vscode.window.showQuickPick([
      { label: '软重置', description: '移动分支，保留暂存区和工作区', mode: 'soft' },
      { label: '混合重置', description: '移动分支并重置暂存区，保留工作区文件', mode: 'mixed' },
      { label: '硬重置', description: '将分支、暂存区和工作区同步到所选版本', mode: 'hard' },
    ], { title: '重置 ' + target + ' 到 ' + short });
    if (!choice) return;
    mode = choice.mode;
    checkAvailability(action, before, mode);
    command = ['reset', '--' + mode, hash, '--'];
    label = choice.label;
    detail = target + '将移动到 ' + short + '。' + choice.description + '。';
  } else if (action === 'rebase') {
    command = ['-c', 'core.editor=true', 'rebase', '--no-autostash', '--rebase-merges', hash];
    label = '变基';
    detail = '将 ' + target + '的独有提交重新应用到 ' + short + ' 上。提交哈希可能改变。';
  } else {
    const parents = (await run(git, root, ['show', '-s', '--format=%P', hash])).trim().split(' ').filter(Boolean);
    command = action === 'revert' ? ['revert', '--no-edit'] : ['cherry-pick'];
    if (parents.length > 1) {
      const choice = await vscode.window.showQuickPick(parents.map((parent, index) => ({
        label: '第 ' + (index + 1) + ' 父提交', description: parent.slice(0, 12), mainline: index + 1,
      })), { title: '选择合并提交的主线父提交' });
      if (!choice) return;
      command.push('-m', String(choice.mainline));
    }
    command.push(hash);
    label = action === 'revert' ? '还原提交' : '拣选提交';
    detail = action === 'revert'
      ? '在 ' + target + '上创建一条新提交，撤销 ' + short + ' 的改动。'
      : '将 ' + short + ' 的改动应用到 ' + target + '上，并创建一条新提交。';
  }
  const confirmed = await vscode.window.showWarningMessage(label + ' ' + short + '？', { modal: true, detail }, label);
  if (confirmed !== label) return;
  const after = await getWorkspace(git, root);
  if (after.head !== before.head || after.branch !== before.branch) {
    throw new Error('当前分支或修订已变化。请重新选择提交操作。');
  }
  checkAvailability(action, after, mode);
  await run(git, root, command);
  return '已完成' + label + ' ' + short;
}

async function performMultiCommitAction(git, root, action, hashes) {
  if (!['cherry-pick', 'revert'].includes(action)) return;
  const unique = [...new Set(hashes)];
  if (unique.length < 2) return;
  const before = await getWorkspace(git, root);
  checkAvailability(action, before);
  const meta = await getCommitMeta(git, root, unique);
  if (meta.length !== unique.length) throw new Error('部分提交已不存在，请刷新后重试。');
  if (meta.some(({ parents }) => parents.length > 1)) {
    throw new Error('批量操作暂不支持合并提交，请单条操作合并提交。');
  }
  const ordered = meta.map((entry, index) => ({ ...entry, index }))
    .sort((first, second) => first.date - second.date || first.index - second.index);
  if (action === 'revert') ordered.reverse();
  const list = ordered.map(({ hash }) => hash);
  const label = action === 'revert' ? '还原所选提交' : '拣选所选提交';
  const target = before.branch ? '分支 ' + before.branch : '当前分支';
  const preview = list.slice(0, 20).map((hash) => hash.slice(0, 7)).join('，') + (list.length > 20 ? '…' : '');
  const detail = action === 'revert'
    ? '在 ' + target + '上按从新到旧依次创建 ' + list.length + ' 条还原提交：\n' + preview
    : '按从旧到新顺序将 ' + list.length + ' 条提交拣选到 ' + target + '：\n' + preview;
  const confirmed = await vscode.window.showWarningMessage(label + '（' + list.length + '）？', { modal: true, detail }, label);
  if (confirmed !== label) return;
  const after = await getWorkspace(git, root);
  if (after.head !== before.head || after.branch !== before.branch) {
    throw new Error('当前分支或修订已变化。请重新选择提交操作。');
  }
  checkAvailability(action, after);
  await run(git, root, [action === 'revert' ? 'revert' : 'cherry-pick', ...(action === 'revert' ? ['--no-edit'] : []), ...list]);
  return '已' + (action === 'revert' ? '还原' : '拣选') + ' ' + list.length + ' 条提交';
}

async function finishOperation(git, root, expected, action) {
  const current = await getWorkspace(git, root);
  if (!expected || expected.id !== current.operation?.id) throw new Error('当前 Git 操作已变化，请刷新工作区。');
  if (action === 'continue' && current.conflicts.length) throw new Error('请先解决冲突，然后勾选对应文件。');
  if (action === 'abort') {
    const label = '中止' + expected.name;
    const confirmed = await vscode.window.showWarningMessage(label + '？', {
      modal: true, detail: 'Git 会尝试恢复到操作开始前的状态，当前冲突处理结果可能被撤销。',
    }, label);
    if (confirmed !== label) return;
  }
  await run(git, root, ['-c', 'core.editor=true', expected.id, '--' + action]);
  return '已' + (action === 'abort' ? '中止' : '继续') + expected.name;
}

module.exports = { chooseCommitAction, chooseMultiCommitAction, performCommitAction, performMultiCommitAction, finishOperation, createRef };
