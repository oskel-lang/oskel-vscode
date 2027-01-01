#!/usr/bin/env node
'use strict';

// A stand-in for `oskel-lsp` that speaks just enough of the protocol for the
// handover to be testable: initialize, completion, hover, shutdown. Its answers
// carry a name no compiler would produce, so a test can tell whose reply it is
// looking at -- the server's or the extension's own provider.

let buffer = Buffer.alloc(0);

function send(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function handle(message) {
  switch (message.method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          serverInfo: { name: 'fake-oskel-lsp' },
          capabilities: {
            completionProvider: { triggerCharacters: ['.', '@'] },
            hoverProvider: true,
          },
        },
      });
      return;
    case 'textDocument/completion':
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          isIncomplete: false,
          items: [{ label: 'desdeElServidor', kind: 3, detail: 'fn desdeElServidor(): int' }],
        },
      });
      return;
    case 'textDocument/hover':
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { contents: { kind: 'markdown', value: 'del servidor' } },
      });
      return;
    case 'shutdown':
      send({ jsonrpc: '2.0', id: message.id, result: null });
      return;
    case 'exit':
      process.exit(0);
      return;
    default:
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: null });
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;
    const match = /content-length:\s*(\d+)/i.exec(buffer.slice(0, headerEnd).toString('ascii'));
    if (!match) {
      buffer = buffer.slice(headerEnd + 4);
      continue;
    }
    const start = headerEnd + 4;
    const length = Number(match[1]);
    if (buffer.length < start + length) return;
    const body = buffer.slice(start, start + length).toString('utf8');
    buffer = buffer.slice(start + length);
    handle(JSON.parse(body));
  }
});
