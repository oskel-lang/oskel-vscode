'use strict';

// Covers the status bar and the check that opening a file starts.
//
// The bar shows the *active* file's result, read from the diagnostic
// collection, so the cases that matter are: what it says for each state, that
// switching tabs switches the answer, and that opening a file fills it in.
// The compiler is needed for the diagnostics themselves, so those cases skip
// without `OSKEL_BINARY`; the ones that only exercise the item do not.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { makeVscode, loadExtension } = require('./support/vscode-stub.js');

const BINARY = process.env.OSKEL_BINARY || '';
const skip = BINARY ? false : 'OSKEL_BINARY is not set; the compiler is not available';

const CLEAN = 'let x: int = 1;\nprint(x);\n';
const BROKEN = 'let x: int = "s";\n';
const WARNING = '@MustUse\nfn f(): int { return 1; }\nf();\n';

function boot(config) {
  const { vscode, state } = makeVscode();
  state.config = Object.assign({ path: BINARY }, config);
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  const command = (id) => state.commands.find((entry) => entry.id === id).fn;
  const focus = (document) => {
    vscode.window.activeTextEditor = document ? { document } : undefined;
    if (state.handlers.activeEditor) state.handlers.activeEditor(vscode.window.activeTextEditor);
  };
  return { vscode, state, command, focus };
}

function writeTemp(name, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oskel-status-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}

function documentFor(file, text) {
  return {
    languageId: 'oskel',
    isDirty: false,
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => text,
    save: async () => {},
  };
}

test('activation creates one status bar item that checks when clicked', () => {
  const { vscode, state } = boot({});
  assert.strictEqual(state.statusBarItems.length, 1);
  const [item] = state.statusBarItems;
  assert.strictEqual(item.alignment, vscode.StatusBarAlignment.Left);
  assert.strictEqual(item.command, 'oskel.checkFile');
  assert.strictEqual(item.visible, false, 'nothing to report without an Oskel file');
});

test('a file that was never checked says so', () => {
  const { state, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', CLEAN), CLEAN));

  const [item] = state.statusBarItems;
  assert.strictEqual(item.visible, true);
  assert.strictEqual(item.text, '$(circle-outline) Oskel');
  assert.match(item.tooltip, /not checked yet/);
});

test('a clean file shows a check and no colour', { skip }, async () => {
  const { state, command, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', CLEAN), CLEAN));

  await command('oskel.checkFile')();

  const [item] = state.statusBarItems;
  assert.strictEqual(item.text, '$(check) Oskel');
  assert.match(item.tooltip, /no problems/);
  assert.strictEqual(item.backgroundColor, undefined);
});

test('an error shows the count and the error colour', { skip }, async () => {
  const { state, command, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', BROKEN), BROKEN));

  await command('oskel.checkFile')();

  const [item] = state.statusBarItems;
  assert.strictEqual(item.text, '$(error) Oskel 1');
  assert.match(item.tooltip, /1 error\./);
  assert.strictEqual(item.backgroundColor.id, 'statusBarItem.errorBackground');
});

test('a warning shows the warning colour', { skip }, async () => {
  const { state, command, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', WARNING), WARNING));

  await command('oskel.checkFile')();

  const [item] = state.statusBarItems;
  assert.strictEqual(item.text, '$(warning) Oskel 1');
  assert.match(item.tooltip, /1 warning\./);
  assert.strictEqual(item.backgroundColor.id, 'statusBarItem.warningBackground');
});

test('a file that is not Oskel hides the item', () => {
  const { state, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', CLEAN), CLEAN));
  assert.strictEqual(state.statusBarItems[0].visible, true);

  const other = documentFor(writeTemp('notes.txt', 'x'), 'x');
  other.languageId = 'plaintext';
  focus(other);

  assert.strictEqual(state.statusBarItems[0].visible, false);
});

test('the item follows the active file, not the last check', { skip }, async () => {
  const { state, command, focus } = boot({});
  const broken = documentFor(writeTemp('broken.oskl', BROKEN), BROKEN);
  const clean = documentFor(writeTemp('clean.oskl', CLEAN), CLEAN);

  focus(broken);
  await command('oskel.checkFile')();
  assert.strictEqual(state.statusBarItems[0].text, '$(error) Oskel 1');

  focus(clean);
  assert.strictEqual(
    state.statusBarItems[0].text,
    '$(circle-outline) Oskel',
    'a file nobody checked must not inherit the previous count'
  );

  focus(broken);
  assert.strictEqual(state.statusBarItems[0].text, '$(error) Oskel 1');
});

test('opening a file checks it', { skip }, async () => {
  const { state, focus } = boot({});
  const document = documentFor(writeTemp('app.oskl', BROKEN), BROKEN);
  focus(document);

  await state.handlers.open(document);

  const published = state.collections[0].get(document.uri);
  assert.ok(published, 'the check must publish for the file that was opened');
  assert.strictEqual(published.length, 1);
  assert.strictEqual(state.statusBarItems[0].text, '$(error) Oskel 1');
});

test('opening a file does nothing when the check is off', { skip }, async () => {
  const { state, focus } = boot({ enable: false });
  const document = documentFor(writeTemp('app.oskl', BROKEN), BROKEN);
  focus(document);

  await state.handlers.open(document);

  assert.strictEqual(state.collections[0].get(document.uri), undefined);
  assert.strictEqual(state.statusBarItems[0].text, '$(circle-outline) Oskel');
});

test('opening a file that is not Oskel checks nothing', { skip }, async () => {
  const { state, focus } = boot({});
  const document = documentFor(writeTemp('notes.txt', 'x'), 'x');
  document.languageId = 'plaintext';
  focus(document);

  await state.handlers.open(document);

  assert.strictEqual(state.diagnostics.length, 0);
});

test('clearing the diagnostics returns the item to not checked', { skip }, async () => {
  const { state, command, focus } = boot({});
  focus(documentFor(writeTemp('app.oskl', BROKEN), BROKEN));
  await command('oskel.checkFile')();
  assert.strictEqual(state.statusBarItems[0].text, '$(error) Oskel 1');

  command('oskel.clearDiagnostics')();

  const [item] = state.statusBarItems;
  assert.strictEqual(item.text, '$(circle-outline) Oskel');
  assert.strictEqual(item.backgroundColor, undefined);
});
