'use strict';

const { run, gitHash, parseFileChanges, records } = require('./git');

const pageSize = 100;
const trackingName = (remote, ref) => 'refs/remotes/' + remote + '/' + ref.slice('refs/heads/'.length);

async function resolveTip(git, root, ref) {
  return run(git, root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'])
    .then((hash) => hash.trim(), (error) => {
      if (error.code === 1) return '';
      throw error;
    });
}

async function makeTarget(git, root, entry, chooseRemote) {
  const remotes = (await run(git, root, ['remote'])).trim().split(/\r?\n/).filter(Boolean);
  if (!remotes.length) throw new Error('此仓库没有配置远程仓库。');
  if (entry.remoteRef?.startsWith('refs/heads/') && remotes.includes(entry.remote)) {
    return { remote: entry.remote, ref: entry.remoteRef, tracking: entry.upstream || trackingName(entry.remote, entry.remoteRef), publish: false };
  }
  const remote = remotes.length === 1 ? remotes[0] : await chooseRemote(remotes);
  if (!remote) return;
  const ref = 'refs/heads/' + entry.name;
  return { remote, ref, tracking: trackingName(remote, ref), publish: true };
}

async function readPreview(git, root, entry, target) {
  const [head, remoteTip] = await Promise.all([
    resolveTip(git, root, entry.id),
    resolveTip(git, root, target.tracking),
  ]);
  if (!head) throw new Error('所选分支没有可推送的提交。');
  const range = remoteTip ? [head, '^' + remoteTip] : [head, '--not', '--remotes=' + target.remote];
  const ahead = Number(await run(git, root, ['rev-list', '--count', ...range, '--']));
  let behind = 0;
  let base = '';
  if (remoteTip) {
    [behind, base] = await Promise.all([
      run(git, root, ['rev-list', '--count', remoteTip, '^' + head, '--']).then(Number),
      run(git, root, ['merge-base', head, remoteTip]).then((hash) => hash.trim(), (error) => {
        if (error.code === 1) return '';
        throw error;
      }),
    ]);
  } else if (ahead) {
    const lineage = await run(git, root, ['rev-list', '--first-parent', '--boundary', ...range, '--']);
    const boundary = lineage.split(/\r?\n/).find((line) => line.startsWith('-'));
    if (boundary && gitHash.test(boundary.slice(1))) base = boundary.slice(1);
  }
  let files = [];
  if (ahead && base) {
    files = parseFileChanges(await run(git, root, ['diff', '--no-ext-diff', '--name-status', '-z', '-M', base, head, '--']));
  } else if (ahead) {
    files = (await run(git, root, ['ls-tree', '-r', '-z', '--name-only', head])).split('\0').filter(Boolean)
      .map((file) => ({ file, original: file, status: 'A' }));
  }
  return { head, remoteTip, range, ahead, behind, base, files };
}

async function readPage(git, root, preview, offset) {
  const data = await run(git, root, ['log', '--topo-order', '--no-show-signature', '--no-notes', '-z',
    '--format=%H%x00%an%x00%ct%x00%s', '--skip=' + offset, '-n', String(pageSize), ...preview.range, '--']);
  return records(data, 4).map(([hash, author, date, subject]) => ({ hash, author, date: Number(date), subject }));
}

async function unchanged(git, root, entry, target, preview) {
  const [head, remoteTip] = await Promise.all([resolveTip(git, root, entry.id), resolveTip(git, root, target.tracking)]);
  return head === preview.head && remoteTip === preview.remoteTip;
}

function pushArgs(entry, target) {
  return ['push', '--no-follow-tags', '--recurse-submodules=no', ...(target.publish ? ['--set-upstream'] : []),
    '--', target.remote, entry.id + ':' + target.ref];
}

module.exports = { makeTarget, readPreview, readPage, unchanged, pushArgs };
