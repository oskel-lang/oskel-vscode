'use strict';

// Covers *Oskel: Run file* and *Oskel: Build file*: the command line the
// terminal receives, and the terminal bookkeeping around it.
//
// The command line is a shell string, not an argument array, so a path with a
// space or a quote is the case that breaks; `src/run.js` is `vscode`-free and
// tested directly. The wiring tests use the recording stub, so no terminal and
// no compiler is needed.

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { KINDS, quote, commandFor } = require('../src/run.js');
const { makeVscode, loadExtension } = require('./support/vscode-stub.js');

const BINARY = '/opt/oskel/bin/oskel';
const FILE = '/tmp/oskel run/app.oskl';

// The commands act on the active editor, which is what the user has in front of
// them, so a test sets it the way the editor would.
function boot() {
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  const command = (id) => state.commands.find((entry) => entry.id === id).fn;
  const focus = (document) => {
    vscode.window.activeTextEditor = { document };
  };
  return { vscode, state, command, focus };
}

function documentFor(file, dirty) {
  const document = {
    languageId: 'oskel',
    isDirty: !!dirty,
    saved: 0,
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => '',
    save: async () => {
      document.saved += 1;
      document.isDirty = false;
    },
  };
  return document;
}

test('the kinds are run and build', () => {
  assert.deepStrictEqual(KINDS, ['run', 'build']);
});

test('a run passes the file as the only argument', () => {
  assert.strictEqual(commandFor('run', 'oskel', '/a/b.oskl', 'linux'), "'oskel' '/a/b.oskl'");
});

test('a build asks the engine for a build', () => {
  assert.strictEqual(
    commandFor('build', 'oskel', '/a/b.oskl', 'linux'),
    "'oskel' build '/a/b.oskl'"
  );
});

test('a path with a space stays one argument', () => {
  assert.strictEqual(
    commandFor('run', '/opt/my oskel/oskel', '/a b/c.oskl', 'linux'),
    "'/opt/my oskel/oskel' '/a b/c.oskl'"
  );
});

test('a single quote in a path is escaped for the shell', () => {
  // A POSIX shell closes the string, escapes the quote and reopens it, so the
  // command is still one argument.
  assert.strictEqual(
    commandFor('run', 'oskel', "/a/it's.oskl", 'linux'),
    "'oskel' '/a/it'\\''s.oskl'"
  );
});

test('Windows paths are double quoted', () => {
  assert.strictEqual(
    commandFor('build', 'C:\\oskel\\oskel.exe', 'C:\\my app\\a.oskl', 'win32'),
    '"C:\\oskel\\oskel.exe" build "C:\\my app\\a.oskl"'
  );
});

test('an unknown kind is refused instead of building a wrong command', () => {
  assert.throws(() => commandFor('test', 'oskel', '/a/b.oskl', 'linux'), /unknown kind 'test'/);
});

test('quote is the platform rule the command line is built from', () => {
  assert.strictEqual(quote('a', 'darwin'), "'a'");
  assert.strictEqual(quote('a', 'win32'), '"a"');
});

test('running opens a terminal in the file directory and sends the command', async () => {
  const { state, command, focus } = boot();
  const file = path.join(os.tmpdir(), 'app.oskl');
  const document = documentFor(file);

  focus(document);
  await command('oskel.runFile')();

  assert.strictEqual(state.terminals.length, 1);
  const [terminal] = state.terminals;
  assert.strictEqual(terminal.name, 'Oskel: app.oskl');
  assert.strictEqual(terminal.cwd, path.dirname(file));
  assert.strictEqual(terminal.shown, 1);
  assert.strictEqual(terminal.sent.length, 1);
  assert.strictEqual(terminal.sent[0].text, commandFor('run', BINARY, file));
  assert.strictEqual(terminal.sent[0].addNewLine, true, 'the shell has to run it');
});

test('a second run reuses the terminal instead of stacking one', async () => {
  const { state, command, focus } = boot();
  const file = path.join(os.tmpdir(), 'app.oskl');
  const document = documentFor(file);

  focus(document);
  await command('oskel.runFile')();
  await command('oskel.runFile')();

  assert.strictEqual(state.terminals.length, 1);
  assert.strictEqual(state.terminals[0].sent.length, 2);
});

test('build and run share the file terminal', async () => {
  const { state, command, focus } = boot();
  const file = path.join(os.tmpdir(), 'app.oskl');
  const document = documentFor(file);

  focus(document);
  await command('oskel.runFile')();
  await command('oskel.buildFile')();

  assert.strictEqual(state.terminals.length, 1);
  assert.strictEqual(state.terminals[0].sent[1].text, commandFor('build', BINARY, file));
});

test('an unsaved buffer is saved before the command runs', async () => {
  const { state, command, focus } = boot();
  const document = documentFor(path.join(os.tmpdir(), 'app.oskl'), true);

  focus(document);
  await command('oskel.runFile')();

  assert.strictEqual(document.saved, 1, 'the engine reads the file from disk');
  assert.strictEqual(state.terminals[0].sent.length, 1);
});

test('a file that is not Oskel says so and opens nothing', async () => {
  const { state, command, focus } = boot();
  const document = documentFor(path.join(os.tmpdir(), 'notes.txt'));
  document.languageId = 'plaintext';

  focus(document);
  await command('oskel.runFile')();

  assert.strictEqual(state.terminals.length, 0);
  assert.strictEqual(state.messages.length, 1);
  assert.match(state.messages[0].message, /open an Oskel file to run it/);
});

test('a save that fails stops the run instead of executing the old file', async () => {
  const { state, command, focus } = boot();
  const document = documentFor(path.join(os.tmpdir(), 'app.oskl'), true);
  document.save = async () => {
    throw new Error('read-only');
  };

  focus(document);
  await command('oskel.buildFile')();

  assert.strictEqual(state.terminals.length, 0);
  assert.match(state.messages[0].message, /cannot save before the build/);
});
