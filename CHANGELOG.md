# Changelog

## 26.38

### Added

- Highlighting for string interpolation, which Saule 26.38 adds: `"${name} has ${hp} HP"`. The code inside `${…}` is coloured as code, strings and tables in it included, and a format such as `${price:.2f}` is marked. `\${` stays text, and `[[ … ]]` strings never interpolate.
- The grammar test reads a piece inside `${…}` by the scopes within the value, not by the string around it.

## 26.37

### Added

- Highlighting for multi-line strings, which Saule 26.37 adds: `[[ … ]]`, and `[==[ … ]==]` that ends only at its own bracket. Block comments take the same levels, `--[==[ … ]==]`.
- The grammar test follows a string or a block comment over several lines to the bracket with its own level.

### Fixed

- The editor tests pass on macOS. Their project was copied under `/var`, which is a symlink, and VS Code does not reload a document opened through a symlink when it changes on disk, so the test of a change on disk saw the old text ([saule#129](https://github.com/lauriszz123/saule/issues/129)).

## 26.36

### Added

- Highlighting for `const`, which Saule 26.36 adds: `const LIMIT: integer = 8`, `export const NAME = "x"`, and `const` and `static const` fields.
- Editor tests in a real VS Code on a program with a constant, a module variable read inside a function, and a static read by its bare name.
  - From every use of each name, go to definition must land on its declaration and find references must list every other use.
  - Completion must offer what is in scope and the members after a dot.
  - Every provider is asked at every position, and again while the file is typed out, and must answer.

## 26.35

### Fixed

- A keyword written after a dot is highlighted as the member it is: `String.match(s, p)` and `range.end` were coloured as a `match` and an `end`, and indented the lines after them as if a block had opened or closed.
- `a < b and c > (d)` is highlighted as two comparisons, not as a call with type arguments.
- Enter after two brackets opened on one line, `HStack(children: {`, steps in one level, where `saule fmt` puts the line. It stepped in one level for each bracket.
- A condition or a loop header broken across lines inside a call's brackets is indented as `saule fmt` lays it out, and so is the body after its `then` or `do`.
- A `fn` type in a parameter list (`open: fn(string, fn(string) -> nil)`), in a table's type, or as an arrow function's parameter no longer indents the next line as if it opened a block.
- A trailing block that takes parameters, `Dropdown(items) do (index: integer)`, indents its body one level.

### Added

- Tests that the grammar agrees with the Saule lexer on every kind of token, that the indentation agrees with `saule fmt` on a shared program, and a suite that runs in a real VS Code against `saule-lsp`. See "Tests" in the README.

## 26.32

### Added

- Highlighting for `type` and `is`, which Saule 26.32 reserves: `type Name = T` declares an alias, and `v is T` tests a type.
- A `fn` type in an alias (`type Handler = fn() -> nil`) or after `is` no longer indents the next line as if it opened a block.

## 26.20

### Security

- A project's own `target/debug/saule-lsp` is no longer run just because the project was opened. The installed toolchain is used instead, and running a project's build is now an opt-in setting.
- Relative `PATH` entries are no longer searched.

### Added

- `~/.saule/bin` is searched after `PATH`, so an editor started from a launcher finds the toolchain without any setup.
- Highlighting and indentation for `finally`, and highlighting for `byte` and `bytes`.

### Changed

- The path settings and `saule.server.extraArgs` can only be set in User settings, not by a project.
- The extension is disabled in untrusted workspaces.
- A bracket level indents by one level, in spaces or tabs, matching `saule fmt`.

## Releasing

Release the Saule toolchain first, then push a `v<version>` tag here. The tag runs CI, which publishes to the Marketplace and Open VSX using the `VSCE_PAT` and `OVSX_PAT` repository secrets.
