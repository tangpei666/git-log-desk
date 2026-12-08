'use strict';

const branchColors = ['blue', 'violet', 'teal', 'pink', 'green', 'slate'];

function layoutCommitGraph(commits, { filtered, more }) {
  const positions = new Map(commits.map(({ hash }, index) => [hash, index]));
  const tracks = [];
  let nextColor = 0;
  let columns = 1;
  const branchColor = () => branchColors[nextColor++ % branchColors.length];
  function freeColumn() {
    const empty = tracks.indexOf(null);
    return empty === -1 ? tracks.length : empty;
  }

  const graph = commits.map((commit, index) => {
    const incoming = tracks.findIndex((track) => track?.hash === commit.hash);
    const column = incoming === -1 ? freeColumn() : incoming;
    const color = tracks[column]?.color || branchColor();
    const tone = commit.pendingPush ? 'pending' : color;
    const lines = [];
    tracks.forEach((track, lane) => {
      if (track) lines.push({ from: lane, to: lane, start: 0, end: lane === incoming ? .5 : 1, tone: track.tone });
    });
    tracks[column] = null;
    let hiddenParent = false;
    commit.parents.forEach((hash, parentIndex) => {
      const position = positions.get(hash);
      if (position === undefined ? filtered || !more : position <= index) {
        hiddenParent = true;
        return;
      }
      let to = tracks.findIndex((track) => track?.hash === hash);
      if (to === -1) {
        to = parentIndex === 0 ? column : freeColumn();
        const parentColor = parentIndex === 0 ? color : branchColor();
        const parentTone = position === undefined ? (parentIndex === 0 ? tone : parentColor)
          : commits[position].pendingPush ? 'pending' : parentColor;
        tracks[to] = { hash, color: parentColor, tone: parentTone };
      }
      lines.push({ from: column, to, start: .5, end: 1, tone: tracks[to].tone });
    });
    if (hiddenParent) lines.push({ from: column, to: column, start: .53, end: .96, tone, dashed: true });
    columns = Math.max(columns, tracks.length, column + 1);
    while (tracks.at(-1) === null) tracks.pop();
    return { column, tone, lines, hiddenParent, merge: commit.parents.length > 1 };
  });
  return { graph, columns };
}

if (typeof module !== 'undefined') module.exports = { layoutCommitGraph };
