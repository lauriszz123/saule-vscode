// What the extension does in a real editor, feature by feature.
//
// Each test drives VS Code through its public API the way a person drives it
// through the keyboard: open a file, type, ask for a hover. The language
// server is the real `saule-lsp`, so a test here fails when the extension
// stops wiring something up, and also when the server stops answering it.

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

interface Test {
  readonly name: string;
  readonly body: () => Promise<void>;
}

export const tests: Test[] = [];

export function test(name: string, body: () => Promise<void>): void {
  tests.push({ name, body });
}

// ── helpers ──────────────────────────────────────────────────────────────────

const EXTENSION_ID = "saule.saule";

export function root(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "the test workspace is open");
  return folder.uri.fsPath;
}

function fileUri(relative: string): vscode.Uri {
  return vscode.Uri.file(path.join(root(), relative));
}

export async function open(relative: string): Promise<vscode.TextEditor> {
  const document = await vscode.workspace.openTextDocument(fileUri(relative));
  return vscode.window.showTextDocument(document);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Ask again until `probe` answers something, or say what was being waited for. */
export async function waitFor<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeout = 20000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const answer = await probe();
    if (answer !== undefined) return answer;
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${timeout} ms waiting for ${what}`);
    }
    await delay(100);
  }
}

/** The position of the `nth` occurrence of `text`, `offset` characters in. */
function positionOf(
  document: vscode.TextDocument,
  text: string,
  offset = 0,
  nth = 1,
): vscode.Position {
  const source = document.getText();
  let at = -1;
  for (let i = 0; i < nth; i++) {
    at = source.indexOf(text, at + 1);
    assert.ok(at >= 0, `"${text}" (occurrence ${nth}) is in ${document.fileName}`);
  }
  return document.positionAt(at + offset);
}

export function messages(uri: vscode.Uri): string[] {
  return vscode.languages.getDiagnostics(uri).map((d) => d.message);
}

export async function replaceAll(editor: vscode.TextEditor, text: string): Promise<void> {
  const whole = new vscode.Range(
    editor.document.positionAt(0),
    editor.document.positionAt(editor.document.getText().length),
  );
  assert.ok(await editor.edit((edit) => edit.replace(whole, text)));
}

export function hoverText(hovers: vscode.Hover[]): string {
  return hovers
    .flatMap((h) => h.contents)
    .map((c) => (typeof c === "string" ? c : c.value))
    .join("\n");
}

/** Type `text` one character at a time, as a keyboard does. */
async function typeText(text: string): Promise<void> {
  for (const ch of text) {
    await vscode.commands.executeCommand("type", { text: ch });
    // Indentation while typing is asked for after the keystroke lands.
    await delay(ch === "\n" ? 150 : 25);
  }
}

const MAIN = "src/main.sau";

// ── tests ────────────────────────────────────────────────────────────────────

test("a .sau file is Saule, and opening one activates the extension", async () => {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is installed`);
  const editor = await open(MAIN);
  assert.equal(editor.document.languageId, "saule");
  await waitFor("the extension to activate", () => (extension.isActive ? true : undefined));
});

test("every command in the manifest is there to run", async () => {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  const declared: string[] = extension?.packageJSON.contributes.commands.map(
    (c: { command: string }) => c.command,
  );
  assert.ok(declared.length >= 4);
  const registered = await vscode.commands.getCommands(true);
  for (const command of declared) {
    assert.ok(registered.includes(command), `${command} is registered`);
  }
});

test("the editor defaults for Saule files are applied", async () => {
  const editor = await open(MAIN);
  const config = vscode.workspace.getConfiguration("editor", editor.document);
  assert.equal(config.get("tabSize"), 2);
  assert.equal(config.get("insertSpaces"), true);
  assert.equal(config.get("formatOnType"), true);
});

test("a mistake is underlined as it is typed, and cleared when it is fixed", async () => {
  const editor = await open(MAIN);
  const uri = editor.document.uri;
  const original = editor.document.getText();

  await replaceAll(editor, original + 'local wrong: integer = "text"\n');
  const found = await waitFor("the type error to be reported", () => {
    const all = messages(uri);
    return all.length > 0 ? all : undefined;
  });
  assert.deepEqual(found, [
    "cannot assign value of type `string` to variable of type `integer`",
  ]);
  const [diagnostic] = vscode.languages.getDiagnostics(uri);
  assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(editor.document.getText(diagnostic.range), '"text"');

  await replaceAll(editor, original);
  await waitFor("the error to clear", () => (messages(uri).length === 0 ? true : undefined));
});

test("a throw of something that is not an Error is reported", async () => {
  const editor = await open(MAIN);
  const uri = editor.document.uri;
  const original = editor.document.getText();
  await replaceAll(editor, original + 'throw "text"\n');
  const found = await waitFor("the throw to be reported", () => {
    const all = messages(uri);
    return all.length > 0 ? all : undefined;
  });
  assert.deepEqual(found, ["`throw` takes an `Error`, and this is `string`"]);
  await replaceAll(editor, original);
  await waitFor("the error to clear", () => (messages(uri).length === 0 ? true : undefined));
});

test("hover says what a name is", async () => {
  const editor = await open(MAIN);
  const document = editor.document;

  const onError = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    positionOf(document, "extends Error", "extends ".length + 1),
  );
  assert.match(hoverText(onError), /class Error/);
  assert.match(hoverText(onError), /The class of everything that is thrown/);

  // A function from another file, with its doc comment.
  const onTwice = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    positionOf(document, "twice(21)", 1),
  );
  assert.match(hoverText(onTwice), /twice\(n: integer\) -> integer/);
  assert.match(hoverText(onTwice), /Twice a number/);

  // A local whose type was inferred.
  const onCircle = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    positionOf(document, "circle.area", 1),
  );
  assert.match(hoverText(onCircle), /circle: Circle/);
});

test("completion offers the members of what is before the dot", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    document.uri,
    positionOf(document, "e.message", 2),
  );
  const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
  assert.ok(labels.includes("message"), `message in ${labels.join(", ")}`);
  assert.ok(labels.includes("code"), `code in ${labels.join(", ")}`);
  // Words from the file are not thrown in beside the server's answer.
  assert.ok(!labels.includes("println"), `only members: ${labels.join(", ")}`);
});

test("go to definition crosses files", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const found = await vscode.commands.executeCommand<
    (vscode.Location | vscode.LocationLink)[]
  >("vscode.executeDefinitionProvider", document.uri, positionOf(document, "twice(21)", 1));
  assert.equal(found.length, 1);
  const target = found[0];
  const uri = "targetUri" in target ? target.targetUri : target.uri;
  const range = "targetUri" in target ? target.targetRange : target.range;
  assert.equal(path.basename(uri.fsPath), "shapes.sau");
  const shapes = await vscode.workspace.openTextDocument(uri);
  assert.match(shapes.lineAt(range.start.line).text, /export fn twice/);
});

test("find references lists every use in the file", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const found = await vscode.commands.executeCommand<vscode.Location[]>(
    "vscode.executeReferenceProvider",
    document.uri,
    positionOf(document, "local circle", "local ".length + 1),
  );
  const lines = found.map((l) => l.range.start.line).sort((a, b) => a - b);
  assert.deepEqual(lines, [
    positionOf(document, "local circle").line,
    positionOf(document, "circle.area").line,
  ]);
});

test("the outline lists the file's classes and their members", async () => {
  const editor = await open(MAIN);
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
    "vscode.executeDocumentSymbolProvider",
    editor.document.uri,
  );
  const names = symbols.map((s) => s.name);
  assert.ok(names.includes("Refused"), names.join(", "));
  assert.ok(names.includes("Main"), names.join(", "));
  const refused = symbols.find((s) => s.name === "Refused");
  const members = refused?.children.map((c) => c.name) ?? [];
  assert.ok(members.includes("code") && members.includes("init"), members.join(", "));
});

test("signature help names the parameter being typed", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const help = await vscode.commands.executeCommand<vscode.SignatureHelp>(
    "vscode.executeSignatureHelpProvider",
    document.uri,
    positionOf(document, "twice(21)", "twice(".length),
    "(",
  );
  assert.equal(help.signatures.length, 1);
  assert.equal(help.signatures[0].label, "twice(n: integer) -> integer");
  assert.equal(help.activeParameter, 0);
});

test("inlay hints show an inferred type", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
    "vscode.executeInlayHintProvider",
    document.uri,
    new vscode.Range(0, 0, document.lineCount, 0),
  );
  const labels = hints.map((h) =>
    typeof h.label === "string" ? h.label : h.label.map((p) => p.value).join(""),
  );
  assert.ok(labels.includes(": Circle"), labels.join(" | "));
});

test("format document lays the file out as saule fmt does", async () => {
  const editor = await open(MAIN);
  const document = editor.document;
  const original = document.getText();
  // The same program with its indentation thrown away.
  await replaceAll(editor, original.replace(/^[ \t]+/gm, ""));
  assert.notEqual(document.getText(), original);

  const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
    "vscode.executeFormatDocumentProvider",
    document.uri,
    { tabSize: 2, insertSpaces: true },
  );
  assert.ok(edits && edits.length > 0, "the server answered with edits");
  const workspaceEdit = new vscode.WorkspaceEdit();
  workspaceEdit.set(document.uri, edits);
  assert.ok(await vscode.workspace.applyEdit(workspaceEdit));
  assert.equal(document.getText(), original);
  await waitFor("no errors after formatting", () =>
    messages(document.uri).length === 0 ? true : undefined,
  );
});

test("typing a program indents it line by line", async () => {
  const uri = fileUri("src/typed.sau");
  fs.writeFileSync(uri.fsPath, "");
  const editor = await open("src/typed.sau");

  // No indentation is typed here: every level is the editor's doing.
  await typeText(
    [
      "class Counter",
      "local count: integer = 0",
      "",
      "fn bump(by: integer) -> integer",
      "if by > 0 then",
      "self.count += by",
      "elseif by < 0 then",
      "self.count -= 1",
      "else",
      "return 0",
      "end",
      "for i = 1, by do",
      "println(i)",
      "end",
      "local label = match by",
      "case 1 then \"one\"",
      "case n then",
      "println(n)",
      "\"many\"",
      "end",
      "local found = String.match(label, \"%a+\")",
      "try",
      "throw Error(label)",
      "catch e: Error",
      "println(e.message)",
      "finally",
      "println(\"done\")",
      "end",
      "return self.count",
      "end",
      "end",
    ].join("\n") + "\n",
  );

  assert.equal(
    editor.document.getText(),
    [
      "class Counter",
      "  local count: integer = 0",
      "",
      "  fn bump(by: integer) -> integer",
      "    if by > 0 then",
      "      self.count += by",
      "    elseif by < 0 then",
      "      self.count -= 1",
      "    else",
      "      return 0",
      "    end",
      "    for i = 1, by do",
      "      println(i)",
      "    end",
      "    local label = match by",
      '      case 1 then "one"',
      "      case n then",
      "        println(n)",
      '        "many"',
      "    end",
      '    local found = String.match(label, "%a+")',
      "    try",
      "      throw Error(label)",
      "    catch e: Error",
      "      println(e.message)",
      "    finally",
      '      println("done")',
      "    end",
      "    return self.count",
      "  end",
      "end",
      "",
    ].join("\n"),
  );
  await vscode.commands.executeCommand("workbench.action.files.save");
});

test("a word that only starts like end puts the indent back", async () => {
  const uri = fileUri("src/endless.sau");
  fs.writeFileSync(uri.fsPath, "");
  const editor = await open("src/endless.sau");
  await typeText("fn f()\nend");
  assert.equal(editor.document.getText(), "fn f()\nend");
  await typeText("less = 1");
  assert.equal(editor.document.getText(), "fn f()\n  endless = 1");
  await vscode.commands.executeCommand("workbench.action.files.save");
});

test("Enter between brackets puts the closer on its own line, one level in", async () => {
  const uri = fileUri("src/brackets.sau");
  fs.writeFileSync(uri.fsPath, "");
  const editor = await open("src/brackets.sau");

  // Each opener writes its closer; Enter then lands between the two.
  for (const [opener, closer] of [
    ["(", ")"],
    ["{", "}"],
    ["[", "]"],
  ]) {
    await replaceAll(editor, "");
    await typeText(`fn f()\nlocal t = ${opener}\n1`);
    assert.equal(editor.document.getText(), `fn f()\n  local t = ${opener}\n    1\n  ${closer}`);
  }

  // Two brackets opened on one line are one level, as `saule fmt` has it.
  await replaceAll(editor, "");
  await typeText("HStack(children: {\na");
  assert.equal(editor.document.getText(), "HStack(children: {\n  a\n})");
  await vscode.commands.executeCommand("workbench.action.files.save");
});

test("toggle comment uses Saule's comment marks", async () => {
  const uri = fileUri("src/comments.sau");
  fs.writeFileSync(uri.fsPath, "local a = 1\nlocal b = 2\n");
  const editor = await open("src/comments.sau");

  editor.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("editor.action.commentLine");
  assert.equal(editor.document.lineAt(0).text, "-- local a = 1");
  await vscode.commands.executeCommand("editor.action.commentLine");
  assert.equal(editor.document.lineAt(0).text, "local a = 1");

  editor.selection = new vscode.Selection(1, 6, 1, 7);
  await vscode.commands.executeCommand("editor.action.blockComment");
  assert.equal(editor.document.lineAt(1).text, "local --[[ b ]] = 2");
  await vscode.commands.executeCommand("workbench.action.files.save");
});

test("brackets and quotes close themselves", async () => {
  const uri = fileUri("src/pairs.sau");
  fs.writeFileSync(uri.fsPath, "");
  const editor = await open("src/pairs.sau");
  await typeText("f(");
  assert.equal(editor.document.getText(), "f()");
  await typeText("{");
  assert.equal(editor.document.getText(), "f({})");
  await typeText('"');
  assert.equal(editor.document.getText(), 'f({""})');
  await vscode.commands.executeCommand("workbench.action.files.save");
});

test("Run File runs the file with saule", async () => {
  const marker = path.join(root(), "ran.txt");
  fs.rmSync(marker, { force: true });
  const uri = fileUri("src/writes.sau");
  fs.writeFileSync(
    uri.fsPath,
    [
      "class Main",
      "  static fn main()",
      '    local file: File? = Io.open("ran.txt", IoMode.Write)',
      "    if file != nil then",
      '      file.write("it ran")',
      "      file.close()",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n"),
  );
  await open("src/writes.sau");
  await vscode.commands.executeCommand("saule.runFile");
  assert.ok(
    vscode.window.terminals.some((t) => t.name === "Saule"),
    "a terminal named Saule is open",
  );
  await waitFor(
    "the program to write its file",
    () => (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === "it ran" ? true : undefined),
    30000,
  );
});

test("the server answers again after Restart Language Server", async () => {
  const editor = await open(MAIN);
  const uri = editor.document.uri;
  await vscode.commands.executeCommand("saule.restartServer");

  const original = editor.document.getText();
  await replaceAll(editor, original + 'local wrong: integer = "text"\n');
  await waitFor("a diagnostic from the restarted server", () =>
    messages(uri).length > 0 ? true : undefined,
  );
  await replaceAll(editor, original);
  await waitFor("the error to clear", () => (messages(uri).length === 0 ? true : undefined));
});

test("a change on disk in another file reaches the open one", async () => {
  const editor = await open(MAIN);
  const uri = editor.document.uri;
  const shapes = fileUri("src/shapes.sau").fsPath;
  const original = fs.readFileSync(shapes, "utf8");

  // `twice` is gone from the module `main.sau` imports it from.
  fs.writeFileSync(shapes, original.replace("export fn twice", "export fn thrice"));
  try {
    const found = await waitFor("the missing export to be reported", () => {
      const all = messages(uri);
      return all.length > 0 ? all : undefined;
    });
    assert.ok(
      found.some((m) => m.includes("twice")),
      found.join(" | "),
    );
  } finally {
    fs.writeFileSync(shapes, original);
  }
  await waitFor("the error to clear", () => (messages(uri).length === 0 ? true : undefined));
});
