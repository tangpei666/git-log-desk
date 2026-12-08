'use strict';

const vscode = require('vscode');
const git = require('./git');
const data = require('./push-data');
const { fileStatus } = require('./media/file-status');

const byName = new Intl.Collator('zh-CN', { numeric: true });
const commitDate = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function createPushPreview(gitPath, openDiff, runMutation) {
  let active;

  async function chooseTarget(root, entry) {
    return data.makeTarget(gitPath(), root, entry, (remotes) =>
      vscode.window.showQuickPick(remotes, { title: '选择远程仓库', placeHolder: '目标分支 ' + entry.name }));
  }

  function open(root, entry, target) {
    active?.hide();
    const picker = vscode.window.createQuickPick();
    active = picker;
    const destination = target.remote + '/' + target.ref.slice('refs/heads/'.length);
    const title = '待推送 · ' + entry.name + ' → ' + destination;
    const back = vscode.QuickInputButtons.Back;
    const refreshButton = { iconPath: new vscode.ThemeIcon('refresh'), tooltip: '重新读取本地远程记录' };
    const pushButton = { iconPath: new vscode.ThemeIcon('arrow-up'), tooltip: '推送到 ' + destination + '…' };
    const divider = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
    let preview;
    let commits = [];
    let more = false;
    let closed = false;
    let screen = 'summary';
    let fileView;
    let directory = '';
    picker.title = title;
    picker.placeholder = '正在读取待推送提交…';
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;
    picker.buttons = [refreshButton];

    function canPush() {
      return Boolean(preview && !preview.behind && (preview.ahead || !preview.remoteTip));
    }

    function updateHint() {
      return preview.ahead
        ? '本地和远程都有新提交。请先合并远程分支或将当前分支变基到远程分支，再重新打开预览。'
        : '远程已有新提交。请先更新本地分支。';
    }

    function showSummary(clearFilter = true) {
      if (closed) return;
      screen = 'summary';
      picker.title = title;
      picker.buttons = canPush() ? [pushButton, refreshButton] : [refreshButton];
      if (clearFilter) picker.value = '';
      const counts = preview.ahead + ' 条待推送提交';
      const tracking = preview.remoteTip ? '' : ' · 本地尚无目标分支的远程记录';
      const behind = preview.behind ? ' · 远程领先 ' + preview.behind + ' 条' : '';
      picker.placeholder = counts + tracking + behind;
      const items = [];
      if (preview.ahead) {
        items.push({ label: '$(files) 查看全部文件改动', action: 'all',
          description: preview.files.length + ' 个文件',
          detail: preview.base ? undefined : '未找到共同基线，文件列表显示整个本地版本。' });
      }
      if (canPush()) {
        items.push({ label: '$(arrow-up) 推送…', description: destination, action: 'push' });
      }
      if (preview.behind) items.push({
        label: '$(warning) 远程领先 ' + preview.behind + ' 条，暂时无法推送',
        detail: updateHint(), action: 'blocked', alwaysShow: true,
      });
      if (commits.length) items.push(divider('待推送提交'));
      for (const commit of commits) {
        items.push({ label: commit.subject || '（无提交说明）', action: 'commit', commit,
          description: [commit.hash.slice(0, 8), commit.author, commitDate.format(new Date(commit.date * 1000))].join(' · ') });
      }
      if (more) items.push({ label: '$(ellipsis) 加载更多提交', action: 'more' });
      if (!preview.ahead) items.push(divider('没有待推送的提交'));
      picker.items = items;
    }

    async function refresh() {
      const result = await data.readPreview(gitPath(), root, entry, target);
      const page = result.ahead ? await data.readPage(gitPath(), root, result, 0) : [];
      if (closed) return;
      preview = result;
      commits = page;
      more = commits.length < preview.ahead;
      showSummary();
    }

    function showFiles(nextDirectory = '') {
      screen = 'files';
      directory = nextDirectory;
      picker.title = '待推送 · ' + fileView.label + (directory ? ' · ' + directory : '');
      picker.buttons = [back];
      picker.placeholder = '按文件名或路径筛选，按 Esc 关闭';
      picker.value = '';
      renderFiles();
    }

    function renderFiles() {
      const prefix = directory ? directory + '/' : '';
      const searching = !!picker.value.trim();
      const folders = new Map();
      const files = [];
      for (const file of fileView.files) {
        if (!file.file.startsWith(prefix)) continue;
        const relative = file.file.slice(prefix.length);
        const slash = relative.indexOf('/');
        if (slash >= 0 && !searching) {
          const folder = relative.slice(0, slash);
          folders.set(folder, (folders.get(folder) || 0) + 1);
        } else {
          const name = relative.slice(relative.lastIndexOf('/') + 1);
          const [status] = fileStatus(file.status);
          files.push({ label: name, description: status, detail: file.original === file.file
            ? file.file : file.original + ' → ' + file.file, action: 'file', file });
        }
      }
      const items = [...folders].sort(([a], [b]) => byName.compare(a, b)).map(([folder, count]) =>
        ({ label: '$(folder) ' + folder, description: count + ' 个文件', action: 'folder', folder: prefix + folder }));
      items.push(...files.sort((a, b) => byName.compare(a.label, b.label) || byName.compare(a.detail, b.detail)));
      picker.items = items.length ? items : [divider('没有文件改动')];
    }

    function goBack() {
      if (screen === 'files' && directory) {
        showFiles(directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : '');
      } else if (preview) showSummary();
    }

    async function push() {
      if (screen !== 'summary' || !canPush()) return;
      const snapshot = preview;
      picker.hide();
      const label = '确认推送';
      const response = await vscode.window.showWarningMessage('推送到 ' + destination + '？', {
        modal: true,
        detail: entry.name + ' → ' + destination + '\n' + (snapshot.remoteTip
          ? snapshot.ahead + ' 条待推送提交'
          : '本地尚无目标分支的远程记录，推送可能创建目标分支。'),
      }, label);
      if (response !== label) return;
      let updated = false;
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: 'Git Log Desk：正在推送到 ' + destination,
        }, () => runMutation(async () => {
          updated = !await data.unchanged(gitPath(), root, entry, target, snapshot);
          if (!updated) await git.run(gitPath(), root, data.pushArgs(entry, target));
        }));
      } catch (error) {
        const advice = /non-fast-forward|fetch first/i.test(error.message)
          ? '远端有新提交，请先抓取并整合后重试。\n' : '';
        throw new Error('推送失败。' + advice + error.message);
      }
      if (updated) {
        void vscode.window.showWarningMessage('分支状态已变化，请查看刷新后的待推送列表。');
        if (!active) open(root, entry, target);
        return;
      }
      void vscode.window.showInformationMessage('已推送到 ' + destination);
    }

    async function handle(action, item) {
      if (action === 'all') {
        fileView = { label: '全部文件改动', files: preview.files, base: preview.base, tip: preview.head };
        showFiles();
      } else if (action === 'commit') {
        const details = await git.getDetails(gitPath(), root, item.commit.hash);
        if (closed) return;
        fileView = { label: item.commit.hash.slice(0, 8), files: details.files, base: details.parent, tip: details.hash };
        showFiles();
      } else if (action === 'folder') {
        showFiles(item.folder);
      } else if (action === 'file') {
        const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
        picker.hide();
        await openDiff(root, item.file, fileView.base, fileView.tip, '待推送', false, column);
      } else if (action === 'more') {
        const page = await data.readPage(gitPath(), root, preview, commits.length);
        commits.push(...page);
        more = page.length > 0 && commits.length < preview.ahead;
        showSummary(false);
      } else if (action === 'push') {
        await push();
      } else if (action === 'blocked') {
        void vscode.window.showInformationMessage(updateHint());
      }
    }

    async function perform(operation) {
      if (closed || picker.busy) return;
      picker.busy = true;
      picker.enabled = false;
      try {
        await operation();
      } catch (error) {
        if (!closed && !preview) picker.placeholder = '读取失败，可点击右上角重新读取';
        void vscode.window.showErrorMessage('Git Log Desk：' + error.message);
      } finally {
        if (!closed) {
          picker.enabled = true;
          picker.busy = false;
        }
      }
    }

    picker.onDidChangeValue(() => {
      if (screen === 'files' && fileView) renderFiles();
    });
    picker.onDidTriggerButton((button) => {
      if (button === back) void perform(goBack);
      else if (button === refreshButton) void perform(refresh);
      else if (button === pushButton) void perform(push);
    });
    picker.onDidAccept(() => {
      const item = picker.selectedItems[0] || picker.activeItems[0];
      if (item?.action) void perform(() => handle(item.action, item));
    });
    picker.onDidHide(() => {
      closed = true;
      if (active === picker) active = undefined;
      picker.dispose();
    });
    picker.show();
    void perform(refresh);
  }

  return { open, chooseTarget };
}

module.exports = { createPushPreview };
