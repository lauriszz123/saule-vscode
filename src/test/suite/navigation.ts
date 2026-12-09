// Navigation, completion and robustness in a real editor, on a program that
// uses what the plainer tests in `editor.ts` don't: a `const`, a module
// variable read inside a function, and a class's static read by bare name.
//
// Navigation is checked from every occurrence of each name, not from one:
// go to definition must land on the same declaration from all of them, and
// find references must list all of them from each. Then every request is
// asked at every position, and again while the file is typed out.

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

import { hoverText, messages, open, replaceAll, root, test, waitFor } from "./editor";

const FILE = "src/robust.sau";

const PROGRAM = `from "shapes" import Circle, twice

const LIMIT: integer = 3
local total = 0

class Tally
  static count: integer = 0

  fn bump()
    count += 1
  end
end

fn measure(c: Circle) -> integer
  for i = 1, LIMIT do
    total += twice(i)
  end
  println(c.area())
  return total + LIMIT
end

Tally().bump()
println(measure(Circle(1.0)), Tally.count)
`;

/** Create the program in the workspace, open it, and wait for the server. */
async function openProgram(): Promise<vscode.TextEditor> {
  const file = path.join(root(), FILE);
  if (!fs.existsSync(file)) fs.writeFileSync(file, PROGRAM);
  const editor = await open(FILE);
  if (editor.document.getText() !== PROGRAM) await replaceAll(editor, PROGRAM);
  // The server has the file once it answers a hover on it.
  await waitFor("the server to know the file", async () => {
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      editor.document.uri,
      wordAt(editor.document, "Tally", 1),
    );
    return hoverText(hovers).length > 0 ? true : undefined;
  });
  return editor;
}

/** One character into the `nth` whole-word `word` of `document`. */
function wordAt(document: vscode.TextDocument, word: string, nth: number): vscode.Position {
  const pattern = new RegExp(`(?<![\\w])${word}(?![\\w])`, "g");
  const text = document.getText();
  let seen = 0;
  for (const match of text.matchAll(pattern)) {
    seen += 1;
    if (seen === nth) return document.positionAt((match.index ?? 0) + 1);
  }
  throw new Error(`no occurrence ${nth} of ${word} in ${document.fileName}`);
}

/** `file:line:character` of where a location starts. */
function where(loc: vscode.Location | vscode.LocationLink): string {
  const uri = "targetUri" in loc ? loc.targetUri : loc.uri;
  const range = "targetUri" in loc ? (loc.targetSelectionRange ?? loc.targetRange) : loc.range;
  return `${path.basename(uri.fsPath)}:${range.start.line}:${range.start.character}`;
}

/** `where` for the occurrence `wordAt` names, one character back. */
function whereWord(document: vscode.TextDocument, word: string, nth: number): string {
  const p = wordAt(document, word, nth);
  return `${path.basename(document.fileName)}:${p.line}:${p.character - 1}`;
}

test("every use of a name goes to its declaration, and lists every other use", async () => {
  const editor = await openProgram();
  const doc = editor.document;
  const shapes = await vscode.workspace.openTextDocument(path.join(root(), "src/shapes.sau"));

  // Each name: its declaration, then every use in this file.
  const groups: [string, string, number[]][] = [
    ["LIMIT", whereWord(doc, "LIMIT", 1), [1, 2, 3]],
    ["total", whereWord(doc, "total", 1), [1, 2, 3]],
    ["count", whereWord(doc, "count", 1), [1, 2, 3]],
    ["c", whereWord(doc, "c", 1), [1, 2]],
    ["Circle", whereWord(shapes, "Circle", 1), [1, 2, 3]],
    ["twice", whereWord(shapes, "twice", 1), [1, 2]],
  ];
  const wrong: string[] = [];
  for (const [word, declaration, uses] of groups) {
    const everyUse = uses.map((n) => whereWord(doc, word, n));
    for (const n of uses) {
      const at = wordAt(doc, word, n);
      const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
        "vscode.executeDefinitionProvider",
        doc.uri,
        at,
      );
      const landed = (defs ?? []).map(where);
      if (landed.length !== 1 || landed[0] !== declaration) {
        wrong.push(`${word} #${n}: definition ${landed.join(", ")}, want ${declaration}`);
      }
      const refs = await vscode.commands.executeCommand<vscode.Location[]>(
        "vscode.executeReferenceProvider",
        doc.uri,
        at,
      );
      const listed = new Set((refs ?? []).map(where));
      const missing = [declaration, ...everyUse].filter((w) => !listed.has(w));
      if (missing.length > 0) {
        wrong.push(`${word} #${n}: references miss ${missing.join(", ")}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("a constant hovers as one, and writing to it is underlined", async () => {
  const editor = await openProgram();
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    editor.document.uri,
    wordAt(editor.document, "LIMIT", 2),
  );
  assert.ok(hoverText(hovers).includes("(const) LIMIT: integer"), hoverText(hovers));

  await replaceAll(editor, PROGRAM + "LIMIT = 9\n");
  const shown = await waitFor("the write to be reported", () => {
    const all = messages(editor.document.uri);
    return all.some((m) => m.includes("cannot assign to constant `LIMIT`")) ? all : undefined;
  });
  assert.ok(shown.length > 0);
  await replaceAll(editor, PROGRAM);
  await waitFor("the error to clear", () =>
    messages(editor.document.uri).length === 0 ? true : undefined,
  );
});

async function labelsAt(uri: vscode.Uri, position: vscode.Position): Promise<string[]> {
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider",
    uri,
    position,
  );
  return (list?.items ?? []).map((i) => (typeof i.label === "string" ? i.label : i.label.label));
}

test("completion offers what is in scope, and the members after a dot", async () => {
  const editor = await openProgram();
  const uri = editor.document.uri;
  const line = "  println(c.area())";

  await replaceAll(editor, PROGRAM.replace(line, `${line}\n  `));
  const blank = editor.document.positionAt(editor.document.getText().indexOf(line) + line.length + 3);
  const bare = await labelsAt(uri, blank);
  for (const want of ["LIMIT", "total", "c", "twice", "Circle", "measure", "Tally"]) {
    assert.ok(bare.includes(want), `missing ${want}: ${bare.join(", ")}`);
  }
  assert.ok(!bare.includes("i"), "a loop's variable ends with the loop");

  await replaceAll(editor, PROGRAM.replace(line, `${line}\n  c.`));
  const dot = editor.document.positionAt(editor.document.getText().indexOf(line) + line.length + 5);
  const members = await labelsAt(uri, dot);
  for (const want of ["area", "radius"]) {
    assert.ok(members.includes(want), `missing ${want}: ${members.join(", ")}`);
  }
  await replaceAll(editor, PROGRAM);
});

const PROVIDERS: [string, ...unknown[]][] = [
  ["vscode.executeHoverProvider"],
  ["vscode.executeDefinitionProvider"],
  ["vscode.executeReferenceProvider"],
  ["vscode.executeDocumentHighlights"],
  ["vscode.executeCompletionItemProvider"],
  ["vscode.executeSignatureHelpProvider"],
];

async function askEverything(
  uri: vscode.Uri,
  position: vscode.Position,
  failures: string[],
): Promise<void> {
  for (const [command, ...rest] of PROVIDERS) {
    try {
      await vscode.commands.executeCommand(command, uri, position, ...rest);
    } catch (err) {
      failures.push(`${command} at ${position.line}:${position.character}: ${String(err)}`);
    }
  }
}

/** The server still answers: a hover on the constant says what it is. */
async function stillAnswers(editor: vscode.TextEditor): Promise<void> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    editor.document.uri,
    wordAt(editor.document, "LIMIT", 1),
  );
  assert.ok(hoverText(hovers).includes("LIMIT"), "the server answers after the sweep");
}

test("every request answers at every position", async () => {
  const editor = await openProgram();
  const doc = editor.document;
  const failures: string[] = [];
  for (let line = 0; line < doc.lineCount; line++) {
    const length = doc.lineAt(line).text.length;
    for (let character = 0; character <= length; character++) {
      await askEverything(doc.uri, new vscode.Position(line, character), failures);
    }
  }
  assert.deepEqual(failures, []);
  await stillAnswers(editor);
});

test("every request answers while the file is typed out", async () => {
  const editor = await openProgram();
  const lines = PROGRAM.split("\n");
  const failures: string[] = [];
  for (let n = 1; n <= lines.length; n++) {
    const next = lines[n] ?? "";
    const text = [...lines.slice(0, n), next.slice(0, Math.floor(next.length / 2))].join("\n");
    await replaceAll(editor, text);
    await askEverything(editor.document.uri, editor.document.positionAt(text.length), failures);
  }
  assert.deepEqual(failures, []);
  await replaceAll(editor, PROGRAM);
  await waitFor("the finished file to be clean", () =>
    messages(editor.document.uri).length === 0 ? true : undefined,
  );
  await stillAnswers(editor);
  await editor.document.save();
});
