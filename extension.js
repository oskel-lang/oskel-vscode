'use strict';

// Runs the compiler in check mode (`oskel -c`) and publishes what it says as
// editor diagnostics, so a type error shows on the line that caused it instead
// of in a terminal the author has to switch to.
//
// The save-time check is the default because the compiler already prints
// `file:line:col: error: message` and exits 65, which is everything a
// `DiagnosticCollection` needs. `oskel-lsp` adds live diagnostics and
// formatting through the same front end; it is started by an explicit command
// so a user without the server installed keeps the save-time path unchanged.
//
// The binary is `oskel`, the development engine: `oskelc -c` is not a check but
// a compile to a `.oskc` image beside the source, and a check must not write into
// the user's tree. `oskel -c` runs the same front end and emits nothing.
//
// The same binary formats: `oskel fmt -` reads the buffer on standard input and
// writes the canonical layout, which `src/format.js` turns into one edit.

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { parseDiagnostics, parseCheckJson, messageForFailure } = require('./src/diagnostics.js');
const uiPreview = require('./src/ui-preview.js');
const uiDesign = require('./src/ui-design.js');
const { SaveGuard } = require('./src/save-guard.js');
const { LspClient, resolveLspBinary } = require('./src/lsp-client.js');
const { findDeclarationAt, readDocsModel, wordAt } = require('./src/symbols.js');
const { completionsAt } = require('./src/completions.js');
const format = require('./src/format.js');
const run = require('./src/run.js');

const LANGUAGE = 'oskel';
const CONFIG = 'oskel.check';
const FORMAT_CONFIG = 'oskel.format';

// A check is a compile, not a run: a file that takes this long is a compiler
// hang, and the editor must not wait on it forever.
const CHECK_TIMEOUT_MS = 30000;

// One running check per document. A save that arrives while a check is in
// flight supersedes it: the older result describes a file the user has already
// changed, so the process is killed and its result discarded.
const inFlight = new Map();

// `document.save()` fires `onDidSaveTextDocument`, which would start a second
// check for the same content and leave the first one's result racing it. The
// guard counts the expected events instead of clearing a flag, because the
// event's ordering relative to `save()` resolving is not documented.
const saveGuard = new SaveGuard();

let collection = null;
let warnedMissingBinary = false;
let lspClient = null;

// The built-in formatter's registration. `oskel fmt` needs nothing else
// installed, so `Format Document` and `editor.formatOnSave` work out of the box;
// once `oskel-lsp` is running it registers its own formatter, and two providers
// would make the editor ask which one to use, so this one is disposed then.
let formatterRegistration = null;

// The check reports itself in the status bar; the item is created on activation
// and shows the active file's own result.
let statusBar = null;

// The outline is read from the file on disk, so it is cached against the file's
// modification time: typing in the editor must not spawn the compiler on every
// keystroke, and a save is exactly when the file on disk changes.
const symbolCache = new Map();

const SYMBOL_KINDS = {
  class: 'Class',
  struct: 'Struct',
  interface: 'Interface',
  enum: 'Enum',
  function: 'Function',
  variable: 'Variable',
  field: 'Field',
  method: 'Method',
  enumMember: 'EnumMember',
};

const COMPLETION_KINDS = {
  annotation: 'Interface',
  builtin: 'Function',
  constant: 'Constant',
  keyword: 'Keyword',
  type: 'Keyword',
  class: 'Class',
  struct: 'Struct',
  enum: 'Enum',
  enumMember: 'EnumMember',
  field: 'Field',
  function: 'Function',
  interface: 'Interface',
  method: 'Method',
  variable: 'Variable',
};

function config() {
  const settings = vscode.workspace.getConfiguration(CONFIG);
  return {
    enabled: settings.get('enable', true),
    onSave: settings.get('onSave', true),
    binary: (settings.get('path', '') || '').trim(),
  };
}

// Finds the compiler: the configured path first (absolute, or relative to the
// workspace folder), then the `oskel` on `PATH`. `oskel` ships as
// `bin/oskel` + `share/oskel/std`, so a configured path pointing at an
// unpacked archive works too.
function resolveBinary() {
  const { binary } = config();
  if (binary) {
    if (path.isAbsolute(binary)) return binary;
    const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (folder) return path.join(folder.uri.fsPath, binary);
    return binary;
  }
  return process.platform === 'win32' ? 'oskel.exe' : 'oskel';
}

function reportMissingBinary(error) {
  if (warnedMissingBinary) return;
  warnedMissingBinary = true;
  const where = config().binary || 'oskel';
  vscode.window
    .showErrorMessage(
      `Oskel: cannot run '${where}' (${error.code || error.message}). ` +
        'Install Oskel or set "oskel.check.path" to the compiler.',
      'Open settings'
    )
    .then((choice) => {
      if (choice === 'Open settings') {
        vscode.commands.executeCommand('workbench.action.openSettings', 'oskel.check.path');
      }
    });
}

function toVscodeDiagnostics(found) {
  return found.map((item) => {
    // The compiler is 1-based on both axes; `Range` is 0-based. A one-character
    // range is what the caret in the compiler's snippet points at.
    const line = item.line - 1;
    const character = item.column - 1;
    const range = new vscode.Range(line, character, line, character + 1);
    const severity =
      item.severity === 'error'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;
    const diagnostic = new vscode.Diagnostic(range, item.message, severity);
    diagnostic.source = 'oskel';
    // The stable identifier, so a quick fix or a suppression can select the
    // diagnostic instead of matching its prose.
    if (item.code) diagnostic.code = item.code;
    return diagnostic;
  });
}

// The binary refused the invocation rather than reporting a source problem (a
// stale `oskelc -c`, a bad flag), or it was killed for running too long.
// Silence would read as "no problems", so the failure becomes one diagnostic.
function failureDiagnostic(text, error) {
  const message = error.killed
    ? `oskel did not finish within ${CHECK_TIMEOUT_MS / 1000} seconds.`
    : messageForFailure(text, error.code || 1);
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(0, 0, 0, 0),
    message,
    vscode.DiagnosticSeverity.Error
  );
  diagnostic.source = 'oskel';
  return diagnostic;
}

// `onStart` receives the child so the caller can kill it when a newer check
// supersedes this one.
function runCheck(binary, file, onStart) {
  return new Promise((resolve) => {
    const child = execFile(
      binary,
      ['-c', '--json', file],
      { cwd: path.dirname(file), timeout: CHECK_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })
    );
    onStart(child);
  });
}

async function check(document) {
  if (!document || document.languageId !== LANGUAGE) return;
  if (document.uri.scheme !== 'file') return;

  if (!config().enabled) {
    collection.delete(document.uri);
    return;
  }

  // A check reads the file from disk, so an unsaved buffer would be checked in
  // its previous state. Saving first is the caller's job (the save hook does it
  // by definition); a manual run on a dirty buffer says so instead of lying.
  if (document.isDirty) {
    const choice = await vscode.window.showWarningMessage(
      'Oskel: the file has unsaved changes; the check uses the version on disk.',
      'Save and check'
    );
    if (choice !== 'Save and check') return;
    const uri = document.uri.toString();
    saveGuard.expect(uri);
    try {
      await document.save();
    } catch (error) {
      // No event will follow a save that failed, so the expectation must go or
      // it would swallow the next real save's check.
      saveGuard.cancel(uri);
      throw error;
    }
  }

  const key = document.uri.toString();
  const previous = inFlight.get(key);
  if (previous && previous.kill) previous.kill();

  const token = {};
  inFlight.set(key, token);
  const binary = resolveBinary();
  const { error, stdout, stderr } = await runCheck(binary, document.uri.fsPath, (child) => {
    token.kill = () => child.kill();
  });

  // A newer check for this document started while this one ran; its result is
  // the one the user's buffer corresponds to.
  if (inFlight.get(key) !== token) return;
  inFlight.delete(key);

  if (error && error.code === 'ENOENT') {
    collection.delete(document.uri);
    refreshStatusBar();
    reportMissingBinary(error);
    return;
  }
  warnedMissingBinary = false;

  const text = `${stdout || ''}${stderr || ''}`;
  // The JSON document is the contract; the stderr parser is the fallback for an
  // engine that predates `--json` or a run that never produced one.
  const found =
    parseCheckJson(stdout || '', document.getText()) || parseDiagnostics(text, document.getText());

  if (found.length === 0 && error) {
    collection.set(document.uri, [failureDiagnostic(text, error)]);
    refreshStatusBar();
    return;
  }

  collection.set(document.uri, toVscodeDiagnostics(found));
  refreshStatusBar();
}

// `check` is async and its callers are event handlers, which VS Code does not
// await. A rejection would surface only as an unhandled promise in the
// extension host log, so every entry point funnels through here.
function checkSafely(document) {
  return check(document).catch((error) => {
    vscode.window.showErrorMessage(`Oskel: the check failed (${error.message}).`);
  });
}

function checkActiveFile() {
  return checkSafely(activeDocument());
}

function activeDocument() {
  const editor = vscode.window.activeTextEditor;
  return editor && editor.document;
}

// The status bar answers the question a file raises as soon as it is opened --
// does this compile? -- and it reads the collection for the *active* file, so
// switching tabs never shows another file's count.
function updateStatusBar(document) {
  if (!statusBar) return;
  if (!document || document.languageId !== LANGUAGE || document.uri.scheme !== 'file') {
    statusBar.hide();
    return;
  }
  const found = collection.get(document.uri);
  const errors = found
    ? found.filter((item) => item.severity === vscode.DiagnosticSeverity.Error).length
    : 0;
  const warnings = found ? found.length - errors : 0;

  if (!found) {
    statusBar.text = '$(circle-outline) Oskel';
    statusBar.tooltip = 'Oskel: not checked yet. Click to check.';
  } else if (found.length === 0) {
    statusBar.text = '$(check) Oskel';
    statusBar.tooltip = 'Oskel: no problems.';
  } else {
    const counts = [];
    if (errors) counts.push(`${errors} error${errors === 1 ? '' : 's'}`);
    if (warnings) counts.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    statusBar.text = `$(${errors ? 'error' : 'warning'}) Oskel ${found.length}`;
    statusBar.tooltip = `Oskel: ${counts.join(', ')}. Click to check again.`;
  }
  // The colour is the whole point of a status bar: a red strip reads as broken
  // from across the room, before the count is read.
  statusBar.backgroundColor = errors
    ? new vscode.ThemeColor('statusBarItem.errorBackground')
    : warnings
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
  statusBar.show();
}

function refreshStatusBar() {
  return updateStatusBar(activeDocument());
}

function toDocumentSymbol(node) {
  const range = new vscode.Range(
    node.line,
    node.character,
    node.line,
    node.character + node.name.length
  );
  const kind = vscode.SymbolKind[SYMBOL_KINDS[node.kind] || 'Variable'];
  const symbol = new vscode.DocumentSymbol(node.name, node.detail, kind, range, range);
  symbol.children = (node.children || []).map(toDocumentSymbol);
  return symbol;
}

function fileStamp(file) {
  const stat = fs.statSync(file);
  return `${stat.mtimeMs}:${stat.size}`;
}

// The outline is the compiler's view of the file, so a file with an unsaved
// buffer shows the outline of what was last saved: the engine reads the disk.
// The hover reads the same model, so both share one cache entry per save.
function symbolsFor(document) {
  if (document.uri.scheme !== 'file') return Promise.resolve([]);
  const file = document.uri.fsPath;
  let stamp;
  try {
    stamp = fileStamp(file);
  } catch (error) {
    return Promise.resolve([]);
  }
  const cached = symbolCache.get(file);
  if (cached && cached.stamp === stamp) return Promise.resolve(cached.symbols);
  return readDocsModel(resolveBinary(), file).then((symbols) => {
    symbolCache.set(file, { stamp, symbols });
    return symbols;
  });
}

function provideDocumentSymbols(document) {
  return symbolsFor(document).then((symbols) => symbols.map(toDocumentSymbol));
}

function provideHover(document, position) {
  const { word, start, end } = wordAt(document.getText(), position.line, position.character);
  if (!word) return undefined;
  return symbolsFor(document).then((symbols) => {
    const found = findDeclarationAt(symbols, position.line, word);
    if (!found) return undefined;
    const code = ['```oskel', found.code, '```'].join('\n');
    const markdown = found.doc ? `${code}\n\n${found.doc}` : code;
    const range = new vscode.Range(position.line, start, position.line, end);
    return new vscode.Hover(new vscode.MarkdownString(markdown), range);
  });
}

// The completion answers from the same model the outline and the hover use, so a
// name completes with the signature and the doc the compiler printed for it. The
// vocabulary of the language is not repeated here: the snippets carry the
// constructs and the grammar carries the words the lexer knows.
function toCompletionItem(item) {
  const kind = COMPLETION_KINDS[item.kind] || 'Text';
  const completion = new vscode.CompletionItem(item.label, vscode.CompletionItemKind[kind]);
  if (item.detail) completion.detail = item.detail;
  completion.sortText = item.sortText;
  // The signature and the `///` comment, as the hover shows them; a name that is
  // its own code (a local) has nothing to add.
  if (item.doc || item.code !== item.label) {
    const code = ['```oskel', item.code, '```'].join('\n');
    completion.documentation = new vscode.MarkdownString(item.doc ? `${code}\n\n${item.doc}` : code);
  }
  if (item.insertText) completion.insertText = new vscode.SnippetString(item.insertText);
  return completion;
}

function provideCompletions(document, position) {
  return symbolsFor(document).then((symbols) =>
    completionsAt(symbols, document.getText(), position.line, position.character).map(
      toCompletionItem
    )
  );
}

// One compiler run for a file the editor does not have to have open. `null`
// means the binary is missing, which is the caller's cue to stop asking.
async function checkPath(binary, uri) {
  let source;
  try {
    source = fs.readFileSync(uri.fsPath, 'utf8');
  } catch (error) {
    return [];
  }
  const { error, stdout, stderr } = await runCheck(binary, uri.fsPath, () => {});
  if (error && error.code === 'ENOENT') {
    reportMissingBinary(error);
    return null;
  }
  const text = `${stdout || ''}${stderr || ''}`;
  const found = parseCheckJson(stdout || '', source) || parseDiagnostics(text, source);
  const diagnostics =
    found.length === 0 && error ? [failureDiagnostic(text, error)] : toVscodeDiagnostics(found);
  collection.set(uri, diagnostics);
  return found;
}

// Checks every `.oskl` under the folder in one pass, so a change that broke a
// file nobody has open still shows up in the Problems panel.
//
// A file with unsaved changes is skipped: the compiler reads from disk, so the
// only honest result for it is the one the next save will produce. Four checks
// run at a time, which keeps a large tree from opening one process per file.
async function checkWorkspace() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showErrorMessage('Oskel: open a folder to check a workspace.');
    return;
  }
  const targets = await vscode.workspace.findFiles('**/*.oskl');
  if (targets.length === 0) {
    vscode.window.showInformationMessage('Oskel: no .oskl files in this folder.');
    return;
  }

  const dirty = new Set(
    vscode.workspace.textDocuments
      .filter((document) => document.isDirty && document.uri && document.uri.scheme === 'file')
      .map((document) => document.uri.fsPath)
  );
  const binary = resolveBinary();
  let missing = false;

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Oskel: checking the workspace',
      cancellable: true,
    },
    async (progress, token) => {
      const queue = targets.slice();
      const counts = { checked: 0, skipped: 0, withProblems: 0 };
      const worker = async () => {
        while (queue.length && !token.isCancellationRequested && !missing) {
          const uri = queue.shift();
          if (dirty.has(uri.fsPath)) {
            counts.skipped += 1;
            continue;
          }
          const found = await checkPath(binary, uri);
          if (found === null) {
            missing = true;
            return;
          }
          counts.checked += 1;
          if (found.length) counts.withProblems += 1;
          progress.report({ message: `${counts.checked} of ${targets.length}` });
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      return counts;
    }
  );

  refreshStatusBar();
  if (missing) return;

  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  const parts = [`${plural(result.checked, 'file')} checked`];
  if (result.withProblems) parts.push(`${result.withProblems} with problems`);
  if (result.skipped) parts.push(`${result.skipped} skipped (unsaved changes)`);
  const summary = `Oskel: ${parts.join(', ')}.`;
  if (result.withProblems) vscode.window.showWarningMessage(summary);
  else vscode.window.showInformationMessage(summary);
}

// `oskel fmt` lays out the program it is handed, so the provider pipes the
// document through it and replaces the document with the answer: a buffer with
// unsaved edits is formatted as the editor shows it, not as the disk has it.
// The engine's layout is fixed -- two spaces, no options -- which is what the
// language's own editor defaults already set, so the `options` argument is not
// applied.
async function provideFormattingEdits(document) {
  const text = document.getText();
  let formatted;
  try {
    formatted = format.matchEol(text, await format.runFormatter(resolveBinary(), text));
  } catch (error) {
    vscode.window.showErrorMessage(
      `Oskel: cannot format (${error.message}). ` +
        'Install Oskel or set "oskel.check.path" to the compiler.'
    );
    return [];
  }
  const edit = format.wholeDocumentEdit(text, formatted);
  if (!edit) return [];
  return [
    vscode.TextEdit.replace(
      new vscode.Range(edit.startLine, edit.startCharacter, edit.endLine, edit.endCharacter),
      edit.text
    ),
  ];
}

// The server answers completion and hover for the whole project, so while it
// runs these stand down: two providers list every name twice and the editor
// shows both. They are what a user without the server gets.
let completionRegistration = null;
let hoverRegistration = null;

// Formatting, completion and hover are the three things the server also
// provides. Two providers of the same thing either make the editor ask which one
// to use (formatting) or list every name twice (completion, hover), so the
// built-in ones step aside while the server runs.
function disposeBuiltInProviders() {
  for (const registration of [formatterRegistration, completionRegistration, hoverRegistration]) {
    if (registration) registration.dispose();
  }
  formatterRegistration = null;
  completionRegistration = null;
  hoverRegistration = null;
}

// Registration follows the setting: turned off, the editor is left with no
// Oskel formatter at all rather than one that answers nothing.
function applyFormatterSetting() {
  const enabled = vscode.workspace.getConfiguration(FORMAT_CONFIG).get('enable', true);
  if (enabled && !formatterRegistration) {
    formatterRegistration = vscode.languages.registerDocumentFormattingEditProvider(LANGUAGE, {
      provideDocumentFormattingEdits: (document) => provideFormattingEdits(document),
    });
  } else if (!enabled && formatterRegistration) {
    formatterRegistration.dispose();
    formatterRegistration = null;
  }
}

// One terminal per file, reused across runs: the second run of a file appends to
// the terminal the user already has instead of stacking a new one for every run.
const terminals = new Map();

// The engine reads the program from disk, so the buffer is saved first: running
// what the editor shows is what the user means, and an unsaved buffer would run
// the previous version.
async function runInTerminal(kind, document) {
  const verb = kind === 'build' ? 'build' : 'run';
  if (!document || document.languageId !== LANGUAGE) {
    vscode.window.showErrorMessage(`Oskel: open an Oskel file to ${verb} it.`);
    return;
  }
  if (document.isDirty) {
    try {
      await document.save();
    } catch (error) {
      vscode.window.showErrorMessage(`Oskel: cannot save before the ${verb} (${error.message}).`);
      return;
    }
  }
  const file = document.uri.fsPath;
  let terminal = terminals.get(file);
  if (!terminal) {
    // The file's own directory, so a program that opens a path relative to
    // itself behaves the way it does when the command is typed by hand.
    terminal = vscode.window.createTerminal({
      name: `Oskel: ${path.basename(file)}`,
      cwd: path.dirname(file),
    });
    terminals.set(file, terminal);
  }
  terminal.show();
  terminal.sendText(run.commandFor(kind, resolveBinary(), file), true);
}

function runFile() {
  const editor = vscode.window.activeTextEditor;
  return runInTerminal('run', editor && editor.document);
}

function buildFile() {
  const editor = vscode.window.activeTextEditor;
  return runInTerminal('build', editor && editor.document);
}

// One preview panel per file. Re-running the preview of an open panel paints the
// new dump into the panel the user already has instead of stacking tabs.
const previewPanels = new Map();

// Runs the program with `--dump`, the convention every UI example follows: the
// program prints its viewport, its background, its display list and its widget
// tree, so the preview paints what the file lays out instead of guessing it.
function runDump(binary, file) {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      [file, '--dump'],
      {
        cwd: path.dirname(file),
        timeout: CHECK_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.code === 'ENOENT') {
            reject(new Error(`cannot run '${binary}'`));
            return;
          }
          const first = String(stderr || '').trim().split('\n')[0];
          reject(new Error(first || error.message));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

function paintPreview(state) {
  state.panel.webview.html = uiPreview.renderHtml(state.dump, state.selected, {
    nonce: Math.random().toString(36).slice(2),
  });
}

async function previewDocument(document) {
  if (!document || document.languageId !== LANGUAGE) {
    vscode.window.showErrorMessage('Oskel: open an Oskel file to preview its UI.');
    return;
  }
  const file = document.uri.fsPath;
  await document.save();
  let dump;
  try {
    dump = uiPreview.parseDump(await runDump(resolveBinary(), file));
  } catch (error) {
    vscode.window.showErrorMessage(`Oskel: no UI preview: ${error.message}`);
    return;
  }
  const open = previewPanels.get(file);
  if (open) {
    open.dump = dump;
    open.selected = null;
    paintPreview(open);
    open.panel.reveal();
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    'oskel.uiPreview',
    `Oskel UI: ${path.basename(file)}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  const state = { panel, dump, selected: null };
  previewPanels.set(file, state);
  panel.onDidDispose(() => previewPanels.delete(file));
  // A click answers coordinates in the dump's own space; the page swaps in the
  // new paint instead of reloading, so the scroll position survives a selection.
  panel.webview.onDidReceiveMessage((message) => {
    if (!message) return;
    let node = null;
    if (message.type === 'select') {
      node = uiPreview.hitTest(state.dump.tree, message.x, message.y);
    } else if (message.type === 'selectPath') {
      node = uiPreview.nodeAtPath(state.dump, message.path);
    } else {
      return;
    }
    state.selected = node;
    panel.webview.postMessage({
      type: 'render',
      svg: uiPreview.renderSvg(state.dump, node),
      tree: uiPreview.renderTree(state.dump, node),
      inspector: uiPreview.inspector(node, state.dump.commands),
    });
  });
  paintPreview(state);
}

// One designer per source file. The design lives in the panel, not in the file:
// nothing is written until "Export to Oskel", so a session can be abandoned
// without touching the tree.
const designers = new Map();

const DESIGN_WIDTH = 320;
const DESIGN_HEIGHT = 200;

function designTarget(folder, base) {
  const stem = base ? `${base}-ui` : 'ui';
  let target = path.join(folder, `${stem}.oskl`);
  for (let n = 2; fs.existsSync(target); n++) {
    target = path.join(folder, `${stem}-${n}.oskl`);
  }
  return target;
}

function designWidgetAt(state, pathText) {
  let node = state.root;
  for (const part of String(pathText).split('.').filter((piece) => piece !== '')) {
    const index = Number(part);
    if (!node.children || index >= node.children.length) return null;
    node = node.children[index];
  }
  return node;
}

function designMessage(state, status) {
  const editable = !!(state.selected && uiDesign.hasText(state.selected.kind));
  return {
    type: 'render',
    svg: uiPreview.renderSvg(state.dump, state.dumpNode),
    tree: uiDesign.designTree(state.root, state.selectedPath),
    inspector: uiDesign.inspectorFor(state.selected, state.dumpNode),
    text: editable ? state.selected.text : '',
    textEnabled: editable,
    status: status === undefined ? state.status : status,
  };
}

// Writes the program the design builds, runs it with `--dump` and paints what
// it printed, so the canvas is the same `std.ui` layout the export writes.
async function designRender(state, status) {
  state.status = status || '';
  state.selectedPath = uiDesign.pathOf(state.root, state.selected);
  try {
    const program = path.join(state.dir, 'design.oskl');
    fs.writeFileSync(program, uiDesign.toOskel(state.root, DESIGN_WIDTH, DESIGN_HEIGHT));
    state.dump = uiPreview.parseDump(await runDump(resolveBinary(), program));
    state.dumpNode = uiDesign.nodeFor(state.root, state.selected, state.dump);
  } catch (error) {
    state.status = `layout failed: ${error.message}`;
    // A failed layout still answers a paint: an empty viewport, so the page
    // shows the message instead of the previous picture going stale.
    state.dump = state.dump || {
      width: DESIGN_WIDTH, height: DESIGN_HEIGHT, background: 0xff202020,
      commands: [], tree: null,
    };
    state.dumpNode = null;
  }
  state.panel.webview.postMessage(designMessage(state));
}

async function designDocument(document) {
  if (!document || document.languageId !== LANGUAGE) {
    vscode.window.showErrorMessage('Oskel: open an Oskel file to design its UI.');
    return;
  }
  const file = document.uri.fsPath;
  const open = designers.get(file);
  if (open) {
    open.panel.reveal();
    return;
  }
  const folder = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  const panel = vscode.window.createWebviewPanel(
    'oskel.uiDesign',
    `Oskel UI Design: ${base}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  const state = {
    panel,
    root: uiDesign.root(),
    selected: null,
    selectedPath: '',
    kind: uiDesign.kinds()[0],
    dump: null,
    dumpNode: null,
    status: '',
    folder,
    base,
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'oskel-design-')),
  };
  state.selected = state.root;
  designers.set(file, state);
  panel.onDidDispose(() => {
    designers.delete(file);
    fs.rmSync(state.dir, { recursive: true, force: true });
  });
  panel.webview.onDidReceiveMessage(async (message) => {
    if (!message) return;
    switch (message.type) {
      case 'add': {
        try {
          const parent = uiDesign.acceptsChildren(state.selected.kind)
            ? state.selected
            : uiDesign.parentOf(state.root, state.selected) || state.root;
          state.selected = uiDesign.add(parent, message.kind || state.kind);
          await designRender(state);
        } catch (error) {
          state.status = error.message;
          panel.webview.postMessage({ type: 'status', status: state.status });
        }
        break;
      }
      case 'delete': {
        if (state.selected === state.root) {
          state.status = 'the root widget cannot be deleted';
          panel.webview.postMessage({ type: 'status', status: state.status });
          break;
        }
        const parent = uiDesign.parentOf(state.root, state.selected);
        if (parent && uiDesign.maxChildren(parent.kind) === 1) {
          state.status = `${parent.kind} keeps one child; add a widget to replace it`;
          panel.webview.postMessage({ type: 'status', status: state.status });
          break;
        }
        uiDesign.remove(state.root, state.selected);
        state.selected = parent || state.root;
        await designRender(state);
        break;
      }
      case 'move': {
        uiDesign.move(state.root, state.selected, Number(message.delta) || 0);
        await designRender(state);
        break;
      }
      case 'duplicate': {
        const copy = uiDesign.duplicate(state.root, state.selected);
        if (copy) {
          state.selected = copy;
          await designRender(state);
        } else {
          const parent = uiDesign.parentOf(state.root, state.selected);
          state.status = state.selected === state.root
            ? 'the root widget cannot be duplicated'
            : `${parent ? parent.kind : 'that container'} holds one child`;
          panel.webview.postMessage({ type: 'status', status: state.status });
        }
        break;
      }
      case 'setText': {
        if (uiDesign.setText(state.selected, message.text)) {
          await designRender(state);
        }
        break;
      }
      case 'selectPath': {
        const node = designWidgetAt(state, message.path);
        if (node) {
          state.selected = node;
          state.selectedPath = uiDesign.pathOf(state.root, node);
          state.dumpNode = uiDesign.nodeFor(state.root, node, state.dump);
          panel.webview.postMessage(designMessage(state));
        }
        break;
      }
      case 'select': {
        const hit = uiPreview.hitTest(state.dump ? state.dump.tree : null, message.x, message.y);
        const node = uiDesign.widgetAt(state.root, state.dump, hit);
        if (node) {
          state.selected = node;
          state.selectedPath = uiDesign.pathOf(state.root, node);
          state.dumpNode = uiDesign.nodeFor(state.root, node, state.dump);
          // A click on a toggle or a slider is an interaction, not only a
          // selection: the design changes and the canvas repaints.
          if (uiDesign.interact(node, hit, message.x)) {
            await designRender(state);
          } else {
            panel.webview.postMessage(designMessage(state));
          }
        }
        break;
      }
      case 'export': {
        try {
          const target = designTarget(folder, base);
          fs.writeFileSync(target, uiDesign.toOskel(state.root, DESIGN_WIDTH, DESIGN_HEIGHT));
          const opened = await vscode.workspace.openTextDocument(target);
          await vscode.window.showTextDocument(opened);
          panel.webview.postMessage({
            type: 'status',
            status: `exported ${path.basename(target)}`,
          });
        } catch (error) {
          panel.webview.postMessage({ type: 'status', status: `export failed: ${error.message}` });
        }
        break;
      }
      default:
        break;
    }
  });

  await designRender(state, 'laying out...');
  panel.webview.html = uiDesign.renderDesignHtml({
    root: state.root,
    selected: state.selected,
    selectedPath: state.selectedPath,
    kind: state.kind,
    dump: state.dump || { width: DESIGN_WIDTH, height: DESIGN_HEIGHT, background: 0xff202020, commands: [], tree: null },
    dumpNode: state.dumpNode,
    status: state.status,
    nonce: Math.random().toString(36).slice(2),
    width: DESIGN_WIDTH,
    height: DESIGN_HEIGHT,
  });
}

function designUi() {
  const editor = vscode.window.activeTextEditor;
  return designDocument(editor && editor.document).catch((error) => {
    vscode.window.showErrorMessage(`Oskel: the UI designer failed (${error.message}).`);
  });
}

function previewUi() {
  const editor = vscode.window.activeTextEditor;
  return previewDocument(editor && editor.document).catch((error) => {
    vscode.window.showErrorMessage(`Oskel: the UI preview failed (${error.message}).`);
  });
}

function activate(context) {
  collection = vscode.languages.createDiagnosticCollection(LANGUAGE);
  context.subscriptions.push(collection);
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'oskel.checkFile';
  context.subscriptions.push(statusBar);
  applyFormatterSetting();

  hoverRegistration = vscode.languages.registerHoverProvider(
    { language: LANGUAGE },
    { provideHover }
  );
  // A dot and an at sign are the two places where a completion is asked for and
  // cannot be guessed: the members of a type, and an annotation.
  completionRegistration = vscode.languages.registerCompletionItemProvider(
    { language: LANGUAGE },
    { provideCompletionItems: provideCompletions },
    '.',
    '@'
  );

  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(
      { language: LANGUAGE },
      { provideDocumentSymbols }
    ),

    hoverRegistration,
    completionRegistration,

    // Opening a file is when the question is asked, and a file that has never
    // been saved in this session would otherwise show nothing at all. The
    // promise is returned so a test can wait for the check the event starts.
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (!config().enabled) return undefined;
      return checkSafely(document);
    }),

    vscode.window.onDidChangeActiveTextEditor((editor) => {
      updateStatusBar(editor && editor.document);
    }),

    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!config().onSave) return;
      if (saveGuard.consume(document.uri.toString())) return;
      checkSafely(document);
    }),

    // A closed file keeps no diagnostics, or a reopened one would show a stale
    // problem from a run it never had.
    vscode.workspace.onDidCloseTextDocument((document) => {
      collection.delete(document.uri);
      inFlight.delete(document.uri.toString());
      refreshStatusBar();
    }),

    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(CONFIG) && !config().enabled) {
        collection.clear();
        refreshStatusBar();
      }
      if (event.affectsConfiguration(FORMAT_CONFIG)) applyFormatterSetting();
    }),

    vscode.commands.registerCommand('oskel.checkFile', checkActiveFile),
    vscode.commands.registerCommand('oskel.checkWorkspace', () => checkWorkspace().catch((error) => {
      vscode.window.showErrorMessage(`Oskel: the workspace check failed (${error.message}).`);
    })),
    vscode.commands.registerCommand('oskel.runFile', runFile),
    vscode.commands.registerCommand('oskel.buildFile', buildFile),
    vscode.commands.registerCommand('oskel.previewUi', previewUi),
    vscode.commands.registerCommand('oskel.designUi', designUi),
    vscode.commands.registerCommand('oskel.clearDiagnostics', () => {
      collection.clear();
      refreshStatusBar();
    }),
    vscode.commands.registerCommand('oskel.startLanguageServer', startLanguageServer)
  );

  refreshStatusBar();
}

async function startLanguageServer() {
  if (lspClient) {
    vscode.window.showInformationMessage('Oskel: the language server is already running.');
    return;
  }
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  const client = new LspClient(vscode, resolveLspBinary(vscode), folder);
  try {
    await client.start();
    lspClient = client;
    disposeBuiltInProviders();
    vscode.window.showInformationMessage('Oskel: language server started.');
  } catch (error) {
    client.stop();
    vscode.window.showErrorMessage(
      `Oskel: cannot start oskel-lsp (${error.message}). Install Oskel or set "oskel.lsp.path".`
    );
  }
}

function deactivate() {
  for (const token of inFlight.values()) if (token.kill) token.kill();
  inFlight.clear();
  disposeBuiltInProviders();
  if (collection) collection.dispose();
  if (lspClient) {
    lspClient.stop();
    lspClient = null;
  }
}

module.exports = { activate, deactivate };
