'use strict';

// The words of the language are read from the grammar, not listed here. The
// grammar is the copy of the compiler's vocabulary that
// `tests/check_vscode_grammar.cmake` keeps in step with the engine, so a keyword,
// type or builtin added to the lexer arrives here with it and this file cannot
// fall behind.
const grammar = require('../syntaxes/oskel.tmLanguage.json');
const snippets = require('../snippets/oskel.json');

const KINDS = {
  'keyword.control.oskl': 'keyword',
  'storage.type.oskl': 'keyword',
  'constant.language.oskl': 'constant',
  'support.type.primitive.oskl': 'type',
  'support.function.builtin.oskl': 'builtin',
  'variable.language.self.oskl': 'keyword',
};

// The words of a scope are the alternation of its pattern; `self` is a single
// word with no alternation, and `\b` is the only decoration that has to go.
function wordsOf(match) {
  const alternation = /\(\?:([^()]+)\)/.exec(match || '');
  const parts = alternation ? alternation[1].split('|') : [String(match || '').replace(/\\b/g, '')];
  return parts
    .map((word) => word.trim())
    .filter((word) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(word));
}

function walk(node, found) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, found);
    return found;
  }
  if (KINDS[node.name]) {
    // A word can be both a type and a builtin (`int`, `float`); the first scope
    // to claim it wins, and the grammar lists types before builtins.
    for (const word of wordsOf(node.match)) {
      if (!found.has(word)) found.set(word, KINDS[node.name]);
    }
  }
  for (const child of Object.values(node)) walk(child, found);
  return found;
}

// A snippet whose prefix is the word is the better offer: it writes the whole
// construct, so the bare keyword would only be a second entry with the same
// label.
const SNIPPET_PREFIXES = new Set(
  Object.values(snippets).flatMap((snippet) => [].concat(snippet.prefix || []))
);

const WORDS = walk(grammar, new Map());

function vocabulary() {
  const words = [];
  for (const [label, kind] of WORDS) {
    if (SNIPPET_PREFIXES.has(label)) continue;
    words.push({ name: label, kind, detail: kind });
  }
  return words;
}

module.exports = { WORDS, vocabulary };
