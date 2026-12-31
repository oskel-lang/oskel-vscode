'use strict';

// The outline comes from the compiler, not from a parser of our own:
// `oskel --docs-json` prints the declarations it parsed with the line and
// column each one starts at, so the tree the editor shows cannot disagree with
// the program the engine accepts. A file that does not parse still yields the
// declarations that did, which is what an outline of a half-written file should
// show.
//
// Positions are converted to 0-based here, the way the editor counts, so the
// provider is a mapping and nothing else.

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
  return {
    name: declaration.name,
    kind,
    detail: signature(declaration.params, declaration.returnType),
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: [],
  };
}

function variableNode(declaration) {
  const type = declaration.type ? `: ${declaration.type}` : '';
  return {
    name: declaration.name,
    kind: 'variable',
    detail: `${declaration.binding || 'let'}${type}`,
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
    line: field.line - 1,
    character: field.col - 1,
    children: [],
  }));
  const methods = (declaration.methods || []).map((method) =>
    functionNode(method, 'method')
  );
  return {
    name: declaration.name,
    kind: 'class',
    detail: inherits.join(' '),
    line: declaration.line - 1,
    character: declaration.col - 1,
    children: [...fields, ...methods],
  };
}

function enumNode(declaration) {
  const members = (declaration.members || []).map((member) => ({
    name: member.name,
    kind: 'enumMember',
    detail: `= ${member.value}`,
    line: member.line - 1,
    character: member.col - 1,
    children: [],
  }));
  return {
    name: declaration.name,
    kind: 'enum',
    detail: '',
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

module.exports = { DOCS_TIMEOUT_MS, parseDocsModel, readDocsModel };
