// What the extension tells VS Code about itself, checked against what is in
// the repository. Run with `npm test`.
//
// `package.json` and `language-configuration.json` are read by the editor,
// not by the compiler, so nothing notices when one of them names a file that
// is gone, a command nothing registers, or a pattern that no longer matches
// the language. These do.

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const root = path.resolve(__dirname, "..");
const read = (relative: string): string => fs.readFileSync(path.join(root, relative), "utf8");
const manifest = JSON.parse(read("package.json"));
const contributes = manifest.contributes;

/** The extension's own sources, tests left out. */
function sources(): string {
  const dir = path.join(root, "src");
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
    .join("\n");
}

test("every file the manifest points at is there", () => {
  const named: string[] = [
    manifest.icon,
    ...contributes.languages.map((l: { configuration: string }) => l.configuration),
    ...contributes.grammars.map((g: { path: string }) => g.path),
  ];
  for (const file of named) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
  }
  // The entry point is built, so it is asked for by its source.
  assert.equal(manifest.main, "./out/extension.js");
  assert.ok(fs.existsSync(path.join(root, "src", "extension.ts")));
});

test("the grammar is the one the manifest says it is", () => {
  const [grammar] = contributes.grammars;
  const parsed = JSON.parse(read(grammar.path));
  assert.equal(parsed.scopeName, grammar.scopeName);
  assert.equal(grammar.language, contributes.languages[0].id);
});

test("the grammar is the copy of the one in the saule repository", (t) => {
  // Only where the two repositories are checked out side by side.
  const canonical = path.resolve(root, "..", "saule", "grammar", "saule.tmLanguage.json");
  if (!fs.existsSync(canonical)) {
    t.skip("no ../saule checkout");
    return;
  }
  assert.equal(
    read("syntaxes/saule.tmLanguage.json"),
    fs.readFileSync(canonical, "utf8"),
    "run `npm run sync:grammar -- ../saule`",
  );
});

test("the manifest's commands and the registered ones are the same", () => {
  const declared: string[] = contributes.commands
    .map((c: { command: string }) => c.command)
    .sort();
  const registered = [...sources().matchAll(/registerCommand\(\s*"([^"]+)"/g)]
    .map((m) => m[1])
    .sort();
  assert.deepEqual(registered, declared);
  // A menu can only offer a command that exists.
  for (const entries of Object.values(contributes.menus) as { command: string }[][]) {
    for (const entry of entries) {
      assert.ok(declared.includes(entry.command), `${entry.command} is declared`);
    }
  }
  for (const command of contributes.commands) {
    assert.ok(command.title && command.category, `${command.command} has a title and a category`);
  }
});

test("every setting is declared, typed, described and read", () => {
  const properties: Record<string, { type?: string; description?: string; markdownDescription?: string; default?: unknown }> =
    contributes.configuration.properties;
  const code = sources();
  for (const [name, setting] of Object.entries(properties)) {
    assert.ok(name.startsWith("saule."), name);
    assert.ok(setting.type, `${name} has a type`);
    assert.ok(setting.description ?? setting.markdownDescription, `${name} is described`);
    assert.ok("default" in setting, `${name} has a default`);
    // `saule.trace.server` is read by the language client, by its name.
    if (name === "saule.trace.server") continue;
    const key = name.slice("saule.".length);
    assert.ok(code.includes(`"${key}"`), `${name} is read somewhere in src/`);
  }
  // And the other way: a setting the code reads by name is declared.
  for (const match of code.matchAll(/\.get<[^>]+>\(\s*"([^"]+)"/g)) {
    assert.ok(`saule.${match[1]}` in properties, `saule.${match[1]} is declared`);
  }
});

test("the editor defaults for Saule are two spaces and format on type", () => {
  const defaults = contributes.configurationDefaults["[saule]"];
  assert.equal(defaults["editor.tabSize"], 2);
  assert.equal(defaults["editor.insertSpaces"], true);
  // Without this the on-type indent provider is never asked.
  assert.equal(defaults["editor.formatOnType"], true);
});

test("the extension starts for a Saule file and for a Saule project", () => {
  assert.ok(manifest.activationEvents.includes("onLanguage:saule"));
  assert.ok(manifest.activationEvents.includes("workspaceContains:**/saule.config"));
  assert.deepEqual(contributes.languages[0].extensions, [".sau"]);
});

test("the tests and the sources stay out of the package", () => {
  const ignored = read(".vscodeignore");
  for (const pattern of ["src/**", "test/**", ".vscode-test/**"]) {
    assert.ok(ignored.includes(pattern), `${pattern} is ignored`);
  }
  // The compiled tests are kept out by not being built for a release.
  const build = read("tsconfig.build.json");
  assert.ok(build.includes("src/**/*.test.ts") && build.includes("src/test/**"));
  assert.match(manifest.scripts["vscode:prepublish"], /tsconfig\.build\.json/);
  // What ships needs nothing that is only there to test with.
  assert.deepEqual(Object.keys(manifest.dependencies), ["vscode-languageclient"]);
});

// ── language-configuration.json ──────────────────────────────────────────────

const language = JSON.parse(read("language-configuration.json"));

test("comments, brackets and pairs are Saule's", () => {
  assert.deepEqual(language.comments, { lineComment: "--", blockComment: ["--[[", "]]"] });
  assert.deepEqual(language.brackets, [["{", "}"], ["[", "]"], ["(", ")"]]);
  const opens = language.autoClosingPairs.map((p: { open: string }) => p.open);
  for (const open of ["{", "[", "(", '"', "'"]) {
    assert.ok(opens.includes(open), `${open} closes itself`);
  }
});

test("a word is a whole name, and a dot ends it", () => {
  const word = new RegExp(language.wordPattern, "g");
  assert.deepEqual("snake_case camelCase2 a.b x?.y".match(word), [
    "snake_case",
    "camelCase2",
    "a",
    "b",
    "x",
    "y",
  ]);
});

test("the fallback indentation rules step in after an opener and out at a closer", () => {
  // These are what VS Code uses where the on-type provider is not asked:
  // a paste, a moved line. The provider (`indent.ts`) is the exact one.
  const increase = new RegExp(language.indentationRules.increaseIndentPattern);
  const decrease = new RegExp(language.indentationRules.decreaseIndentPattern);

  for (const line of [
    "class Point",
    "export class Point extends Shape",
    "interface Drawable",
    "enum Colour",
    "fn area() -> float",
    "  static fn make() -> Point",
    "if x > 0 then",
    "elseif x < 0 then",
    "else",
    "for i = 1, 10 do",
    "while running do",
    "repeat",
    "try",
    "catch e: Error",
    "case n then",
    "local t = {",
    "call(",
    "local label = match shape",
    "if x then -- why",
  ]) {
    assert.ok(increase.test(line), `steps in after: ${line}`);
  }
  for (const line of [
    "local x = 1",
    "return x",
    "-- if x then",
    "println(x) -- then do",
    "local label = match shape case 1 then 2 end",
  ]) {
    assert.ok(!increase.test(line), `no step after: ${line}`);
  }

  for (const line of ["end", "  end", "until done", "else", "elseif x then", "catch e: Error", "finally", "case 2 then", "}", "  )", "]"]) {
    assert.ok(decrease.test(line), `steps out at: ${line}`);
  }
  for (const line of ["endless = 1", "local x = 1", "elsewhere()", "cases = 2", "untilNow()"]) {
    assert.ok(!decrease.test(line), `no step out at: ${line}`);
  }
});
