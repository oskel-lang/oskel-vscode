'use strict';

// A minimal stand-in for the `vscode` module, enough to load and drive
// `extension.js` under `node --test`.
//
// The extension imports `vscode`, which exists only inside a running editor, so
// it used to be syntax-checked and never executed — which is where its defects
// lived. This stub records what the extension publishes instead of rendering it,
// so a test can assert on the diagnostics the user would see.
//
// It deliberately implements only the surface `extension.js` uses. A new API
// call in the extension fails here with a TypeError rather than passing
// silently against an over-general fake.

const Module = require('node:module');

function makeVscode() {
  const state = {
    diagnostics: [],
    messages: [],
    commands: [],
    handlers: {},
    executedCommands: [],
    config: {},
    completionProviders: [],
    formattingProviders: [],
    hoverProviders: [],
    definitionProviders: [],
    renameProviders: [],
    signatureHelpProviders: [],
    panels: [],
    terminals: [],
    statusBarItems: [],
    collections: [],
    symbolProviders: [],
    workspaceFiles: [],
    findFiles: [],
    progress: [],
    cancelProgress: false,
  };

  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }

  class Range {
    constructor(startLine, startCharacter, endLine, endCharacter) {
      this.start = new Position(startLine, startCharacter);
      this.end = new Position(endLine, endCharacter);
    }
  }

  class DocumentSymbol {
    constructor(name, detail, kind, range, selectionRange) {
      this.name = name;
      this.detail = detail;
      this.kind = kind;
      this.range = range;
      this.selectionRange = selectionRange;
      this.children = [];
    }
  }

  class ThemeColor {
    constructor(id) {
      this.id = id;
    }
  }

  class Diagnostic {
    constructor(range, message, severity) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  }

  class TextEdit {
    constructor(range, newText) {
      this.range = range;
      this.newText = newText;
    }
  }

  // The formatting provider builds its edit with `TextEdit.replace`, not with
  // `new TextEdit`; the stub answers the factory the extension actually calls.
  TextEdit.replace = (range, newText) => new TextEdit(range, newText);

  class CompletionItem {
    constructor(label, kind) {
      this.label = label;
      this.kind = kind;
    }
  }

  class SnippetString {
    constructor(value) {
      this.value = value;
    }
  }

  class MarkdownString {
    constructor(value) {
      this.value = value;
      this.isTrusted = false;
    }
  }

  class Hover {
    constructor(contents, range) {
      this.contents = contents;
      this.range = range;
    }
  }

  class Location {
    constructor(uri, range) {
      this.uri = uri;
      this.range = range;
    }
  }

  class ParameterInformation {
    constructor(label) {
      this.label = label;
    }
  }

  class SignatureInformation {
    constructor(label, documentation) {
      this.label = label;
      this.documentation = documentation;
      this.parameters = [];
    }
  }

  class SignatureHelp {
    constructor() {
      this.signatures = [];
      this.activeSignature = 0;
      this.activeParameter = 0;
    }
  }

  class WorkspaceEdit {
    constructor() {
      this.edits = [];
    }

    replace(uri, range, newText) {
      this.edits.push({ uri, range, newText });
    }
  }

  const vscode = {
    Range,
    Diagnostic,
    DocumentSymbol,
    MarkdownString,
    TextEdit,
    CompletionItem,
    CompletionItemKind: {
      Text: 0,
      Method: 1,
      Function: 2,
      Constructor: 3,
      Field: 4,
      Variable: 5,
      Class: 6,
      Interface: 7,
      Module: 8,
      Property: 9,
      Unit: 10,
      Value: 11,
      Enum: 12,
      Keyword: 13,
      Snippet: 14,
      Color: 15,
      File: 16,
      Reference: 17,
      Folder: 18,
      EnumMember: 19,
      Constant: 20,
      Struct: 21,
      Event: 22,
      Operator: 23,
      TypeParameter: 24,
    },
    SnippetString,
    Hover,
    Location,
    WorkspaceEdit,
    ParameterInformation,
    SignatureInformation,
    SignatureHelp,
    Uri: {
      parse(value) {
        return { toString: () => value, fsPath: value };
      },
      file(value) {
        return { scheme: 'file', fsPath: value, toString: () => `file://${value}` };
      },
    },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    SymbolKind: {
      File: 0,
      Module: 1,
      Namespace: 2,
      Package: 3,
      Class: 4,
      Method: 5,
      Property: 6,
      Field: 7,
      Constructor: 8,
      Enum: 9,
      Interface: 10,
      Function: 11,
      Variable: 12,
      Constant: 13,
      EnumMember: 21,
      Struct: 22,
    },
    ThemeColor,
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    window: {
      activeTextEditor: undefined,
      showErrorMessage(message) {
        state.messages.push({ kind: 'error', message });
        return Promise.resolve(undefined);
      },
      showWarningMessage(message) {
        state.messages.push({ kind: 'warning', message });
        return Promise.resolve(undefined);
      },
      showInformationMessage(message) {
        state.messages.push({ kind: 'info', message });
        return Promise.resolve(undefined);
      },
      showTextDocument(document) {
        state.shown = document;
        return Promise.resolve(undefined);
      },
      createWebviewPanel(viewType, title, column, options) {
        const panel = {
          viewType,
          title,
          column,
          options,
          disposed: false,
          revealed: false,
          posted: [],
          handler: undefined,
          disposeHandlers: [],
          webview: {
            html: '',
            onDidReceiveMessage(fn) {
              panel.handler = fn;
              return { dispose() {} };
            },
            postMessage(message) {
              panel.posted.push(message);
              return Promise.resolve(true);
            },
          },
          reveal() {
            panel.revealed = true;
          },
          onDidDispose(fn) {
            panel.disposeHandlers.push(fn);
            return { dispose() {} };
          },
          dispose() {
            panel.disposed = true;
            for (const fn of panel.disposeHandlers) fn();
          },
        };
        state.panels.push(panel);
        return panel;
      },
      createStatusBarItem(alignment, priority) {
        const item = {
          alignment,
          priority,
          text: '',
          tooltip: '',
          command: undefined,
          backgroundColor: undefined,
          visible: false,
          disposed: false,
          show() {
            item.visible = true;
          },
          hide() {
            item.visible = false;
          },
          dispose() {
            item.disposed = true;
          },
        };
        state.statusBarItems.push(item);
        return item;
      },
      withProgress(options, task) {
        state.progress.push(options);
        const token = {
          isCancellationRequested: state.cancelProgress === true,
          onCancellationRequested: () => ({ dispose() {} }),
        };
        return Promise.resolve(task({ report() {} }, token));
      },
      onDidChangeActiveTextEditor(fn) {
        state.handlers.activeEditor = fn;
        return { dispose() {} };
      },
      createTerminal(options) {
        const terminal = {
          name: options && options.name,
          cwd: options && options.cwd,
          sent: [],
          shown: 0,
          disposed: false,
          show() {
            terminal.shown += 1;
          },
          sendText(text, addNewLine) {
            terminal.sent.push({ text, addNewLine });
          },
          dispose() {
            terminal.disposed = true;
          },
        };
        state.terminals.push(terminal);
        return terminal;
      },
      createOutputChannel() {
        return { append() {}, appendLine() {}, dispose() {} };
      },
    },
    workspace: {
      workspaceFolders: undefined,
      textDocuments: [],
      getConfiguration() {
        return { get: (key, fallback) => (key in state.config ? state.config[key] : fallback) };
      },
      onDidOpenTextDocument(fn) {
        state.handlers.open = fn;
        return { dispose() {} };
      },
      onDidChangeTextDocument(fn) {
        state.handlers.change = fn;
        return { dispose() {} };
      },
      onDidSaveTextDocument(fn) {
        state.handlers.save = fn;
        return { dispose() {} };
      },
      onDidCloseTextDocument(fn) {
        state.handlers.close = fn;
        return { dispose() {} };
      },
      onDidChangeConfiguration(fn) {
        state.handlers.config = fn;
        return { dispose() {} };
      },
      findFiles(include, exclude) {
        state.findFiles.push({ include, exclude });
        return Promise.resolve(
          state.workspaceFiles.map((file) => ({
            scheme: 'file',
            fsPath: file,
            toString: () => `file://${file}`,
          }))
        );
      },
      openTextDocument(file) {
        state.opened = file;
        return Promise.resolve({ uri: { fsPath: file }, getText: () => '' });
      },
    },
    languages: {
      createDiagnosticCollection() {
        // The log in `state.diagnostics` records every call; `entries` is what
        // `get` answers from, because the status bar reads the collection rather
        // than the last check.
        const entries = new Map();
        const collection = {
          set(uri, list) {
            entries.set(uri.toString(), list);
            state.diagnostics.push({ uri: uri.toString(), list });
          },
          delete(uri) {
            entries.delete(uri.toString());
            state.diagnostics.push({ uri: uri.toString(), list: [] });
          },
          clear() {
            entries.clear();
            state.diagnostics.push({ uri: '*', list: [] });
          },
          get(uri) {
            return entries.get(uri.toString());
          },
          dispose() {},
        };
        state.collections.push(collection);
        return collection;
      },
      registerDocumentSymbolProvider(selector, provider) {
        const registration = { selector, provider, disposed: false };
        state.symbolProviders.push(registration);
        return {
          dispose() {
            registration.disposed = true;
          },
        };
      },
      registerDocumentFormattingEditProvider(selector, provider) {
        const registration = { selector, provider, disposed: false };
        state.formattingProviders.push(registration);
        return {
          dispose() {
            registration.disposed = true;
          },
        };
      },
      registerCompletionItemProvider(selector, provider, ...triggers) {
        const registration = { selector, provider, triggers, disposed: false };
        state.completionProviders.push(registration);
        return {
          dispose() {
            registration.disposed = true;
          },
        };
      },
      registerHoverProvider(selector, provider) {
        const registration = { selector, provider, disposed: false };
        state.hoverProviders.push(registration);
        return {
          dispose() {
            registration.disposed = true;
          },
        };
      },
      registerDefinitionProvider(selector, provider) {
        state.definitionProviders.push({ selector, provider });
        return { dispose() {} };
      },
      registerRenameProvider(selector, provider) {
        state.renameProviders.push({ selector, provider });
        return { dispose() {} };
      },
      registerSignatureHelpProvider(selector, provider, ...triggers) {
        state.signatureHelpProviders.push({ selector, provider, triggers });
        return { dispose() {} };
      },
    },
    commands: {
      registerCommand(id, fn) {
        state.commands.push({ id, fn });
        return { dispose() {} };
      },
      executeCommand(id) {
        state.executedCommands.push(id);
        return Promise.resolve();
      },
    },
  };

  return { vscode, state };
}

// Loads `extension.js` with `vscode` replaced. The real `Module._load` is
// restored even if the require throws, or a later test would inherit the stub.
function loadExtension(vscode) {
  const original = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return vscode;
    return original.call(this, request, ...rest);
  };
  try {
    const entry = require.resolve('../../extension.js');
    delete require.cache[entry];
    return require(entry);
  } finally {
    Module._load = original;
  }
}

module.exports = { makeVscode, loadExtension };
