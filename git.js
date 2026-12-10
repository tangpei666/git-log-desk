'use strict';

const { execFile } = require('node:child_process');

const pageSize = 100;
const commitFields = ['%H', '%P', '%an', '%ae', '%ct', '%s'];
const gitHash = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function run(git, root, args, signal, input, extraEnv) {
  return new Promise((resolve, reject) => {
    const child = execFile(git, args, {
      cwd: root, encoding: 'utf8', windowsHide: true, signal,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...extraEnv },
    }, (error, stdout, stderr) => {
      if (error && error.name !== 'AbortError' && stderr.trim()) error.message = stderr.trim();
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

function fetchRemotes(git, root, signal) {
  return run(git, root, ['fetch', '--all', '--prune', '--quiet', '--no-tags', '--recurse-submodules=no'], signal, undefined,
    { GIT_TERMINAL_PROMPT: '0' });
}

function records(output, size) {
  if (!output) return [];
  const fields = output.split('\0');
  fields.pop();
  const rows = [];
  for (let index = 0; index < fields.length; index += size) {
    rows.push(fields.slice(index, index + size));
  }
  return rows;
}

async function getRefs(git, root) {
  const [output, head, branch] = await Promise.all([
    run(git, root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(upstream:track)%00%(upstream:trackshort)', 'refs/heads', 'refs/remotes', 'refs/tags']),
    run(git, root, ['rev-parse', '--verify', 'HEAD']).then((value) => value.trim(), () => ''),
    run(git, root, ['symbolic-ref', '-q', 'HEAD']).then((value) => value.trim(), () => ''),
  ]);
  const refs = output.trimEnd().split('\n').filter(Boolean).flatMap((line) => {
    const [id, hash, target, symbolic, remote, remoteRef, upstream, track, short] = line.split('\0');
    if (symbolic) return [];
    const [, kind, ...parts] = id.split('/');
    const counts = (track || '').match(/\d+/g)?.map(Number) || [];
    let ahead = 0;
    let behind = 0;
    if (counts.length > 1) [ahead, behind] = counts;
    else if (counts.length === 1 && (short === '>' || /ahead|领先/i.test(track))) ahead = counts[0];
    else if (counts.length === 1 && (short === '<' || /behind|落后/i.test(track))) behind = counts[0];
    return [{ id, kind, name: parts.join('/'), hash: target || hash, remote, remoteRef, upstream, ahead, behind }];
  });
  return { refs, head, branch };
}

function revisions(info, ref) {
  if (ref === 'HEAD') return info.head ? [info.head] : [];
  const selected = info.refs.find(({ id }) => id === ref);
  if (selected) return [selected.id];
  return info.head || info.refs.length
    ? ['--branches', '--remotes', '--tags', ...(info.head ? [info.head] : [])]
    : [];
}

async function getAuthors(git, root, info) {
  const args = revisions(info, '');
  if (!args.length) return [];
  const output = await run(git, root, ['log', '--format=%an <%ae>', '--no-use-mailmap', ...args, '--']);
  return [...new Set(output.trimEnd().split('\n').filter(Boolean))]
    .sort((first, second) => first.localeCompare(second, 'zh-CN'));
}

function dayEnd(date, nextDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const local = new Date(date + 'T00:00:00');
  if (!Number.isFinite(+local)) return null;
  if (nextDay) local.setDate(local.getDate() + 1);
  return Math.floor(+local / 1000) - (nextDay ? 1 : 0);
}

async function pendingPushCommits(git, root, info, ref, signal) {
  const branch = info.refs.find(({ id, kind }) => id === (!ref || ref === 'HEAD' ? info.branch : ref) && kind === 'heads');
  if (!branch?.upstream?.startsWith('refs/remotes/')) return new Set();
  const hashes = await run(git, root, ['rev-list', branch.id, '^' + branch.upstream, '--'], signal).catch(() => '');
  return new Set(hashes.trim().split('\n').filter(Boolean));
}

async function getHistory(git, root, info, filters, offset, signal) {
  const revs = revisions(info, filters.ref);
  if (!revs.length) return { rows: [], more: false };
  const { author, from, to, path: file, query } = filters;
  const since = dayEnd(from);
  const until = dayEnd(to, true);
  if (since !== null && until !== null && since > until) throw new Error('开始日期必须早于或等于结束日期。');
  const hashLike = /^[a-f\d]{4,64}$/i.test(query);
  const fields = hashLike ? [...commitFields, '%B'] : commitFields;
  const args = ['--literal-pathspecs', 'log', '--topo-order', '--no-show-signature', '--no-notes', '--no-use-mailmap',
    '--fixed-strings', '-z', '--format=' + fields.join('%x00')];
  if (!hashLike) args.push('--skip=' + offset, '-n', String(pageSize + 1));
  if (author || (query && !hashLike)) args.push('--regexp-ignore-case');
  if (author) args.push('--author=' + author);
  if (since !== null) args.push('--since-as-filter=@' + since);
  if (until !== null) args.push('--until=@' + until);
  if (query && !hashLike) args.push('--grep=' + query);
  args.push(...revs, '--');
  if (file) args.push(file.replaceAll('\\', '/'));
  const [output, pending] = await Promise.all([
    run(git, root, args, signal),
    pendingPushCommits(git, root, info, filters.ref, signal),
  ]);
  let rows = records(output, fields.length);
  if (hashLike) {
    const match = query.toLowerCase();
    rows = rows.filter(([hash, , , , , , body]) => hash.startsWith(match) || body.toLowerCase().includes(match))
      .slice(offset, offset + pageSize + 1);
  }
  return {
    filtered: Boolean(author || from || to || file || query),
    more: rows.length > pageSize,
    rows: rows.slice(0, pageSize).map(([hash, parents, name, email, date, subject]) => ({
      hash, parents: parents ? parents.split(' ') : [], name, email, date: Number(date), subject, pendingPush: pending.has(hash),
    })),
  };
}

async function getCommitMeta(git, root, hashes) {
  const valid = [...new Set(hashes.filter((hash) => gitHash.test(hash)))];
  if (!valid.length) return [];
  const output = await run(git, root, ['show', '-s', '--no-show-signature', '--no-notes', '--format=%H%x00%P%x00%ct', ...valid]);
  return output.trimEnd().split('\n').filter(Boolean).map((line) => {
    const [hash, parents, date] = line.split('\0');
    return { hash, parents: parents ? parents.split(' ').filter(Boolean) : [], date: Number(date) };
  });
}

async function getDetails(git, root, hash, signal) {
  if (!gitHash.test(hash)) throw new Error('无效的提交哈希。');
  const [summary] = records(await run(git, root, [
    'show', '-s', '--no-show-signature', '--no-notes', '-z', '--format=%P%x00%B', hash,
  ], signal), 2);
  const [parentList, message] = summary;
  const parents = parentList.split(' ').filter(Boolean);
  const parent = parents[0] || '';
  const base = parent ? [parent, hash] : ['--root', hash];
  const output = await run(git, root, ['diff-tree', '--no-commit-id', '--name-status', '-r', '-z', '-M', ...base, '--'], signal);
  return { hash, parent, parents, message: message.trimEnd(), files: parseFileChanges(output) };
}

function parseFileChanges(output) {
  const fields = output.split('\0');
  fields.pop();
  const files = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++][0];
    const original = fields[i++];
    const renamed = status === 'R' || status === 'C';
    const file = renamed ? fields[i++] : original;
    files.push({ status, file, original });
  }
  return files;
}

module.exports = { run, getRefs, getAuthors, getHistory, getDetails, getCommitMeta, fetchRemotes, gitHash, parseFileChanges, records };
