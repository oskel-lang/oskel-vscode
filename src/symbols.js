'use strict';

// The outline comes from the compiler, not from a parser of our own:
// `oskel --docs-json` prints the declarations it parsed with the line and
// column each one starts at, so the tree the editor shows cannot disagree with
// the program the engine accepts. A file that does not parse still yields the
// declarations that did, which is what an outline of a half-written file should
// show.
//
// Positions are converted to 0-based here, the way the editor counts, so the
// provider is a mapping and nothing else. Each node also carries `code`, the
// declaration written the way it would be typed, and the `///` comment above it,
// which is what the hover shows.

const path = require('path');
const { execFile } = require('child_process');

const DOCS_TIMEOUT_MS = 10_000;

function signature(params, returnType) {
  const list = (params || []).map((param) => {
    const type = param.type ? `: ${param.type}` : '';
    const variadic = param.variadic ? '...' : '';
    return `${param.name}${variadic}${type}`;
  });
  return `(${list.join(', ')}): ${returnType || 'void'}`;
}

function functionNode(declaration, kind) {
  const detail = signature(declaration.params, declaration.returnType);
  return {
    name: declaration.name,
    kind,
    detail,
    code: `fn ${declaration.name}${detail}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: [],
  };
}

function variableNode(declaration) {
  const binding = declaration.binding || 'let';
  const type = declaration.type ? `: ${declaration.type}` : '';
  return {
    name: declaration.name,
    kind: 'variable',
    detail: `${binding}${type}`,
    code: `${binding} ${declaration.name}${type}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: [],
  };
}

function classNode(declaration) {
  const inherits = [];
  if (declaration.extends) inherits.push(`extends ${declaration.extends}`);
  if (declaration.implements && declaration.implements.length) {
    inherits.push(`implements ${declaration.implements.join(', ')}`);
  }
  const fields = (declaration.fields || []).map((field) => ({
    name: field.name,
    kind: 'field',
    detail: field.type || '',
    code: `${field.name}: ${field.type || 'any'}`,
    doc: field.doc || '',
    line: field.line - 1,
    character: field.col - 1,
    children: [],
  }));
  const methods = (declaration.methods || []).map((method) =>
    functionNode(method, 'method')
  );
  const detail = inherits.join(' ');
  return {
    name: declaration.name,
    kind: 'class',
    detail,
    code: `class ${declaration.name}${detail ? ' ' + detail : ''}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: [...fields, ...methods],
  };
}

function structNode(declaration) {
  const typeParams = (declaration.typeParams || []).length
    ? `<${declaration.typeParams.join(', ')}>`
    : '';
  const fields = (declaration.fields || []).map((field) => ({
    name: field.name,
    kind: 'field',
    detail: field.type || '',
    code: `${field.name}: ${field.type || 'any'}`,
    doc: field.doc || '',
    line: field.line - 1,
    character: field.col - 1,
    children: [],
  }));
  return {
    name: declaration.name,
    kind: 'struct',
    detail: typeParams,
    code: `struct ${declaration.name}${typeParams}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: fields,
  };
}

function enumNode(declaration) {
  const members = (declaration.members || []).map((member) => ({
    name: member.name,
    kind: 'enumMember',
    detail: `= ${member.value}`,
    code: `${member.name} = ${member.value}`,
    doc: member.doc || '',
    line: member.line - 1,
    character: member.col - 1,
    children: [],
  }));
  return {
    name: declaration.name,
    kind: 'enum',
    detail: '',
    code: `enum ${declaration.name}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: members,
  };
}

function interfaceNode(declaration) {
  const methods = (declaration.methods || []).map((method) =>
    functionNode(method, 'method')
  );
  return {
    name: declaration.name,
    kind: 'interface',
    detail: '',
    code: `interface ${declaration.name}`,
    doc: declaration.doc || '',
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: methods,
  };
}

function toNode(declaration) {
  switch (declaration.kind) {
    case 'class':
      return classNode(declaration);
    case 'enum':
      return enumNode(declaration);
    case 'struct':
      return structNode(declaration);
    case 'interface':
      return interfaceNode(declaration);
    case 'function':
      return functionNode(declaration, 'function');
    case 'variable':
      return variableNode(declaration);
    default:
      return null;
  }
}

// A model this file does not understand is not an error: a newer engine may add
// a declaration kind, and the outline shows what it can.
function parseDocsModel(text) {
  let model;
  try {
    model = JSON.parse(text);
  } catch (error) {
    return [];
  }
  if (!model || !Array.isArray(model.declarations)) return [];
  return model.declarations
    .map(toNode)
    .filter((node) => node !== null && node.name);
}

function readDocsModel(binary, file) {
  return new Promise((resolve) => {
    execFile(
      binary,
      ['--docs-json', file],
      { cwd: path.dirname(file), timeout: DOCS_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }
        resolve(parseDocsModel(stdout || ''));
      }
    );
  });
}

// The word the cursor is on, with the span it covers. Hovering a name is the
// only way to ask "what is this?", and the model's columns are not reliable
// enough to answer it: some declarations start at their keyword, some at their
// name, so the editor's own word is what gets matched.
function wordAt(text, line, character) {
  const source = (text || '').split('\n')[line];
  if (!source) return { word: '', start: 0, end: 0 };
  const isWord = (letter) => /[A-Za-z0-9_]/.test(letter || '');
  let start = Math.min(character, source.length);
  while (start > 0 && isWord(source[start - 1])) start -= 1;
  let end = start;
  while (end < source.length && isWord(source[end])) end += 1;
  return { word: source.slice(start, end), start, end };
}

// Declarations nested in a class, an interface or an enum are searched too: the
// word under the cursor is what identifies the node, so a member and its parent
// on one line (`enum Color { Rojo }`) cannot be confused.
function findDeclarationAt(symbols, line, word) {
  if (!word) return null;
  for (const node of symbols || []) {
    if (node.line === line && node.name === word) return node;
    const found = findDeclarationAt(node.children, line, word);
    if (found) return found;
  }
  return null;
}

module.exports = {
  DOCS_TIMEOUT_MS,
  findDeclarationAt,
  parseDocsModel,
  readDocsModel,
  wordAt,
};
