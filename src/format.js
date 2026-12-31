'use strict';

// Formats a document with the engine's own formatter. `oskel fmt -` reads a
// program from standard input and writes the canonical layout to standard
// output, so the editor pipes the buffer through it: no temporary file, nothing
// written into the user's tree, and the result is the layout `oskel fmt -w`
// would have produced.
//
// No `vscode` import, so `node --test` covers it and the extension owns only the
// `TextEdit` built from the answer.

const { execFile } = require('child_process');

// One file's layout. A run that takes this long is a hang, and a formatting
// request must not keep the editor waiting on it.
const FORMAT_TIMEOUT_MS = 15000;

// Resolves with the formatted text; rejects with a message fit for the user
// when the binary is missing, refuses the input or runs too long.
function runFormatter(binary, text) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      ['fmt', '-'],
      { timeout: FORMAT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          if (error.code === 'ENOENT') {
            reject(new Error(`cannot run '${binary}'`));
            return;
          }
          if (error.killed) {
            reject(
              new Error(`oskel fmt did not finish within ${FORMAT_TIMEOUT_MS / 1000} seconds`)
            );
            return;
          }
          const first = String(stderr || '').trim().split('\n')[0];
          reject(new Error(first || error.message));
          return;
        }
        resolve(stdout);
      }
    );
    // A binary that dies before reading its input closes the pipe under us; the
    // callback above already reports why, and an EPIPE here would be a second,
    // louder report of the same failure.
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

// `oskel fmt` writes `\n` whatever it was given. A document that uses CRLF
// keeps its endings, or one format would rewrite every line of the file and
// bury the layout change in a whole-file diff.
function matchEol(text, formatted) {
  if (!text.includes('\r\n')) return formatted;
  return formatted.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
}

// The formatter reprints the whole program, so the edit covers the whole
// document: expressing its decisions as a smaller edit would mean
// reimplementing them. An unchanged program yields no edit at all, which keeps
// the cursor, the selection and the undo stack untouched.
function wholeDocumentEdit(text, formatted) {
  if (formatted === text) return null;
  const lines = text.split('\n');
  return {
    startLine: 0,
    startCharacter: 0,
    endLine: lines.length - 1,
    endCharacter: lines[lines.length - 1].length,
    text: formatted,
  };
}

module.exports = { FORMAT_TIMEOUT_MS, runFormatter, matchEol, wholeDocumentEdit };
