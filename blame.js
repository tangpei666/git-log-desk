'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { run } = require('./git');

const toggleCommand = 'gitLogDesk.toggleBlame';
const commitCommand = 'gitLogDesk.openBlameChange';
const header = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (\d+) (\d+)(?: \d+)?$/;
const shortDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const pathEscapes = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

function unquotePath(file) {
  if (!file.startsWith('"')) return file;
  return file.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (part) => {
    if (part.length > 2) return Buffer.from(part.split('\\').slice(1).map((byte) => parseInt(byte, 8))).toString('utf8');
    return pathEscapes[part[1]] || part[1];
  });
}

function parseBlame(output) {
  const entries = [];
  let entry;
  for (const line of output.split('\n')) {
    const match = header.exec(line);
    if (match) {
      entry = { hash: /^0+$/.test(match[1]) ? '' : match[1], sourceLine: Number(match[2]), line: Number(match[3]) - 1 };
    } else if (entry && line.startsWith('\t')) {
      entries.push(entry);
      entry = undefined;
    } else if (entry) {
      if (line.startsWith('author ')) entry.author = line.slice(7);
      else if (line.startsWith('author-mail ')) entry.email = line.slice(12);
      else if (line.startsWith('author-time ')) entry.date = Number(line.slice(12)) * 1000;
      else if (line.startsWith('summary ')) entry.summary = line.slice(8);
      else if (line.startsWith('filename ')) entry.file = unquotePath(line.slice(9));
    }
  }
  return entries;
}

async function readBlame(git, root, file, content, signal) {
  const args = ['-c', 'core.quotePath=false', 'blame', '--line-porcelain', '--encoding=utf-8', '--no-textconv'];
  if (content !== undefined) args.push('--contents', '-');
  try {
    return parseBlame(await run(git, root, [...args, '--', file], signal, content));
  } catch (error) {
    if (signal.aborted || error.code !== 128) throw error;
    // A file without a HEAD or index entry has no committed attribution yet.
    const paths = await run(git, root, ['--literal-pathspecs', 'ls-files', '-z', '--', file], signal);
    const head = await run(git, root, ['rev-parse', '--verify', 'HEAD'], signal).catch(() => '');
    if (paths && head) throw error;
    return undefined;
  }
}

function authorLabel(author) {
  let width = 0;
  let label = '';
  for (const character of author.replace(/\p{Cc}/gu, ' ')) {
    width += /[\x20-\x7e]/.test(character) ? 1 : 2;
    if (width > 8) return label + '…';
    label += character;
  }
  return label;
}

function installBlame(context, gitPath, findRepository, openChange) {
  const views = new Map();
  const decoration = vscode.window.createTextEditorDecorationType({
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    before: {
      width: '22ch', margin: '0 1ch 0 0',
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      backgroundColor: new vscode.ThemeColor('editorWidget.background'),
    },
  });

  function render(view) {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === view.document) editor.setDecorations(decoration, view.decorations || []);
    }
  }

  function close(view) {
    views.delete(view.id);
    view.request?.abort();
    view.repositoryWatch?.dispose();
    clearTimeout(view.timer);
    view.decorations = undefined;
    render(view);
  }

  async function refresh(view, reportError = false) {
    if (views.get(view.id) !== view || !view.root) return;
    view.request?.abort();
    const request = view.request = new AbortController();
    const document = view.document;
    const version = document.version;
    try {
      const content = document.isDirty ? document.getText() : undefined;
      const result = await readBlame(gitPath(), view.root, view.file, content, request.signal);
      if (request.signal.aborted || document.version !== version) return;
      const lastLine = document.lineCount - 1;
      const count = document.lineAt(lastLine).text ? document.lineCount : lastLine;
      view.entries = new Map((result || Array.from({ length: count }, (_, line) => ({ line })))
        .filter(({ line }) => line < document.lineCount).map((entry) => [entry.line, entry]));
      view.decorations = [...view.entries.values()].map((entry) => {
        const hover = new vscode.MarkdownString();
        let label = '未提交';
        if (entry.hash) {
          const author = entry.author || '未知作者';
          const date = Number.isFinite(entry.date) && Math.abs(entry.date) <= 8.64e15;
          label = (date ? shortDate.format(entry.date) + '  ' : '') + authorLabel(author);
          const args = encodeURIComponent(JSON.stringify([{ id: view.id, line: entry.line, hash: entry.hash }]))
            .replaceAll('(', '%28').replaceAll(')', '%29');
          hover.isTrusted = { enabledCommands: [commitCommand] };
          hover.appendMarkdown(`[${entry.hash}](command:${commitCommand}?${args})\n\n`);
          if (entry.summary) hover.appendText(entry.summary).appendMarkdown('\n\n');
          hover.appendText('作者 ' + author + (entry.email ? ' ' + entry.email : '')).appendMarkdown('\n\n');
          if (date) hover.appendText('日期 ' + fullDate.format(entry.date)).appendMarkdown('\n\n');
          hover.appendText('路径 ' + (entry.file || view.file) + ':' + entry.sourceLine);
        } else {
          hover.appendText('此行的改动尚未提交。');
        }
        return { range: new vscode.Range(entry.line, 0, entry.line, 0), hoverMessage: hover,
          renderOptions: { before: { contentText: label } } };
      });
      render(view);
    } catch (error) {
      if (request.signal.aborted) return;
      if (reportError) {
        close(view);
        vscode.window.showWarningMessage('Git 追溯注解：' + error.message.split(/\r?\n/)[0]);
      }
    }
  }

  function queueRefresh(view) {
    view.request?.abort();
    view.entries = undefined;
    view.decorations = undefined;
    render(view);
    clearTimeout(view.timer);
    view.timer = setTimeout(() => void refresh(view), 300);
  }

  const toggle = vscode.commands.registerCommand(toggleCommand, async (invocation) => {
    const editor = vscode.window.activeTextEditor;
    const uri = invocation?.uri || editor?.document.uri;
    const document = vscode.window.visibleTextEditors.find((item) => item.document.uri.toString() === uri?.toString())?.document;
    if (!document || document.uri.scheme !== 'file') return;
    const id = document.uri.toString();
    const current = views.get(id);
    if (current) return close(current);
    const view = { id, document };
    views.set(id, view);
    try {
      const repository = await findRepository(document.uri);
      const folder = path.dirname(document.uri.fsPath);
      const root = path.normalize((await run(gitPath(), folder, ['rev-parse', '--show-toplevel'])).trimEnd());
      if (views.get(id) !== view) return;
      view.root = root;
      view.file = path.relative(root, document.uri.fsPath).split(path.sep).join('/');
      if (repository && !path.relative(root, repository.rootUri.fsPath)) {
        let head = repository.state.HEAD?.commit;
        view.repositoryWatch = repository.state.onDidChange(() => {
          if (head === repository.state.HEAD?.commit) return;
          head = repository.state.HEAD?.commit;
          queueRefresh(view);
        });
      }
      await refresh(view, true);
    } catch (error) {
      if (views.get(id) !== view) return;
      close(view);
      vscode.window.showWarningMessage('Git 追溯注解：' + error.message.split(/\r?\n/)[0]);
    }
  });

  const showChange = vscode.commands.registerCommand(commitCommand, async (request) => {
    const view = views.get(request?.id);
    const entry = view?.entries?.get(request?.line);
    if (!entry?.hash || entry.hash !== request.hash) return;
    try {
      await openChange(view.root, entry.file || view.file, entry.hash);
    } catch (error) {
      vscode.window.showWarningMessage('Git 追溯注解：' + error.message.split(/\r?\n/)[0]);
    }
  });

  function onEdit(document) {
    const view = views.get(document.uri.toString());
    if (view?.root) queueRefresh(view);
  }

  context.subscriptions.push({ dispose() { for (const view of views.values()) close(view); } },
    decoration, toggle, showChange,
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length) onEdit(event.document);
    }),
    vscode.workspace.onDidSaveTextDocument(onEdit),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const view = views.get(document.uri.toString());
      if (view?.document === document) close(view);
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const view of views.values()) render(view);
    }));
}

module.exports = { installBlame };
