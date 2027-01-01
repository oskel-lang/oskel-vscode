# AGENTS.md — working on the VS Code extension

The language lives in [yasmramos/Oskel](https://github.com/yasmramos/Oskel);
this repository is the editor half. The engine's `AGENTS.md` is the reference
for the language itself; this file records what applies here.

## The grammar is checked against the compiler, not by eye

`tests/check_vscode_grammar.cmake` derives the keyword, type, builtin and
operator vocabulary from the engine's sources (`src/frontend/lexer.cpp`,
`src/frontend/ast.h`, `src/runtime/builtins.cpp`, `src/frontend/parser.cpp`) and
fails when `syntaxes/oskel.tmLanguage.json` misses a word or highlights syntax
the lexer never produces. It needs an engine checkout:

```sh
cmake -DROOT=. -DENGINE=./engine -P tests/check_vscode_grammar.cmake
```

A new keyword, type or builtin in the engine means a grammar entry here in the
same session. The workflow runs the check against the engine's `main` on every
push, on every pull request and once a night, so a language change that this
repository did not follow turns red here; it does not block the engine.

## Every snippet compiles

`tests/check_vscode_snippets.cmake` expands each snippet the way VS Code does
and compiles the result with the real `oskel -c`, wrapped in the context the
construct needs. A snippet that emits invalid Oskel fails here, which is the
only place it can fail: nobody types every snippet by hand.

## The diagnostic parser is pinned to the compiler's output

`tests/check_vscode_diagnostics.cmake` drives `src/diagnostics.js` with the real
stderr of `oskel -c` and `extension.js` through a `vscode` stub
(`test/support/vscode-stub.js`). The stub implements only the surface the
extension uses, so a new `vscode` call fails the test instead of passing against
an over-general fake.

The compiler counts its column in UTF-8 bytes and a VS Code `Range` counts
UTF-16 code units; `byteColumnToUtf16` is what keeps the squiggle on the token.
Do not "simplify" it back to a bare column.

## The server is the only provider while it runs

Formatting, completion and hover exist twice: `oskel-lsp` answers them for the
whole project, and the extension answers them itself for a user who has no
server. Starting the server disposes the built-in registrations, because two
providers of the same thing either make the editor ask which one to use or list
every name twice. `test/support/fake-lsp.js` is a stand-in server that speaks
enough of the protocol to prove that handover; it answers with a name no
compiler produces, so a test can tell whose reply it read.

## Icons

`icons/` is generated. The mark has one source of truth,
`assets/make-icons.py` in the engine; the workflow re-renders it and compares:

```sh
python3 engine/assets/make-icons.py --check --only vscode --vscode-dir ./icons
```

Never edit a PNG or an SVG by hand. A colour or geometry change is made in the
engine's generator, and the files here are regenerated from it.

## Releases

The extension numbers its own versions. `package.json` starts at `0.1.0` and is
the extension's version, not a copy of the engine's: the engine went to `0.8.0`
before this repository published anything, and copying that number said the
extension had seven releases it never had.

A `v*` tag runs `.github/workflows/release.yml`: it packages the `.vsix`,
attaches it to a GitHub release and, when the `VSCE_PAT` secret exists,
publishes the same file to the Visual Studio Marketplace. The Marketplace half
is **inactive on purpose** for now -- no publisher secret is configured -- so a
tag publishes a GitHub release and nothing else, and the README points at that
asset instead of at a listing that does not exist. Adding the secret turns the
step on without touching the workflow; the release must never depend on it.

## Delivery

- Branch from `main`; every finished change is a pull request against `main`.
- Commit messages: English, Conventional Commits, imperative summary.
- Author and committer are the repository owner
  (`yasmramos <yasmramos95@gmail.com>`). **No AI attribution** of any kind: no
  `Co-Authored-By` bot trailer, no "Generated with" line.
- Reply to the user in Spanish; every artifact in the repository (code,
  comments, docs, commit messages, PR text) stays in English.
- A change that alters the rendered UI (the designer, the preview) includes a
  screenshot or a short GIF in the PR body.
- `package.json` has no `dependencies` block: the extension ships as plain
  CommonJS and the only program it runs is the engine.
