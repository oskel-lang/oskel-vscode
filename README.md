# Oskel for VS Code

Language support for the [Oskel](https://github.com/yasmramos/Oskel)
programming language (`.oskl`):
syntax highlighting, editor configuration, snippets, compiler diagnostics and
formatting.

This is a small, dependency-free extension: a language id, a TextMate grammar,
an editor configuration, a snippet file and one CommonJS file that runs the
compiler in check mode. No bundler and no runtime dependency; the only thing it
needs is the `oskel` binary, and only for diagnostics and formatting.

## What it highlights

- Keywords: `let`, `var`, `const`, `fn`, `struct`, `class`, `extends`, `super`,
  `interface`, `trait`, `implements`, `native`, `extern`, `import`, `if`, `else`,
  `while`, `do`, `for`, `in`, `switch`, `case`, `default`, `try`, `catch`,
  `defer`, `break`, `continue`, `return`.
- Constants: `true`, `false`, `nil`.
- Types: the primitive and FFI vocabulary (`int`, `float`, `double`, `string`,
  `bool`, `array`, `map`, `error`, `range`, `void`, `any`, `ptr`, `cstring`,
  `size_t`, the fixed-width integers, ...), the nullable marker `T?`, a user
  type in an annotation (`let p: Point`) and a struct literal or constructor
  call (`Point { x: 1 }`, `Point(3, 4)`).
- Numbers: integers, doubles, `f`/`F` floats, `_` separators and the `0x`/`0b`/
  `0o` prefixes.
- Strings with `\n`, `\t`, `\xNN`, `\uNNNN` escapes and `${ ... }`
  interpolation (the embedded expression is highlighted as Oskel).
- Comments: `//` and nestable `/* ... */`.
- Imports: `import std.math;`, `import a.b.*;`, `import a.b as m;` and
  `import { x, y } from a.b;`.
- `@MustUse`, `@Deprecated`, `extern "C" { fn ... }`, `extern fn ...;` and `native fn ...;`.
- Builtins (`print`, `len`, `sqrt`, `time`, `memSize`, `args`, ...) and calls.
- `self` inside a class method.
- Operators, including `**`, `??`, `?.`, `!!`, `..`, `..=`, `...`, `=>` and the
  compound assignments the language actually has.

Syntax the language does **not** have is deliberately not highlighted: Oskel has
no `===`, no `!==`, no `->`, and no `<<=`, `>>=`, `&=`, `|=` or `^=`.

## Diagnostics

Opening or saving an `.oskl` file runs the compiler in check mode (`oskel -c`)
and shows what it reports as editor diagnostics, so a type error is a squiggle
on the line that caused it instead of a message in a terminal:

```
bad.oskl:3:7: error: cannot assign 'string' to 'int' in 'x'
```

becomes an error at line 3, column 7, sourced as `oskel` in the Problems panel.
Warnings are shown as warnings (an unused `@MustUse` result, for example). A
check costs about 2 ms, so one per open and one per save is free.

The result also lands in the status bar, which reports the file you are looking
at and nothing else: `$(circle-outline) Oskel` until the file has been checked,
`$(check) Oskel` when it is clean, and `$(error) Oskel 2` in red (or
`$(warning) Oskel 1` in yellow) when it is not. Switching tabs switches the
count, so a stale number from another file is never on screen. Clicking the item
checks the active file.

*Oskel: Check workspace* runs the same check over every `.oskl` under the
folder in one pass, four at a time, with a progress notification, and reports
`Oskel: 42 files checked, 3 with problems.` at the end. The Problems panel then
holds the whole tree, so a change that broke a file nobody has open still shows
up. A file with unsaved changes is skipped: the compiler reads from disk, so the
only honest result for a buffer is the one its next save produces.

The check talks to the compiler directly: it already prints
`file:line:col: severity: message` and exits 65, which is everything a
diagnostic needs. Hover, completion, go-to-definition and rename come from the
engine's own language server, `oskel-lsp`, through *Oskel: Start Language
Server*. While the server runs it is the one that answers completion, hover and
formatting -- the extension's own providers are disposed -- because a second
provider of the same thing makes the editor list every name twice, or ask which
formatter to use. Without the server, the built-in providers are what the editor
uses, and the check is the rest of the surface.

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `oskel.check.enable` | `true` | Report diagnostics at all. |
| `oskel.check.onSave` | `true` | Check on every save. A file is also checked when it is opened; `oskel.check.enable` turns both off. |
| `oskel.check.path` | `""` | The compiler, for the check and the formatter. Empty means the `oskel` on `PATH`; a relative path is resolved against the first workspace folder. |
| `oskel.format.enable` | `true` | Format with `oskel fmt`, which is what `Format Document` and `editor.formatOnSave` run. |

### Commands

| Command | What it does |
| --- | --- |
| `Oskel: Check file` | Check the active file now. |
| `Oskel: Check workspace` | Check every `.oskl` in the folder and report the summary. |
| `Oskel: Run file` | Save the file and run it with `oskel` in a terminal. |
| `Oskel: Build file` | Save the file and compile it to a native binary with `oskel build`, in a terminal. |
| `Oskel: Preview UI` | Run the file with `--dump` and show its display list, its widget tree and an inspector in a webview. |
| `Oskel: Design UI` | Open the designer: a palette, the canvas the design lays out, the widget tree and **Export to Oskel**. |
| `Oskel: Clear diagnostics` | Clear the Problems panel for Oskel. |

### What the compiler cannot tell you

The check runs `oskel`, the development engine. `oskelc -c` is not a check: it
compiles the file to a `.oskc` image beside the source, so a save would write
into your tree. `oskel -c` runs the same front end and writes nothing.

An error inside an imported module is reported by the compiler under the *root*
file's name with the module's line and column, so the position can point past
the end of the file you have open. The diagnostic is clamped to a line that
exists and the message keeps the module's name (`in module 'std.math': ...`), so
nothing is lost except the exact column.

### UI preview

*Oskel: Preview UI* (editor popup, command palette) runs the file with `--dump`,
the convention every UI example follows, and paints what it prints:

- the display list (`std.ui.commands`) as SVG: the background, the rectangles,
  the rounded corners, the text and the clips, in the order the program paints
  them;
- the widget tree (`std.ui.describe`) as rows beside it;
- an inspector for the selected widget -- its kind, its frame, its child count
  and the commands it paints.

Clicking the canvas selects the deepest widget under the point (the last
sibling wins, because it is painted on top) and outlines it; clicking a tree row
selects the same widget. The geometry comes from the program's own layout, not
from a layout the extension guesses, so the preview cannot disagree with the
file. It is read-only: nothing is written back, and re-running the command is
how a change is seen.

The dump is the program's output, so the preview paints the rectangles and the
text the same way for any widget tree; it does not load images, and it
approximates the font with the platform's sans-serif.

Both the preview and the designer are usable without a mouse: the widget tree is
a `tree` of `treeitem`s, one row holds the tab stop (the selected one, or the
first), `Up`/`Down`/`Home`/`End` move between the rows, and `Enter` or `Space`
selects the focused one -- which is what a screen reader announces, with each
row's level and selection. The canvas is a labelled image (`role="img"`) because
the tree is its accessible counterpart, the inspector is a polite live region so
the properties of a new selection are read out, and the designer's status line is
a `role="status"`. Re-rendering the rows puts the focus back where it was, so
selecting a widget with the keyboard does not send the caret to the top of the
page.

![The widget tree with the keyboard focus on one row and the selected row below it](docs/preview-focus.png)

### UI designer

*Oskel: Design UI* opens a designer beside the file: a palette of widget kinds,
the canvas, the widget tree and a toolbar (`Label`, `Add`, `Delete`, `Up`,
`Down`, `Duplicate`, **Export to Oskel**).

Every edit writes the program `src/ui-design.js` generates, runs it with
`--dump` and paints what it printed -- so the canvas is the real `std.ui`
layout, not a second layout engine, and the exported file builds the same tree.
The palette covers seventeen leaves (`Text`, `Button`, `Checkbox`, `TextField`,
`Switch`, `Slider`, `ProgressBar`, `Link`, `Badge`, `Avatar`, `Divider`,
`Spinner`, `Chip`, `Alert`, `Skeleton`, `EmptyState`, `Spacer`) and four
containers (`Column`, `Row`, `Card`, `Panel`). A `Card` and a `Panel` hold one
child: `Add` replaces it, and `Delete` keeps it. The `Label` field renames the
selected text-bearing widget (Enter applies); `Add` appends the selected palette
kind to the selected container (or to its parent, when a leaf is selected);
`Delete` refuses the root and a single-child container's only child;
`Duplicate` inserts a deep copy after the selected widget. A click on the
canvas or a tree row selects the widget -- as does `Enter` on a focused row, with
the arrow keys moving between them -- and the inspector shows its kind, its
label, its state and the frame the program gave it. A click on a `Checkbox`,
`Switch` or `Chip` toggles it and a click on a `Slider` sets its value from the
pointer, so the canvas repaints through the generated program. The export
carries that state in `ui.signal` values and a `ui.effect` view: a callback
stores the new value, and the effect rebuilds the tree from `content()` and
lays it out again when the window loop flushes it.

**Export to Oskel** writes `<name>-ui.oskl` beside the source (then
`<name>-ui-2.oskl`, ...), so it never overwrites a file you edited, and opens
it. Nothing is written before the export, so a session can be abandoned without
touching the tree.

## Formatting

`Format Document` (`Shift+Alt+F`) runs the engine's own formatter, `oskel fmt`,
so the file comes back in the layout `oskel fmt -w` would have written, keeping
the line endings the file already uses. The
buffer goes in on standard input and the result replaces it, so a file with
unsaved edits is formatted as the editor shows it and nothing is written to disk
behind your back. `editor.formatOnSave` works too: turn it on and every save
leaves the file in the canonical layout.

The layout is the compiler's, not the extension's -- the same program the
`oskel fmt` command line runs -- so the editor cannot disagree with the tool.
Strings and comments are untouched; only the spacing, the indentation and the
line breaks change. A buffer that already is canonical produces no edit at all,
which keeps the cursor, the selection and the undo stack where they were.

`oskel.format.enable` turns the provider off. Starting *Oskel: Start Language
Server* hands formatting to `oskel-lsp` and disposes the built-in provider, so
the editor never has to ask which of two Oskel formatters to use. Completion and
hover go the same way: one provider each, and it is the server's.

## Running and building

*Oskel: Run file* and *Oskel: Build file* (editor popup, command palette) save
the file and type the command into a terminal, so the program's output is a
terminal the user can scroll and re-run instead of a message that disappears:

```sh
oskel app.oskl          # run it on the VM
oskel build app.oskl    # compile it to a native binary beside it
```

The terminal starts in the file's own directory and is reused per file, so a
second run appends to the terminal you already have. The file is saved first
because the engine reads the program from disk: an unsaved buffer would run the
previous version. A save that fails stops the run instead of executing the file
that is still on disk.

The commands use the compiler that `oskel.check.path` names, so a program with a
custom `oskel` only needs that setting.

## Outline and hover

The Outline view, the breadcrumbs, *Go to Symbol* and the hover on a name come
from the compiler:
`oskel --docs-json` prints the declarations it parsed with the line and column
each one starts at, and the extension turns that into the tree the editor shows.

```
Caja        class
  ancho     int
  area      (): int
Color       enum
  Rojo      = 0
  Verde     = 1
suma        (a: int, b: int): int
global      let: int
```

A class shows its fields and methods, a struct its fields, an enum its members
with their values, an interface its methods, and a function its signature.

Hovering a declared name shows the same information as a signature plus the
`///` comment above it:

```oskel
fn suma(a: int, b: int): int
```

Suma dos enteros.

The match is on the word under the cursor and the line it is on, not on the
model's column: the model points some declarations at their keyword (`fn`) and
others at their name, and the editor already knows which word the pointer is
over. Hovering a *use* of a name shows nothing, because the model describes
declarations and a second source of truth for the rest is what the language
server is for.

The engine reads the file from disk, so both are of what was last saved; the
answer is cached against the file's modification time, so typing does not spawn
the compiler and a save is what refreshes them. A file that does not parse has
no model at all -- `oskel --docs-json` prints the error instead of a partial
model -- so a broken save leaves the outline and the hover empty until it parses
again.

## Completion

Two places ask a question the editor cannot answer from the text alone, and both
are answered from the same model:

- **A type and a dot.** `Caja.` lists the fields and the methods the class
  declares, `Punto.` the fields of the struct, `Color.` the members of the enum.
  Inside a class, `self.` is the class the cursor is in, found by the braces
  around it.
- **An at sign.** `@` lists the annotations the compiler knows (`@Deprecated`,
  `@MustUse`, `@Override`, `@Public`, `@Test`) and the `@interface`s the file
  declares.

Anywhere else the list is what is in scope -- what the file declares, the `let`,
`var`, `const` and loop names of the function the cursor is in, and the words of
the language: keywords, primitive types, constants and builtins. A local of
another function is not offered, and neither is a name starting with `$` or
`__oskel`. `self` is offered where a type is open, because that is where the
compiler resolves it.

A function completes with its signature as the detail, its `///` comment as the
documentation, and a call with a tab stop per parameter:

```
suma    (a: int, b: int): int        suma(${1:a}, ${2:b})
ancho   int                          ancho
doble   (): int                      doble()
```

The list is filtered by what is being typed, without regard to case. A dot after
a name the model does not know completes nothing rather than guessing: the
members of a local variable would need the type checker, which is what the
language server is for -- and when it runs, it is the one that answers, with the
whole project in view.

The words of the language are not written down in the completion provider either.
`src/words.js` reads them from `syntaxes/oskel.tmLanguage.json` and classifies
each one by the scope the grammar gives it, so a keyword, a primitive type, a
constant or a builtin arrives here the moment the grammar gains it -- and the
grammar is the copy that `tests/check_vscode_grammar.cmake` keeps in step with
the compiler. A word a snippet already expands is not repeated: `fn`, `for` and
`print` are the snippet, which writes the whole construct.

That is what a file with nothing in it completes -- every word the grammar lists,
`self` once a type is open -- with no model and no save needed. The names in scope sort above them: a local, then a declaration of
the file, then a builtin or a constant, then a type, then a keyword.

## Editor configuration

`language-configuration.json` supplies the comment tokens, the bracket pairs,
the auto-closing pairs (including `/* */`), the indentation rules (a line that
opens `{`, `(` or `[` indents the next one, and a closing bracket dedents) and
the `// region` folding markers.

`package.json` also sets per-language editor defaults: four-space indentation,
the same width `oskel fmt` writes,
`insertSpaces`, no indentation guessing, bracket-pair guides and a space after
`//`. These apply only to `.oskl` files and can be overridden per workspace.

## Snippets

Type a prefix and press `Tab` in an `.oskl` file:

| Prefix | Expands to |
| --- | --- |
| `fn` | a named function |
| `fnx` | a function with an expression body |
| `lambda` | `x => x * 2` |
| `struct` | a struct declaration |
| `class` | a class with a field and `init` |
| `method` | a method inside a class |
| `let` / `var` | a variable declaration |
| `if`, `ife`, `while`, `do`, `for`, `forin`, `forinmap` | control flow |
| `switch` | a switch with a `case` and a `default` |
| `import`, `import*`, `importfrom` | the three import forms |
| `extern` | an `extern "C"` block |
| `native` | a `native fn` declaration |
| `mustuse` | an `@MustUse` function |
| `deprecated` | an `@Deprecated` function |
| `catch`, `try`, `defer` | error handling and `defer` |
| `print`, `assertEq` | the common builtin calls |

## Install (development)

Clone the repository and symlink it into your VS Code extensions directory:

```sh
git clone https://github.com/oskel-lang/oskel-vscode.git
ln -s "$(pwd)/oskel-vscode" ~/.vscode/extensions/oskel
```

Then reload the window. Open any `.oskl` file and pick "Oskel" as the language
mode if it is not detected automatically (the `.oskl` extension is registered).

Alternatively, press `F5` in VS Code with this folder open to launch an
Extension Development Host.

## Install a packaged `.vsix`

Every `v*` tag attaches `oskel-vscode.vsix` to the
[releases page](https://github.com/oskel-lang/oskel-vscode/releases). Download
it and install it:

```sh
code --install-extension oskel-vscode.vsix
```

The extension is **not** on the Visual Studio Marketplace yet, so
`code --install-extension oskel` does not find it; the release asset is the
supported way to install a build. To produce the package yourself,
`npx --yes @vscode/vsce@3 package`.

## Files

| File | Purpose |
| --- | --- |
| `package.json` | Extension manifest: language id, file extension, grammar, snippets, editor defaults, commands, settings. |
| `language-configuration.json` | Comments, brackets, auto-closing pairs, indentation, folding. |
| `syntaxes/oskel.tmLanguage.json` | The TextMate grammar. |
| `snippets/oskel.json` | The snippets above. |
| `extension.js` | Runs `oskel -c` on save and publishes the diagnostics; runs `--dump` for the UI preview; formats through `oskel fmt`. |
| `src/ui-preview.js` | Parses the dump and renders the SVG, the widget tree and the inspector. No `vscode` import, so it is unit-tested. |
| `src/ui-design.js` | The designer's model, the program it generates and the page it renders. No `vscode` import either. |
| `src/diagnostics.js` | Parses the compiler's stderr into positions, converting its byte column to UTF-16. No `vscode` import, so it is unit-tested. |
| `src/save-guard.js` | Keeps a programmatic save from starting a second check. Also `vscode`-free. |
| `src/format.js` | Pipes the buffer through `oskel fmt -` and turns the answer into one whole-document edit. Also `vscode`-free. |
| `src/run.js` | Builds the shell command line for *Run file* and *Build file*, quoting paths per platform. Also `vscode`-free. |
| `src/symbols.js` | Turns `oskel --docs-json` into the outline tree, finds the declaration under the cursor and runs the engine. Also `vscode`-free. |
| `test/diagnostics.test.js` | `node --test` over the parser, with real compiler output as fixtures. |
| `test/save-guard.test.js` | `node --test` over both save-event orderings. |
| `test/ui-preview.test.js` | `node --test` over the dump parser, the hit test, the SVG and the escape, plus the real compiler on the fixture. |
| `test/ui-design.test.js` | `node --test` over the design model and the generator, which is compiled and run so the dump is compared with the tree. |
| `test/format.test.js` | `node --test` over the edit arithmetic, the real `oskel fmt` run and the registration that reaches it. |
| `test/run.test.js` | `node --test` over the command line, the quoting and the terminal reuse. |
| `test/status.test.js` | `node --test` over the status bar states and the check that opening a file starts. |
| `test/workspace.test.js` | `node --test` over the workspace pass: which files it checks, what it skips and what it reports. |
| `test/symbols.test.js` | `node --test` over the outline and the hover: the model mapping, the real `--docs-json` output, the cursor lookup and the cache. |

## Keeping it in step with the compiler

The grammar keeps its own keyword, type and builtin lists, because a TextMate
grammar cannot read the compiler at run time. Those lists are derived from the
engine's single source of truth per vocabulary -- the `kKeywords` table in
`src/frontend/lexer.cpp`, the type names in `src/frontend/ast.h`, the `addNative`
registry in `src/runtime/builtins.cpp` and the assignment operators in
`src/frontend/parser.cpp` -- so `tests/check_vscode_grammar.cmake` fails when the
grammar misses a word or highlights syntax the lexer never produces.

The checks need an engine checkout, because that is what they compare against.
CI does it for you; locally, point `ENGINE` at one:

```sh
git clone https://github.com/yasmramos/Oskel.git engine
cmake -S engine -B engine/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build --parallel --target oskel

cmake -DROOT=. -DENGINE=./engine -P tests/check_vscode_grammar.cmake
cmake -DROOT=. -DOSKEL=./engine/build/oskel -P tests/check_vscode_snippets.cmake
cmake -DROOT=. -DOSKEL=./engine/build/oskel -P tests/check_vscode_diagnostics.cmake
python3 engine/assets/make-icons.py --check --only vscode --vscode-dir ./icons
```

When the language gains a keyword, a type or a builtin, update
`syntaxes/oskel.tmLanguage.json` in the same change; the test names the missing
word. The workflow runs these on every push, on every pull request and once a
night against the engine's `main`, so a language change that this repository did
not follow turns red here without blocking the engine's own suite.

The diagnostic parser is checked the same way, and for the same reason: it
depends on the compiler's output shape, so `tests/check_vscode_diagnostics.cmake`
drives it with the real stderr. It skips when `node` is absent.
