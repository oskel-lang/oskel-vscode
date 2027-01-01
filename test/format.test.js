'use strict';

// Covers the formatter: the edit arithmetic, the real `oskel fmt` run and the
// wiring that makes `Format Document` reach it.
//
// `OSKEL_BINARY` is set by `tests/check_vscode_diagnostics.cmake` to the built
// `oskel`. The tests that need it skip without it, because the compiler is not a
// dependency of a plain `node --test` run and a test that passes without
// checking anything is worse than one that says it skipped.

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { FORMAT_TIMEOUT_MS, runFormatter, matchEol, wholeDocumentEdit } = require('../src/format.js');
const { makeVscode, loadExtension } = require('./support/vscode-stub.js');
const { LspClient } = require('../src/lsp-client.js');

const BINARY = process.env.OSKEL_BINARY || '';
const skip = BINARY ? false : 'OSKEL_BINARY is not set; the compiler is not available';

const MESSY = 'function   add( a:int,b:int)->int{\n      return a+b;\n}\n';

// Only the edit-arithmetic tests use a literal layout, and they never reach the
// engine. What `oskel fmt` makes of MESSY is asked of the compiler at run time:
// the extension does not choose the layout, and the engine moved its indentation
// from two spaces to four, which is not this suite's news to break on.
const TIDY = 'function add(a: int, b: int) ->int {\n  return a + b;\n}\n';

function boot(config) {
  const { vscode, state } = makeVscode();
  state.config = Object.assign({ path: BINARY }, config);
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  const command = (id) => state.commands.find((entry) => entry.id === id).fn;
  return { vscode, state, extension, command };
}

function documentWithText(text) {
  return {
    languageId: 'oskel',
    isDirty: false,
    uri: { scheme: 'file', fsPath: path.join(os.tmpdir(), 'fmt.oskl'), toString: () => 'file:///fmt.oskl' },
    getText: () => text,
    save: async () => {},
  };
}

test('an unchanged program yields no edit, so the cursor stays put', () => {
  assert.strictEqual(wholeDocumentEdit(TIDY, TIDY), null);
});

test('the edit spans a document that ends without a newline', () => {
  const edit = wholeDocumentEdit('a\nbb', 'x\n');
  assert.deepStrictEqual(edit, {
    startLine: 0,
    startCharacter: 0,
    endLine: 1,
    endCharacter: 2,
    text: 'x\n',
  });
});

test('the edit spans the empty last line of a document that ends with one', () => {
  // Replacing the whole document means covering the position after the final
  // newline, not the last character before it.
  const edit = wholeDocumentEdit('a\n', 'x\n');
  assert.deepStrictEqual(edit, {
    startLine: 0,
    startCharacter: 0,
    endLine: 1,
    endCharacter: 0,
    text: 'x\n',
  });
});

test('an empty document is one empty line', () => {
  const edit = wholeDocumentEdit('', 'x\n');
  assert.deepStrictEqual(edit, {
    startLine: 0,
    startCharacter: 0,
    endLine: 0,
    endCharacter: 0,
    text: 'x\n',
  });
});

test('an LF document keeps LF endings', () => {
  assert.strictEqual(matchEol('a\n', 'b\n'), 'b\n');
});

test('a CRLF document keeps its endings', () => {
  // `oskel fmt` writes `\n` whatever it is given; handing that back would
  // rewrite every line of a Windows file and bury the layout change.
  assert.strictEqual(matchEol('a\r\n', 'b\nc\n'), 'b\r\nc\r\n');
});

test('the formatter lays a program out, and a second pass changes nothing', { skip }, async () => {
  const once = await runFormatter(BINARY, MESSY);

  assert.notStrictEqual(once, MESSY, 'the program is laid out');
  assert.strictEqual(await runFormatter(BINARY, once), once, 'formatting is idempotent');
});

test('the formatter leaves literals and comments alone', { skip }, async () => {
  const source = 'let s = "a  b";  // keep   me\n/* block   */\nlet  t=1;\n';
  assert.strictEqual(
    await runFormatter(BINARY, source),
    'let s = "a  b"; // keep   me\n/* block   */\nlet t = 1;\n'
  );
});

test('formatting an empty buffer stays empty', { skip }, async () => {
  assert.strictEqual(await runFormatter(BINARY, ''), '');
});

test('a missing binary is reported by name', async () => {
  const missing = path.join(os.tmpdir(), 'oskel-does-not-exist');
  await assert.rejects(runFormatter(missing, 'let x = 1;\n'), /cannot run '.*oskel-does-not-exist'/);
});

test('activation registers one formatter for Oskel files', () => {
  const { state } = boot({});
  assert.strictEqual(state.formattingProviders.length, 1);
  assert.strictEqual(state.formattingProviders[0].selector, 'oskel');
});

test('the provider replaces the buffer with the formatted text', { skip }, async () => {
  const { state } = boot({});
  const provider = state.formattingProviders[0].provider;
  const edits = await provider.provideDocumentFormattingEdits(documentWithText(MESSY));
  const tidy = await runFormatter(BINARY, MESSY);

  assert.strictEqual(edits.length, 1);
  assert.strictEqual(edits[0].newText, tidy, 'exactly what the engine wrote');
  assert.strictEqual(edits[0].range.start.line, 0);
  assert.strictEqual(edits[0].range.start.character, 0);
  assert.strictEqual(edits[0].range.end.line, 3, 'the document ends after the third newline');
  assert.strictEqual(edits[0].range.end.character, 0);
});

test('the provider keeps the line endings the buffer uses', { skip }, async () => {
  const { state } = boot({});
  const provider = state.formattingProviders[0].provider;
  const crlf = MESSY.replace(/\n/g, '\r\n');
  const edits = await provider.provideDocumentFormattingEdits(documentWithText(crlf));
  const tidy = await runFormatter(BINARY, MESSY);

  assert.strictEqual(edits.length, 1);
  assert.strictEqual(edits[0].newText, tidy.replace(/\n/g, '\r\n'));
});

test('an already formatted buffer produces no edit', { skip }, async () => {
  const { state } = boot({});
  const provider = state.formattingProviders[0].provider;
  const tidy = await runFormatter(BINARY, MESSY);
  assert.deepStrictEqual(await provider.provideDocumentFormattingEdits(documentWithText(tidy)), []);
});

test('a failed format says so and changes nothing', async () => {
  const { state } = boot({ path: path.join(os.tmpdir(), 'oskel-does-not-exist') });
  const provider = state.formattingProviders[0].provider;
  assert.deepStrictEqual(await provider.provideDocumentFormattingEdits(documentWithText(MESSY)), []);
  assert.strictEqual(state.messages.length, 1);
  assert.match(state.messages[0].message, /cannot format/);
});

test('the setting turns the formatter off and back on', () => {
  const { state } = boot({});
  assert.strictEqual(state.formattingProviders.length, 1);

  state.config.enable = false;
  state.handlers.config({ affectsConfiguration: (section) => section === 'oskel.format' });
  assert.strictEqual(state.formattingProviders[0].disposed, true);

  state.config.enable = true;
  state.handlers.config({ affectsConfiguration: (section) => section === 'oskel.format' });
  assert.strictEqual(state.formattingProviders.length, 2);
  assert.strictEqual(state.formattingProviders[1].disposed, false);
});

test('the language server takes formatting over when it starts', async () => {
  const { state, command } = boot({});
  assert.strictEqual(state.formattingProviders.length, 1);

  // The handshake itself has its own tests; here the subject is the
  // bookkeeping, so the client's transport is stubbed and nothing else is.
  const original = LspClient.prototype.start;
  LspClient.prototype.start = async function start() {};
  try {
    await command('oskel.startLanguageServer')();
  } finally {
    LspClient.prototype.start = original;
  }

  assert.strictEqual(state.formattingProviders[0].disposed, true);
});

test('the format timeout is short enough for an editor', () => {
  assert.ok(FORMAT_TIMEOUT_MS > 0 && FORMAT_TIMEOUT_MS <= 30000);
});
