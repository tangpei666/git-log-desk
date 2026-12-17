'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const git = require('./git');
const work = require('./workspace');
const actions = require('./actions');
const branches = require('./branches');
const stash = require('./stash');
const { installBlame } = require('./blame');
const { createPushPreview } = require('./push-preview');

const scheme = 'git-log-desk-file';
const title = 'Git Log Desk';
const fetchInterval = 3 * 60 * 1000;
const fetchTimeout = 30 * 1000;
const fetchRetryDelays = [500, 1500, 3000];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTransientFetchError(message) {
  return /cannot lock ref|cannot update ref|unable to update local ref|failed to update ref|is at [0-9a-f]{7,64} but expected|packed-refs\.lock/i.test(message);
}

async function checkTrashFile(root, realRoot, file) {
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('文件不在当前仓库内：' + file);
  }
  const parent = await fs.realpath(path.dirname(absolute));
  if (path.relative(path.resolve(realRoot, path.dirname(relative)), parent)) {
    throw new Error('无法通过链接目录删除文件：' + file);
  }
  const stats = await fs.lstat(absolute).catch(() => { throw new Error('无法读取文件，请刷新改动：' + file); });
  if (!stats.isFile()) throw new Error('该路径不是普通文件：' + file);
  const { dev, ino, size, mtimeMs, ctimeMs } = stats;
  return { uri: vscode.Uri.file(absolute), fingerprint: JSON.stringify([dev, ino, size, mtimeMs, ctimeMs]) };
}

function activate(context) {
  let panel;
  let api;
  let gitActivation;
  let mutationInProgress = false;
  let fetchQueue = Promise.resolve();
  let diffVersion = 0;
  const stashUpdates = new vscode.EventEmitter();
  const knownRoots = new Set();
  const gitPath = () => api?.git.path || 'git';
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const initGit = () => gitActivation ??= (async () => {
    try {
      api = (await vscode.extensions.getExtension('vscode.git')?.activate())?.getAPI(1);
    } catch {
      // Fall back to Git on PATH when the built-in extension is unavailable.
    }
  })();

  const provider = vscode.workspace.registerTextDocumentContentProvider(scheme, {
    async provideTextDocumentContent(uri) {
      const { root, revision, file } = JSON.parse(uri.query);
      if (!knownRoots.has(root) || (revision && revision !== 'index' && !git.gitHash.test(revision))) {
        throw new Error('无法读取该 Git 版本。');
      }
      if (!revision) return '';
      const object = revision === 'index' ? ':' + file : revision + ':' + file;
      const output = await git.run(gitPath(), root, ['show', object]);
      if (output.includes('\0')) return '二进制文件无法显示文本差异。';
      return output.replace(/^\uFEFF/, '');
    },
  });
  let panelSend;
  const open = vscode.commands.registerCommand('gitLogDesk.open', async (request) => {
    if (panel) {
      panel.reveal();
      if (request?.fromSidebar) panelSend?.('focusHistory', { root: request.root, ref: request.ref });
      return;
    }
    await initGit();
    if (panel) return panel.reveal();
    panel = vscode.window.createWebviewPanel('gitLogDesk', title, vscode.ViewColumn.Active, {
      enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media],
    });
    panel.onDidDispose(() => { panel = undefined; panelSend = undefined; });
    panelSend = connect(panel, false, request?.fromSidebar ? request : undefined);
  });
  const side = vscode.window.registerWebviewViewProvider('gitLogDesk.sidebar', {
    async resolveWebviewView(view, _context, token) {
      await initGit();
      if (token.isCancellationRequested) return;
      view.webview.options = { enableScripts: true, localResourceRoots: [media] };
      connect(view, true);
    },
  }, { webviewOptions: { retainContextWhenHidden: true } });
  const outgoing = createPushPreview(gitPath, openRepositoryDiff, async (handler) => {
    if (mutationInProgress) throw new Error('工作台正在执行另一项 Git 操作，请稍后再试。');
    mutationInProgress = true;
    try {
      await handler();
    } finally {
      mutationInProgress = false;
    }
  });
  const previewCommand = vscode.commands.registerCommand('gitLogDesk.outgoing', async (request) => {
    try {
      await initGit();
      const entries = await discoverRepositories();
      const folders = [...entries.keys()];
      if (!folders.length) throw new Error('请打开包含 Git 仓库的文件夹。');
      const target = entries.has(request?.root) ? request.root : folders.length === 1 ? folders[0]
        : (await vscode.window.showQuickPick(folders.map((folder) => ({
          label: path.basename(folder), description: folder, folder,
        })), { title: '选择要查看的仓库' }))?.folder;
      if (!target) return;
      const refs = await git.getRefs(gitPath(), target);
      const entry = refs.refs.find(({ id, kind }) => id === (request?.ref || refs.branch) && kind === 'heads');
      if (!entry) throw new Error('请选择包含提交的本地分支。');
      const pushTarget = await outgoing.chooseTarget(target, entry);
      if (pushTarget) outgoing.open(target, entry, pushTarget);
    } catch (error) {
      vscode.window.showErrorMessage('Git Log Desk：' + error.message);
    }
  });
  context.subscriptions.push(provider, open, side, previewCommand, stashUpdates);
  installBlame(context, gitPath, async (uri) => {
    await initGit();
    return api?.getRepository(uri);
  }, async (root, file, hash) => {
    const details = await git.getDetails(gitPath(), root, hash);
    const change = details.files.find((entry) => entry.file === file);
    if (!change) return vscode.window.showInformationMessage('该提交中没有这个文件的差异。');
    knownRoots.add(root);
    await openRepositoryDiff(root, change, details.parent, hash, hash.slice(0, 8));
  });

  async function discoverRepositories() {
    const entries = new Map((api?.repositories || []).map((repo) => [repo.rootUri.fsPath, repo]));
    const folders = (vscode.workspace.workspaceFolders || []).filter(({ uri }) => uri.scheme === 'file');
    const results = await Promise.all(folders.map(({ uri }) =>
      git.run(gitPath(), uri.fsPath, ['rev-parse', '--path-format=absolute', '--show-toplevel'])
        .then((folder) => path.normalize(folder.trim()), () => '')));
    for (const folder of results) {
      if (folder && ![...entries.keys()].some((entry) => path.relative(entry, folder) === '')) entries.set(folder, undefined);
    }
    for (const entry of entries.keys()) knownRoots.add(entry);
    return entries;
  }

  async function openRepositoryDiff(root, file, base, destination, label, working = false, viewColumn = vscode.ViewColumn.Active) {
    if (file.submodule) {
      await vscode.commands.executeCommand('workbench.view.scm');
      return;
    }
    const deleted = file.status === 'D';
    const added = file.status === 'A' || file.status === '?';
    const left = documentUri(root, added ? '' : base, file.original, ++diffVersion);
    const right = working && !deleted
      ? vscode.Uri.file(path.join(root, file.file))
      : documentUri(root, deleted ? '' : destination, file.file, diffVersion);
    await vscode.commands.executeCommand('vscode.diff', left, right,
      path.posix.basename(file.file) + ' (' + label + ')', { viewColumn, preview: true });
  }

  function connect(activePanel, sidebar, opening) {
    let refs;
    let upstreamAhead;
    let root;
    let repository;
    let selected;
    let workspace;
    let comparison;
    let rollbackPreview;
    let rollbackVersion = 0;
    let workingView = sidebar;
    let busy = false;
    let workspaceTimer;
    let workspaceRequest = 0;
    let workspaceReading = false;
    let refreshQueued = false;
    let workspaceSignature;
    let fileWatcher;
    let stashEntries = [];
    let stashRequest = 0;
    let stashDetails;
    let stashDetailsRequest = 0;
    let repoWatch;
    let historyRequest;
    let detailsRequest;
    let repoRequest = 0;
    let repositories = new Map();
    let fetchTimer;
    let fetchController;
    let lastFetch = 0;
    let fetchErrorShown = false;
    let disposed = false;
    const send = (type, data = {}) => disposed
      ? Promise.resolve(false)
      : activePanel.webview.postMessage({ type, ...data });
    const openDiff = (file, base, destination, label, working) => openRepositoryDiff(
      root, file, base, destination, label, working, sidebar ? panel?.viewColumn : activePanel.viewColumn,
    );

    async function openWorkspaceChange(group, file) {
      if (!file) return;
      if (group === 'conflicts' || file.submodule) {
        await vscode.commands.executeCommand('workbench.view.scm');
      } else if (group === 'staged') {
        await openDiff(file, workspace?.head, 'index', '已选择');
      } else {
        await openDiff(file, 'index', '', '未选择', true);
      }
    }

    function sendChanges() {
      const state = repository?.state;
      if (!state) return;
      send('changes', {
        staged: state.indexChanges.length,
        unstaged: state.workingTreeChanges.length + (state.untrackedChanges?.length || 0) + state.mergeChanges.length,
        current: state.HEAD?.name, head: state.HEAD?.commit,
        ahead: state.HEAD?.ahead, behind: state.HEAD?.behind,
      });
    }

    async function refreshRefs() {
      if (!root) return;
      const target = root;
      const info = await git.getRefs(gitPath(), target);
      if (disposed || target !== root) return;
      refs = info;
      send('refs', { root: target, ...info });
      sendChanges();
    }

    async function fetchRemotes(manual = false) {
      if (!root || disposed || fetchController || busy || mutationInProgress) return;
      if (!manual && (!activePanel.visible || workspace?.operation || workspace?.conflicts.length)) return;
      if (!manual && Date.now() - lastFetch < 60 * 1000) return;
      const target = root;
      lastFetch = Date.now();
      const controller = new AbortController();
      fetchController = controller;
      let timedOut = false;
      const runFetch = async () => {
        if (disposed || target !== root) throw new Error('已取消获取远程更新。');
        const timeout = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, fetchTimeout);
        try {
          return await git.fetchRemotes(gitPath(), target, controller.signal);
        } finally {
          clearTimeout(timeout);
        }
      };
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const pending = fetchQueue.then(runFetch, runFetch);
            fetchQueue = pending.catch(() => {});
            await pending;
            break;
          } catch (error) {
            if (attempt >= fetchRetryDelays.length || timedOut || disposed || target !== root ||
                !isTransientFetchError(error.message)) {
              throw error;
            }
            await wait(fetchRetryDelays[attempt]);
          }
        }
        if (disposed || target !== root) return;
        fetchErrorShown = false;
        if (manual) send('actionNotice', { message: '已获取远程更新', ok: true });
        else await refreshRefs();
      } catch (error) {
        if (!disposed && target === root) {
          if (!manual) await refreshRefs().catch(() => {});
          if (timedOut || error.name !== 'AbortError') {
            const message = '获取远程更新失败：' + (timedOut ? '操作超时' : error.message.split(/\r?\n/)[0]);
            if (manual || !fetchErrorShown) send('actionNotice', { message, ok: false });
            fetchErrorShown = true;
          }
        }
      } finally {
        if (fetchController === controller) fetchController = undefined;
      }
    }

    async function sendWorkspace() {
      if (!root) return;
      const request = ++workspaceRequest;
      const rootAtStart = root;
      workspaceReading = true;
      try {
        const status = await work.getWorkspace(gitPath(), rootAtStart);
        if (request !== workspaceRequest || root !== rootAtStart) return;
        const signature = JSON.stringify(status);
        if (signature === workspaceSignature && workspace) return;
        workspaceSignature = signature;
        workspace = { ...status, version: request };
        await send('workspaceData', {
          workspace, trashFiles: vscode.env.remoteName ? [] : [...work.trashableFiles(status)],
        });
      } catch (error) {
        if (request === workspaceRequest && root === rootAtStart) {
          workspace = undefined;
          workspaceSignature = undefined;
          send('workspaceError', { message: error.message });
        }
      } finally {
        if (request === workspaceRequest) {
          workspaceReading = false;
          if (refreshQueued) {
            refreshQueued = false;
            queueWorkspaceRefresh();
          }
        }
      }
    }

    async function sendStashes() {
      if (!root) return;
      const target = root;
      const request = ++stashRequest;
      try {
        const entries = await stash.list(gitPath(), target);
        if (request !== stashRequest || root !== target) return;
        stashEntries = entries;
        await send('stashList', { entries });
      } catch (error) {
        if (request === stashRequest && root === target) send('stashError', { message: error.message });
      }
    }

    function queueWorkspaceRefresh() {
      if (!root || busy || !workingView || !activePanel.visible) return;
      if (workspaceTimer) return;
      workspaceTimer = setTimeout(() => {
        workspaceTimer = undefined;
        if (!root || busy || !workingView || !activePanel.visible) return;
        if (workspaceReading) refreshQueued = true;
        else void sendWorkspace();
      }, 120);
    }

    function repositoryChanged() {
      sendChanges();
      if (!root || busy || !activePanel.visible) return;
      const head = repository?.state.HEAD;
      if (head?.commit && refs && (head.commit !== refs.head || (head.name ? 'refs/heads/' + head.name : '') !== refs.branch ||
          (!sidebar && head.ahead !== upstreamAhead))) {
        selectRepository(root).catch((error) => send('error', { message: error.message }));
      } else {
        queueWorkspaceRefresh();
      }
    }

    function refreshIfInside(uri) {
      if (!root || uri.scheme !== 'file') return;
      const relative = path.relative(root, uri.fsPath);
      if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return;
      if (relative.split(path.sep).includes('.git')) return;
      queueWorkspaceRefresh();
    }

    function watchFiles(nextRoot) {
      fileWatcher?.dispose();
      fileWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(nextRoot), '**/*'));
      fileWatcher.onDidChange(refreshIfInside);
      fileWatcher.onDidCreate(refreshIfInside);
      fileWatcher.onDidDelete(refreshIfInside);
    }

    async function selectRepository(nextRoot) {
      if (!repositories.has(nextRoot)) return;
      const request = ++repoRequest;
      historyRequest?.abort();
      detailsRequest?.abort();
      repoWatch?.dispose();
      clearTimeout(workspaceTimer);
      workspaceTimer = undefined;
      ++workspaceRequest;
      workspaceReading = false;
      refreshQueued = false;
      workspaceSignature = undefined;
      ++stashRequest;
      if (root !== nextRoot) {
        fetchController?.abort();
        fetchController = undefined;
        lastFetch = 0;
        stashEntries = [];
        stashDetails = undefined;
        ++stashDetailsRequest;
        watchFiles(nextRoot);
      }
      root = nextRoot;
      refs = undefined;
      selected = undefined;
      workspace = undefined;
      comparison = undefined;
      rollbackPreview = undefined;
      repository = repositories.get(root);
      upstreamAhead = repository?.state.HEAD?.ahead;
      if (repository) repoWatch = repository.state.onDidChange(repositoryChanged);
      sendChanges();
      const info = await git.getRefs(gitPath(), nextRoot);
      if (request !== repoRequest) return;
      refs = info;
      send('refs', { root: nextRoot, ...info });
      if (workingView) void sendWorkspace();
      void sendStashes();
      if (sidebar) return;
      try {
        const authors = await git.getAuthors(gitPath(), nextRoot, info);
        if (request === repoRequest) send('authors', { authors });
      } catch (error) {
        if (request === repoRequest) send('authorError', { message: error.message });
      }
    }

    async function discover(preferredRoot = root) {
      const entries = await discoverRepositories();
      repositories = entries;
      const options = [...entries.keys()].map((entry) => ({ id: entry, name: path.basename(entry) || entry }));
      const next = entries.has(preferredRoot) ? preferredRoot : options[0]?.id;
      await send('repos', { options, current: next });
      if (next) await selectRepository(next);
    }

    async function mutate(handler, refreshHistory = true) {
      if (mutationInProgress || !root) return;
      const operationRoot = root;
      busy = true;
      mutationInProgress = true;
      send('busy', { value: true });
      try {
        const message = await handler(operationRoot);
        if (!message) return;
        if (refreshHistory && root === operationRoot) {
          await selectRepository(root);
        } else if (root === operationRoot) {
          await sendWorkspace();
        }
        send('actionNotice', { message, ok: true });
      } catch (error) {
        if (operationRoot === root) {
          if (refreshHistory) await selectRepository(root).catch(() => {});
          await sendWorkspace();
        }
        send('actionNotice', { message: error.message });
        if (operationRoot === root && workspace?.operation) send('showWorkspace');
        else vscode.window.showErrorMessage('Git Log Desk：' + error.message.split(/\r?\n/)[0]);
      } finally {
        busy = false;
        mutationInProgress = false;
        send('busy', { value: false });
        queueWorkspaceRefresh();
      }
    }

    async function commitMenu(hash, hashes) {
      if (busy || !root || !git.gitHash.test(hash)) return;
      const menuRoot = root;
      const offered = Array.isArray(hashes) ? hashes : [];
      const selected = [...new Set([...offered, hash].filter((item) => git.gitHash.test(item)))].slice(0, 100);
      if (selected.length > 1) {
        const action = await actions.chooseMultiCommitAction(selected.length);
        if (!action || menuRoot !== root) return;
        if (action === 'copy') {
          await vscode.env.clipboard.writeText(selected.join('\n'));
          send('actionNotice', { message: '已复制 ' + selected.length + ' 个提交哈希', ok: true });
        } else {
          await mutate((target) => actions.performMultiCommitAction(gitPath(), target, action, selected));
        }
        return;
      }
      const action = await actions.chooseCommitAction(hash);
      if (!action || menuRoot !== root) return;
      if (action === 'copy') {
        await vscode.env.clipboard.writeText(hash);
        send('actionNotice', { message: '已复制 ' + hash.slice(0, 12), ok: true });
      } else if (action === 'compare') {
        const status = await work.getWorkspace(gitPath(), menuRoot);
        const files = await work.compareLocal(gitPath(), menuRoot, hash, status);
        if (menuRoot !== root) return;
        comparison = { hash, files };
        send('comparison', comparison);
      } else {
        await mutate((target) => actions.performCommitAction(gitPath(), target, action, hash));
      }
    }

    async function branchMenu(id) {
      if (busy || !root || !refs) return;
      const menuRoot = root;
      const entry = refs.refs.find((item) => item.id === id);
      if (!entry) return;
      const action = await branches.chooseBranchAction(entry, refs.branch, Boolean(refs.head));
      if (!action || menuRoot !== root) return;
      if (action === 'history') {
        if (sidebar) await vscode.commands.executeCommand('gitLogDesk.open', { fromSidebar: true, root, ref: id });
        else send('focusHistory', { root, ref: id });
      } else if (action === 'push') {
        await vscode.commands.executeCommand('gitLogDesk.outgoing', { root, ref: id });
      } else if (action === 'compareHead' || action === 'compareWork') {
        const working = action === 'compareWork';
        const chosen = await branches.chooseFileComparison(gitPath(), menuRoot, entry, working);
        if (chosen && menuRoot === root) await openDiff(chosen.file, entry.hash, chosen.destination, chosen.title, working);
      } else {
        await mutate((target) => branches.performBranchAction(gitPath(), target, entry, action));
      }
    }

    async function previewRollback(file) {
      if (!root || busy) return;
      const target = root;
      const status = await work.getWorkspace(gitPath(), target);
      if (target !== root) return;
      if (status.operation || status.conflicts.length) throw new Error('请先完成当前 Git 操作，再回滚文件。');
      let entries = work.rollbackEntries(status);
      if (typeof file === 'string' && file) entries = entries.filter((entry) => entry.file === file);
      if (!entries.length) throw new Error('这个文件当前无法回滚，请刷新改动后重试。');
      rollbackPreview = { target, head: status.head, entries, version: ++rollbackVersion };
      await send('rollbackPreview', { entries, version: rollbackVersion });
    }

    async function applyRollback(message) {
      const preview = rollbackPreview;
      if (!preview || preview.target !== root || message.version !== preview.version || !Array.isArray(message.indices)) return;
      const deleteAdded = message.deleteAdded === true;
      const selected = [...new Set(message.indices)].filter(Number.isInteger).map((index) => preview.entries[index])
        .filter((entry) => entry && (!entry.added || entry.staged || deleteAdded));
      if (!selected.length) return;
      await mutate(async (target) => {
        const label = '回滚所选文件';
        const detail = '将回滚 ' + selected.length + ' 个文件的改动。' +
          (deleteAdded ? '所选新增文件的本地副本也会删除。' : '新增文件会保留在本地。') +
          '\n\n' + selected.slice(0, 8).map(({ file }) => file).join('\n') + (selected.length > 8 ? '\n…' : '');
        if (await vscode.window.showWarningMessage(label + '？', { modal: true, detail }, label) !== label) return;
        const fresh = await work.getWorkspace(gitPath(), target);
        const latest = new Map(work.rollbackEntries(fresh).map((entry) => [entry.file, JSON.stringify(entry)]));
        if (fresh.operation || fresh.conflicts.length || fresh.head !== preview.head ||
            selected.some((entry) => latest.get(entry.file) !== JSON.stringify(entry))) {
          throw new Error('工作区已变化。请重新打开回滚列表并确认要回滚的文件。');
        }
        const paths = new Set(selected.flatMap(({ file, original }) => [path.resolve(target, file), path.resolve(target, original)]));
        const dirty = vscode.workspace.textDocuments.find((document) =>
          document.isDirty && document.uri.scheme === 'file' && paths.has(path.resolve(document.uri.fsPath)));
        if (dirty) throw new Error('请先处理编辑器中未保存的改动：' + path.basename(dirty.uri.fsPath));
        await work.rollback(gitPath(), target, fresh.head, selected, deleteAdded);
        rollbackPreview = undefined;
        send('rolledBack');
        return '已回滚 ' + selected.length + ' 个文件';
      }, false);
    }

    async function stashSelected(version) {
      if (!workspace || version !== workspace.version) {
        await sendWorkspace();
        throw new Error('所选改动已变化，请重新选择要储藏的文件。');
      }
      const planned = workspace;
      await mutate(async (target) => {
        if (!planned.head) throw new Error('仓库需要至少有一次提交才能使用 Git 储藏。');
        if (!planned.staged.length) throw new Error('请先勾选要储藏的文件。');
        const note = await vscode.window.showInputBox({
          title: '储藏所选 · ' + planned.staged.length + ' 个文件',
          placeHolder: '输入储藏说明，留空使用默认名称',
        });
        if (note === undefined) return;
        const current = await work.getWorkspace(gitPath(), target);
        if (current.operation || current.conflicts.length) throw new Error('请先完成当前 Git 操作。');
        if (current.head !== planned.head || current.branch !== planned.branch ||
            JSON.stringify(current.staged) !== JSON.stringify(planned.staged)) {
          throw new Error('所选改动已变化，请重新选择要储藏的文件。');
        }
        const selectedPaths = new Set(current.staged.flatMap(({ file, original }) => [
          path.resolve(target, file), path.resolve(target, original),
        ]));
        const dirty = vscode.workspace.textDocuments.find((document) =>
          document.isDirty && document.uri.scheme === 'file' && selectedPaths.has(path.resolve(document.uri.fsPath)));
        if (dirty) throw new Error('请先保存所选文件中的未保存改动：' + path.basename(dirty.uri.fsPath));
        try {
          await stash.create(gitPath(), target, note.trim() || 'Git Log Desk · ' + (current.branch || current.head.slice(0, 8)));
        } finally {
          stashUpdates.fire({ root: target, reveal: activePanel });
        }
        return '已储藏 ' + current.staged.length + ' 个文件的所选改动';
      }, false);
    }

    async function trashWorkspaceFiles(message) {
      if (vscode.env.remoteName || !workspace || workspace.version !== message.version || !Array.isArray(message.files)) {
        throw new Error('无法删除当前选择，请刷新改动后重新选择。');
      }
      const planned = workspace;
      const files = [...new Set(message.files)];
      const eligible = work.trashableFiles(planned);
      if (!files.length || files.some((file) => !eligible.has(file))) return;
      await mutate(async (target) => {
        const realRoot = await fs.realpath(target);
        const checked = await Promise.all(files.map((file) => checkTrashFile(target, realRoot, file)));
        const label = '移到回收站';
        const detail = target + '\n\n' + files.slice(0, 8).join('\n') + (files.length > 8 ? '\n…' : '');
        if (await vscode.window.showWarningMessage(`将 ${files.length} 个文件移到回收站？`, { modal: true, detail }, label) !== label) return;
        const current = await work.getWorkspace(gitPath(), target);
        const latest = work.trashableFiles(current);
        if (root !== target || current.head !== planned.head || current.branch !== planned.branch ||
            files.some((file) => !latest.has(file))) {
          throw new Error('工作区已变化，请重新选择要删除的文件。');
        }
        const verified = await Promise.all(files.map((file) => checkTrashFile(target, realRoot, file)));
        const changed = files.find((file, index) => checked[index].fingerprint !== verified[index].fingerprint);
        if (changed) throw new Error('确认期间文件已变化，请重新选择：' + changed);
        const dirty = vscode.workspace.textDocuments.find((document) => document.isDirty && document.uri.scheme === 'file' &&
          checked.some(({ uri }) => !path.relative(uri.fsPath, document.uri.fsPath)));
        if (dirty) throw new Error('请先处理编辑器中未保存的改动：' + path.basename(dirty.uri.fsPath));
        let removed = 0;
        for (const [index, { uri }] of checked.entries()) {
          try {
            const currentFile = await checkTrashFile(target, realRoot, files[index]);
            if (currentFile.fingerprint !== checked[index].fingerprint) throw new Error('文件已变化');
            await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: true });
            removed++;
          } catch (error) {
            throw new Error(`已移到回收站 ${removed} 个文件，处理 ${files[index]} 时停止：${error.message}`);
          }
        }
        send('filesTrashed', { files });
        return `已将 ${removed} 个文件移到回收站`;
      }, false);
    }

    async function selectWorkspaceFile(group, file) {
      if (!root) return;
      await mutate(async (target) => {
        const current = await work.getWorkspace(gitPath(), target);
        if (current.operation || (current.conflicts.length && group !== 'conflicts')) {
          throw new Error('请先完成当前 Git 操作或解决冲突。');
        }
        const entry = (current[group] || []).find((item) => item.file === file);
        if (!entry || entry.submodule) throw new Error('文件状态已变化，请刷新后重试。');
        const select = group !== 'staged';
        await work.setSelection(gitPath(), target, [entry], select, current.head);
        if (group === 'conflicts') return '已标记为已解决 ' + file;
        return (select ? '已选择 ' : '已取消选择 ') + file;
      }, false);
    }

    async function workspaceFileMenu(message) {
      if (busy || mutationInProgress || !root || !workspace) return;
      const menuRoot = root;
      const status = workspace;
      if (message.version !== status.version) {
        await sendWorkspace();
        return;
      }
      const entry = work.changeAt(status, message.group, message.index);
      if (!entry || entry.file !== message.file) {
        await sendWorkspace();
        return;
      }
      const absolute = path.resolve(menuRoot, entry.file);
      const exists = await fs.stat(absolute).then((info) => info.isFile(), () => false);
      const trashable = exists && !vscode.env.remoteName && work.trashableFiles(status).has(entry.file);
      const rollbackable = !entry.submodule && !status.operation && !status.conflicts.length &&
        work.rollbackEntries(status).some((item) => item.file === entry.file);
      const separator = (label) => ({ label, kind: vscode.QuickPickItemKind.Separator });
      const items = [];
      if (exists) items.push({ action: 'open', label: '打开文件', description: '在编辑器中打开此文件' });
      if (message.group === 'conflicts') {
        items.push({ action: 'diff', label: '在源代码管理中处理冲突', description: '打开合并冲突界面' });
      } else {
        items.push({ action: 'diff', label: '查看差异', description: message.group === 'staged' ? '已选择 → 暂存区' : '当前文件与暂存区比较' });
      }
      if (exists) {
        items.push({ action: 'reveal-editor', label: '定位到文件位置', description: '打开文件并在资源管理器中显示' });
        if (!vscode.env.remoteName) {
          items.push({ action: 'reveal-os', label: '在系统文件夹中显示', description: '在系统文件管理器中定位文件' });
        }
      }
      items.push(separator('路径'),
        { action: 'copy-relative', label: '复制相对路径', description: entry.file },
        { action: 'copy-absolute', label: '复制完整路径', description: absolute });
      if (!entry.submodule) {
        items.push(separator('选择'));
        if (message.group === 'conflicts') {
          items.push({ action: 'select', label: '标记为已解决', description: '将冲突文件加入暂存区' });
        } else if (message.group === 'staged') {
          items.push({ action: 'unselect', label: '取消选择', description: '从本次提交中移出' });
        } else {
          items.push({ action: 'select', label: '选入本次提交', description: '暂存此文件' });
        }
      }
      if (rollbackable || trashable) {
        items.push(separator('修改'));
        if (rollbackable) items.push({ action: 'rollback', label: '回滚此文件的改动…', description: '恢复到当前分支版本' });
        if (trashable) items.push({ action: 'trash', label: '删除到回收站…', description: '将本地文件移到系统回收站' });
      }
      const choice = await vscode.window.showQuickPick(items, {
        title: '文件操作 · ' + entry.file, placeHolder: '选择要执行的操作', matchOnDescription: true,
      });
      if (!choice || menuRoot !== root || choice.kind === vscode.QuickPickItemKind.Separator) return;
      if (choice.action === 'open') {
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absolute));
      } else if (choice.action === 'diff') {
        await openWorkspaceChange(message.group, entry);
      } else if (choice.action === 'reveal-editor') {
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absolute));
        await vscode.commands.executeCommand('workbench.files.action.showActiveFileInExplorer');
      } else if (choice.action === 'reveal-os') {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(absolute));
      } else if (choice.action === 'copy-relative') {
        await vscode.env.clipboard.writeText(entry.file);
        await send('actionNotice', { message: '已复制相对路径', ok: true });
      } else if (choice.action === 'copy-absolute') {
        await vscode.env.clipboard.writeText(absolute);
        await send('actionNotice', { message: '已复制完整路径', ok: true });
      } else if (choice.action === 'select' || choice.action === 'unselect') {
        await selectWorkspaceFile(message.group, entry.file);
      } else if (choice.action === 'rollback') {
        await previewRollback(entry.file);
      } else if (choice.action === 'trash') {
        await trashWorkspaceFiles({ version: status.version, files: [entry.file] });
      }
    }

    async function popStash(message) {
      const stored = stashEntries.find(({ hash, ref }) => hash === message.hash && ref === message.ref);
      if (!stored) return;
      await mutate(async (target) => {
        const current = await work.getWorkspace(gitPath(), target);
        if (current.operation || current.conflicts.length) throw new Error('请先完成当前 Git 操作或解决已有冲突。');
        const unsaved = vscode.workspace.textDocuments.some((document) => {
          if (!document.isDirty || document.uri.scheme !== 'file') return false;
          const relative = path.relative(target, document.uri.fsPath);
          return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
        });
        if (unsaved) throw new Error('请先保存仓库中的未保存改动，再弹出储藏。');
        try {
          const result = await stash.pop(gitPath(), target, stored);
          return result?.indexRestored === false ? '已弹出储藏（改动已恢复为未暂存）' : '已弹出储藏';
        } finally {
          stashUpdates.fire({ root: target });
        }
      }, false);
    }

    async function dropStash(message) {
      const stored = stashEntries.find(({ hash, ref }) => hash === message.hash && ref === message.ref);
      if (!stored) {
        await sendStashes();
        return;
      }
      await mutate(async (target) => {
        const label = '删除储藏';
        const answer = await vscode.window.showWarningMessage(label + '？', {
          modal: true,
          detail: path.basename(target) + ' · ' + stored.ref + '\n' + stored.message +
            '\n\n此操作会从储藏列表移除该条记录，工作区文件不会改变。',
        }, label);
        if (answer !== label) return;
        try {
          await stash.drop(gitPath(), target, stored);
          if (root === target && stashDetails?.hash === stored.hash) stashDetails = undefined;
        } finally {
          stashUpdates.fire({ root: target });
        }
        return '已删除储藏';
      }, false);
    }

    async function inspectStash(hash, ref) {
      const target = root;
      const request = ++stashDetailsRequest;
      stashDetails = undefined;
      try {
        if (!target || !stashEntries.some((entry) => entry.hash === hash && entry.ref === ref)) {
          throw new Error('这条储藏已变化，请刷新后重试。');
        }
        const files = await stash.files(gitPath(), target, hash);
        if (request !== stashDetailsRequest || target !== root) return;
        stashDetails = { hash, files };
        await send('stashFiles', { hash, files });
      } catch (error) {
        if (request === stashDetailsRequest && target === root) {
          await send('stashFilesError', { hash, message: error.message });
        }
      }
    }

    async function receive(message) {
      if (message.type === 'ready' || message.type === 'refresh') {
        const initial = opening;
        opening = undefined;
        try {
          if (message.type === 'ready') await send('workLayout', { tree: context.globalState.get('workTreeLayout', false) });
          if (initial) send('initialRef', { ref: initial.ref, root: initial.root });
          if (message.type === 'refresh') await fetchRemotes(true);
          await discover(initial?.root || root);
          if (message.type === 'ready') void fetchRemotes(false);
        } finally {
          if (message.type === 'refresh') send('refreshDone');
        }
      } else if (message.type === 'workLayout') {
        await context.globalState.update('workTreeLayout', message.tree === true);
      } else if (message.type === 'openHistory' && sidebar && root) {
        await vscode.commands.executeCommand('gitLogDesk.open', { fromSidebar: true, root, ref: message.ref });
      } else if (message.type === 'repo') {
        if (repositories.has(message.root)) await selectRepository(message.root);
        else await discover(message.root);
        void fetchRemotes(false);
      } else if (message.type === 'scm') {
        await vscode.commands.executeCommand('workbench.view.scm');
      } else if (message.type === 'outgoing' && root) {
        await vscode.commands.executeCommand('gitLogDesk.outgoing', { root });
      } else if (message.type === 'workspaceRefresh' && root) {
        send('workspaceRefreshing', { value: true });
        try {
          await Promise.all([sendWorkspace(), sendStashes()]);
        } finally {
          send('workspaceRefreshing', { value: false });
        }
      } else if (message.type === 'stashRefresh') {
        await sendStashes();
      } else if (message.type === 'stashSelected') {
        await stashSelected(message.version);
      } else if (message.type === 'stashPop') {
        await popStash(message);
      } else if (message.type === 'stashDrop') {
        await dropStash(message);
      } else if (message.type === 'stashFiles') {
        await inspectStash(message.hash, message.ref);
      } else if (message.type === 'stashDiff' && stashDetails && message.hash === stashDetails.hash && Number.isInteger(message.index)) {
        const file = stashDetails.files[message.index];
        if (file) await openDiff(file, file.base, file.tip, '储藏');
      } else if (message.type === 'workspaceView') {
        workingView = message.visible === true;
        if (workingView) await sendWorkspace();
      } else if (message.type === 'commitMenu') {
        await commitMenu(message.hash, message.hashes);
      } else if (message.type === 'branchMenu') {
        await branchMenu(message.ref);
      } else if (message.type === 'previewRollback') {
        await previewRollback();
      } else if (message.type === 'applyRollback') {
        await applyRollback(message);
      } else if (message.type === 'trashWorkspaceFiles') {
        await trashWorkspaceFiles(message);
      } else if (message.type === 'workspaceFileMenu') {
        await workspaceFileMenu(message);
      } else if (message.type === 'compareDiff' && comparison && message.hash === comparison.hash) {
        const file = comparison.files[message.index];
        if (file) await openDiff(file, comparison.hash, '', '所选提交 → 工作区', true);
      } else if (message.type === 'workspaceDiff' && workspace?.version === message.version) {
        const file = work.changeAt(workspace, message.group, message.index);
        if (file) await openWorkspaceChange(message.group, file);
      } else if (message.type === 'selection') {
        if (!workspace || workspace.version !== message.version || mutationInProgress || !Array.isArray(message.indices)) {
          await sendWorkspace();
          await send('selectionDone');
          return;
        }
        const files = [...new Set(message.indices)].map((index) => work.changeAt(workspace, message.group, index))
          .filter((file) => file && !file.submodule);
        if (!files.length || (message.group === 'conflicts' && files.length !== 1)) {
          await send('selectionDone');
          return;
        }
        const select = message.group !== 'staged';
        const head = workspace.head;
        await mutate(async (target) => {
          await work.setSelection(gitPath(), target, files, select, head);
          return (select ? '已选择 ' : '已取消选择 ') + files.length + ' 个文件';
        }, false);
      } else if (message.type === 'workspaceCommit') {
        const subject = typeof message.subject === 'string' ? message.subject.trim() : '';
        if (!subject || !root) return;
        await mutate(async (target) => {
          const current = await work.getWorkspace(gitPath(), target);
          if (current.operation || current.conflicts.length) throw new Error('请先完成当前 Git 操作。');
          if (!current.staged.length) throw new Error('请先选择要提交的改动。');
          let pushTarget;
          let entry;
          if (message.push === true) {
            if (!current.branch) throw new Error('请先签出一个本地分支，然后提交并推送。');
            const currentRefs = await git.getRefs(gitPath(), target);
            const id = 'refs/heads/' + current.branch;
            entry = currentRefs.refs.find((item) => item.id === id) || { id, name: current.branch };
            pushTarget = await outgoing.chooseTarget(target, entry);
            if (!pushTarget) return;
            const after = await work.getWorkspace(gitPath(), target);
            if (after.branch !== current.branch || after.head !== current.head || after.operation ||
                JSON.stringify(after.staged) !== JSON.stringify(current.staged)) {
              throw new Error('当前分支或所选改动已变化，请重新提交。');
            }
          }
          await git.run(gitPath(), target, ['commit', '-m', subject]);
          send('committed');
          if (!pushTarget) return '已提交所选改动';
          outgoing.open(target, entry, pushTarget);
          return '已提交到本地，请在待推送弹窗确认';
        });
      } else if (message.type === 'finish' && ['abort', 'continue'].includes(message.action)) {
        const operation = workspace?.operation;
        await mutate((target) => actions.finishOperation(gitPath(), target, operation, message.action));
      } else if (message.type === 'copy' && message.hash === selected?.hash && selected) {
        await vscode.env.clipboard.writeText(selected.hash);
        send('copied');
      } else if (message.type === 'history' && refs) {
        historyRequest?.abort();
        const request = new AbortController();
        historyRequest = request;
        const filters = Object.fromEntries(['ref', 'author', 'from', 'to', 'path', 'query']
          .map((key) => [key, typeof message.filters?.[key] === 'string' ? message.filters[key].slice(0, 4000).trim() : '']));
        const offset = Number.isSafeInteger(message.offset) ? Math.max(0, message.offset) : 0;
        try {
          const result = await git.getHistory(gitPath(), root, refs, filters, offset, request.signal);
          if (!request.signal.aborted) send('history', { id: message.id, offset, ...result });
        } catch (error) {
          if (!request.signal.aborted) send('historyError', { id: message.id, message: error.message });
        }
      } else if (message.type === 'details' && root) {
        detailsRequest?.abort();
        const request = new AbortController();
        detailsRequest = request;
        selected = undefined;
        try {
          const details = await git.getDetails(gitPath(), root, message.hash, request.signal);
          if (request.signal.aborted) return;
          selected = details;
          send('details', { details });
        } catch (error) {
          if (!request.signal.aborted) send('detailError', { hash: message.hash, message: error.message });
        }
      } else if (message.type === 'diff' && selected && message.hash === selected.hash) {
        const file = selected.files[message.index];
        if (!file) return;
        await openDiff(file, selected.parent, selected.hash, selected.hash.slice(0, 8));
      }
    }

    const listener = activePanel.webview.onDidReceiveMessage((message) => receive(message).catch((error) => {
      if (['diff', 'compareDiff', 'workspaceDiff', 'workspaceFileMenu', 'commitMenu', 'branchMenu', 'previewRollback', 'stashSelected', 'stashDiff', 'trashWorkspaceFiles'].includes(message.type)) {
        vscode.window.showErrorMessage('Git Log Desk：' + error.message);
      }
      else send('error', { message: error.message });
    }));
    const repoListener = api?.onDidOpenRepository(() => {
      if (!root) discover().catch((error) => send('error', { message: error.message }));
    });
    const onVisible = () => {
      if (!root || !activePanel.visible) return;
      repositoryChanged();
      void sendStashes();
      void fetchRemotes(false);
    };
    const visibilityListener = sidebar ? activePanel.onDidChangeVisibility(onVisible) : activePanel.onDidChangeViewState(onVisible);
    const fileEvents = [
      vscode.workspace.onDidSaveTextDocument((document) => refreshIfInside(document.uri)),
      vscode.workspace.onDidCreateFiles(({ files }) => files.forEach(refreshIfInside)),
      vscode.workspace.onDidDeleteFiles(({ files }) => files.forEach(refreshIfInside)),
      vscode.workspace.onDidRenameFiles(({ files }) => files.forEach(({ oldUri, newUri }) => {
        refreshIfInside(oldUri);
        refreshIfInside(newUri);
      })),
      vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) onVisible(); }),
      stashUpdates.event((event) => {
        if (event.root !== root) return;
        if (event.reveal === activePanel) send('stashReveal');
        void sendStashes();
      }),
    ];
    activePanel.onDidDispose(() => {
      disposed = true;
      clearTimeout(fetchTimer);
      fetchController?.abort();
      listener.dispose();
      repoListener?.dispose();
      visibilityListener?.dispose();
      repoWatch?.dispose();
      fileWatcher?.dispose();
      for (const item of fileEvents) item.dispose();
      historyRequest?.abort();
      detailsRequest?.abort();
      clearTimeout(workspaceTimer);
      ++workspaceRequest;
      ++repoRequest;
      ++stashRequest;
      ++stashDetailsRequest;
    });
    activePanel.webview.html = getHtml(activePanel.webview, media, sidebar);
    const scheduleFetch = () => {
      fetchTimer = setTimeout(async () => {
        if (activePanel.visible) await fetchRemotes(false);
        if (!disposed) scheduleFetch();
      }, fetchInterval + Math.floor(Math.random() * 30 * 1000));
    };
    scheduleFetch();
    return send;
  }
}

function documentUri(root, revision, file, version) {
  return vscode.Uri.from({ scheme, path: '/' + file, query: JSON.stringify({ root, revision, file, version }) });
}

function getHtml(webview, media, sidebar) {
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'desk.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'desk.js'));
  const fileStatus = webview.asWebviewUri(vscode.Uri.joinPath(media, 'file-status.js'));
  const commitGraph = webview.asWebviewUri(vscode.Uri.joinPath(media, 'commit-graph.js'));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
  <link rel="stylesheet" href="${css}">
  <title>Git Log Desk</title>
</head>
<body class="${sidebar ? 'sidebar-mode' : 'editor-mode'}">
  <header class="topbar">
    <div class="masthead"><span class="mark" aria-hidden="true"></span><h1>Git 工作台</h1></div>
    <div class="top-actions">
      <label class="repo-control"><span>仓库</span><select id="repos" aria-label="仓库" disabled></select></label>
      <button id="view-outgoing" type="button" disabled>待推送</button>
      <button id="refresh" type="button" title="获取远程更新并刷新">刷新</button>
    </div>
  </header>
  <nav class="view-bar" aria-label="Git 页面">
    <button id="history-tab" type="button" aria-pressed="true">提交历史</button>
    <button id="workspace-tab" type="button" aria-pressed="false">工作区</button>
    <span class="current-label">当前分支 <button id="current-branch" class="ellipsis" type="button" disabled>—</button><span id="current-sync" class="ref-sync" hidden></span></span>
  </nav>
  <details id="stash-directory" class="stash-directory" hidden>
    <summary><span id="stash-label">储藏</span></summary>
    <div id="stash-list" class="stash-list"></div>
  </details>
  <div id="desk" class="desk">
    <aside id="branch-pane" class="sidebar" aria-labelledby="branch-heading">
      <div class="pane-title"><h2 id="branch-heading">分支与标签</h2><button id="open-history" type="button" ${sidebar ? '' : 'hidden'}>打开历史</button></div>
      <input id="ref-search" type="search" placeholder="搜索分支或标签" aria-label="搜索分支或标签">
      <div id="refs" class="ref-list"></div>
    </aside>
    <div id="branch-splitter" class="branch-splitter" role="separator" aria-orientation="horizontal"
      aria-label="调整分支与标签面板高度" aria-controls="branch-pane" title="上下拖动调整高度" tabindex="0" ${sidebar ? '' : 'hidden'}></div>
    <main id="history-pane" class="history" aria-label="提交记录">
      <form id="filters" class="filters" aria-label="筛选提交">
        <div class="primary-filters">
          <label>提交说明或哈希<input id="query" type="search" placeholder="搜索提交"></label>
          <label>作者<input id="author" type="search" list="author-options" autocomplete="off" placeholder="输入姓名或邮箱"></label>
          <datalist id="author-options"></datalist>
        </div>
        <details class="extra">
          <summary id="extra-title">日期和路径</summary>
          <div class="extra-filters">
            <label>从<input id="from" type="date"></label>
            <label>到<input id="to" type="date"></label>
            <label>仓库内路径<input id="path" type="search" placeholder="例如 src/"></label>
          </div>
        </details>
      </form>
      <div class="result-bar">
        <span id="result" role="status">正在打开仓库…</span>
        <span id="selection-status" class="selection-status" role="status" hidden></span>
        <button id="clear" type="button" hidden>清除筛选</button>
      </div>
      <div id="list-scroll" class="list-scroll">
        <div class="column-head" aria-hidden="true"><span>提交</span><span>作者</span><span>时间</span></div>
        <div id="commits" aria-label="匹配的提交"></div>
        <p id="empty" class="empty" hidden></p>
        <button id="more" type="button" hidden>加载更早的提交</button>
      </div>
    </main>
    <aside id="detail-pane" class="details" aria-labelledby="detail-heading">
      <div class="pane-title"><h2 id="detail-heading">提交详情</h2><button id="commit-menu" type="button" hidden>操作…</button></div>
      <div id="details-body" class="details-body"><p class="empty">选择一条提交查看改动文件。</p></div>
    </aside>
    <main id="workspace-pane" class="workspace" aria-label="工作区" hidden>
      <header class="pane-title"><h2>改动文件</h2>
        <div class="workspace-tools">
          <button id="work-refresh" type="button" disabled>刷新改动</button>
          <button id="work-stash" type="button" title="将已选择的改动放入 Git stash" disabled>储藏所选</button>
          <button id="work-layout" type="button" aria-pressed="false" title="切换文件列表和目录树">树形</button>
          <button id="work-select-all" type="button" title="选择所有可提交的改动，包括未跟踪文件" disabled>全选</button>
          <button id="work-clear-all" type="button" disabled>全部取消</button>
          <button id="rollback" type="button" disabled>↶ 回滚…</button>
          <button id="work-trash" type="button" title="点击文件选中，Ctrl 点选，Shift 连选，Ctrl+A 全选，Delete 移到回收站" disabled>删除…</button>
          <button id="scm" type="button">打开源代码管理</button>
        </div>
      </header>
      <div class="work-grid">
        <div id="work-files" class="work-files" tabindex="0" aria-label="工作区文件"></div>
        <div class="work-actions">
          <div id="pending-operation" class="pending-operation" hidden></div>
          <form id="work-commit" class="work-commit">
            <label for="commit-subject">提交消息</label>
            <textarea id="commit-subject" placeholder="输入提交消息" rows="4"></textarea>
            <div class="commit-buttons">
              <button id="commit-staged" class="primary-button" type="submit" disabled>提交</button>
              <button id="commit-push" class="secondary-button" type="submit" disabled>提交并推送…</button>
            </div>
          </form>
        </div>
      </div>
    </main>
  </div>
  <dialog id="rollback-dialog" aria-labelledby="rollback-title">
    <header class="rollback-header"><h2 id="rollback-title">回滚改动</h2><button id="rollback-close" type="button" aria-label="关闭回滚窗口">关闭</button></header>
    <div id="rollback-files" class="rollback-files"></div>
    <footer class="rollback-footer">
      <p id="rollback-count" role="status"></p>
      <label><input id="rollback-delete" type="checkbox"> 删除新增文件的本地副本</label>
      <button id="rollback-apply" class="secondary-button" type="button" disabled>回滚所选文件…</button>
    </footer>
  </dialog>
  <div id="action-notice" class="action-notice" role="status" hidden>
    <span id="action-notice-text" class="action-notice-text"></span>
    <button id="action-notice-close" class="action-notice-close" type="button" aria-label="关闭提示" title="关闭提示">×</button>
  </div>
  <script src="${fileStatus}"></script>
  <script src="${commitGraph}"></script>
  <script src="${js}"></script>
</body>
</html>`;
}

module.exports = { activate };
