'use strict';

// The model in these tests is the output of `oskel --docs-json` for the source
// below, so a completion is checked against what the compiler actually printed
// rather than against a shape this repository invented.

const test = require('node:test');
const assert = require('node:assert');

const { completionsAt, openScopes, prefixAt, receiverAt } = require('../src/completions.js');
const { vocabulary } = require('../src/words.js');
const { parseDocsModel } = require('../src/symbols.js');

const SOURCE = [
  'import std.math;',
  '',
  '/// Adds two numbers.',
  'fn add(a: int, b: int): int {',
  '    return a + b;',
  '}',
  '',
  '/// A box with a width.',
  'class Caja {',
  '    /// The width.',
  '    ancho: int;',
  '',
  '    /// Doubles the width.',
  '    fn doble(): int { return self.ancho * 2; }',
  '',
  '    fn sumar(n: int): int { return self.ancho + n; }',
  '}',
  '',
  'enum Color { Rojo = 0, Verde = 1 }',
  '',
  'struct Punto { x: int; y: int; }',
  '',
  'interface Dibujable {',
  '    fn dibujar(): void;',
  '}',
  '',
  'let global: int = 3;',
  'const TOPE: int = 10;',
  '',
  'fn main() {',
  '    let local = add(1, 2);',
  '    let c = Caja(4);',
  '    print(c.ancho);',
  '}',
  '',
].join('\n');

const DOCS = `{
  "formatVersion": 1,
  "path": "sample.oskl",
  "moduleDoc": "",
  "declarations": [
    {"kind": "import","module": "std.math","mode": "qualified","alias": "","names": [],"doc": "","line": 1,"col": 1},
    {"kind": "function","name": "add","doc": "Adds two numbers.","params": [{"name": "a","type": "int","variadic": false},{"name": "b","type": "int","variadic": false}],"returnType": "int","modifiers": [],"line": 4,"col": 1},
    {"kind": "class","name": "Caja","doc": "A box with a width.","extends": "","implements": [],"fields": [{"name": "ancho","type": "int","doc": "The width.","line": 11,"col": 5}],"methods": [{"name": "doble","doc": "Doubles the width.","params": [],"returnType": "int","async": false,"line": 14,"col": 8},{"name": "sumar","doc": "","params": [{"name": "n","type": "int","variadic": false}],"returnType": "int","async": false,"line": 16,"col": 8}],"line": 9,"col": 1},
    {"kind": "enum","name": "Color","doc": "","members": [{"name": "Rojo","value": 0,"doc": "","line": 19,"col": 14},{"name": "Verde","value": 1,"doc": "","line": 19,"col": 24}],"line": 19,"col": 1},
    {"kind": "struct","name": "Punto","doc": "","typeParams": [],"fields": [{"name": "x","type": "int","doc": "","line": 21,"col": 16},{"name": "y","type": "int","doc": "","line": 21,"col": 24}],"line": 21,"col": 1},
    {"kind": "interface","name": "Dibujable","doc": "","methods":[{"name": "dibujar","doc": "","params": [],"returnType": "void","async": false,"line": 24,"col": 8}],"line": 23,"col": 11},
    {"kind": "variable","name": "global","doc": "","type": "int","binding": "let","line": 27,"col": 1},
    {"kind": "variable","name": "TOPE","doc": "","type": "int","binding": "const","line": 28,"col": 1},
    {"kind": "function","name": "main","doc": "","params": [],"returnType": "","modifiers": [],"line": 30,"col": 1}
  ]
}`;

const MODEL = parseDocsModel(DOCS);

// The same file with the member accesses a test needs written at the end, so a
// needle names one position and nothing else.
const ACCESS = [SOURCE, 'Caja.', 'Caja.an', 'Color.', 'Punto.', 'self.', 'solo.', 'a.b.'].join('\n');

// The position just after the first `needle`, which is how a test says where the
// caret is without counting columns by hand.
function after(text, needle, offset = 0) {
  const index = text.indexOf(needle);
  assert.ok(index >= 0, `the fixture has no ${JSON.stringify(needle)}`);
  const before = text.slice(0, index + needle.length + offset).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
}

function labelsAt(text, needle, offset = 0) {
  const { line, character } = after(text, needle, offset);
  return completionsAt(MODEL, text, line, character).map((item) => item.label);
}

function itemAt(text, needle, label) {
  const { line, character } = after(text, needle);
  return completionsAt(MODEL, text, line, character).find((item) => item.label === label);
}

test('completes the names the file declares, and the locals of the function', () => {
  const text = SOURCE.replace('    print(c.ancho);', '    print(c.ancho);\n    ');
  const labels = labelsAt(text, 'print(c.ancho);\n    ');
  assert.deepStrictEqual(labels.slice(0, 10), [
    'local',
    'c',
    'add',
    'Caja',
    'Color',
    'Punto',
    'Dibujable',
    'global',
    'TOPE',
    'main',
  ]);
  assert.ok(labels.length > 10, 'and then the words of the language');
});

test('a function is offered with its signature, its doc and a call to fill', () => {
  const add = itemAt(SOURCE, 'fn main() {\n    ', 'add');
  assert.strictEqual(add.kind, 'function');
  assert.strictEqual(add.detail, '(a: int, b: int): int');
  assert.strictEqual(add.code, 'fn add(a: int, b: int): int');
  assert.strictEqual(add.doc, 'Adds two numbers.');
  assert.strictEqual(add.insertText, 'add(${1:a}, ${2:b})');
});

test('a type and a dot complete its members', () => {
  assert.deepStrictEqual(labelsAt(ACCESS, '\nCaja.'), ['ancho', 'doble', 'sumar']);
});

test('an enum completes its members and a struct its fields', () => {
  assert.deepStrictEqual(labelsAt(ACCESS, '\nColor.'), ['Rojo', 'Verde']);
  assert.deepStrictEqual(labelsAt(ACCESS, '\nPunto.'), ['x', 'y']);
});

test('a member keeps the kind, the type and the doc the compiler printed', () => {
  const field = itemAt(ACCESS, '\nCaja.', 'ancho');
  assert.strictEqual(field.kind, 'field');
  assert.strictEqual(field.detail, 'int');
  assert.strictEqual(field.code, 'ancho: int');
  assert.strictEqual(field.doc, 'The width.');

  const method = itemAt(ACCESS, '\nCaja.', 'sumar');
  assert.strictEqual(method.kind, 'method');
  assert.strictEqual(method.detail, '(n: int): int');
  assert.strictEqual(method.insertText, 'sumar(${1:n})');
});

test('the members are filtered by what is being typed, not by the receiver', () => {
  assert.deepStrictEqual(labelsAt(ACCESS, '\nCaja.an'), ['ancho']);
});

test('self completes the members of the type the cursor is in', () => {
  const text = [
    'class Caja {',
    '    ancho: int;',
    '    fn doble(): int { return self.',
  ].join('\n');
  assert.deepStrictEqual(labelsAt(text, 'self.'), ['ancho', 'doble', 'sumar']);
});

test('self outside a type completes nothing', () => {
  assert.deepStrictEqual(labelsAt(ACCESS, '\nself.'), []);
});

test('a dot after a name the model does not know completes nothing', () => {
  assert.deepStrictEqual(labelsAt(ACCESS, '\nsolo.'), []);
  assert.deepStrictEqual(labelsAt(ACCESS, '\na.b.'), []);
});

test('the receiver is the name before the dot, not the word being typed', () => {
  const { line, character } = after(ACCESS, '\nCaja.an');
  assert.strictEqual(receiverAt(ACCESS, line, character), 'Caja');
  assert.strictEqual(prefixAt(ACCESS, line, character).word, 'an');
  assert.strictEqual(receiverAt(ACCESS, line, character - 2), 'Caja');
});

test('an annotation completes the ones the compiler knows and the file declares', () => {
  const text = SOURCE.replace('let global: int = 3;', '@let global: int = 3;');
  assert.deepStrictEqual(labelsAt(text, '@'), [
    'Deprecated',
    'MustUse',
    'Override',
    'Public',
    'Test',
    'Dibujable',
  ]);
  assert.deepStrictEqual(labelsAt(text.replace('@let', '@Dep'), '@Dep'), ['Deprecated']);
});

test('the locals of the enclosing function are completed, and no others', () => {
  const text = [
    'fn uno() {',
    '    let a1 = 1;',
    '    let b1 = 2;',
    '}',
    '',
    'fn dos() {',
    '    let c1 = 3;',
    '    ',
    '}',
  ].join('\n');
  const labels = labelsAt(text, 'let c1 = 3;\n    ');
  assert.ok(labels.includes('c1'), 'the local of the function the cursor is in');
  assert.ok(labels.includes('add'), 'the declarations of the file');
  assert.ok(!labels.includes('a1'), 'a local of another function');
  assert.ok(!labels.includes('b1'), 'a local of another function');
});

test('a local is a variable, and the global of the same name wins once', () => {
  const text = ['let global: int = 3;', 'fn main() {', '    let global = 4;', '    '].join('\n');
  const items = completionsAt(
    MODEL,
    text,
    after(text, 'let global = 4;\n    ').line,
    after(text, 'let global = 4;\n    ').character
  ).filter((item) => item.label === 'global');
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].detail, 'local');
});

test('a prefix filters without regard to case', () => {
  const text = SOURCE.replace('    let local', '    ca');
  assert.deepStrictEqual(labelsAt(text, '    ca'), ['Caja', 'case']);
});

test('a brace in a string or a comment does not open a scope', () => {
  const text = [
    'fn f() {',
    '    let s = "{";',
    '    let t = 1; // }',
    '}',
    'class Caja {',
    '    ancho: int;',
    '    ',
    '}',
  ].join('\n');
  const { line, character } = after(text, 'ancho: int;\n    ');
  const scopes = openScopes(text, line, character);
  assert.deepStrictEqual(scopes.map((scope) => scope.name), ['Caja']);
});

test('a half-written file still completes what it can', () => {
  const text = ['fn roto() {', '    if (x) {', '        '].join('\n');
  const labels = labelsAt(text, 'if (x) {\n        ');
  assert.ok(labels.includes('add'));
  assert.ok(labels.includes('Caja'));
});

test('a parameter list the model cannot read falls back to the bare call', () => {
  const model = parseDocsModel(
    JSON.stringify({
      declarations: [
        {
          kind: 'function',
          name: 'cargar',
          params: [{ name: 'destino', type: 'map<string, int>' }],
          returnType: 'void',
          line: 1,
          col: 1,
        },
      ],
    })
  );
  const [cargar] = completionsAt(model, '', 0, 0);
  assert.strictEqual(cargar.insertText, 'cargar()');
});

test('a private name is not offered', () => {
  const model = parseDocsModel(
    JSON.stringify({
      declarations: [
        { kind: 'function', name: '$builder', params: [], returnType: '', line: 1, col: 1 },
        { kind: 'function', name: '__oskel_hidden', params: [], returnType: '', line: 2, col: 1 },
        { kind: 'function', name: 'visible', params: [], returnType: '', line: 3, col: 1 },
      ],
    })
  );
  const labels = completionsAt(model, '', 0, 0).map((item) => item.label);
  assert.ok(labels.includes('visible'));
  assert.ok(!labels.includes('$builder'));
  assert.ok(!labels.includes('__oskel_hidden'));
});

test('a top-level let is the model variable, not a local of a function', () => {
  const text = ['let global: int = 3;', ''].join('\n');
  const items = completionsAt(MODEL, text, 1, 0).filter((item) => item.label === 'global');
  assert.strictEqual(items.length, 1, 'a top-level name is offered once');
  assert.strictEqual(items[0].detail, 'let: int', 'with the type the compiler printed');
});

test('the words of the language come from the grammar, classified by their scope', () => {
  const kind = (label) => vocabulary().find((word) => word.name === label).kind;
  assert.strictEqual(kind('case'), 'keyword', 'keyword.control');
  assert.strictEqual(kind('const'), 'keyword', 'storage.type');
  assert.strictEqual(kind('int'), 'type', 'support.type.primitive');
  assert.strictEqual(kind('true'), 'constant', 'constant.language');
  assert.strictEqual(kind('len'), 'builtin', 'support.function.builtin');
  assert.strictEqual(kind('self'), 'keyword', 'variable.language.self');
  assert.ok(kind('randomBytes'), 'a builtin the grammar gained last keeps arriving here');
});

test('a file the compiler has not seen still completes the words of the language', () => {
  const labels = completionsAt([], '', 0, 0).map((item) => item.label);
  assert.ok(labels.includes('int'), 'a primitive type');
  assert.ok(labels.includes('len'), 'a builtin');
  assert.ok(labels.includes('true'), 'a constant');
  assert.ok(labels.includes('case'), 'a keyword no snippet expands');
  assert.ok(!labels.includes('fn'), 'the snippet already writes `fn`');
  assert.ok(!labels.includes('for'), 'the snippet already writes `for`');
  assert.ok(!labels.includes('print'), 'the snippet already writes `print`');
});

test('a declaration wins over a word of the language with the same name', () => {
  const model = parseDocsModel(
    JSON.stringify({
      declarations: [{ kind: 'function', name: 'len', params: [], returnType: 'int', line: 1, col: 1 }],
    })
  );
  const items = completionsAt(model, '', 0, 0).filter((item) => item.label === 'len');
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].kind, 'function');
  assert.strictEqual(items[0].insertText, 'len()');
});

test('self is a name only where a type is open', () => {
  const inside = ['class Caja {', '    ancho: int;', '    '].join('\n');
  assert.ok(labelsAt(inside, 'ancho: int;\n    ').includes('self'));
  assert.ok(!completionsAt([], 'let x = 1;\n', 1, 0).some((item) => item.label === 'self'));
});

test('the names in scope sort before the words of the language', () => {
  const items = completionsAt(MODEL, '', 0, 0);
  const sortOf = (label) => items.find((item) => item.label === label).sortText;
  assert.ok(sortOf('add') < sortOf('Caja'), 'a function before a type of the file');
  assert.ok(sortOf('Caja') < sortOf('len'), 'a declaration before a builtin');
  assert.ok(sortOf('len') < sortOf('case'), 'a builtin before a keyword');
});
