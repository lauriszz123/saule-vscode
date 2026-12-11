// The TextMate grammar, run the way VS Code runs it.
//
// `syntaxes/saule.tmLanguage.json` is a page of regular expressions, and the
// only way to know what colour a token gets is to tokenize with them. These
// tests load the grammar into `vscode-textmate`, the engine VS Code itself
// uses, so no editor is needed. Run with `npm test`.
//
// The first test is the one that matters most. `test/fixtures/tokens.sau`
// holds every kind of token the language has, and `tokens.txt` is what the
// real lexer (`crates/saule-lexer` in the `saule` repository) makes of it. The
// grammar has to agree, token by token: a keyword the grammar does not know,
// or a number it splits in two, fails here and not in someone's editor. Both
// files are copies; the originals are in `grammar/conformance/` over there.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { test } from "node:test";

import * as oniguruma from "vscode-oniguruma";
import * as textmate from "vscode-textmate";

const ROOT = path.resolve(__dirname, "..");
const GRAMMAR_PATH = path.join(ROOT, "syntaxes", "saule.tmLanguage.json");

interface Scoped {
  readonly text: string;
  readonly scopes: readonly string[];
}

let loaded: Promise<textmate.IGrammar> | undefined;

function grammar(): Promise<textmate.IGrammar> {
  loaded ??= (async () => {
    const wasm = readFileSync(
      createRequire(__filename).resolve("vscode-oniguruma/release/onig.wasm"),
    );
    await oniguruma.loadWASM(
      wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength),
    );
    const registry = new textmate.Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (patterns: string[]) =>
          new oniguruma.OnigScanner(patterns),
        createOnigString: (text: string) => new oniguruma.OnigString(text),
      }),
      loadGrammar: async (scopeName: string) =>
        scopeName === "source.saule"
          ? textmate.parseRawGrammar(
              readFileSync(GRAMMAR_PATH, "utf8"),
              GRAMMAR_PATH,
            )
          : null,
    });
    const g = await registry.loadGrammar("source.saule");
    assert.ok(g, "the grammar loads");
    return g;
  })();
  return loaded;
}

/** Every piece of `source` with the scopes on it, whitespace left out. */
async function tokenize(source: string): Promise<Scoped[]> {
  const g = await grammar();
  const out: Scoped[] = [];
  let state = textmate.INITIAL;
  for (const line of source.split("\n")) {
    const result = g.tokenizeLine(line, state);
    state = result.ruleStack;
    for (const token of result.tokens) {
      const text = line.slice(token.startIndex, token.endIndex);
      // The root scope is on everything; what is left says what the piece is.
      const scopes = token.scopes.filter((s) => s !== "source.saule");
      out.push({ text, scopes });
    }
    // A line break inside a block comment or a `[[ … ]]` string is part of
    // it: the last piece of the line is the comment's or the string's, and
    // has not closed it with `]]` or `]==]`.
    const last = out.at(-1);
    const open =
      result.tokens.length > 0 &&
      last !== undefined &&
      last.scopes.some(
        (s) => s.startsWith("comment.block") || s.startsWith("string.quoted.other.multiline"),
      ) &&
      !/\](=*)\]$/.test(last.text);
    out.push({ text: "\n", scopes: open ? last.scopes : [] });
  }
  return out;
}

/** The scopes of the first piece whose text is exactly `text`. */
async function scopesOf(source: string, text: string): Promise<string[]> {
  const hit = (await tokenize(source)).find((t) => t.text === text);
  assert.ok(hit, `no token "${text}" in: ${source}`);
  return [...hit.scopes];
}

// ── the lexer's kinds ────────────────────────────────────────────────────────

/**
 * What the lexer would call a piece, from the scopes the grammar put on it.
 *
 * Inside a string's `${…}` every piece still carries the string's scope, so
 * only the scopes within the innermost value say what the piece is.
 */
function kindOf(all: readonly string[]): string {
  if (all.some((s) => s.startsWith("punctuation.section.embedded"))) return "interp";
  if (all.some((s) => s.startsWith("constant.other.placeholder"))) return "format";
  let inner = all.length;
  while (inner > 0 && !all[inner - 1].startsWith("meta.embedded")) inner--;
  const scopes = all.slice(inner);
  const has = (prefix: string) => scopes.some((s) => s.startsWith(prefix));
  if (has("comment.")) return "comment";
  if (has("string.")) return "string";
  if (has("constant.numeric.integer")) return "integer";
  if (has("constant.numeric.float")) return "float";
  if (has("constant.language")) return "constant";
  if (
    has("keyword.control") ||
    has("keyword.declaration") ||
    has("keyword.operator.logical") ||
    has("variable.language")
  ) {
    return "keyword";
  }
  if (has("keyword.operator") || has("punctuation.")) return "op";
  if (
    has("support.type") ||
    has("entity.name") ||
    has("variable.other")
  ) {
    return "name";
  }
  return "plain";
}

interface Lexeme {
  kind: string;
  text: string;
}

/**
 * The grammar's pieces as the lexer's tokens.
 *
 * A string or a comment arrives in several pieces (its quotes, its escapes,
 * its lines) and is one token; everything else is one piece a token.
 */
function lexemes(pieces: readonly Scoped[]): Lexeme[] {
  const out: Lexeme[] = [];
  let joining = false;
  for (const piece of pieces) {
    const kind = kindOf(piece.scopes);
    const whole = kind === "string" || kind === "comment";
    if (piece.text === "\n") {
      // A line break ends a token unless a block comment or a `[[ … ]]`
      // string runs through it.
      if (joining && (kind === "comment" || kind === "string")) {
        out[out.length - 1].text += "\n";
      } else {
        joining = false;
      }
      continue;
    }
    if (whole && joining && out[out.length - 1].kind === kind) {
      out[out.length - 1].text += piece.text;
      continue;
    }
    joining = false;
    if (piece.text.trim() === "") continue;
    if (kind === "plain") {
      // Text no rule claimed. Split on spaces so the report names the word.
      for (const word of piece.text.split(/\s+/).filter(Boolean)) {
        out.push({ kind, text: word });
      }
      continue;
    }
    out.push({ kind, text: piece.text.trim() });
    joining = whole;
  }
  // A string's text before a `${` ends with the space that was joined on.
  return out.map((t) => ({ kind: t.kind, text: t.text.trim() }));
}

/** `>>` as two `>`: closing a nested generic, the grammar reads it as two. */
function splitShifts(tokens: readonly Lexeme[]): Lexeme[] {
  return tokens.flatMap((t) =>
    t.kind === "op" && t.text === ">>"
      ? [
          { kind: "op", text: ">" },
          { kind: "op", text: ">" },
        ]
      : [t],
  );
}

function recorded(): Lexeme[] {
  return readFileSync(path.join(ROOT, "test", "fixtures", "tokens.txt"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      const text = line
        .slice(tab + 1)
        .replace(/\\(.)/g, (_, c: string) =>
          c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c,
        );
      // The text around a value in a string keeps its spaces (` has `);
      // the pieces read from the grammar are trimmed, so these are too.
      return { kind: line.slice(0, tab), text: text.trim() };
    })
    .filter((token) => token.text !== "");
}

test("the grammar agrees with the lexer on every kind of token", async () => {
  const source = readFileSync(
    path.join(ROOT, "test", "fixtures", "tokens.sau"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const want = splitShifts(recorded());
  const got = splitShifts(lexemes(await tokenize(source)));

  const mismatches: string[] = [];
  const shared = Math.min(want.length, got.length);
  for (let i = 0; i < shared && mismatches.length < 12; i++) {
    if (want[i].kind !== got[i].kind || want[i].text !== got[i].text) {
      mismatches.push(
        `token ${i + 1}: the lexer has ${want[i].kind} ${JSON.stringify(want[i].text)}, ` +
          `the grammar has ${got[i].kind} ${JSON.stringify(got[i].text)} ` +
          `(after ${JSON.stringify(want.slice(Math.max(0, i - 3), i).map((t) => t.text).join(" "))})`,
      );
      // One wrong split shifts everything after it: stop at the first run.
      if (want[i].text !== got[i].text) break;
    }
  }
  assert.deepEqual(mismatches, []);
  assert.equal(got.length, want.length, "the same number of tokens");
});

// ── what each construct is coloured as ───────────────────────────────────────

test("keywords by what they do", async () => {
  const src = "export class A extends B implements C\n  static local x: integer = 0\nend";
  for (const word of ["export", "class", "extends", "implements", "static", "local"]) {
    assert.deepEqual(await scopesOf(src, word), ["keyword.declaration.saule"], word);
  }
  const flow = "if a then return 1 elseif b then break else continue end";
  for (const word of ["if", "then", "return", "elseif", "break", "else", "continue", "end"]) {
    assert.deepEqual(await scopesOf(flow, word), ["keyword.control.saule"], word);
  }
});

test("try, catch, finally and throw are control keywords like their end", async () => {
  const src = "try\n  throw Error(\"x\")\ncatch e: Error\n  f()\nfinally\n  g()\nend";
  for (const word of ["try", "throw", "catch", "finally", "end"]) {
    assert.deepEqual(await scopesOf(src, word), ["keyword.control.saule"], word);
  }
});

test("type and is are keywords, and so is the not of is not", async () => {
  assert.deepEqual(await scopesOf("type Id = integer", "type"), ["keyword.declaration.saule"]);
  const src = "local ok = v is not nil";
  assert.deepEqual(await scopesOf(src, "is"), ["keyword.operator.logical.saule"]);
  assert.deepEqual(await scopesOf(src, "not"), ["keyword.operator.logical.saule"]);
  assert.deepEqual(await scopesOf(src, "nil"), ["constant.language.saule"]);
});

test("a function's name where it is declared and where it is called", async () => {
  const src = "fn area(r: float) -> float\n  return square(r)\nend";
  assert.deepEqual(await scopesOf(src, "area"), ["entity.name.function.saule"]);
  assert.deepEqual(await scopesOf(src, "square"), ["entity.name.function.call.saule"]);
  // A method call, and a call with type arguments.
  assert.deepEqual(await scopesOf("list.push(1)", "push"), ["entity.name.function.call.saule"]);
  assert.deepEqual(
    await scopesOf("local xs = filter<integer>(nums)", "filter"),
    ["entity.name.function.call.saule"],
  );
  // A comparison is not a call with type arguments.
  assert.deepEqual(await scopesOf("local c = a < b", "a"), ["variable.other.saule"]);
});

test("a word after a dot is a member's name, whatever it spells", async () => {
  // `String.match` is in the standard library: it calls a function and
  // starts no `match`.
  assert.deepEqual(
    await scopesOf("local m = String.match(s, p)", "match"),
    ["entity.name.function.call.saule"],
  );
  assert.deepEqual(await scopesOf("return range.end", "end"), ["variable.other.saule"]);
  assert.deepEqual(await scopesOf("local k = node?.type", "type"), ["variable.other.saule"]);
  assert.deepEqual(await scopesOf("Shape.Circle(1.0)", "Circle"), ["entity.name.type.saule"]);
  // The parent's constructor keeps its colour.
  assert.deepEqual(await scopesOf("self.super(name)", "super"), ["variable.language.saule"]);
  // Not a member: the word after `..` is whatever it is.
  assert.deepEqual(await scopesOf("local s = a ..not b", "not"), ["keyword.operator.logical.saule"]);
  // A keyword with a space after the dot is a keyword again, as it is to
  // the parser, and the real `match` is untouched.
  assert.deepEqual(await scopesOf("x. end", "end"), ["keyword.control.saule"]);
  assert.deepEqual(await scopesOf("local a = match shape", "match"), ["keyword.control.saule"]);
  // An ordinary member and an ordinary method call look as they did.
  assert.deepEqual(await scopesOf("point.x = 1", "x"), ["variable.other.saule"]);
  assert.deepEqual(await scopesOf("list.push(1)", "push"), ["entity.name.function.call.saule"]);
});

test("two comparisons are not a call with type arguments", async () => {
  // To the parser `a < b and c > (d)` compares twice: `b and c` is no type.
  const src = "local ok = a < b and c > (d)";
  assert.deepEqual(await scopesOf(src, "a"), ["variable.other.saule"]);
  assert.deepEqual(await scopesOf(src, "<"), ["keyword.operator.comparison.saule"]);
  assert.deepEqual(await scopesOf(src, "and"), ["keyword.operator.logical.saule"]);
  // The real thing still reads as one, with a call after it or not.
  assert.deepEqual(
    await scopesOf("local xs = filter<integer>(nums) and true", "filter"),
    ["entity.name.function.call.saule"],
  );
});

test("types: the built-in ones, and names that start with a capital", async () => {
  const src = "local t: table<string, integer> = {}\nlocal e: Error = Error(\"x\")\nlocal xs: integer[] = {}";
  assert.deepEqual(await scopesOf(src, "table"), ["support.type.primitive.saule"]);
  assert.ok((await scopesOf(src, "string")).includes("support.type.primitive.saule"));
  assert.deepEqual(await scopesOf(src, "Error"), ["entity.name.type.saule"]);
  assert.deepEqual(await scopesOf("local xs: integer[] = {}", "integer"), ["support.type.primitive.saule"]);
  for (const name of ["integer", "float", "string", "boolean", "any", "byte", "bytes", "table"]) {
    assert.deepEqual(
      await scopesOf(`local v: ${name} = x`, name),
      ["support.type.primitive.saule"],
      name,
    );
  }
});

test("nested type arguments close one bracket at a time", async () => {
  const pieces = await tokenize("local m: table<string, table<integer>> = {}");
  const closers = pieces.filter((p) => p.text === ">");
  assert.equal(closers.length, 2, "two closing brackets, not one shift");
  for (const closer of closers) {
    assert.ok(
      closer.scopes.includes("punctuation.definition.generic.end.saule"),
      closer.scopes.join(" "),
    );
  }
  // And a real shift is still an operator.
  assert.deepEqual(await scopesOf("local s = a >> 2", ">>"), ["keyword.operator.bitwise.saule"]);
});

test("numbers of every form are one token each", async () => {
  const forms: [string, string][] = [
    ["42", "constant.numeric.integer.saule"],
    ["0xFF_ff", "constant.numeric.integer.hexadecimal.saule"],
    ["0b1010_0101", "constant.numeric.integer.binary.saule"],
    ["3.14", "constant.numeric.float.saule"],
    [".5", "constant.numeric.float.saule"],
    ["1e9", "constant.numeric.float.saule"],
    ["1.5e-3", "constant.numeric.float.saule"],
    ["6E+23", "constant.numeric.float.saule"],
    ["2f", "constant.numeric.float.saule"],
    ["1.5F", "constant.numeric.float.saule"],
  ];
  for (const [number, scope] of forms) {
    assert.deepEqual(await scopesOf(`local n = ${number}`, number), [scope], number);
  }
  // `1..2` is two integers joined, not a float and a half.
  const joined = lexemes(await tokenize("local j = 1..2")).map((t) => `${t.kind} ${t.text}`);
  assert.deepEqual(joined.slice(-3), ["integer 1", "op ..", "integer 2"]);
});

test("strings keep what is inside them, and mark their escapes", async () => {
  const src = 'local s = "an end -- and a \\n here"';
  const pieces = await tokenize(src);
  assert.ok(
    pieces.find((p) => p.text.includes("end"))?.scopes.includes("string.quoted.double.saule"),
  );
  assert.deepEqual(await scopesOf(src, "\\n"), [
    "string.quoted.double.saule",
    "constant.character.escape.saule",
  ]);
  assert.ok(!pieces.some((p) => p.scopes.some((s) => s.startsWith("comment."))));
  const single = await tokenize("local s = 'it\\'s'");
  assert.ok(single.some((p) => p.scopes.includes("string.quoted.single.saule")));
});

test("a value in a string is code between its own braces", async () => {
  const kinds = async (src: string) =>
    lexemes(await tokenize(src)).map((t) => `${t.kind} ${t.text}`);
  assert.deepEqual(await kinds('local s = "hi ${self.name}!"'), [
    "keyword local", "name s", "op =", 'string "hi', "interp ${", "keyword self",
    "op .", "name name", "interp }", 'string !"',
  ]);
  // A table's `}` inside the value does not end it.
  assert.deepEqual(await kinds('"a ${ {1}[1]! } b"'), [
    'string "a', "interp ${", "op {", "integer 1", "op }", "op [", "integer 1", "op ]",
    "op !", "interp }", 'string b"',
  ]);
  // A `:` inside brackets is the call's; one outside them is the format.
  assert.deepEqual(await kinds('"${f(a: x):.2f}"'), [
    'string "', "interp ${", "name f", "op (", "name a", "op :", "name x", "op )",
    "format :.2f", "interp }", 'string "',
  ]);
  // `\${` is text, and so is a `$` alone; `[[ … ]]` never has a value.
  assert.deepEqual(await kinds('"\\${end} $5"'), ['string "\\${end} $5"']);
  assert.deepEqual(await kinds("[[a ${end}]]"), ["string [[a ${end}]]"]);
});

test("comments: a line, a doc line, and a block over several lines", async () => {
  const src = "local a = 1 -- trailing end\n--- doc\n--[[ block\nstill block fn class\n]] local b = 2";
  const tokens = lexemes(await tokenize(src));
  assert.deepEqual(
    tokens.filter((t) => t.kind === "comment").map((t) => t.text),
    ["-- trailing end", "--- doc", "--[[ block\nstill block fn class\n]]"],
  );
  // Code after the block comment closes is code again.
  assert.deepEqual(tokens.slice(-4).map((t) => t.kind), ["keyword", "name", "op", "integer"]);
});

test("operators take the longest spelling", async () => {
  const forms: [string, string][] = [
    ["a ..= b", "..="],
    ["a <<= 1", "<<="],
    ["a >>= 1", ">>="],
    ["a ?? b", "??"],
    ["a?.b", "?."],
    ["f(...xs)", "..."],
    ["a .. b", ".."],
    ["a != b", "!="],
    ["a <= b", "<="],
    ["(n) => n", "=>"],
    ["fn() -> nil", "->"],
    ["a += 1", "+="],
  ];
  for (const [src, op] of forms) {
    const tokens = lexemes(await tokenize(src));
    assert.ok(
      tokens.some((t) => t.kind === "op" && t.text === op),
      `${op} in ${src}: ${tokens.map((t) => t.text).join(" ")}`,
    );
  }
});

test("self and super stand apart from other names", async () => {
  const src = "self.super(name)";
  assert.deepEqual(await scopesOf(src, "self"), ["variable.language.saule"]);
  assert.deepEqual(await scopesOf(src, "super"), ["variable.language.saule"]);
});

test("no rule leaves a word of an ordinary program uncoloured", async () => {
  const source = readFileSync(
    path.join(ROOT, "test", "fixtures", "tokens.sau"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const plain = lexemes(await tokenize(source)).filter((t) => t.kind === "plain");
  assert.deepEqual(plain, []);
});
