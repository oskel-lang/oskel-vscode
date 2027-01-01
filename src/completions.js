'use strict';

// Completion answers with what the compiler proved about this file -- the names
// it declares, the members of the type a dot follows, the locals of the function
// the cursor is in -- and with the words of the language, which come from the
// grammar rather than from a list here (see `words.js`).
//
// Positions are the editor's: 0-based line and character.

const { vocabulary } = require('./words.js');

const ANNOTATIONS = ['Deprecated', 'MustUse', 'Override', 'Public', 'Test'];

const TYPE_KINDS = ['class', 'struct', 'enum', 'interface'];

// Ties are broken by the label; the rank is what puts a local above a class and
// a field above a method, so the list reads in the order a user wants it.
const RANK = {
  field: 0,
  method: 0,
  enumMember: 0,
  variable: 1,
  function: 2,
  class: 3,
  struct: 3,
  enum: 3,
  interface: 3,
  annotation: 4,
  builtin: 4,
  constant: 4,
  type: 5,
  keyword: 6,
};

function isWordChar(character) {
  return /[A-Za-z0-9_]/.test(character || '');
}

function lineAt(text, line) {
  return (text || '').split('\n')[line] || '';
}

// The word to the left of the cursor, which is what the editor filters on. The
// text to the right is not part of it: a completion never eats what is already
// typed after the caret.
function prefixAt(text, line, character) {
  const source = lineAt(text, line);
  const end = Math.min(character, source.length);
  let start = end;
  while (start > 0 && isWordChar(source[start - 1])) start -= 1;
  return { word: source.slice(start, end), start, end };
}

// The name before the dot the cursor follows: `Caja.an` is `Caja`, `a.b.` is
// `b`, and a line without a dot before the cursor is no member access at all.
function receiverAt(text, line, character) {
  const source = lineAt(text, line);
  let index = Math.min(character, source.length);
  while (index > 0 && isWordChar(source[index - 1])) index -= 1;
  if (index === 0 || source[index - 1] !== '.') return '';
  const end = index - 1;
  index = end;
  while (index > 0 && isWordChar(source[index - 1])) index -= 1;
  return source.slice(index, end);
}

// A brace inside a string or a comment is not a block boundary.
function codeOnly(source) {
  let out = '';
  let quote = '';
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '/' && source[index + 1] === '/') break;
    out += character;
  }
  return out;
}

// The named scopes a position sits inside, outermost first. `class`, `struct`,
// `interface` and `fn` open one; a bare block is pushed unnamed so the braces
// stay balanced and a `}` closes the right thing.
function openScopes(text, line, character) {
  const lines = (text || '').split('\n');
  const stack = [];
  for (let index = 0; index <= line && index < lines.length; index += 1) {
    const last = index === line;
    const source = codeOnly(lines[index]).slice(0, last ? character : undefined);
    const declared = /^\s*(class|struct|interface|fn)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(source);
    let named = declared ? { kind: declared[1], name: declared[2], line: index } : null;
    for (const letter of source) {
      if (letter === '{') {
        stack.push(named || { kind: 'block', name: '', line: index });
        named = null;
      } else if (letter === '}') {
        stack.pop();
      }
    }
  }
  return stack;
}

function innermost(stack, kinds) {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (kinds.includes(stack[index].kind)) return stack[index].name;
  }
  return '';
}

// The line a scope of `kind` opens on, or -1 when the position is outside one.
function scopeLine(stack, kind) {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index].kind === kind) return stack[index].line;
  }
  return -1;
}

const BINDING = /\b(?:let|var|const)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const LOOP = /\bfor\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\b/g;

// `let`, `var`, `const` and a `for` loop's own name, from the line the enclosing
// function opens on to the cursor. A name from a different function would be a
// guess, so the range starts at the function, not at the file.
function localBindings(text, fromLine, toLine) {
  const lines = (text || '').split('\n');
  const names = [];
  for (let index = Math.max(0, fromLine); index <= toLine && index < lines.length; index += 1) {
    const source = codeOnly(lines[index]);
    for (const pattern of [BINDING, LOOP]) {
      pattern.lastIndex = 0;
      let match = pattern.exec(source);
      while (match !== null) {
        names.push(match[1]);
        match = pattern.exec(source);
      }
    }
  }
  return names;
}

function parameterNames(code) {
  const open = (code || '').indexOf('(');
  const close = (code || '').lastIndexOf(')');
  if (open < 0 || close <= open) return [];
  return code
    .slice(open + 1, close)
    .split(',')
    .map((param) => param.trim().split(':')[0].trim())
    .filter(Boolean);
}

// A call written the way it is typed: the name, then a tab stop per parameter.
// A parameter list this cannot read (a generic type with a comma in it) falls
// back to the bare call rather than to a broken snippet.
function callSnippet(name, code) {
  const params = parameterNames(code);
  if (params.length === 0) return `${name}()`;
  if (!params.every((param) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(param))) return `${name}()`;
  const stops = params.map((param, index) => `\${${index + 1}:${param}}`).join(', ');
  return `${name}(${stops})`;
}

function item(node) {
  return {
    label: node.name,
    kind: node.kind,
    detail: node.detail || '',
    code: node.code || node.name,
    doc: node.doc || '',
    insertText: '',
    sortText: '',
  };
}

function callable(node) {
  const completion = item(node);
  completion.insertText = callSnippet(node.name, node.code);
  return completion;
}

function declarationItem(node) {
  if (node.kind === 'function' || node.kind === 'method') return callable(node);
  return item(node);
}

function typeNode(model, name) {
  if (!name) return null;
  for (const node of model || []) {
    if (node.name === name && TYPE_KINDS.includes(node.kind)) return node;
  }
  return null;
}

function filter(items, prefix) {
  const wanted = (prefix || '').toLowerCase();
  const seen = new Set();
  const out = [];
  for (const candidate of items) {
    const label = candidate.label || '';
    if (!label || label.startsWith('$') || label.startsWith('__oskel')) continue;
    if (wanted && !label.toLowerCase().startsWith(wanted)) continue;
    if (seen.has(label)) continue;
    seen.add(label);
    const rank = RANK[candidate.kind] === undefined ? 5 : RANK[candidate.kind];
    candidate.sortText = `${rank}${label.toLowerCase()}`;
    out.push(candidate);
  }
  return out;
}

function membersOf(node, prefix) {
  return filter((node.children || []).map(declarationItem), prefix);
}

// The completions for a cursor position: the members of a receiver, the
// annotations after an `@`, or every name in scope.
function completionsAt(model, text, line, character) {
  const { word: prefix, start } = prefixAt(text, line, character);
  const receiver = receiverAt(text, line, character);
  if (receiver) {
    const scopes = openScopes(text, line, character);
    const name = receiver === 'self' ? innermost(scopes, TYPE_KINDS) : receiver;
    const node = typeNode(model, name);
    return node ? membersOf(node, prefix) : [];
  }

  const source = lineAt(text, line);
  if (start > 0 && source[start - 1] === '@') {
    const declared = (model || [])
      .filter((node) => node.kind === 'interface')
      .map((node) => ({ ...item(node), kind: 'annotation' }));
    const known = ANNOTATIONS.map((name) => ({
      ...item({ name, kind: 'annotation', detail: 'annotation', code: `@${name}` }),
    }));
    return filter([...known, ...declared], prefix);
  }

  const scopes = openScopes(text, line, character);
  const fnLine = scopeLine(scopes, 'fn');
  // Outside a function a `let` is a global, and the model already has it.
  const locals = (fnLine < 0 ? [] : localBindings(text, fnLine, line)).map((name) =>
    item({ name, kind: 'variable', detail: 'local', code: name })
  );
  const declarations = (model || []).map(declarationItem);
  // `self` is an identifier the compiler resolves inside a class, so it is only
  // a name in scope where one is open.
  const words = vocabulary()
    .filter((word) => word.name !== 'self' || innermost(scopes, TYPE_KINDS) !== '')
    .map(item);
  return filter([...locals, ...declarations, ...words], prefix);
}

module.exports = {
  completionsAt,
  openScopes,
  prefixAt,
  receiverAt,
};
