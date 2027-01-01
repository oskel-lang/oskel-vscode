'use strict';

// The UI preview is the dump turned into something a webview paints: SVG for
// the display list, rows for the widget tree and a property sheet for the
// selection. A wrong hit test selects the wrong widget, and a wrong escape puts
// a program's text into the markup as code, so both are tested here.
//
// The end-to-end case runs the real compiler on the fixture when
// `OSKEL_BINARY` is set (by `tests/check_vscode_diagnostics.cmake`); without it
// the dump cases skip, because the compiler is not a dependency of a plain
// `node --test` run.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const ui = require('../src/ui-preview.js');

const BINARY = process.env.OSKEL_BINARY || '';
const skip = BINARY ? false : 'OSKEL_BINARY is not set; the compiler is not available';

// A tree shaped like the fixture's: a column with a text and a button.
function sampleTree() {
  return {
    kind: 'Column',
    x: 0,
    y: 0,
    w: 320,
    h: 200,
    children: [
      { kind: 'Text', x: 0, y: 0, w: 320, h: 36, children: [] },
      { kind: 'Button', x: 0, y: 87, w: 320, h: 35, children: [] },
    ],
  };
}

function sampleCommands() {
  return [
    { kind: 'text', x: 0, y: 26, w: 320, h: 36, color: 0xff000000, text: 'Hello', size: 26, radius: 0, family: '', fontFile: '' },
    { kind: 'rect', x: 0, y: 87, w: 320, h: 35, color: 0xff4a90d9, text: '', size: 0, radius: 6, family: '', fontFile: '' },
    { kind: 'text', x: 12, y: 111, w: 296, h: 14, color: 0xffffffff, text: 'Press', size: 14, radius: 0, family: '', fontFile: '' },
  ];
}

function sampleDump() {
  return {
    width: 320,
    height: 200,
    background: 0xff202020,
    commands: sampleCommands(),
    tree: sampleTree(),
  };
}

test('rejects a document a preview cannot paint', () => {
  assert.throws(() => ui.parseDump('not json'), /not JSON/);
  assert.throws(() => ui.parseDump('{"commands": []}'), /no viewport/);
  assert.throws(() => ui.parseDump('{"width": 1, "height": 1}'), /no commands/);
});

test('parses the viewport, the commands and the tree', () => {
  const dump = ui.parseDump(JSON.stringify(sampleDump()));
  assert.strictEqual(dump.width, 320);
  assert.strictEqual(dump.commands.length, 3);
  assert.strictEqual(dump.tree.kind, 'Column');
});

test('a dump without a tree parses with a null tree', () => {
  const dump = ui.parseDump(JSON.stringify({ width: 10, height: 10, commands: [] }));
  assert.strictEqual(dump.tree, null);
});

test('turns an ARGB color into a fill and its opacity', () => {
  assert.deepStrictEqual(ui.colorOf(0xff4a90d9), { fill: '#4a90d9', opacity: 1 });
  assert.deepStrictEqual(ui.colorOf(-1), { fill: '#ffffff', opacity: 1 });
  const half = ui.colorOf(0x80ff0000);
  assert.strictEqual(half.fill, '#ff0000');
  assert.ok(Math.abs(half.opacity - 0.502) < 0.01);
});

test('escapes the text a program draws', () => {
  assert.strictEqual(ui.escapeXml('<b>&"\'</b>'), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;');
});

test('hit-tests the deepest widget under the point', () => {
  const tree = sampleTree();
  assert.strictEqual(ui.hitTest(tree, 10, 100).kind, 'Button');
  assert.strictEqual(ui.hitTest(tree, 10, 10).kind, 'Text');
  assert.strictEqual(ui.hitTest(tree, 10, 60).kind, 'Column');
  assert.strictEqual(ui.hitTest(tree, -1, 10), null);
  assert.strictEqual(ui.hitTest(tree, 400, 10), null);
  assert.strictEqual(ui.hitTest(null, 0, 0), null);
});

test('a later sibling wins over an earlier one at the same point', () => {
  const tree = {
    kind: 'Column',
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    children: [
      { kind: 'A', x: 0, y: 0, w: 50, h: 50, children: [] },
      { kind: 'B', x: 0, y: 0, w: 50, h: 50, children: [] },
    ],
  };
  assert.strictEqual(ui.hitTest(tree, 10, 10).kind, 'B');
});

test('resolves a child path from the root', () => {
  const dump = sampleDump();
  assert.strictEqual(ui.nodeAtPath(dump, '').kind, 'Column');
  assert.strictEqual(ui.nodeAtPath(dump, '1').kind, 'Button');
  assert.strictEqual(ui.nodeAtPath(dump, '1.0'), null);
  assert.strictEqual(ui.nodeAtPath(dump, '9'), null);
  assert.strictEqual(ui.nodeAtPath({ tree: null }, ''), null);
});

test('names the path of a node', () => {
  const dump = sampleDump();
  assert.strictEqual(ui.pathOf(dump.tree, dump.tree), '');
  assert.strictEqual(ui.pathOf(dump.tree, dump.tree.children[1]), '1');
  assert.strictEqual(ui.pathOf(dump.tree, { kind: 'elsewhere' }), null);
});

test('a leaf owns the text that starts inside it', () => {
  const tree = sampleTree();
  const button = tree.children[1];
  const painted = ui.paintOf(button, sampleCommands());
  assert.strictEqual(painted.length, 2);
  assert.deepStrictEqual(painted.map((command) => command.kind), ['rect', 'text']);
  assert.strictEqual(painted[1].text, 'Press');
  // A container does not claim its children's labels.
  const column = ui.paintOf(tree, sampleCommands());
  assert.strictEqual(column.length, 0);
});

test('the inspector names the kind, the frame and the label', () => {
  const tree = sampleTree();
  const sheet = ui.inspector(tree.children[1], sampleCommands());
  assert.match(sheet, /^Button/);
  assert.match(sheet, /frame {2}0, 87 {2}320 x 35/);
  assert.match(sheet, /"Press"/);
  const container = ui.inspector(tree, sampleCommands());
  assert.match(container, /children {2}2/);
  assert.strictEqual(ui.inspector(null, sampleCommands()), 'Select a widget.');
});

test('the SVG carries the background, the commands and the selection', () => {
  const dump = sampleDump();
  const svg = ui.renderSvg(dump, dump.tree.children[1]);
  assert.match(svg, /<rect x="0" y="0" width="320" height="200" fill="#202020"/);
  assert.match(svg, /rx="6"/);
  assert.match(svg, />Hello</);
  assert.match(svg, />Press</);
  // The selection outline is the last element, over everything painted.
  assert.match(svg, /stroke="#2d7ff9" stroke-width="2"\/>$/);
  assert.doesNotMatch(svg, /undefined|NaN/);
});

test('the SVG escapes a program text that looks like markup', () => {
  const dump = sampleDump();
  dump.commands = [
    { kind: 'text', x: 0, y: 0, w: 10, h: 10, color: 0xffffffff, text: '<script>alert(1)</script>', size: 12, radius: 0, family: '', fontFile: '' },
  ];
  const svg = ui.renderSvg(dump, null);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /&lt;script&gt;/);
});

test('a clip opens a group that the matching clipEnd closes', () => {
  const dump = sampleDump();
  dump.commands = [
    { kind: 'clip', x: 0, y: 0, w: 10, h: 10, color: 0, text: '', size: 0, radius: 0, family: '', fontFile: '' },
    { kind: 'rect', x: 0, y: 0, w: 10, h: 10, color: 0xffffffff, text: '', size: 0, radius: 0, family: '', fontFile: '' },
    { kind: 'clipEnd', x: 0, y: 0, w: 0, h: 0, color: 0, text: '', size: 0, radius: 0, family: '', fontFile: '' },
  ];
  const svg = ui.renderSvg(dump, null);
  assert.match(svg, /<clipPath id="c0">/);
  assert.match(svg, /<g clip-path="url\(#c0\)">/);
  assert.strictEqual((svg.match(/<\/g>/g) || []).length, 1);
});

test('the tree marks the selected row and keeps its path', () => {
  const dump = sampleDump();
  const html = ui.renderTree(dump, dump.tree.children[1]);
  assert.match(html, /data-path="0"/);
  assert.match(html, /data-path="1"/);
  assert.match(html, /class="row sel"[^>]*data-path="1"/);
  assert.match(html, /Button {2}320 x 35/);
  assert.match(ui.renderTree({ tree: null }, null), /no tree/);
});

test('the rows are a tree a keyboard can walk', () => {
  const dump = sampleDump();
  const html = ui.renderTree(dump, null);
  const rows = html.match(/<div class="row[^>]*>/g);

  assert.strictEqual(rows.length, 3);
  for (const row of rows) {
    assert.match(row, /role="treeitem"/);
    assert.match(row, /aria-selected="(true|false)"/);
  }
  assert.match(rows[0], /aria-level="1"/);
  assert.match(rows[1], /aria-level="2"/);
  assert.match(rows[2], /aria-level="2"/);
  assert.strictEqual(
    rows.filter((row) => /tabindex="0"/.test(row)).length,
    1,
    'exactly one row holds the tab stop'
  );
  assert.match(rows[0], /tabindex="0"/, 'with nothing selected it is the first');
});

test('the selected row is the one that holds the tab stop', () => {
  const dump = sampleDump();
  const rows = ui.renderTree(dump, dump.tree.children[1]).match(/<div class="row[^>]*>/g);

  assert.match(rows[2], /aria-selected="true"/);
  assert.match(rows[2], /tabindex="0"/);
  assert.match(rows[0], /tabindex="-1"/);
  assert.match(rows[0], /aria-selected="false"/);
});

test('a tree with nothing to show is not a treeitem', () => {
  const html = ui.renderTree({ tree: null }, null);
  assert.doesNotMatch(html, /treeitem/);
  assert.match(html, /role="none"/);
});

test('the tree is flattened in paint order, with its depth', () => {
  const rows = ui.treeRows(sampleTree());

  assert.deepStrictEqual(
    rows.map((row) => [row.node.kind, row.path, row.depth]),
    [
      ['Column', '', 0],
      ['Text', '0', 1],
      ['Button', '1', 1],
    ]
  );
  assert.deepStrictEqual(ui.treeRows(null), []);
});

test('the page names what it paints and where the keyboard goes', () => {
  const html = ui.renderHtml(sampleDump(), null, { nonce: 'abc123' });

  assert.match(html, /<div id="tree" role="tree" aria-label="Widget tree">/);
  assert.match(html, /<svg id="svg"[^>]*role="img" aria-label="The program's window, 320 by 200 pixels"/);
  assert.match(html, /<pre id="inspector" role="region" aria-label="Selected widget" aria-live="polite"/);
  assert.match(html, /\.row:focus-visible \{ outline: 1px solid #7fb2ff/);
  assert.match(html, /event\.key === 'ArrowDown'/, 'the arrow keys move between rows');
  assert.match(html, /event\.key === 'Enter'/, 'Enter selects the focused row');
  assert.match(html, /row\.focus\(\)/, 'the focused row survives a re-render');
});

test('the page carries the CSP, the nonce and the click handlers', () => {
  const dump = sampleDump();
  const html = ui.renderHtml(dump, null, { nonce: 'abc123' });
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'nonce-abc123'/);
  assert.match(html, /<script nonce="abc123">/);
  assert.match(html, /viewBox="0 0 320 200"/);
  assert.match(html, /acquireVsCodeApi/);
  assert.match(html, /type: 'select'/);
  assert.match(html, /type: 'selectPath'/);
  assert.match(html, /Press/);
});

test('runs the fixture and paints what it prints', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oskel-ui-'));
  const file = path.join(dir, 'ui_preview.oskl');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'ui_preview.oskl'), file);
  const output = await new Promise((resolve, reject) => {
    execFile(BINARY, [file, '--dump'], { cwd: dir }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(stdout);
    });
  });
  const dump = ui.parseDump(output);
  assert.strictEqual(dump.width, 320);
  assert.strictEqual(dump.tree.kind, 'Column');
  assert.strictEqual(dump.tree.children.length, 3);
  const button = dump.tree.children[2];
  assert.strictEqual(button.kind, 'Button');
  assert.strictEqual(ui.hitTest(dump.tree, button.x + 1, button.y + 1), button);
  const html = ui.renderHtml(dump, button, { nonce: 'n' });
  assert.match(html, /Press/);
  assert.match(ui.inspector(button, dump.commands), /"Press"/);
  fs.rmSync(dir, { recursive: true, force: true });
});
