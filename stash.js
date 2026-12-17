'use strict';

const { getDetails, records, run, gitHash } = require('./git');

async function list(git, root) {
  const output = await run(git, root, ['stash', 'list', '--no-show-signature', '--no-notes', '-z', '--format=%H%x00%gd%x00%ct%x00%gs']);
  return records(output, 4).map(([hash, ref, date, message]) => ({ hash, ref, date: Number(date), message }))
    .filter(({ hash, ref }) => gitHash.test(hash) && /^stash@\{\d+\}$/.test(ref));
}

async function files(git, root, hash) {
  const details = await getDetails(git, root, hash);
  const tracked = details.files.map((file) => ({ ...file, base: details.parent, tip: hash }));
  const untrackedTip = details.parents[2];
  if (!untrackedTip) return tracked;
  const output = await run(git, root, ['ls-tree', '-r', '-z', '--name-only', untrackedTip]);
  const untracked = output.split('\0').filter(Boolean)
    .map((file) => ({ file, original: file, status: '?', base: '', tip: untrackedTip }));
  return [...tracked, ...untracked];
}

async function create(git, root, message) {
  const before = await list(git, root);
  try {
    await run(git, root, ['stash', 'push', '--staged', '--message', message]);
  } catch (error) {
    const entries = await list(git, root).catch(() => []);
    if (entries.length > before.length) {
      throw new Error('Git 已建立储藏，但未能清理工作区中的所选改动。请先检查文件状态。\n' + error.message);
    }
    throw error;
  }
  const after = await list(git, root);
  if (after.length <= before.length) {
    throw new Error('Git 没有创建新的储藏。请刷新后检查已选择的改动。');
  }
  return after[0];
}

function worktreeSnapshot(git, root) {
  return Promise.all([
    run(git, root, ['diff', '--no-ext-diff', '--binary', 'HEAD', '--']),
    run(git, root, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]).then(([diff, untracked]) => diff + '\0' + untracked);
}

async function pop(git, root, selected) {
  const entries = await list(git, root);
  const matches = entries.filter(({ hash }) => hash === selected.hash);
  const current = matches.length === 1 ? matches[0] : matches.find(({ ref }) => ref === selected.ref);
  if (!current) throw new Error('这条储藏已变化。请刷新储藏列表后重新选择。');
  const before = await worktreeSnapshot(git, root).catch(() => null);
  try {
    await run(git, root, ['stash', 'pop', '--index', current.ref]);
    return { indexRestored: true };
  } catch (error) {
    const remaining = await list(git, root).catch(() => []);
    if (!remaining.some(({ hash }) => hash === selected.hash)) throw error;
    if (before !== null) {
      const after = await worktreeSnapshot(git, root).catch(() => null);
      if (after === before) {
        try {
          await run(git, root, ['stash', 'pop', current.ref]);
          return { indexRestored: false };
        } catch (retryError) {
          throw new Error('无法恢复暂存状态，改为仅恢复工作区后仍然失败，储藏仍保留。\n' + retryError.message);
        }
      }
    }
    throw new Error('未能弹出，储藏仍保留。部分改动可能已经恢复到工作区，请先检查并处理后再试。\n' + error.message);
  }
}

async function drop(git, root, selected) {
  const entries = await list(git, root);
  const current = entries.find(({ hash, ref }) => hash === selected.hash && ref === selected.ref);
  if (!current) throw new Error('这条储藏的位置已变化。请在刷新后的列表中重新选择。');
  await run(git, root, ['stash', 'drop', current.ref]);
}

module.exports = { list, files, create, pop, drop };
