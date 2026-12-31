'use strict';

// Covers *Oskel: Check workspace*: which files it picks up, what it publishes
// for each, what it skips, and what it says at the end.
//
// The workspace has to be a real directory with real `.oskl` files, because the
// check reads them from disk, so those cases need `OSKEL_BINARY` and skip
// without it. The cases about a missing folder or an empty tree do not.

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

function workspace(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oskel-ws-'));
  const paths = {};
  for (const [name, text] of Object.entries(files)) {
    paths[name] = path.join(dir, name);
    fs.writeFileSync(paths[name], text);
  }
  return { dir, paths };
}

function boot({ files = [], folder = true, config = {} } = {}) {
  const { vscode, state } = makeVscode();
  state.config = Object.assign({ path: BINARY }, config);
  state.workspaceFiles = files;
  if (folder) {
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: path.dirname(files[0] || '/tmp/x') }, name: 'ws' }];
  }
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  const command = (id) => state.commands.find((entry) => entry.id === id).fn;
  return { vscode, state, command };
}

test('without a folder there is nothing to check', async () => {
  const { state, command } = boot({ folder: false });

  await command('oskel.checkWorkspace')();

  assert.strictEqual(state.findFiles.length, 0, 'it must not go looking outside a folder');
  assert.strictEqual(state.messages.length, 1);
  assert.match(state.messages[0].message, /open a folder to check a workspace/);
});

test('an empty tree says so instead of reporting zero problems', async () => {
  const { state, command } = boot({ files: [] });

  await command('oskel.checkWorkspace')();

  assert.deepStrictEqual(state.findFiles[0].include, '**/*.oskl');
  assert.strictEqual(state.messages.length, 1);
  assert.match(state.messages[0].message, /no \.oskl files/);
});

test('every file is checked and the summary counts the broken ones', { skip }, async () => {
  const tree = workspace({ 'a.oskl': CLEAN, 'b.oskl': CLEAN, 'c.oskl': BROKEN });
  const files = Object.values(tree.paths);
  const { state, command } = boot({ files });

  await command('oskel.checkWorkspace')();

  const collection = state.collections[0];
  assert.deepStrictEqual(collection.get({ toString: () => `file://${tree.paths['a.oskl']}` }), []);
  assert.strictEqual(collection.get({ toString: () => `file://${tree.paths['c.oskl']}` }).length, 1);
  assert.strictEqual(state.messages.length, 1);
  assert.strictEqual(state.messages[0].kind, 'warning');
  assert.match(state.messages[0].message, /3 files checked, 1 with problems/);
});

test('a clean tree reports an information message', { skip }, async () => {
  const tree = workspace({ 'a.oskl': CLEAN, 'b.oskl': CLEAN });
  const { state, command } = boot({ files: Object.values(tree.paths) });

  await command('oskel.checkWorkspace')();

  assert.strictEqual(state.messages.length, 1);
  assert.strictEqual(state.messages[0].kind, 'info');
  assert.match(state.messages[0].message, /2 files checked\./);
});

test('a file with unsaved changes is skipped, not checked against the disk', { skip }, async () => {
  const tree = workspace({ 'a.oskl': CLEAN, 'b.oskl': BROKEN });
  const { vscode, state, command } = boot({ files: Object.values(tree.paths) });
  vscode.workspace.textDocuments = [
    {
      isDirty: true,
      languageId: 'oskel',
      uri: { scheme: 'file', fsPath: tree.paths['b.oskl'], toString: () => `file://${tree.paths['b.oskl']}` },
      getText: () => 'let y: int = 2;\n',
    },
  ];

  await command('oskel.checkWorkspace')();

  assert.strictEqual(
    state.collections[0].get({ toString: () => `file://${tree.paths['b.oskl']}` }),
    undefined,
    'the buffer is what the next save will check'
  );
  assert.match(state.messages[0].message, /1 file checked, 1 skipped \(unsaved changes\)/);
});

test('the progress notification is named and cancellable', { skip }, async () => {
  const tree = workspace({ 'a.oskl': CLEAN });
  const { state, command } = boot({ files: Object.values(tree.paths) });

  await command('oskel.checkWorkspace')();

  assert.strictEqual(state.progress.length, 1);
  assert.strictEqual(state.progress[0].title, 'Oskel: checking the workspace');
  assert.strictEqual(state.progress[0].cancellable, true);
});

test('cancelling stops the run before the first file', { skip }, async () => {
  const tree = workspace({ 'a.oskl': BROKEN });
  const { state, command } = boot({ files: Object.values(tree.paths) });
  state.cancelProgress = true;

  await command('oskel.checkWorkspace')();

  assert.strictEqual(state.diagnostics.length, 0, 'nothing is published after a cancel');
  assert.match(state.messages[0].message, /0 files checked/);
});

test('a missing binary is reported once and stops the run', async () => {
  const tree = workspace({ 'a.oskl': CLEAN, 'b.oskl': CLEAN });
  const { state, command } = boot({
    files: Object.values(tree.paths),
    config: { path: path.join(os.tmpdir(), 'oskel-does-not-exist') },
  });

  await command('oskel.checkWorkspace')();

  assert.strictEqual(state.messages.length, 1, 'one message, not one per file');
  assert.match(state.messages[0].message, /cannot run/);
  assert.strictEqual(state.diagnostics.length, 0);
});
