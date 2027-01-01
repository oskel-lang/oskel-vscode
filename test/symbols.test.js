'use strict';

// Covers the outline: the mapping from `oskel --docs-json` to the tree the
// editor shows, and the provider that runs it and caches the answer.
//
// The mapping is pure, so most cases need no compiler. The ones that read a real
// file and drive the provider through the stub need `OSKEL_BINARY` and skip
// without it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { makeVscode, loadExtension } = require('./support/vscode-stub.js');
const {
  findDeclarationAt,
  parseDocsModel,
  readDocsModel,
  wordAt,
} = require('../src/symbols.js');

const BINARY = process.env.OSKEL_BINARY || '';
const skip = BINARY ? false : 'OSKEL_BINARY is not set; the compiler is not available';

const SOURCE = [
  'class Punto {',
  '  x: int;',
  '  fn move(dx: int): void {',
  '  }',
  '}',
  '',
  'interface Forma {',
  '  fn area(): float;',
  '}',
  '',
  'enum Color { Rojo, Verde }',
  '',
  '/// Suma dos enteros.',
  'fn suma(a: int, b: int): int {',
  '  return a + b;',
  '}',
  '',
  'let global = 1;',
  '',
].join('\n');

function writeTemp(name, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oskel-symbols-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}

function model(declarations) {
  return JSON.stringify({ formatVersion: 1, path: 'x.oskl', moduleDoc: '', declarations });
}

test('a class carries its fields and methods, one level down', () => {
  const symbols = parseDocsModel(
    model([
      {
        kind: 'class',
        name: 'Punto',
        doc: '',
        extends: 'Base',
        implements: ['Forma'],
        fields: [{ name: 'x', type: 'int', doc: '', line: 2, col: 3 }],
        methods: [
          { name: 'move', doc: '', params: [{ name: 'dx', type: 'int' }], returnType: 'void', line: 3, col: 6 },
        ],
        line: 1,
        col: 1,
      },
    ])
  );

  assert.strictEqual(symbols.length, 1);
  const [punto] = symbols;
  assert.strictEqual(punto.name, 'Punto');
  assert.strictEqual(punto.kind, 'class');
  assert.strictEqual(punto.detail, 'extends Base implements Forma');
  assert.strictEqual(punto.line, 0, 'the model counts from 1, the editor from 0');
  assert.strictEqual(punto.character, 0);

  const [field, method] = punto.children;
  assert.strictEqual(field.kind, 'field');
  assert.strictEqual(field.detail, 'int');
  assert.strictEqual(field.line, 1);
  assert.strictEqual(field.character, 2);
  assert.strictEqual(method.kind, 'method');
  assert.strictEqual(method.detail, '(dx: int): void');
  assert.strictEqual(method.line, 2);
});

test('a function shows its signature, and void when it returns nothing', () => {
  const symbols = parseDocsModel(
    model([
      {
        kind: 'function',
        name: 'suma',
        doc: '',
        params: [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }],
        returnType: 'int',
        line: 4,
        col: 1,
      },
      { kind: 'function', name: 'nada', doc: '', params: [], returnType: '', line: 5, col: 1 },
    ])
  );

  assert.deepStrictEqual(
    symbols.map((symbol) => symbol.detail),
    ['(a: int, b: int): int', '(): void']
  );
});

test('a variable keeps its binding and its type', () => {
  const symbols = parseDocsModel(
    model([
      { kind: 'variable', name: 'global', doc: '', type: 'int', binding: 'let', line: 7, col: 1 },
      { kind: 'variable', name: 'sinTipo', doc: '', type: '', binding: 'const', line: 8, col: 1 },
    ])
  );

  assert.deepStrictEqual(
    symbols.map((symbol) => symbol.detail),
    ['let: int', 'const']
  );
});

test('an enum carries its members and their values', () => {
  const [color] = parseDocsModel(
    model([
      {
        kind: 'enum',
        name: 'Color',
        doc: '',
        members: [
          { name: 'Rojo', value: 0, doc: '', line: 11, col: 14 },
          { name: 'Verde', value: 1, doc: '', line: 11, col: 20 },
        ],
        line: 11,
        col: 1,
      },
    ])
  );

  assert.strictEqual(color.kind, 'enum');
  assert.deepStrictEqual(
    color.children.map((member) => [member.name, member.kind, member.detail]),
    [
      ['Rojo', 'enumMember', '= 0'],
      ['Verde', 'enumMember', '= 1'],
    ]
  );
});

test('an interface carries its methods', () => {
  const [forma] = parseDocsModel(
    model([
      {
        kind: 'interface',
        name: 'Forma',
        doc: '',
        methods: [{ name: 'area', doc: '', params: [], returnType: 'float', line: 8, col: 6 }],
        line: 7,
        col: 11,
      },
    ])
  );

  assert.strictEqual(forma.kind, 'interface');
  assert.strictEqual(forma.children[0].detail, '(): float');
});

test('a declaration kind this file does not know is skipped, not fatal', () => {
  const symbols = parseDocsModel(
    model([
      { kind: 'module', name: 'algo', line: 1, col: 1 },
      { kind: 'function', name: 'f', doc: '', params: [], returnType: 'int', line: 2, col: 1 },
    ])
  );

  assert.deepStrictEqual(symbols.map((symbol) => symbol.name), ['f']);
});

test('garbage is an empty outline, not an exception', () => {
  assert.deepStrictEqual(parseDocsModel('not json'), []);
  assert.deepStrictEqual(parseDocsModel('{"formatVersion":1}'), []);
  assert.deepStrictEqual(parseDocsModel(''), []);
});

test('the compiler’s own model maps onto the same tree', { skip }, () => {
  const file = writeTemp('sym.oskl', SOURCE);

  const symbols = readDocsModel(BINARY, file);

  return symbols.then((found) => {
    assert.deepStrictEqual(
      found.map((symbol) => [symbol.kind, symbol.name]),
      [
        ['class', 'Punto'],
        ['interface', 'Forma'],
        ['enum', 'Color'],
        ['function', 'suma'],
        ['variable', 'global'],
      ]
    );
    const suma = found[3];
    assert.strictEqual(suma.line, 13, 'the fn is on the fourteenth line of the file');
    assert.strictEqual(suma.detail, '(a: int, b: int): int');
    assert.deepStrictEqual(
      found[0].children.map((child) => child.name),
      ['x', 'move']
    );
  });
});

test('a missing binary is an empty outline', { skip }, async () => {
  const file = writeTemp('sym.oskl', SOURCE);
  const symbols = await readDocsModel(path.join(os.tmpdir(), 'oskel-nope'), file);
  assert.deepStrictEqual(symbols, []);
});

test('the provider is registered for Oskel and returns a nested tree', { skip }, async () => {
  const file = writeTemp('sym.oskl', SOURCE);
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });

  assert.strictEqual(state.symbolProviders.length, 1);
  assert.deepStrictEqual(state.symbolProviders[0].selector, { language: 'oskel' });

  const document = {
    languageId: 'oskel',
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => SOURCE,
  };
  const symbols = await state.symbolProviders[0].provider.provideDocumentSymbols(document);

  assert.deepStrictEqual(
    symbols.map((symbol) => symbol.name),
    ['Punto', 'Forma', 'Color', 'suma', 'global']
  );
  const punto = symbols[0];
  assert.strictEqual(punto.kind, vscode.SymbolKind.Class);
  assert.strictEqual(punto.range.start.line, 0);
  assert.strictEqual(punto.children[0].kind, vscode.SymbolKind.Field);
  assert.strictEqual(punto.children[1].kind, vscode.SymbolKind.Method);
  assert.strictEqual(symbols[2].children[0].kind, vscode.SymbolKind.EnumMember);
  assert.strictEqual(symbols[3].kind, vscode.SymbolKind.Function);
  assert.strictEqual(symbols[4].kind, vscode.SymbolKind.Variable);
  assert.strictEqual(symbols[3].selectionRange.end.character, 4, 'the range covers the name');
});

test('a file that changed on disk is read again', { skip }, async () => {
  const file = writeTemp('sym.oskl', 'fn uno(): int {\n  return 1;\n}\n');
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  const provider = state.symbolProviders[0].provider;
  const document = {
    languageId: 'oskel',
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => '',
  };

  const first = await provider.provideDocumentSymbols(document);
  assert.deepStrictEqual(first.map((symbol) => symbol.name), ['uno']);

  await new Promise((resolve) => setTimeout(resolve, 20));
  fs.writeFileSync(file, 'fn uno(): int {\n  return 1;\n}\n\nfn dos(): int {\n  return 2;\n}\n');

  const second = await provider.provideDocumentSymbols(document);
  assert.deepStrictEqual(second.map((symbol) => symbol.name), ['uno', 'dos']);
});

test('a document that is not on disk has no outline', { skip }, async () => {
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });

  const symbols = await state.symbolProviders[0].provider.provideDocumentSymbols({
    languageId: 'oskel',
    uri: { scheme: 'file', fsPath: '/tmp/oskel-no-such-file.oskl', toString: () => 'file:///x' },
    getText: () => '',
  });

  assert.deepStrictEqual(symbols, []);
});

test('the word under the cursor is the name, with its span', () => {
  const text = '  let total = suma(1, 2);\n';
  assert.deepStrictEqual(wordAt(text, 0, 6), { word: 'total', start: 6, end: 11 });
  assert.deepStrictEqual(wordAt(text, 0, 10), { word: 'total', start: 6, end: 11 });
  assert.deepStrictEqual(wordAt(text, 0, 16), { word: 'suma', start: 14, end: 18 });
  assert.deepStrictEqual(wordAt(text, 0, 0), { word: '', start: 0, end: 0 }, 'indentation is not a word');
  assert.deepStrictEqual(wordAt(text, 9, 0), { word: '', start: 0, end: 0 }, 'a line past the end');
});

test('a declaration is found by its name on its own line', () => {
  const symbols = parseDocsModel(
    model([
      {
        kind: 'class',
        name: 'Punto',
        doc: '',
        extends: '',
        implements: [],
        fields: [{ name: 'x', type: 'int', doc: '', line: 2, col: 3 }],
        methods: [],
        line: 1,
        col: 1,
      },
      {
        kind: 'enum',
        name: 'Color',
        doc: '',
        members: [{ name: 'Rojo', value: 0, doc: '', line: 4, col: 14 }],
        line: 4,
        col: 1,
      },
    ])
  );

  assert.strictEqual(findDeclarationAt(symbols, 0, 'Punto').kind, 'class');
  assert.strictEqual(findDeclarationAt(symbols, 1, 'x').kind, 'field', 'a member is found through its class');
  assert.strictEqual(findDeclarationAt(symbols, 3, 'Rojo').kind, 'enumMember', 'a member sharing its parent\'s line');
  assert.strictEqual(findDeclarationAt(symbols, 3, 'Color').kind, 'enum');
  assert.strictEqual(findDeclarationAt(symbols, 0, 'x'), null, 'the line has to match too');
  assert.strictEqual(findDeclarationAt(symbols, 0, 'otra'), null);
  assert.strictEqual(findDeclarationAt(symbols, 0, ''), null);
});

test('hovering a name shows its declaration and its doc comment', { skip }, async () => {
  const file = writeTemp('sym.oskl', SOURCE);
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  assert.strictEqual(state.hoverProviders.length, 1);
  assert.deepStrictEqual(state.hoverProviders[0].selector, { language: 'oskel' });

  const document = {
    languageId: 'oskel',
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => SOURCE,
  };
  const provider = state.hoverProviders[0].provider;

  const hover = await provider.provideHover(document, { line: 13, character: 4 });
  assert.ok(hover, 'the name under the cursor is declared here');
  assert.strictEqual(hover.contents.value, '```oskel\nfn suma(a: int, b: int): int\n```\n\nSuma dos enteros.');
  assert.deepStrictEqual(
    [hover.range.start.character, hover.range.end.character],
    [3, 7],
    'the hover covers the word'
  );

  const field = await provider.provideHover(document, { line: 1, character: 2 });
  assert.strictEqual(field.contents.value, '```oskel\nx: int\n```', 'a field shows its type');

  const nothing = await provider.provideHover(document, { line: 14, character: 4 });
  assert.strictEqual(nothing, undefined, 'a usage of the name is not a declaration');
});

test('hovering in a file that is not on disk shows nothing', { skip }, async () => {
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });

  const hover = await state.hoverProviders[0].provider.provideHover(
    {
      languageId: 'oskel',
      uri: { scheme: 'file', fsPath: '/tmp/oskel-no-such-file.oskl', toString: () => 'file:///x' },
      getText: () => 'let x = 1;\n',
    },
    { line: 0, character: 4 }
  );

  assert.strictEqual(hover, undefined);
});

test('a struct is a declaration, and its fields are its children', () => {
  const symbols = parseDocsModel(
    model([
      {
        kind: 'struct',
        name: 'Caja',
        doc: 'A box.',
        typeParams: [],
        fields: [{ name: 'ancho', type: 'int', doc: '', line: 2, col: 3 }],
        line: 1,
        col: 1,
      },
      {
        kind: 'struct',
        name: 'Par',
        doc: '',
        typeParams: ['T'],
        fields: [],
        line: 5,
        col: 1,
      },
    ])
  );

  assert.strictEqual(symbols.length, 2);
  assert.strictEqual(symbols[0].kind, 'struct');
  assert.strictEqual(symbols[0].code, 'struct Caja');
  assert.strictEqual(symbols[0].children[0].kind, 'field');
  assert.strictEqual(symbols[1].detail, '<T>', 'the type parameters are part of the spelling');
  assert.strictEqual(symbols[1].code, 'struct Par<T>');
});

test('completing after a dot offers the members of the type', { skip }, async () => {
  // The model is of the file on disk, the position is in the buffer: a dot on
  // its own is not a program, so the file that parses is the saved one.
  const text = [...SOURCE, 'Punto.', ''].join('\n');
  const file = writeTemp('sym.oskl', SOURCE);
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });
  assert.deepStrictEqual(state.completionProviders[0].triggers, ['.', '@']);

  const document = {
    languageId: 'oskel',
    uri: { scheme: 'file', fsPath: file, toString: () => `file://${file}` },
    getText: () => text,
  };
  const line = text.split('\n').indexOf('Punto.');
  const items = await state.completionProviders[0].provider.provideCompletionItems(document, {
    line,
    character: 'Punto.'.length,
  });

  assert.deepStrictEqual(items.map((item) => item.label), ['x', 'move']);
  assert.strictEqual(items[0].kind, vscode.CompletionItemKind.Field);
  assert.strictEqual(items[1].kind, vscode.CompletionItemKind.Method);
  assert.strictEqual(items[1].detail, '(dx: int): void');
  assert.strictEqual(items[1].insertText.value, 'move(${1:dx})');
  assert.strictEqual(items[1].documentation.value, '```oskel\nfn move(dx: int): void\n```');
  assert.deepStrictEqual([items[0].sortText, items[1].sortText], ['0x', '0move']);
});

test('a file the compiler has not seen still completes the words of the language', { skip }, async () => {
  const { vscode, state } = makeVscode();
  state.config = { path: BINARY };
  const extension = loadExtension(vscode);
  extension.activate({ subscriptions: [] });

  const items = await state.completionProviders[0].provider.provideCompletionItems(
    {
      languageId: 'oskel',
      uri: { scheme: 'file', fsPath: '/tmp/oskel-no-such-file.oskl', toString: () => 'file:///x' },
      getText: () => '',
    },
    { line: 0, character: 0 }
  );

  const byLabel = (label) => items.find((item) => item.label === label);
  assert.strictEqual(byLabel('int').kind, vscode.CompletionItemKind.Keyword);
  assert.strictEqual(byLabel('int').detail, 'type');
  assert.strictEqual(byLabel('len').kind, vscode.CompletionItemKind.Function);
  assert.strictEqual(byLabel('true').kind, vscode.CompletionItemKind.Constant);
  assert.strictEqual(byLabel('case').kind, vscode.CompletionItemKind.Keyword);
  assert.strictEqual(byLabel('case').documentation, undefined, 'a word has nothing to document');
});
