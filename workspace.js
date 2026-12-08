'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { run, gitHash, parseFileChanges } = require('./git');

const operations = [
  ['rebase', '变基', ['rebase-merge', 'rebase-apply']],
  ['merge', '合并', ['MERGE_HEAD']],
  ['cherry-pick', '拣选', ['CHERRY_PICK_HEAD']],
  ['revert', '还原', ['REVERT_HEAD']],
];

async function pendingOperation(git, root) {
  const args = operations.flatMap(([, , markers]) => markers.flatMap((marker) => ['--git-path', marker]));
  const paths = (await run(git, root, ['rev-parse', ...args])).trimEnd().split(/\r?\n/);
  const exists = await Promise.all(paths.map((file) => fs.stat(path.resolve(root, file)).then(() => true, () => false)));
  let index = 0;
  for (const [id, name, markers] of operations) {
    if (exists.slice(index, index + markers.length).some(Boolean)) return { id, name };
    index += markers.length;
  }
}

async function getWorkspace(git, root) {
  const [output, operation] = await Promise.all([
    run(git, root, ['status', '--porcelain=v2', '-z', '--branch', '--renames', '--untracked-files=all']),
    pendingOperation(git, root),
  ]);
  const status = { branch: '', head: '', staged: [], unstaged: [], conflicts: [], operation };
  const records = output.split('\0');
  for (let i = 0; i < records.length; i++) {
    const item = records[i];
    if (item.startsWith('# branch.head ')) {
      const branch = item.slice(14);
      if (branch !== '(detached)') status.branch = branch;
    } else if (item.startsWith('# branch.oid ')) {
      const hash = item.slice(13);
      if (gitHash.test(hash)) status.head = hash;
    } else if (item.startsWith('? ')) {
      const file = item.slice(2);
      status.unstaged.push({ status: '?', file, original: file });
    } else if (item.startsWith('1 ') || item.startsWith('2 ')) {
      const rename = item[0] === '2';
      const pattern = rename ? /^2 (..) (\S+)(?: \S+){6} ([\s\S]+)$/ : /^1 (..) (\S+)(?: \S+){5} ([\s\S]+)$/;
      const [, xy, submodule, file] = pattern.exec(item);
      const original = rename ? records[++i] : file;
      for (const [mode, changes] of [[xy[0], status.staged], [xy[1], status.unstaged]]) {
        if (mode !== '.') changes.push({ status: mode, file, original: mode === 'R' || mode === 'C' ? original : file, submodule: submodule[0] === 'S' });
      }
    } else if (item.startsWith('u ')) {
      const [, , submodule, file] = /^u (..) (\S+)(?: \S+){7} ([\s\S]+)$/.exec(item);
      status.conflicts.push({ status: 'U', file, original: file, submodule: submodule[0] === 'S' });
    }
  }
  return status;
}

async function compareLocal(git, root, hash, workspace) {
  const files = parseFileChanges(await run(git, root, ['diff', '--no-ext-diff', '--name-status', '-z', '-M', hash, '--']));
  const untracked = new Set(workspace.unstaged.filter(({ status }) => status === '?').map(({ file }) => file));
  for (const file of files) {
    if (untracked.delete(file.file) && file.status === 'D') file.status = 'M';
  }
  for (const file of untracked) files.push({ status: '?', file, original: file });
  return files;
}

function changeAt(workspace, group, index) {
  if (!['staged', 'unstaged', 'conflicts'].includes(group) || !Number.isInteger(index)) return;
  return workspace?.[group]?.[index];
}

function trashableFiles(workspace) {
  const missing = new Set(workspace.unstaged.filter(({ status }) => status === 'D').map(({ file }) => file));
  return new Set([...workspace.staged, ...workspace.unstaged]
    .filter(({ file, status, submodule }) => status !== 'D' && !submodule && !missing.has(file))
    .map(({ file }) => file));
}

async function setSelection(git, root, files, select, head) {
  const paths = new Set();
  for (const file of files) {
    paths.add(file.file);
    if (file.status === 'R') paths.add(file.original);
  }
  if (!paths.size) return;
  if (select) {
    const deletions = files.filter((file) => file.status === 'D');
    for (const { file } of deletions) {
      const stat = await fs.lstat(path.join(root, file)).catch((error) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
        throw error;
      });
      if (stat?.isDirectory()) throw new Error('这个文件已变为目录，请在源代码管理中单独处理：' + file);
    }
  }
  const command = select ? ['add', '-A'] : head ? ['restore', '--source=' + head, '--staged']
    : ['rm', '-q', '-f', '--cached', '--ignore-unmatch'];
  await run(git, root, ['--literal-pathspecs', ...command, '--pathspec-from-file=-', '--pathspec-file-nul'],
    undefined, [...paths].join('\0') + '\0');
}

function rollbackEntries(workspace) {
  const staged = new Map(workspace.staged.map((file) => [file.file, file]));
  const local = new Map(workspace.unstaged.map((file) => [file.file, file]));
  const entries = [];
  for (const file of new Set([...staged.keys(), ...local.keys()])) {
    const index = staged.get(file);
    const working = local.get(file);
    if (index?.submodule || working?.submodule) continue;
    const rename = [index, working].find((entry) => entry?.status === 'R');
    const added = !rename && (['A', 'C'].includes(index?.status) ||
      (!index && ['?', 'A', 'C'].includes(working?.status)));
    entries.push({
      file, original: rename?.original || file,
      status: rename ? 'R' : index?.status || working?.status,
      added, staged: Boolean(index), recreated: index?.status === 'D' && working?.status === '?',
    });
  }
  return entries.sort((a, b) => a.file.localeCompare(b.file));
}

async function rollback(git, root, head, entries, deleteAdded) {
  const restore = new Set();
  const unstageAdded = new Set();
  const remove = new Set();
  for (const item of entries) {
    if (item.recreated && !deleteAdded) throw new Error('有文件已选中删除，但同一路径有新的本地副本。先移走副本，或勾选删除新增文件后再试。');
    if (!item.added) {
      restore.add(item.original);
      restore.add(item.file);
    } else {
      if (item.staged) unstageAdded.add(item.file);
      if (deleteAdded) remove.add(item.file);
    }
  }
  for (const file of new Set([...restore, ...remove])) {
    const stat = await fs.lstat(path.join(root, file)).catch((error) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
      throw error;
    });
    if (stat?.isDirectory()) throw new Error('路径已变为目录，请先处理后重试：' + file);
  }
  const specs = (files) => [...files].join('\0') + '\0';
  const readPaths = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  if (restore.size) {
    if (!gitHash.test(head)) throw new Error('当前分支尚无提交，无法还原这些文件。');
    await run(git, root, ['--literal-pathspecs', 'restore', '--source=' + head, '--staged', '--worktree', ...readPaths], undefined, specs(restore));
  }
  if (unstageAdded.size) {
    const command = head ? ['restore', '--source=' + head, '--staged'] : ['rm', '-q', '-f', '--cached', '--ignore-unmatch'];
    await run(git, root, ['--literal-pathspecs', ...command, ...readPaths], undefined, specs(unstageAdded));
  }
  let batch = [];
  let length = 0;
  for (const file of remove) {
    if (length + file.length > 9000 && batch.length) {
      await run(git, root, ['--literal-pathspecs', 'clean', '-f', '--', ...batch]);
      batch = [];
      length = 0;
    }
    batch.push(file);
    length += file.length + 3;
  }
  if (batch.length) await run(git, root, ['--literal-pathspecs', 'clean', '-f', '--', ...batch]);
}

module.exports = { getWorkspace, compareLocal, changeAt, trashableFiles, setSelection, rollbackEntries, rollback };
