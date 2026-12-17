'use strict';

const vscode = acquireVsCodeApi();
const byId = (id) => document.getElementById(id);
const elements = Object.fromEntries([
  'repos', 'scm', 'refresh', 'ref-search', 'refs', 'filters', 'query', 'author', 'from', 'to',
  'path', 'extra-title', 'result', 'selection-status', 'clear', 'list-scroll', 'commits', 'empty', 'more', 'commit-menu', 'details-body',
  'desk', 'current-branch', 'current-sync', 'history-tab', 'workspace-tab', 'history-pane', 'detail-pane', 'workspace-pane',
  'work-files', 'work-commit', 'commit-subject', 'commit-staged', 'pending-operation', 'action-notice', 'action-notice-text',
  'action-notice-close', 'open-history',
  'commit-push', 'rollback', 'rollback-dialog', 'rollback-files', 'rollback-count', 'rollback-delete', 'rollback-apply', 'rollback-close',
  'work-layout', 'work-select-all', 'work-clear-all', 'work-trash',
  'view-outgoing',
  'work-refresh', 'work-stash', 'stash-directory', 'stash-label', 'stash-list',
  'branch-splitter',
].map((id) => [id, byId(id)]));
const filterKeys = ['query', 'author', 'from', 'to', 'path'];
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const pathOrder = new Intl.Collator('zh-CN', { numeric: true });
const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });
const commitButtons = new Map();
const markedCommits = new Set();
let commitAnchor = '';
const branchGroups = [['heads', '本地'], ['remotes', '远程'], ['tags', '标签']];
let info;
let repo;
let ref = '';
let rows = [];
let graphState;
let historyId = 0;
let timer;
let selected;
let refLabels = new Map();
const sidebarMode = document.body.classList.contains('sidebar-mode');
let workspaceView = sidebarMode;
let workStatus;
let busy = false;
let comparing;
let noticeTimer;
let pendingRef;
let currentRef = '';
let rollbackState;
let treeLayout = false;
let selectionPending = false;
let workRefreshing = false;
let stashes = [];
let stashError = '';
let expandedStash;
const selectionAnchors = new Map();
const markedFiles = new Set();
let trashFiles = new Set();
let markAnchor;
const collapsedWorkFolders = new Set();
const collapsedDeletionSections = new Set();
const workSections = [
  { id: 'conflicts', group: 'conflicts', label: '待解决的冲突' },
  { id: 'deleted-unstaged', group: 'unstaged', label: '已删除 · 未选择', only: 'D' },
  { id: 'deleted-staged', group: 'staged', label: '已删除 · 已选择', only: 'D' },
  { id: 'unstaged', group: 'unstaged', label: '未选择', exclude: ['D', '?'] },
  { id: 'staged', group: 'staged', label: '已选择', exclude: ['D'] },
  { id: 'untracked', group: 'unstaged', label: '未跟踪', only: '?' },
];
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function button(label, className, action) {
  const element = node('button', className, label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function setOptions(select, options) {
  select.replaceChildren(...options.map(([value, label]) => {
    const option = node('option', '', label);
    option.value = value;
    return option;
  }));
}

function updateDetails(text) {
  elements['commit-menu'].hidden = true;
  elements['details-body'].replaceChildren(node('p', 'empty', text));
}

function clearSelection(text = '选择一条提交查看改动文件。') {
  selected = undefined;
  comparing = undefined;
  markedCommits.clear();
  commitAnchor = '';
  paintCommitSelection();
  updateDetails(text);
}

function resetFields() {
  elements.filters.reset();
  elements['ref-search'].value = '';
  ref = '';
}

function switchRepo(next) {
  if (repo !== next) {
    resetFields();
    selectionAnchors.clear();
    collapsedWorkFolders.clear();
    collapsedDeletionSections.clear();
    selectionPending = false;
    elements['commit-subject'].value = '';
    elements['stash-directory'].open = false;
    expandedStash = undefined;
  }
  elements.refresh.disabled = false;
  elements.refresh.textContent = '刷新';
  repo = next;
  workRefreshing = false;
  stashes = [];
  stashError = '';
  renderStashes();
  elements['view-outgoing'].disabled = true;
  elements['view-outgoing'].textContent = '待推送';
  info = undefined;
  byId('author-options').replaceChildren();
  elements.author.title = '';
  currentRef = '';
  elements['current-branch'].textContent = '—';
  elements['current-branch'].title = '';
  elements['current-sync'].hidden = true;
  elements['current-sync'].replaceChildren();
  elements['current-sync'].title = '';
  elements['workspace-tab'].textContent = '工作区';
  workStatus = undefined;
  trashFiles.clear();
  markedFiles.clear();
  markAnchor = undefined;
  rollbackState = undefined;
  if (elements['rollback-dialog'].open) elements['rollback-dialog'].close();
  renderWorkspace(next ? '正在读取工作区…' : '请打开包含 Git 仓库的文件夹。');
  elements.refs.replaceChildren();
  resetHistory();
  elements.result.textContent = next ? '正在加载仓库…' : '请打开包含 Git 仓库的文件夹。';
}

function resetHistory() {
  ++historyId;
  clearTimeout(timer);
  rows = [];
  graphState = undefined;
  commitButtons.clear();
  elements.commits.replaceChildren();
  elements['list-scroll'].scrollTop = 0;
  elements.empty.hidden = true;
  elements.more.hidden = true;
  elements['list-scroll'].setAttribute('aria-busy', 'false');
  clearSelection();
}

function scheduleHistory(delay = 0) {
  resetHistory();
  if (!info) return;
  updateFilterLabels();
  elements.result.textContent = '正在筛选…';
  timer = setTimeout(() => requestHistory(0), delay);
}

function updateFilterLabels() {
  const count = ['from', 'to', 'path'].filter((key) => elements[key].value).length;
  elements['extra-title'].textContent = count ? '日期和路径（' + count + '）' : '日期和路径';
  elements.clear.hidden = !ref && !filterKeys.some((key) => elements[key].value);
}

function requestHistory(offset) {
  const filters = { ref };
  for (const key of filterKeys) filters[key] = elements[key].value;
  elements.more.disabled = true;
  elements['list-scroll'].setAttribute('aria-busy', 'true');
  send('history', { id: historyId, offset, filters });
}

function renderRefs() {
  if (!info) return;
  const search = elements['ref-search'].value.trim().toLowerCase();
  const fragment = document.createDocumentFragment();
  if (!search) {
    fragment.append(refButton('', '全部提交'), refButton('HEAD', '当前分支 · HEAD', info.head));
  }
  for (const [kind, label] of branchGroups) {
    const items = info.refs.filter((entry) => entry.kind === kind && entry.name.toLowerCase().includes(search));
    if (!items.length) continue;
    const group = node('details', 'ref-group');
    group.open = Boolean(search) || kind === 'heads' || items.some(({ id }) => id === ref);
    group.append(node('summary', '', label + ' (' + items.length + ')'));
    const tree = { folders: new Map(), leaves: [] };
    for (const entry of items) {
      const pieces = entry.name.split('/');
      const name = pieces.pop();
      let current = tree;
      for (const piece of pieces) {
        if (!current.folders.has(piece)) current.folders.set(piece, { folders: new Map(), leaves: [] });
        current = current.folders.get(piece);
      }
      current.leaves.push({ ...entry, label: name });
    }
    group.append(renderTree(tree, search));
    fragment.append(group);
  }
  if (!fragment.childNodes.length) fragment.append(node('p', 'empty', '没有匹配的分支或标签。'));
  elements.refs.replaceChildren(fragment);
}

function refButton(id, label, enabled = true) {
  const row = button(label, 'ref-row', () => {
    if (sidebarMode) {
      send('openHistory', { ref: id });
      return;
    }
    if (ref === id) return;
    ref = id;
    for (const item of elements.refs.querySelectorAll('.ref-row')) {
      item.setAttribute('aria-pressed', String(item.dataset.ref === id));
    }
    scheduleHistory();
  });
  row.disabled = !enabled;
  row.dataset.ref = id;
  row.setAttribute('aria-pressed', String(ref === id));
  return row;
}

function revealRef(id) {
  if (!id) return;
  requestAnimationFrame(() => {
    const row = [...elements.refs.querySelectorAll('.ref-row')].find((item) => item.dataset.ref === id);
    if (!row) return;
    const line = row.closest('.ref-line') || row;
    line.scrollIntoView({ block: 'nearest' });
    row.focus({ preventScroll: true });
  });
}

function branchMenu(id) {
  if (id) send('branchMenu', { ref: id });
}

function syncBadge(entry) {
  if (!entry || entry.kind !== 'heads' || (!entry.ahead && !entry.behind)) return null;
  const badge = node('span', 'ref-sync');
  const parts = [];
  if (entry.ahead) {
    badge.append(node('span', 'sync-ahead', '↑' + entry.ahead));
    parts.push(entry.ahead + ' 个提交待推送');
  }
  if (entry.behind) {
    badge.append(node('span', 'sync-behind', '↓' + entry.behind));
    parts.push(entry.behind + ' 个提交待拉取');
  }
  badge.title = parts.join('，');
  return badge;
}

function renderTree(tree, expand) {
  const group = node('div', 'branch-nest');
  for (const entry of tree.leaves) {
    const openHistory = () => send('openHistory', { ref: entry.id });
    const row = sidebarMode ? button(entry.label, 'ref-row', (event) => {
      if (event.detail === 0) openHistory();
    }) : refButton(entry.id, entry.label);
    if (sidebarMode) row.addEventListener('dblclick', openHistory);
    const current = entry.id === currentRef;
    const sync = syncBadge(entry);
    row.title = entry.name + (current ? '（当前分支）' : '') + (sidebarMode ? '\n双击查看历史' : '');
    if (sync) row.title += '\n' + sync.title;
    const actions = button('⋯', 'ref-actions', () => branchMenu(entry.id));
    actions.title = '分支操作';
    actions.setAttribute('aria-label', entry.name + '的操作');
    const line = node('div', 'ref-line');
    const label = node('span', 'ref-label ellipsis', entry.label);
    if (current) {
      line.classList.add('is-current');
      row.setAttribute('aria-current', 'true');
      const badge = node('span', 'current-ref-badge', '当前');
      badge.setAttribute('aria-hidden', 'true');
      row.replaceChildren(label, ...(sync ? [sync] : []), badge);
    } else {
      row.replaceChildren(label, ...(sync ? [sync] : []));
    }
    line.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      branchMenu(entry.id);
    });
    line.append(row, actions);
    group.append(line);
  }
  for (const [name, child] of tree.folders) {
    const folder = node('details', 'branch-folder');
    folder.open = Boolean(expand) || containsCurrent(child);
    const label = node('summary', '', name);
    label.title = name;
    folder.append(label, renderTree(child, expand));
    group.append(folder);
  }
  return group;
}

function containsCurrent(tree) {
  return tree.leaves.some(({ id }) => id === currentRef || id === ref) ||
    [...tree.folders.values()].some(containsCurrent);
}

function drawGraph(canvas, graph, width, colors, isHead) {
  const scale = window.devicePixelRatio || 1;
  const height = 28;
  canvas.style.width = width + 'px';
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const x = (column) => 8 + column * 10;
  for (const { from, to, start, end, tone, dashed } of graph.lines) {
    if (x(from) >= width && x(to) >= width) continue;
    const y1 = start * height;
    const y2 = end * height;
    ctx.strokeStyle = colors[tone];
    ctx.lineWidth = tone === 'pending' ? 1.8 : 1.3;
    ctx.setLineDash(dashed ? [2, 2] : []);
    ctx.beginPath();
    ctx.moveTo(x(from), y1);
    if (from !== to) ctx.bezierCurveTo(x(from), (y1 + y2) / 2, x(to), (y1 + y2) / 2, x(to), y2);
    else ctx.lineTo(x(to), y2);
    ctx.stroke();
  }
  const clipped = x(graph.column) > width - 6;
  const center = Math.min(x(graph.column), width - 6);
  const radius = isHead ? 5 : graph.merge ? 4 : 3.5;
  ctx.beginPath();
  ctx.arc(center, height / 2, radius, 0, Math.PI * 2);
  ctx.fillStyle = colors[graph.tone];
  ctx.fill();
  if (isHead || clipped) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(center, height / 2, radius - 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function renderCommitGraph() {
  if (!graphState) return;
  const { graph, columns } = layoutCommitGraph(rows, graphState);
  const available = elements.commits.clientWidth;
  const maxColumns = available && available < 360 ? 3 : 9;
  const width = 7 + Math.min(columns, maxColumns) * 10;
  const styles = getComputedStyle(document.body);
  const colors = Object.fromEntries([...branchColors, 'pending'].map((tone) => [tone, styles.getPropertyValue('--graph-' + tone).trim()]));
  rows.forEach((commit, index) => {
    const canvas = commitButtons.get(commit.hash).querySelector('.graph');
    canvas.title = graph[index].hiddenParent ? '虚线标记当前列表中未显示的父提交' : '';
    drawGraph(canvas, graph[index], width, colors, commit.hash === info?.head);
  });
}

function renderCommit(commit) {
  const row = button('', 'commit-row', (event) => selectCommit(commit, event));
  const title = node('span', 'commit-title');
  const subject = node('span', 'ellipsis subject', commit.subject || '（无提交说明）');
  const refs = refLabels.get(commit.hash) || [];
  const canvas = node('canvas', 'graph');
  canvas.setAttribute('aria-hidden', 'true');
  title.append(canvas, subject);
  if (refs.length) {
    const { name, kind } = refs[0];
    const tone = commit.pendingPush && kind === 'heads' ? 'pending' : kind;
    const badge = node('span', 'ref-badge ellipsis ref-badge-' + tone, name + (refs.length > 1 ? ' +' + (refs.length - 1) : ''));
    badge.title = refs.map((entry) => entry.name).join('\n');
    title.append(badge);
  }
  const author = node('span', 'commit-author ellipsis', commit.name);
  author.title = commit.name + ' <' + commit.email + '>';
  const date = dateFormat.format(new Date(commit.date * 1000));
  row.append(title, author, node('span', 'commit-date ellipsis', date));
  row.title = [commit.subject, commit.hash, author.title, date, ...(commit.pendingPush ? ['待推送到上游分支'] : []),
    'Ctrl 点击多选，Shift 点击连选'].join('\n');
  row.setAttribute('aria-pressed', String(markedCommits.has(commit.hash)));
  commitButtons.set(commit.hash, row);
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!markedCommits.has(commit.hash)) {
      selectCommit(commit);
    } else if (selected?.hash !== commit.hash) {
      showCommit(commit);
      paintCommitSelection();
    }
    send('commitMenu', { hash: commit.hash, hashes: commitSelectionHashes() });
  });
  row.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const sibling = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
    if (!sibling) return;
    event.preventDefault();
    sibling.focus();
  });
  return row;
}

function commitSelectionHashes() {
  return rows.filter(({ hash }) => markedCommits.has(hash)).map(({ hash }) => hash);
}

function paintCommitSelection() {
  for (const [hash, row] of commitButtons) row.setAttribute('aria-pressed', String(markedCommits.has(hash)));
  const count = markedCommits.size;
  const menu = elements['commit-menu'];
  menu.textContent = count > 1 ? '操作所选 ' + count + ' 条…' : '操作…';
  menu.setAttribute('aria-label', count > 1 ? '操作所选的 ' + count + ' 条提交' : '提交操作');
  const status = elements['selection-status'];
  status.textContent = count > 1 ? '已选择 ' + count + ' 条提交' : '';
  status.hidden = count < 2;
}

function showCommit(commit) {
  selected = commit;
  comparing = undefined;
  updateDetails('正在读取提交…');
  send('details', { hash: commit.hash });
}

function selectCommit(commit, event = {}) {
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey && commitAnchor) {
    const from = rows.findIndex(({ hash }) => hash === commitAnchor);
    const to = rows.findIndex(({ hash }) => hash === commit.hash);
    if (from !== -1 && to !== -1) {
      if (!additive) markedCommits.clear();
      for (const item of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) markedCommits.add(item.hash);
      showCommit(commit);
      paintCommitSelection();
      return;
    }
  }
  commitAnchor = commit.hash;
  if (additive) {
    if (markedCommits.has(commit.hash)) markedCommits.delete(commit.hash);
    else markedCommits.add(commit.hash);
  } else {
    markedCommits.clear();
    markedCommits.add(commit.hash);
  }
  if (markedCommits.has(commit.hash)) {
    showCommit(commit);
  } else if (selected?.hash === commit.hash) {
    const next = rows.find(({ hash }) => markedCommits.has(hash));
    if (next) showCommit(next);
    else clearSelection();
  }
  paintCommitSelection();
}

function renderDetails(details) {
  if (selected?.hash !== details.hash || comparing === details.hash) return;
  const body = elements['details-body'];
  const description = node('div', 'commit-description');
  description.append(
    node('p', 'description-text', details.message || '（无提交说明）'),
    node('code', 'commit-hash', details.hash.slice(0, 12)),
    node('p', 'detail-meta', selected.name + ' · ' + dateFormat.format(new Date(selected.date * 1000))),
  );
  if (selected.parents.length > 1) description.append(node('p', 'detail-meta', '与第一父提交比较'));
  if (markedCommits.size > 1) {
    description.append(node('p', 'detail-meta', '已选择 ' + markedCommits.size + ' 条提交，可点击右上角「操作所选」或右键批量操作。'));
  }
  const files = node('div', 'file-list');
  files.append(node('h3', '', '改动文件（' + details.files.length + '）'));
  details.files.forEach((entry, index) => {
    files.append(fileButton(entry, () => send('diff', { index, hash: details.hash })));
  });
  body.replaceChildren(description, files);
  body.scrollTop = 0;
  elements['commit-menu'].hidden = false;
  paintCommitSelection();
}

function fileButton({ status, file, original }, action) {
  const change = button('', 'file-row', action);
  const [label, tone] = fileStatus(status);
  const slash = file.lastIndexOf('/');
  const text = node('span', 'file-path');
  text.append(node('span', 'ellipsis', file.slice(slash + 1)));
  if (slash !== -1) text.append(node('span', 'directory ellipsis', file.slice(0, slash)));
  change.title = label + ' · ' + (original !== file ? original + ' → ' : '') + file;
  change.append(node('span', 'file-status status-' + tone, label), text);
  return change;
}

function renderComparison({ hash, files }) {
  if (selected?.hash !== hash) return;
  comparing = hash;
  const caption = node('div', 'commit-description');
  caption.append(node('h3', '', '与工作区比较'), node('p', 'detail-meta', hash.slice(0, 12) + ' → 当前工作区'),
    button('返回提交详情', 'inline-action', () => selectCommit(selected)));
  const list = node('div', 'file-list');
  list.append(node('h3', '', '差异文件（' + files.length + '）'));
  files.forEach((entry, index) => list.append(fileButton(entry, () => send('compareDiff', { hash, index }))));
  if (!files.length) list.append(node('p', 'empty', '当前工作区与该提交一致。'));
  elements['details-body'].replaceChildren(caption, list);
  elements['commit-menu'].hidden = false;
}

function showWorkspace(show, notify = true) {
  workspaceView = sidebarMode || show;
  elements.desk.classList.toggle('is-workspace', workspaceView);
  elements['history-tab'].setAttribute('aria-pressed', String(!workspaceView));
  elements['workspace-tab'].setAttribute('aria-pressed', String(workspaceView));
  elements['workspace-pane'].hidden = !workspaceView;
  elements['history-pane'].hidden = workspaceView;
  elements['detail-pane'].hidden = workspaceView;
  if (notify) send('workspaceView', { visible: workspaceView });
}

function setCurrent(branch, hash) {
  const nextRef = branch ? 'refs/heads/' + branch : '';
  const label = branch || (hash ? '分离 HEAD · ' + hash.slice(0, 8) : '—');
  elements['current-branch'].textContent = label;
  elements['current-branch'].title = label;
  elements['current-branch'].disabled = !branch;
  elements['view-outgoing'].disabled = !branch || !hash;
  const entry = nextRef ? info?.refs.find(({ id }) => id === nextRef) : undefined;
  renderCurrentSync(entry);
  if (nextRef !== currentRef) {
    currentRef = nextRef;
    renderRefs();
  }
}

function renderCurrentSync(entry) {
  const target = elements['current-sync'];
  const badge = syncBadge(entry);
  target.hidden = !badge;
  target.replaceChildren(...(badge ? badge.childNodes : []));
  target.title = badge ? badge.title : '';
}

function updateCommitButtons() {
  const disabled = busy || selectionPending || !workStatus?.staged.length || !!workStatus?.operation ||
    !!workStatus?.conflicts.length || !elements['commit-subject'].value.trim();
  elements['commit-staged'].disabled = disabled;
  elements['commit-push'].disabled = disabled || !workStatus?.branch;
}

function renderStashes() {
  const list = elements['stash-list'];
  const focusedRef = list.contains(document.activeElement) ? document.activeElement.dataset.stashRef : undefined;
  let focusTarget;
  elements['stash-directory'].hidden = !repo;
  elements['stash-label'].textContent = stashError ? '储藏' : '储藏（' + stashes.length + '）';
  if (stashError || !stashes.length) {
    list.replaceChildren(node('p', 'empty', stashError || '暂无储藏。'));
    return;
  }
  const rows = stashes.map(({ hash, ref, date, message }) => {
    const entry = node('div', 'stash-entry');
    const row = node('div', 'stash-row');
    const isOpen = expandedStash?.hash === hash && expandedStash.ref === ref;
    const toggle = button('', 'stash-info stash-toggle', () => {
      expandedStash = isOpen ? undefined : { hash, ref };
      renderStashes();
      if (!isOpen) send('stashFiles', { hash, ref });
    });
    toggle.dataset.stashRef = ref;
    toggle.setAttribute('aria-expanded', String(isOpen));
    if (focusedRef === ref) focusTarget = toggle;
    const chevron = node('span', 'stash-chevron', isOpen ? '▾' : '▸');
    chevron.setAttribute('aria-hidden', 'true');
    const label = node('span', 'stash-info');
    const name = node('span', 'ellipsis', message);
    name.title = message;
    label.append(name, node('span', 'detail-meta ellipsis', ref + ' · ' + dateFormat.format(new Date(date * 1000))));
    toggle.append(chevron, label);
    const pop = button('弹出', 'secondary-button', () => send('stashPop', { hash, ref }));
    pop.setAttribute('aria-label', '弹出 ' + ref + ' ' + message);
    const drop = button('删除…', 'secondary-button stash-drop', () => send('stashDrop', { hash, ref }));
    drop.setAttribute('aria-label', '删除 ' + ref + ' ' + message);
    pop.disabled = drop.disabled = busy || selectionPending;
    const actions = node('div', 'stash-actions');
    actions.append(pop, drop);
    row.append(toggle, actions);
    entry.append(row);
    if (isOpen) {
      const content = node('div', 'stash-files');
      const files = expandedStash.files;
      if (expandedStash.error || !files?.length) {
        content.append(node('p', 'empty', expandedStash.error || (files ? '这条储藏没有文件改动。' : '正在读取储藏文件…')));
      } else {
        content.append(node('p', 'detail-meta stash-file-count', '已储藏的文件（' + files.length + '）'));
        files.forEach((file, index) => content.append(fileButton(file, () => send('stashDiff', { hash, index }))));
      }
      entry.append(content);
    }
    return entry;
  });
  list.replaceChildren(...rows);
  focusTarget?.focus({ preventScroll: true });
}

function selectFiles(group, indices) {
  if (!workStatus || busy || selectionPending || !indices.length) return;
  selectionPending = true;
  updateCommitButtons();
  send('selection', { group, indices, version: workStatus.version });
}

function selectableIndices(group) {
  return (workStatus?.[group] || []).flatMap((file, index) => file.submodule ? [] : [index]);
}

function compareWorkPaths(first, second) {
  const a = first.split('/');
  const b = second.split('/');
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const aFolder = index < a.length - 1;
    const bFolder = index < b.length - 1;
    if (aFolder !== bFolder) return aFolder ? -1 : 1;
    if (a[index] === b[index]) continue;
    return pathOrder.compare(a[index], b[index]) || (a[index] < b[index] ? -1 : 1);
  }
  return a.length - b.length;
}

function markableRows() {
  return Array.from(elements['work-files'].querySelectorAll('.work-row[data-trash-file]'));
}

function updateFileMarks() {
  const remove = elements['work-trash'];
  remove.disabled = busy || selectionPending || !markedFiles.size;
  remove.textContent = markedFiles.size ? `删除 ${markedFiles.size} 项…` : '删除…';
  for (const row of markableRows()) {
    const marked = markedFiles.has(row.dataset.trashFile);
    row.classList.toggle('is-marked', marked);
    row.querySelector('.file-row').setAttribute('aria-pressed', String(marked));
  }
}

function markFile(row, event) {
  const file = row.dataset.trashFile;
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey) {
    const visible = markableRows().filter((item) => item.getClientRects().length);
    const from = visible.findIndex((item) => item.dataset.trashFile === markAnchor);
    if (from !== -1) {
      const to = visible.indexOf(row);
      if (!additive) markedFiles.clear();
      for (const item of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) markedFiles.add(item.dataset.trashFile);
      updateFileMarks();
      return;
    }
  }
  markAnchor = file;
  if (!additive) markedFiles.clear();
  if (markedFiles.has(file)) markedFiles.delete(file);
  else markedFiles.add(file);
  updateFileMarks();
}

function trashMarkedFiles() {
  if (!workStatus || elements['work-trash'].disabled) return;
  send('trashWorkspaceFiles', { version: workStatus.version, files: [...markedFiles] });
}

function workRow(group, entry, index, sectionId) {
  const row = node('div', 'work-row');
  row.dataset.workIndex = index;
  const request = { group, index, version: workStatus.version };
  const openDiff = () => send('workspaceDiff', request);
  const markable = !entry.submodule && entry.status !== 'D' && trashFiles.has(entry.file);
  const name = fileButton(entry, (event) => {
    if (!markable || event.detail === 0) openDiff();
    else markFile(row, event);
  });
  if (markable) {
    row.dataset.trashFile = entry.file;
    name.title += '\n双击查看差异';
    name.addEventListener('dblclick', (event) => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) openDiff();
    });
  }
  if (treeLayout) name.querySelector('.directory')?.remove();
  const check = node('input', 'stage-check');
  check.type = 'checkbox';
  check.checked = group === 'staged';
  check.title = group === 'staged' ? '取消选择' : group === 'conflicts' ? '标记为已解决' : '选入本次提交';
  if (group !== 'conflicts') check.title += '（按住 Shift 连选）';
  check.setAttribute('aria-label', check.title + ' ' + entry.file);
  check.disabled = busy || selectionPending || !!entry.submodule;
  check.addEventListener('click', (event) => {
    event.preventDefault();
    if (busy || selectionPending) return;
    const anchor = selectionAnchors.get(sectionId);
    let indices = [index];
    if (group !== 'conflicts' && event.shiftKey && anchor) {
      const forward = compareWorkPaths(anchor, entry.file) <= 0;
      const [first, last] = forward ? [anchor, entry.file] : [entry.file, anchor];
      const visible = row.closest('.work-group').querySelectorAll('.work-row');
      indices = Array.from(visible).filter((item) => item.getClientRects().length).map((item) => Number(item.dataset.workIndex))
        .filter((candidate) => {
          const file = workStatus[group][candidate];
          return !file.submodule && compareWorkPaths(file.file, first) >= 0 && compareWorkPaths(file.file, last) <= 0;
        });
    } else {
      selectionAnchors.set(sectionId, entry.file);
    }
    selectFiles(group, indices);
  });
  row.append(check, name);
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!workStatus) return;
    send('workspaceFileMenu', { version: workStatus.version, group, index, file: entry.file });
  });
  name.title += '\n右键查看更多操作';
  return row;
}

function groupSelector(group, indices, title) {
  const check = node('input', 'stage-check');
  check.type = 'checkbox';
  check.checked = group === 'staged';
  check.disabled = busy || selectionPending || !indices.length;
  check.title = (group === 'staged' ? '取消选择' : '选择') + '「' + title + '」中的文件';
  check.setAttribute('aria-label', check.title);
  check.addEventListener('click', (event) => {
    event.preventDefault();
    selectFiles(group, indices);
  });
  return check;
}

function renderWorkTree(group, entries, sectionId) {
  const root = { folders: new Map(), files: [], indices: [] };
  for (const { entry, index } of entries) {
    let branch = root;
    const parts = entry.file.split('/').slice(0, -1);
    for (const part of parts) {
      if (!branch.folders.has(part)) branch.folders.set(part, { folders: new Map(), files: [], indices: [] });
      branch = branch.folders.get(part);
      if (!entry.submodule) branch.indices.push(index);
    }
    branch.files.push({ entry, index });
  }
  function children(branch, parentPath) {
    const content = document.createDocumentFragment();
    for (const [name, child] of branch.folders) {
      const folder = node('details', 'work-folder');
      const folderPath = parentPath ? parentPath + '/' + name : name;
      const key = sectionId + ':' + folderPath;
      folder.open = !collapsedWorkFolders.has(key);
      folder.addEventListener('toggle', () => {
        if (!folder.isConnected) return;
        if (folder.open) collapsedWorkFolders.delete(key);
        else collapsedWorkFolders.add(key);
      });
      const label = node('summary', 'work-folder-heading');
      const line = node('span', 'work-folder-label');
      if (group !== 'conflicts') line.append(groupSelector(group, child.indices, folderPath));
      line.append(node('span', 'ellipsis', name));
      label.append(line);
      const body = node('div', 'work-folder-body');
      body.append(children(child, folderPath));
      folder.append(label, body);
      content.append(folder);
    }
    for (const { entry, index } of branch.files) content.append(workRow(group, entry, index, sectionId));
    return content;
  }
  return children(root, '');
}

function renderWorkspace(message) {
  const files = elements['work-files'];
  const pending = elements['pending-operation'];
  const status = workStatus;
  updateCommitButtons();
  elements['work-refresh'].disabled = busy || workRefreshing || !repo;
  elements['work-refresh'].textContent = workRefreshing ? '正在刷新…' : '刷新改动';
  elements['work-stash'].disabled = busy || selectionPending || !status?.head || !status.staged.length ||
    !!status.operation || !!status.conflicts.length;
  elements['work-layout'].setAttribute('aria-pressed', String(treeLayout));
  elements['work-select-all'].disabled = busy || selectionPending || !selectableIndices('unstaged').length;
  elements['work-clear-all'].disabled = busy || selectionPending || !selectableIndices('staged').length;
  elements.rollback.disabled = busy || !status || !!status.operation || !!status.conflicts.length ||
    ![...status.staged, ...status.unstaged].some((file) => !file.submodule);
  elements['work-commit'].hidden = !!status?.operation;
  pending.hidden = !status?.operation;
  pending.replaceChildren();
  if (status?.operation) {
    const caption = node('h3', '', status.operation.name + '进行中');
    const text = node('p', 'detail-meta', status.conflicts.length ? '解决冲突并勾选对应文件后，可以继续操作。' : '可以继续或中止 Git 操作。');
    const commands = node('div', 'pending-buttons');
    const resume = button('继续', 'primary-button', () => send('finish', { action: 'continue' }));
    const abort = button('中止', '', () => send('finish', { action: 'abort' }));
    resume.disabled = busy || !!status.conflicts.length;
    abort.disabled = busy;
    commands.append(resume, abort);
    pending.append(caption, text, commands);
  }
  if (message || !status || !workSections.some(({ group }) => status[group].length)) {
    files.replaceChildren(node('p', 'empty', message || '工作区没有改动。'));
    updateFileMarks();
    return;
  }
  const focused = document.activeElement?.closest('.file-row')?.closest('.work-row');
  const focusedFile = focused?.dataset.trashFile;
  const focusedSection = focused?.closest('.work-group')?.dataset.kind;
  const content = document.createDocumentFragment();
  for (const { id, group, label, only, exclude } of workSections) {
    const entries = status[group].map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => only ? entry.status === only : !exclude?.includes(entry.status))
      .sort((a, b) => compareWorkPaths(a.entry.file, b.entry.file));
    if (!entries.length) continue;
    const deletion = only === 'D';
    const section = node(deletion ? 'details' : 'section', 'work-group');
    section.dataset.kind = id;
    const heading = node(deletion ? 'summary' : 'h3', 'work-group-heading');
    const title = node('span', 'work-group-title', label + '（' + entries.length + '）');
    const indices = entries.flatMap(({ entry, index }) => entry.submodule ? [] : [index]);
    if (group !== 'conflicts') title.prepend(groupSelector(group, indices, label));
    heading.append(title);
    if (deletion) {
      section.open = !collapsedDeletionSections.has(id);
      section.addEventListener('toggle', () => {
        if (!section.isConnected) return;
        if (section.open) collapsedDeletionSections.delete(id);
        else collapsedDeletionSections.add(id);
      });
    }
    section.append(heading);
    if (treeLayout) section.append(renderWorkTree(group, entries, id));
    else section.append(...entries.map(({ entry, index }) => workRow(group, entry, index, id)));
    content.append(section);
  }
  files.replaceChildren(content);
  updateFileMarks();
  if (focusedFile) {
    const row = markableRows().find((item) => item.dataset.trashFile === focusedFile &&
      item.closest('.work-group').dataset.kind === focusedSection);
    (row?.querySelector('.file-row') || files).focus({ preventScroll: true });
  }
}

function showRollback(data) {
  if (!data.entries.length) return;
  const tree = { folders: new Map(), files: [] };
  for (const [index, entry] of data.entries.entries()) {
    const segments = entry.file.split('/');
    const name = segments.pop();
    let branch = tree;
    for (const dir of segments) {
      if (!branch.folders.has(dir)) branch.folders.set(dir, { folders: new Map(), files: [] });
      branch = branch.folders.get(dir);
    }
    branch.files.push({ entry, index, name });
  }
  const items = [];
  const groups = [];
  function check(label, description) {
    const wrapper = node('label', 'rollback-check');
    const input = node('input');
    input.type = 'checkbox';
    wrapper.append(input, node('span', 'ellipsis', label));
    if (description) wrapper.title = description;
    return { wrapper, input };
  }
  function render(label, group) {
    const section = node('details', 'rollback-group');
    section.open = true;
    const header = node('summary', 'rollback-parent');
    const control = check(label);
    control.wrapper.addEventListener('click', (event) => event.stopPropagation());
    header.append(control.wrapper);
    const children = node('div', 'rollback-children');
    const leaves = [];
    for (const [folder, nested] of group.folders) {
      const branch = render(folder, nested);
      leaves.push(...branch.leaves);
      children.append(branch.section);
    }
    for (const { entry, index, name } of group.files) {
      const file = check(name + '  [' + fileStatus(entry.status)[0] + ']', entry.original !== entry.file ? entry.original + ' → ' + entry.file : entry.file);
      file.input.checked = !entry.added || entry.staged;
      const leaf = { index, input: file.input, onlyDelete: entry.added && !entry.staged };
      items.push(leaf);
      leaves.push(leaf);
      file.input.addEventListener('change', sync);
      children.append(file.wrapper);
    }
    control.input.addEventListener('change', () => {
      for (const leaf of leaves) if (!leaf.input.disabled) leaf.input.checked = control.input.checked;
      sync();
    });
    groups.push({ input: control.input, leaves });
    section.append(header, children);
    return { section, leaves };
  }
  function sync() {
    for (const entry of items) entry.input.disabled = entry.onlyDelete && !elements['rollback-delete'].checked;
    for (const group of groups) {
      const enabled = group.leaves.filter(({ input }) => !input.disabled);
      const checked = enabled.filter(({ input }) => input.checked).length;
      group.input.disabled = !enabled.length;
      group.input.checked = enabled.length > 0 && checked === enabled.length;
      group.input.indeterminate = checked > 0 && checked < enabled.length;
    }
    const count = items.filter(({ input }) => input.checked && !input.disabled).length;
    elements['rollback-count'].textContent = '已选 ' + count + ' 个文件';
    elements['rollback-apply'].disabled = busy || !count;
  }
  elements['rollback-delete'].checked = false;
  elements['rollback-files'].replaceChildren(render('改动（' + data.entries.length + '）', tree).section);
  rollbackState = { version: data.version, items, sync };
  sync();
  if (!elements['rollback-dialog'].open) elements['rollback-dialog'].showModal();
}

function showEmpty(text) {
  elements.empty.textContent = text;
  elements.empty.hidden = false;
}

function enableSidebarSplit() {
  const splitter = elements['branch-splitter'];
  const desk = elements.desk;
  const savedRatio = vscode.getState()?.branchSplit;
  let ratio = Number.isFinite(savedRatio) ? savedRatio : 0.6;
  let pointer;
  let offset = 0;

  function layout(requested) {
    const available = desk.clientHeight - splitter.offsetHeight;
    if (available <= 0) return;
    const minimum = Math.min(135, available * 0.35);
    const maximum = available - Math.min(95, available * 0.28);
    const height = Math.max(minimum, Math.min(maximum, requested ?? available * ratio));
    if (requested !== undefined) ratio = height / available;
    desk.style.setProperty('--workspace-pane-size', height + 'px');
    splitter.setAttribute('aria-valuemin', String(Math.round((available - maximum) / available * 100)));
    splitter.setAttribute('aria-valuemax', String(Math.round((available - minimum) / available * 100)));
    splitter.setAttribute('aria-valuenow', String(Math.round((available - height) / available * 100)));
  }

  function save() {
    vscode.setState({ ...vscode.getState(), branchSplit: ratio });
  }

  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer !== undefined) return;
    pointer = event.pointerId;
    offset = event.clientY - splitter.getBoundingClientRect().top;
    splitter.setPointerCapture(pointer);
    splitter.classList.add('dragging');
    event.preventDefault();
  });
  splitter.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointer) layout(event.clientY - desk.getBoundingClientRect().top - offset);
  });
  splitter.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    splitter.classList.remove('dragging');
    save();
  });
  splitter.addEventListener('keydown', (event) => {
    const height = splitter.getBoundingClientRect().top - desk.getBoundingClientRect().top;
    if (event.key === 'ArrowUp') layout(height - 24);
    else if (event.key === 'ArrowDown') layout(height + 24);
    else if (event.key === 'Home') layout(Infinity);
    else if (event.key === 'End') layout(-Infinity);
    else return;
    event.preventDefault();
    save();
  });
  new ResizeObserver(() => layout()).observe(desk);
  layout();
}

elements.repos.addEventListener('change', () => {
  const next = elements.repos.value;
  switchRepo(next);
  send('repo', { root: next });
});
elements.refresh.addEventListener('click', () => {
  if (elements.refresh.disabled) return;
  elements.refresh.disabled = true;
  elements.refresh.textContent = '同步中…';
  send('refresh');
});
elements.scm.addEventListener('click', () => send('scm'));
elements['open-history'].addEventListener('click', () => send('openHistory', { ref }));
elements['current-branch'].addEventListener('click', () => branchMenu(currentRef));
elements['action-notice-close'].addEventListener('click', () => {
  clearTimeout(noticeTimer);
  elements['action-notice'].hidden = true;
});
elements['history-tab'].addEventListener('click', () => showWorkspace(false));
elements['workspace-tab'].addEventListener('click', () => showWorkspace(true));
elements['commit-subject'].addEventListener('input', updateCommitButtons);
elements['work-refresh'].addEventListener('click', () => {
  elements['work-refresh'].disabled = true;
  send('workspaceRefresh');
});
elements['work-stash'].addEventListener('click', () => {
  if (workStatus) send('stashSelected', { version: workStatus.version });
});
elements['stash-directory'].addEventListener('toggle', () => {
  if (elements['stash-directory'].open) send('stashRefresh');
});
elements['work-layout'].addEventListener('click', () => {
  treeLayout = !treeLayout;
  send('workLayout', { tree: treeLayout });
  renderWorkspace();
});
elements['work-select-all'].addEventListener('click', () => selectFiles('unstaged', selectableIndices('unstaged')));
elements['work-clear-all'].addEventListener('click', () => selectFiles('staged', selectableIndices('staged')));
elements['work-trash'].addEventListener('click', trashMarkedFiles);
elements['work-files'].addEventListener('keydown', (event) => {
  const row = event.target.closest('.work-row');
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    if (!trashFiles.size) return;
    markedFiles.clear();
    for (const row of markableRows()) {
      if (row.getClientRects().length) markedFiles.add(row.dataset.trashFile);
    }
    markAnchor = row?.dataset.trashFile;
  } else if (event.key === 'Delete') {
    if (elements['work-trash'].disabled) return;
    trashMarkedFiles();
  } else if (event.key === 'Escape' && markedFiles.size) {
    markedFiles.clear();
    markAnchor = undefined;
  } else if (event.key === ' ' && event.target.matches('.file-row') && row?.dataset.trashFile) {
    markFile(row, { ctrlKey: true, shiftKey: event.shiftKey });
  } else {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  updateFileMarks();
});
elements['view-outgoing'].addEventListener('click', () => send('outgoing'));
elements['work-commit'].addEventListener('submit', (event) => {
  event.preventDefault();
  if (elements['commit-staged'].disabled) return;
  send('workspaceCommit', {
    subject: elements['commit-subject'].value,
    push: event.submitter === elements['commit-push'],
  });
});
elements.rollback.addEventListener('click', () => send('previewRollback'));
elements['rollback-delete'].addEventListener('change', () => rollbackState?.sync());
elements['rollback-close'].addEventListener('click', () => elements['rollback-dialog'].close());
elements['rollback-dialog'].addEventListener('close', () => { rollbackState = undefined; });
elements['rollback-apply'].addEventListener('click', () => {
  if (!rollbackState) return;
  send('applyRollback', {
    version: rollbackState.version, deleteAdded: elements['rollback-delete'].checked,
    indices: rollbackState.items.filter(({ input }) => input.checked && !input.disabled).map(({ index }) => index),
  });
});
elements['ref-search'].addEventListener('input', renderRefs);
elements.filters.addEventListener('submit', (event) => {
  event.preventDefault();
  scheduleHistory();
});
for (const key of ['query', 'path', 'author']) {
  elements[key].addEventListener('input', (event) => { if (!event.isComposing) scheduleHistory(250); });
  elements[key].addEventListener('compositionend', () => scheduleHistory(250));
}
for (const key of ['from', 'to']) elements[key].addEventListener('change', () => scheduleHistory());
elements.clear.addEventListener('click', () => {
  resetFields();
  renderRefs();
  scheduleHistory();
  elements.query.focus();
});
elements.more.addEventListener('click', () => requestHistory(rows.length));
elements['commit-menu'].addEventListener('click', () => {
  const hashes = commitSelectionHashes();
  if (!hashes.length) return;
  send('commitMenu', { hash: selected?.hash || hashes[0], hashes });
});
elements.commits.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    if (!rows.length) return;
    event.preventDefault();
    markedCommits.clear();
    for (const commit of rows) markedCommits.add(commit.hash);
    commitAnchor = rows[0].hash;
    if (!selected) showCommit(rows[0]);
    paintCommitSelection();
  } else if (event.key === 'Escape' && markedCommits.size) {
    event.preventDefault();
    clearSelection();
  }
});
window.addEventListener('resize', renderCommitGraph);
new MutationObserver(renderCommitGraph).observe(document.body, { attributes: true, attributeFilter: ['class'] });

window.addEventListener('message', ({ data }) => {
  switch (data.type) {
    case 'repos':
      setOptions(elements.repos, data.options.map(({ id, name }) => [id, name]));
      elements.repos.disabled = !data.options.length;
      if (data.current) elements.repos.value = data.current;
      if (repo !== data.current || !data.current) switchRepo(data.current);
      break;
    case 'refreshDone':
      elements.refresh.disabled = false;
      elements.refresh.textContent = '刷新';
      break;
    case 'refs': {
      if (data.root !== repo) return;
      info = data;
      setCurrent(data.branch.replace(/^refs\/heads\//, ''), data.head);
      let reveal = false;
      if (pendingRef?.root === repo) {
        ref = pendingRef.ref || '';
        reveal = pendingRef.reveal === true;
        pendingRef = undefined;
      }
      if (ref && ref !== 'HEAD' && !info.refs.some(({ id }) => id === ref)) ref = '';
      refLabels = new Map();
      for (const entry of data.refs) {
        if (!refLabels.has(entry.hash)) refLabels.set(entry.hash, []);
        const labels = refLabels.get(entry.hash);
        if (entry.id === data.branch) labels.unshift(entry);
        else labels.push(entry);
      }
      if (data.head && !refLabels.has(data.head)) refLabels.set(data.head, [{ name: 'HEAD', kind: 'heads' }]);
      renderRefs();
      if (!sidebarMode) scheduleHistory();
      if (reveal) revealRef(ref);
      break;
    }
    case 'initialRef':
      pendingRef = { ...data, reveal: true };
      break;
    case 'focusHistory': {
      elements['ref-search'].value = '';
      if (data.root === repo) {
        ref = data.ref || '';
        pendingRef = undefined;
        renderRefs();
        scheduleHistory();
        revealRef(ref);
      } else {
        pendingRef = { ...data, reveal: true };
        switchRepo(data.root);
        elements.repos.value = data.root;
        send('repo', { root: data.root });
      }
      showWorkspace(false);
      break;
    }
    case 'authors':
      setOptions(byId('author-options'), data.authors.map((name) => [name, name]));
      elements.author.title = '';
      break;
    case 'changes':
      elements['workspace-tab'].textContent = data.staged + data.unstaged ? '工作区 (' + (data.staged + data.unstaged) + ')' : '工作区';
      elements['view-outgoing'].textContent = data.ahead > 0 ? '待推送 (' + data.ahead + ')' : '待推送';
      if (data.current || data.head) setCurrent(data.current, data.head);
      {
        const current = info?.refs.find(({ id }) => id === currentRef);
        if (current && (current.ahead !== (data.ahead || 0) || current.behind !== (data.behind || 0))) {
          current.ahead = data.ahead || 0;
          current.behind = data.behind || 0;
          renderCurrentSync(current);
          renderRefs();
        }
      }
      break;
    case 'workspaceData':
      if (workStatus?.head !== data.workspace.head || workStatus?.branch !== data.workspace.branch) {
        markedFiles.clear();
        markAnchor = undefined;
      }
      workStatus = data.workspace;
      trashFiles = new Set(data.trashFiles);
      for (const file of markedFiles) if (!trashFiles.has(file)) markedFiles.delete(file);
      setCurrent(workStatus.branch, workStatus.head);
      renderWorkspace();
      break;
    case 'workspaceError':
      workStatus = undefined;
      markedFiles.clear();
      trashFiles.clear();
      markAnchor = undefined;
      selectionPending = false;
      renderWorkspace(data.message);
      break;
    case 'filesTrashed':
      for (const file of data.files) markedFiles.delete(file);
      markAnchor = undefined;
      updateFileMarks();
      break;
    case 'workspaceRefreshing':
      workRefreshing = data.value;
      elements['work-refresh'].disabled = busy || workRefreshing || !repo;
      elements['work-refresh'].textContent = workRefreshing ? '正在刷新…' : '刷新改动';
      break;
    case 'stashList':
      stashes = data.entries;
      stashError = '';
      if (expandedStash) {
        const same = stashes.filter(({ hash }) => hash === expandedStash.hash);
        const entry = same.find(({ ref }) => ref === expandedStash.ref) || (same.length === 1 ? same[0] : undefined);
        if (entry) expandedStash.ref = entry.ref;
        else expandedStash = undefined;
      }
      renderStashes();
      break;
    case 'stashError':
      stashes = [];
      stashError = data.message;
      renderStashes();
      break;
    case 'stashReveal':
      elements['stash-directory'].open = true;
      break;
    case 'stashFiles':
    case 'stashFilesError':
      if (expandedStash?.hash !== data.hash) break;
      expandedStash.files = data.files;
      expandedStash.error = data.message;
      renderStashes();
      break;
    case 'workLayout':
      treeLayout = data.tree;
      renderWorkspace();
      break;
    case 'selectionDone':
      selectionPending = false;
      renderWorkspace();
      break;
    case 'busy':
      busy = data.value;
      if (!busy) selectionPending = false;
      renderWorkspace();
      renderStashes();
      rollbackState?.sync();
      break;
    case 'rollbackPreview':
      showRollback(data);
      break;
    case 'rolledBack':
      if (elements['rollback-dialog'].open) elements['rollback-dialog'].close();
      break;
    case 'committed':
      elements['commit-subject'].value = '';
      break;
    case 'showWorkspace':
      showWorkspace(true);
      break;
    case 'comparison':
      renderComparison(data);
      break;
    case 'actionNotice': {
      const notice = elements['action-notice'];
      clearTimeout(noticeTimer);
      notice.classList.toggle('notice-error', !data.ok);
      elements['action-notice-text'].textContent = data.message;
      notice.hidden = false;
      if (data.ok) noticeTimer = setTimeout(() => { notice.hidden = true; }, 3500);
      break;
    }
    case 'history': {
      if (data.id !== historyId || data.offset !== rows.length) return;
      elements['list-scroll'].setAttribute('aria-busy', 'false');
      elements.commits.append(...data.rows.map(renderCommit));
      rows.push(...data.rows);
      graphState = { filtered: data.filtered, more: data.more };
      renderCommitGraph();
      elements.result.textContent = '已显示 ' + rows.length + ' 条提交' + (data.more ? '，还有更多' : '');
      elements.more.hidden = !data.more;
      elements.more.disabled = false;
      if (!rows.length) showEmpty('没有匹配的提交。可以调整或清除筛选条件。');
      break;
    }
    case 'historyError':
      if (data.id !== historyId) return;
      elements['list-scroll'].setAttribute('aria-busy', 'false');
      elements.more.disabled = false;
      elements.result.textContent = '无法读取提交。';
      showEmpty(data.message);
      break;
    case 'authorError':
      byId('author-options').replaceChildren();
      elements.author.title = '作者建议无法读取，可直接输入姓名或邮箱。';
      break;
    case 'details':
      renderDetails(data.details);
      break;
    case 'detailError':
      if (selected?.hash === data.hash) updateDetails(data.message);
      break;
    case 'error':
      elements.result.textContent = '无法打开仓库。';
      showEmpty(data.message);
      break;
  }
});

showWorkspace(sidebarMode, false);
if (sidebarMode) enableSidebarSplit();
send('ready');
