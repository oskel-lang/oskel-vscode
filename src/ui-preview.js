'use strict';

// Turns the `--dump` document a UI program prints into a preview a webview can
// paint: the display list as SVG, the widget tree as rows and the selected
// node's properties.
//
// The dump is the program's own output (`std.ui.commands` and `std.ui.describe`
// over the laid-out tree), so the preview shows the geometry the file lays out
// instead of a layout the extension guesses. Everything here takes strings in
// and answers strings, which is what lets `node --test` cover it without an
// editor.

/** Parses the dump, rejecting a document a preview cannot paint. */
function parseDump(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw new Error(`the dump is not JSON: ${error.message}`);
  }
  if (!doc || typeof doc !== 'object') {
    throw new Error('the dump is not an object');
  }
  if (!Number.isFinite(doc.width) || !Number.isFinite(doc.height)) {
    throw new Error('the dump has no viewport');
  }
  if (!Array.isArray(doc.commands)) {
    throw new Error('the dump has no commands array');
  }
  return {
    width: doc.width,
    height: doc.height,
    background: Number.isFinite(doc.background) ? doc.background : 0xff000000,
    commands: doc.commands,
    tree: doc.tree || null,
  };
}

/** `#RRGGBB` and its alpha for a color the dump stores as ARGB. */
function colorOf(argb) {
  const value = argb >>> 0;
  const rgb = (value & 0xffffff).toString(16).padStart(6, '0');
  return { fill: `#${rgb}`, opacity: ((value >>> 24) & 0xff) / 255 };
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The deepest node whose frame contains the point, or `null`. */
function hitTest(node, x, y) {
  if (!node || !contains(node, x, y)) return null;
  const children = node.children || [];
  for (let i = children.length - 1; i >= 0; i--) {
    const hit = hitTest(children[i], x, y);
    if (hit) return hit;
  }
  return node;
}

function contains(node, x, y) {
  return x >= node.x && x < node.x + node.w && y >= node.y && y < node.y + node.h;
}

/** Resolves a `0.2.1` child path from the tree's root. */
function nodeAtPath(dump, path) {
  if (!dump || !dump.tree) return null;
  const parts = String(path).split('.').filter((part) => part !== '');
  let node = dump.tree;
  for (const part of parts) {
    const index = Number(part);
    const children = node.children || [];
    if (!Number.isInteger(index) || index < 0 || index >= children.length) return null;
    node = children[index];
  }
  return node;
}

/** The path that names `node` in the tree, or `null` when it is not there. */
function pathOf(root, node) {
  const walk = (current, prefix) => {
    if (current === node) return prefix;
    const children = current.children || [];
    for (let i = 0; i < children.length; i++) {
      const found = walk(children[i], prefix === '' ? String(i) : `${prefix}.${i}`);
      if (found !== null) return found;
    }
    return null;
  };
  return root ? walk(root, '') : null;
}

/**
 * The commands that paint a node: the ones drawn over exactly its frame, plus
 * -- for a leaf -- the text that starts inside it, because a text command's box
 * is the line's advance rather than the widget's frame and a label is inset in
 * the box it sits on.
 */
function paintOf(node, commands) {
  const leaf = !node.children || node.children.length === 0;
  return commands.filter((command) => {
    const sameFrame = command.x === node.x && command.y === node.y
      && command.w === node.w && command.h === node.h;
    const innerText = leaf && command.kind === 'text' && command.text
      && contains(node, command.x, command.y);
    return sameFrame || innerText;
  });
}

/** A plain-text property sheet for one node, as the inspector shows it. */
function inspector(node, commands) {
  if (!node) return 'Select a widget.';
  const lines = [node.kind];
  lines.push(`frame  ${node.x}, ${node.y}  ${node.w} x ${node.h}`);
  const children = node.children || [];
  if (children.length > 0) {
    lines.push(`children  ${children.length}`);
  }
  const paint = paintOf(node, commands);
  if (paint.length > 0) {
    lines.push('', 'paint');
    for (const command of paint) {
      let line = `  ${command.kind} ${command.x},${command.y} ${command.w}x${command.h}`;
      if (command.text) line += `  "${command.text}"`;
      if (command.size > 0) line += `  ${command.size}px`;
      line += `  ${colorOf(command.color).fill}`;
      lines.push(line);
    }
  }
  return lines.join('\n');
}

/** The display list as the inner markup of an SVG with `viewBox="0 0 w h"`. */
function renderSvg(dump, selected) {
  const parts = [];
  const background = colorOf(dump.background);
  parts.push(`<rect x="0" y="0" width="${dump.width}" height="${dump.height}" fill="${background.fill}" fill-opacity="${background.opacity}"/>`);

  const defs = [];
  const open = [];
  let clips = 0;
  for (const command of dump.commands) {
    const color = colorOf(command.color);
    switch (command.kind) {
      case 'rect':
        if (command.radius > 0) {
          parts.push(`<rect x="${command.x}" y="${command.y}" width="${command.w}" height="${command.h}" rx="${command.radius}" fill="${color.fill}" fill-opacity="${color.opacity}"/>`);
        } else {
          parts.push(`<rect x="${command.x}" y="${command.y}" width="${command.w}" height="${command.h}" fill="${color.fill}" fill-opacity="${color.opacity}"/>`);
        }
        break;
      case 'text': {
        const size = command.size > 0 ? command.size : 14;
        const family = command.family ? escapeXml(command.family) : 'sans-serif';
        // The dump's y is the line's top; an SVG text y is the baseline.
        const baseline = command.y + size;
        parts.push(`<text x="${command.x}" y="${baseline}" font-size="${size}" font-family="${family}" fill="${color.fill}" fill-opacity="${color.opacity}">${escapeXml(command.text || '')}</text>`);
        break;
      }
      case 'clip': {
        const id = `c${clips++}`;
        defs.push(`<clipPath id="${id}"><rect x="${command.x}" y="${command.y}" width="${command.w}" height="${command.h}"/></clipPath>`);
        parts.push(`<g clip-path="url(#${id})">`);
        open.push(id);
        break;
      }
      case 'clipEnd':
        if (open.length > 0) {
          parts.push('</g>');
          open.pop();
        }
        break;
      case 'image':
        parts.push(`<rect x="${command.x}" y="${command.y}" width="${command.w}" height="${command.h}" fill="#ffffff" fill-opacity="0.25" stroke="#ffffff" stroke-opacity="0.5" stroke-dasharray="4 3"/>`);
        break;
      case 'focus':
        parts.push(`<rect x="${command.x}" y="${command.y}" width="${command.w}" height="${command.h}" fill="none" stroke="${color.fill}" stroke-width="1"/>`);
        break;
      default:
        break;
    }
  }
  while (open.length > 0) {
    parts.push('</g>');
    open.pop();
  }
  if (selected) {
    parts.push(`<rect x="${selected.x}" y="${selected.y}" width="${selected.w}" height="${selected.h}" fill="#2d7ff9" fill-opacity="0.25" stroke="#2d7ff9" stroke-width="2"/>`);
  }
  const head = defs.length > 0 ? `<defs>${defs.join('')}</defs>` : '';
  return head + parts.join('');
}

/** The tree as a flat list of rows, in the order the preview paints them. */
function treeRows(tree) {
  const rows = [];
  const walk = (node, path, depth) => {
    rows.push({ node, path, depth });
    const children = node.children || [];
    children.forEach((child, index) => {
      walk(child, path === '' ? String(index) : `${path}.${index}`, depth + 1);
    });
  };
  if (tree) walk(tree, '', 0);
  return rows;
}

/**
 * The widget tree as indented rows, with the selected one marked.
 *
 * The rows are a `tree` of `treeitem`s rather than a list of clickable divs: the
 * pane is read and driven with a keyboard too, and a row that only answers a
 * mouse is a widget a screen reader cannot reach. One row holds the tab stop --
 * the selected one, or the first when nothing is selected -- and the arrow keys
 * move between them, which is the roving `tabindex` the tree pattern asks for.
 */
function renderTree(dump, selected) {
  if (!dump || !dump.tree) {
    return '<div class="row muted" role="none">the program printed no tree</div>';
  }
  const rows = treeRows(dump.tree);
  const selectedIndex = rows.findIndex((row) => row.node === selected);
  const stop = selectedIndex === -1 ? 0 : selectedIndex;
  return rows
    .map((row, index) => {
      const mark = row.node === selected ? ' sel' : '';
      const indent = 6 + row.depth * 14;
      return `<div class="row${mark}" role="treeitem" aria-level="${row.depth + 1}" aria-selected="${row.node === selected}" tabindex="${index === stop ? 0 : -1}" data-path="${row.path}" style="padding-left:${indent}px">${escapeXml(row.node.kind)}  ${row.node.w} x ${row.node.h}</div>`;
    })
    .join('');
}

/**
 * The script a pane uses to drive its tree: a click or `Enter` selects a row,
 * the arrow keys and `Home`/`End` move between them, and a re-render keeps the
 * focus where it was. The page it lands in has a `#tree` and a `post(message)`.
 */
function treeScript() {
  return `  const tree = document.getElementById('tree');
  const treeItems = () => Array.from(tree.querySelectorAll('[role="treeitem"]'));
  const moveTo = (item) => {
    treeItems().forEach((other) => { other.tabIndex = other === item ? 0 : -1; });
    item.focus();
  };
  tree.addEventListener('click', (event) => {
    const row = event.target.closest('[data-path]');
    if (row) post({ type: 'selectPath', path: row.dataset.path });
  });
  tree.addEventListener('keydown', (event) => {
    const current = event.target.closest('[role="treeitem"]');
    if (!current) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      post({ type: 'selectPath', path: current.dataset.path });
      return;
    }
    const all = treeItems();
    const at = all.indexOf(current);
    let next = null;
    if (event.key === 'ArrowDown') next = all[Math.min(at + 1, all.length - 1)];
    else if (event.key === 'ArrowUp') next = all[Math.max(at - 1, 0)];
    else if (event.key === 'Home') next = all[0];
    else if (event.key === 'End') next = all[all.length - 1];
    if (!next) return;
    event.preventDefault();
    moveTo(next);
  });
  // Replacing the rows throws the focused element away, and a keyboard user who
  // selects a widget would otherwise land back at the top of the page.
  const swapTree = (html) => {
    const focused = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.path
      : undefined;
    tree.innerHTML = html;
    if (focused !== undefined) {
      const row = tree.querySelector('[data-path="' + focused + '"]');
      if (row) row.focus();
    }
  };`;
}

/**
 * The whole webview body. The first paint carries the display list; a click
 * asks the extension to answer `render` with the new SVG, tree and inspector,
 * which the page swaps in without reloading -- so the scroll position and the
 * panel stay where the user left them.
 */
function renderHtml(dump, selected, options) {
  const nonce = (options && options.nonce) || '';
  const svg = renderSvg(dump, selected);
  const tree = renderTree(dump, selected);
  const sheet = inspector(selected, dump.commands);
  const width = dump.width;
  const height = dump.height;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { margin: 0; display: flex; font: 12px system-ui, sans-serif; background: #1e1e1e; color: #ddd; }
  #svgwrap { flex: 1; overflow: auto; padding: 8px; }
  #svg { background: #111; max-width: 100%; height: auto; }
  #side { width: 320px; border-left: 1px solid #333; display: flex; flex-direction: column; }
  #tree { flex: 1; overflow: auto; padding: 4px 0; }
  .row { padding: 2px 6px; cursor: pointer; white-space: nowrap; }
  .row:hover { background: #2a2d2e; }
  .row.sel { background: #094771; }
  .row:focus-visible { outline: 1px solid #7fb2ff; outline-offset: -1px; }
  .muted { color: #888; }
  #inspector { margin: 0; padding: 8px; border-top: 1px solid #333; white-space: pre; font: 12px monospace; color: #ccc; }
</style>
</head>
<body>
<div id="svgwrap"><svg id="svg" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="The program's window, ${width} by ${height} pixels" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${svg}</svg></div>
<div id="side"><div id="tree" role="tree" aria-label="Widget tree">${tree}</div><pre id="inspector" role="region" aria-label="Selected widget" aria-live="polite" aria-atomic="true">${escapeXml(sheet)}</pre></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const post = (message) => vscode.postMessage(message);
  const WIDTH = ${width};
  const HEIGHT = ${height};
  document.getElementById('svgwrap').addEventListener('click', (event) => {
    const svg = document.getElementById('svg');
    if (!svg || !svg.contains(event.target)) return;
    const box = svg.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const x = Math.round((event.clientX - box.left) * WIDTH / box.width);
    const y = Math.round((event.clientY - box.top) * HEIGHT / box.height);
    vscode.postMessage({ type: 'select', x, y });
  });
${treeScript()}
  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'render') return;
    document.getElementById('svg').innerHTML = message.svg;
    swapTree(message.tree);
    document.getElementById('inspector').textContent = message.inspector;
  });
</script>
</body>
</html>`;
}

module.exports = {
  parseDump,
  treeRows,
  treeScript,
  colorOf,
  escapeXml,
  hitTest,
  nodeAtPath,
  pathOf,
  paintOf,
  inspector,
  renderSvg,
  renderTree,
  renderHtml,
};
