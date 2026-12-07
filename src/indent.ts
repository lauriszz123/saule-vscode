// Works out the indentation of any line of Saule source.
//
// `saule-lsp` owns *formatting*, but it is not in the loop while you type, so
// the editor needs its own answer to "how far in does this line start?" for
// pressing Enter and for the auto-dedent of `end`.
//
// This is a port of the IntelliJ plugin's `SauleIndentModel` (see
// `saule-intellij`, `src/main/kotlin/com/saule/lang/format/SauleIndentModel.kt`),
// kept deliberately line-for-line comparable with it so the two editors indent
// identically. Both are in turn derived from the printer in
// `crates/saule-fmt/src/lib.rs` in the `saule` repository; keep all three in
// step or the editors and `saule fmt` will disagree.

/** Saule's canonical layout, shared with the indent model's fallbacks. */
export const INDENT_DEFAULT = 2;

/**
 * A block that is currently open.
 *
 * `Interface` is tracked separately because an interface body holds bare
 * method *signatures* — `fn foo()` with no `end` — so `fn` must not open a
 * block there.
 *
 * `Case` is a `match` arm: `case … then` followed by a newline indents its
 * statements, and the arm is closed by the next `case` or by the `match`'s
 * `end` rather than by one of its own.
 *
 * `LoopHeader` is a `for` / `while` whose header has not reached its `do`
 * yet, and `IfHeader` an `if` / `elseif` that has not reached its `then`.
 * Neither is a level until then: a condition broken inside a call's brackets
 * is one level in from the keyword, where `saule fmt` puts it, and the body
 * that follows the `do` or the `then` is one level in as well.
 *
 * The rest are what keep this in step with `saule fmt`:
 *
 * `FnHeader` is a `fn` whose parameter list has not closed. Its body has not
 * started, so it is no level yet.
 *
 * `InlineCase` is `case … then value`. An arm on one line steps nothing in.
 *
 * `Bracket` is open with nothing decided. `SettledBracket` was followed by a
 * line break, so its contents are one level in. `HuggedBracket` holds a block
 * on the line it opened on — `f(fn()` — and stays no level at all.
 */
const enum Frame {
  Block,
  LoopHeader,
  IfHeader,
  Interface,
  Case,
  Bracket,
  FnHeader,
  InlineCase,
  SettledBracket,
  HuggedBracket,
}

function isBracket(frame: Frame | undefined): boolean {
  return (
    frame === Frame.Bracket ||
    frame === Frame.SettledBracket ||
    frame === Frame.HuggedBracket
  );
}

/** Turn the undecided brackets on top of the stack into `to`. */
function decideBrackets(stack: Frame[], to: Frame): void {
  for (let i = stack.length - 1; i >= 0 && stack[i] === Frame.Bracket; i--) {
    stack[i] = to;
  }
}

/**
 * A line has ended with brackets still undecided: their contents start on
 * the next line.
 *
 * However many opened on that line, the contents are one level in, not one
 * per bracket: `HStack(children: {` steps what follows in once, and the `})`
 * that closes both sits back where the line began. So the innermost bracket
 * carries the level and the ones it opened inside carry none.
 */
function settleBrackets(stack: Frame[]): void {
  let innermost = true;
  for (let i = stack.length - 1; i >= 0 && stack[i] === Frame.Bracket; i--) {
    stack[i] = innermost ? Frame.SettledBracket : Frame.HuggedBracket;
    innermost = false;
  }
}

/** Push a frame that opens a block, which hugs any bracket still undecided. */
function pushBlock(stack: Frame[], frame: Frame): void {
  decideBrackets(stack, Frame.HuggedBracket);
  stack.push(frame);
}

/** Keywords that open a block closed by `end` (or, for `repeat`, `until`). */
const BLOCK_OPENERS = new Set([
  "class",
  "enum",
  "repeat",
  "try",
  "match",
]);

/**
 * Loop keywords, whose header runs up to a `do`.
 *
 * Kept apart from [BLOCK_OPENERS] only so that `do` can tell the two uses of
 * itself apart: it terminates a loop header (which has already opened a
 * block), and anywhere else it opens a *trailing block* — `Canvas() do … end`,
 * the sugar for a call whose last argument is a block-bodied lambda
 * (`saule_fmt::trailing_block_arg`). Both bodies are one level in.
 */
const LOOP_OPENERS = new Set(["while", "for"]);

/** Keywords that continue the enclosing block: written one level out. */
const CONTINUATIONS = new Set(["else", "elseif", "catch", "finally"]);

/** Keywords that close the enclosing block: also written one level out. */
const CLOSERS = new Set(["end", "until"]);

/**
 * Every keyword that sits one level out from the body above it.
 *
 * `case` is in here because a `match` arm with a block body is closed by the
 * next `case`, not by an `end`. Typing any of these as the whole of a line is
 * what triggers the editor's auto-dedent.
 */
export const DEDENT_KEYWORDS: ReadonlySet<string> = new Set([
  ...CLOSERS,
  ...CONTINUATIONS,
  "case",
]);

const OPEN_BRACKETS = new Set(["(", "[", "{"]);
const CLOSE_BRACKETS = new Set([")", "]", "}"]);

/**
 * Tokens after which an `fn` starts a *type* rather than a definition.
 *
 * `fn(T) -> U` written as a parameter's type, a local's annotation or a return
 * type has no body and no `end`. Treating its `fn` as a block opener leaves a
 * frame on the stack that nothing ever closes, and the damage compounds: with
 * a stray block on top, the `)` closing the enclosing parameter list no longer
 * matches a bracket frame, so that stays open too.
 *
 * Only these contexts qualify, and each admits nothing but a type: `:`
 * ascribes one, `->` introduces a return type, `<` opens a generic argument
 * list, `as` casts to one and `is` tests against one. (The right-hand side of
 * a `type Name = …` declaration is a type as well, but nothing about the
 * token before a `fn` there says so: the scan tracks that line by line.) Notably absent are `,` and `(` — an anonymous
 * function passed as an argument (`map(xs, fn(x) … end)`) follows those, and
 * it really is a block.
 */
const TYPE_POSITION = new Set([":", "->", "<", "as", "is"]);

/**
 * How far one source line is indented.
 *
 * Split in two because there are two widths: `blocks` is counted in *indent*
 * units (one per enclosing `class` / `fn` / `if` / … block) and
 * `continuations` in *continuation indent* units (one per still-open bracket).
 */
export class SauleIndent {
  constructor(
    readonly blocks: number,
    readonly continuations: number,
  ) {}

  static readonly ZERO = new SauleIndent(0, 0);

  equals(other: SauleIndent): boolean {
    return (
      this.blocks === other.blocks && this.continuations === other.continuations
    );
  }

  /**
   * Render as literal indent text, honouring tabs / spaces / sizes.
   *
   * One continuation is one indent, in spaces or in tabs alike, because that
   * is what `saule fmt` prints: every still-open bracket steps its contents in
   * by a single level. Weighting it double put the caret far to the right of
   * where the formatter later moved the line, inside any call or table.
   */
  render(tabSize: number, insertSpaces: boolean): string {
    const indentSize = tabSize > 0 ? tabSize : INDENT_DEFAULT;
    const levels = this.blocks + this.continuations;

    if (insertSpaces) {
      return " ".repeat(levels * indentSize);
    }
    return "\t".repeat(levels);
  }
}

/**
 * The indent the line spanning `[lineStart, lineEnd)` of `text` should have.
 *
 * The line's own first token matters: `end`, `else` and friends sit one level
 * out from the body they close, so the caller gets the right answer for a line
 * that is already (partly) typed as well as for an empty one.
 */
export function indentForLine(
  text: string,
  lineStart: number,
  lineEnd: number,
): SauleIndent {
  const stack: Frame[] = [];

  let firstOnLine: string | undefined;
  let previous: string | undefined;
  let beforePrevious: string | undefined;
  let previousStart = 0;
  // Inside `type Name = …`, where every `fn` is a type and opens nothing.
  let inAlias = false;
  // One entry per bracket still open, true where it is the parameter list of
  // a function *type*. Everything inside such a list is a type as well, so a
  // `fn` there opens nothing either: `open: fn(string, fn(string) -> nil)`.
  const typeLists: boolean[] = [];
  let lastFnWasType = false;
  const all = [...tokens(text, lineEnd)];
  for (let index = 0; index < all.length; index++) {
    const token = all[index];
    const newLine = text.slice(previousStart, token.start).includes("\n");
    if (newLine) settleBrackets(stack);
    if (token.start >= lineStart) {
      firstOnLine = token.word;
      break;
    }
    // An alias is one line, and begins it: `type`, or `export type`.
    if (newLine || previous === undefined) inAlias = false;
    if (
      token.word === "type" &&
      (newLine || previous === undefined || previous === "export")
    ) {
      inAlias = true;
    }
    const inTypeList = typeLists.length > 0 && typeLists[typeLists.length - 1];
    const depth = stack.length;
    apply(
      token.word,
      previous,
      beforePrevious,
      stack,
      newLine,
      inAlias ||
        inTypeList ||
        (token.word === "fn" && previous === ":" && listClosesOnLine(text, all, index)),
    );
    if (token.word === "fn") {
      // A `fn` that opened nothing was read as a type.
      lastFnWasType = stack.length === depth;
    } else if (OPEN_BRACKETS.has(token.word)) {
      typeLists.push(inTypeList || (previous === "fn" && lastFnWasType));
    } else if (CLOSE_BRACKETS.has(token.word)) {
      typeLists.pop();
    }
    beforePrevious = previous;
    previous = token.word;
    previousStart = token.start;
  }
  // A line with nothing on it yet, which is every line Enter has just made.
  // No token of its own came by to say that the line before it had ended, so
  // say it here: `f({` and Enter is one level in, as it is once a word is
  // typed there, and not one level for each bracket.
  if (firstOnLine === undefined && text.slice(previousStart, lineStart).includes("\n")) {
    settleBrackets(stack);
  }

  let blocks = 0;
  let brackets = 0;
  for (const frame of stack) {
    if (frame === Frame.Bracket || frame === Frame.SettledBracket) {
      brackets++;
    } else if (
      frame !== Frame.HuggedBracket &&
      frame !== Frame.FnHeader &&
      frame !== Frame.LoopHeader &&
      frame !== Frame.IfHeader &&
      frame !== Frame.InlineCase
    ) {
      blocks++;
    }
  }
  const top = stack.length > 0 ? stack[stack.length - 1] : undefined;

  let blockDedent = 0;
  let bracketDedent = 0;
  if (firstOnLine === undefined) {
    // A blank line takes the enclosing block's indent.
  } else if (CLOSERS.has(firstOnLine)) {
    blockDedent = 1 + openCaseFrames(stack);
  } else if (CONTINUATIONS.has(firstOnLine)) {
    blockDedent = 1;
  } else if (firstOnLine === "case") {
    // A `case` only steps out when a previous arm is still open; the first arm
    // of a `match` already sits at the body level.
    if (top === Frame.Case) blockDedent = 1;
  } else if (CLOSE_BRACKETS.has(firstOnLine)) {
    if (top === Frame.Bracket || top === Frame.SettledBracket) bracketDedent = 1;
  }

  return new SauleIndent(
    Math.max(0, blocks - blockDedent),
    Math.max(0, brackets - bracketDedent),
  );
}

/**
 * Whether the bracket around the `fn` at `index` closes on the `fn`'s own
 * line, with no `end` before it does.
 *
 * `name: fn(…)` inside brackets is written two ways. As an argument or a
 * table entry it is a function with a body, `onTap: fn() … end`, and the
 * body's `end` comes before the bracket closes, on that line or a later one.
 * As a parameter of an arrow function it is a type and has no body:
 * `(done: fn(string) -> nil) => nil`. Nothing before the `fn` tells the two
 * apart, so this reads on to the end of the line.
 */
function listClosesOnLine(
  text: string,
  all: readonly Token[],
  index: number,
): boolean {
  let depth = 0;
  for (let i = index + 1; i < all.length; i++) {
    if (text.slice(all[i - 1].start, all[i].start).includes("\n")) return false;
    const word = all[i].word;
    if (word === "end") return false;
    if (OPEN_BRACKETS.has(word)) {
      depth++;
    } else if (CLOSE_BRACKETS.has(word)) {
      if (depth === 0) return true;
      depth--;
    }
  }
  return false;
}

function apply(
  word: string,
  previous: string | undefined,
  beforePrevious: string | undefined,
  stack: Frame[],
  newLine: boolean,
  inAlias: boolean,
): void {
  if (
    previous === "then" &&
    !newLine &&
    stack.length > 0 &&
    stack[stack.length - 1] === Frame.Case
  ) {
    stack[stack.length - 1] = Frame.InlineCase;
  }
  const top = stack.length > 0 ? stack[stack.length - 1] : undefined;
  if (word === "interface") {
    stack.push(Frame.Interface);
  } else if (word === "fn") {
    // Also covers lambdas — `fn(x) … end` is a block like any other. A `fn` in
    // type position (`f: fn(T) -> U`) opens nothing: it is a type, it has no
    // body, and no `end` will ever come for it.
    // `name: fn(x) … end` in a call or a table is a value, not an annotation.
    // Only a parameter list says `name: fn(T) -> U` and means a type.
    const namedValue =
      previous === ":" &&
      isBracket(top) &&
      stack[stack.length - 2] !== Frame.FnHeader &&
      stack[stack.length - 2] !== Frame.Interface;
    // `(fn() -> T)?` after a `:` is a type in brackets.
    const bracketedType =
      previous === "(" &&
      beforePrevious !== undefined &&
      TYPE_POSITION.has(beforePrevious);
    // `v is not fn() -> nil`: the `not` belongs to the `is`.
    const negatedTest = previous === "not" && beforePrevious === "is";
    if (
      top !== Frame.Interface &&
      !bracketedType &&
      !inAlias &&
      !negatedTest &&
      (previous === undefined || namedValue || !TYPE_POSITION.has(previous))
    ) {
      pushBlock(stack, Frame.FnHeader);
    }
  } else if (word === "if") {
    pushBlock(stack, Frame.IfHeader);
  } else if (word === "elseif") {
    // The block it continues is a header again until this `then`.
    if (top === Frame.Block) stack[stack.length - 1] = Frame.IfHeader;
  } else if (word === "then") {
    if (top === Frame.IfHeader) stack[stack.length - 1] = Frame.Block;
  } else if (BLOCK_OPENERS.has(word)) {
    pushBlock(stack, Frame.Block);
  } else if (LOOP_OPENERS.has(word)) {
    pushBlock(stack, Frame.LoopHeader);
  } else if (word === "do") {
    // Closing a loop header costs nothing — `for`/`while` opened the block
    // already — but a `do` anywhere else is a trailing block, and that one is
    // its own level.
    if (top === Frame.LoopHeader) {
      stack[stack.length - 1] = Frame.Block;
    } else {
      pushBlock(stack, Frame.Block);
    }
  } else if (CLOSERS.has(word)) {
    closeBlock(stack);
  } else if (word === "case") {
    if (top === Frame.Case || top === Frame.InlineCase) stack.pop();
    stack.push(Frame.Case);
  } else if (OPEN_BRACKETS.has(word)) {
    // `Dropdown(items) do (index: integer)`: a trailing block that takes
    // parameters. Like a `fn`, its body starts once the list has closed.
    if (word === "(" && previous === "do" && top === Frame.Block) {
      stack[stack.length - 1] = Frame.FnHeader;
    }
    stack.push(Frame.Bracket);
  } else if (CLOSE_BRACKETS.has(word)) {
    if (isBracket(top)) {
      stack.pop();
      if (stack[stack.length - 1] === Frame.FnHeader) {
        stack[stack.length - 1] = Frame.Block;
      }
    }
  }
}

/**
 * Pop one real block. Any `case` arms — and any brackets left open by
 * half-typed code — are discarded with it, mirroring how `end` closes a
 * `match` and all of its arms at once.
 */
function closeBlock(stack: Frame[]): void {
  while (
    stack.length > 0 &&
    stack[stack.length - 1] !== Frame.Block &&
    stack[stack.length - 1] !== Frame.FnHeader &&
    stack[stack.length - 1] !== Frame.LoopHeader &&
    stack[stack.length - 1] !== Frame.IfHeader &&
    stack[stack.length - 1] !== Frame.Interface
  ) {
    stack.pop();
  }
  if (stack.length > 0) stack.pop();
}

/** `match` arms open above the block that `end` is about to close. */
function openCaseFrames(stack: Frame[]): number {
  let n = 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i] === Frame.Case) {
      n++;
    } else if (isBracket(stack[i]) || stack[i] === Frame.InlineCase) {
      // Half-typed code or a one-line arm; not a level of its own here.
    } else {
      return n;
    }
  }
  return n;
}

/**
 * True when the word being typed just before `offset` is the whole of its line
 * and could change that line's indent — i.e. it is one of [DEDENT_KEYWORDS],
 * or it *was* one until the character that has just extended it (`end` →
 * `endless`), which has to put the indent back.
 *
 * Only the text left of the caret is looked at; whatever follows on the line is
 * [indentForLine]'s business, and it already answers correctly for a line whose
 * first token turns out not to be a closer.
 */
export function keywordTypedAt(text: string, offset: number): boolean {
  let lineStart = offset;
  while (lineStart > 0 && text[lineStart - 1] !== "\n") lineStart--;

  const word = text.slice(lineStart, offset).trim();
  if (word.length === 0 || word.length > MAX_KEYWORD_LENGTH + 1) return false;
  if (!/^[A-Za-z]+$/.test(word)) return false;

  return DEDENT_KEYWORDS.has(word) || DEDENT_KEYWORDS.has(word.slice(0, -1));
}

const MAX_KEYWORD_LENGTH = Math.max(
  ...[...DEDENT_KEYWORDS].map((k) => k.length),
);

// ── tokenizer ───────────────────────────────────────────────────────────────

interface Token {
  readonly word: string;
  readonly start: number;
}

/**
 * The significant tokens of `text` up to `limit`, in order.
 *
 * Whitespace and comments carry no block structure and are skipped; strings are
 * skipped whole, so `"end end end"` contributes nothing. Mirrors the token
 * rules of `crates/saule-lexer` closely enough for the stack machine above —
 * in particular multi-character operators are matched longest-first, or `->`
 * would arrive as `-` then `>` and stop marking a return type.
 */
function* tokens(text: string, limit: number): Generator<Token> {
  for (const token of rawTokens(text, limit)) {
    yield token;
  }
}

/**
 * A word written straight after a `.` or a `?.` is a member's name, whatever
 * it spells: `String.match(s, p)` calls a function and opens no `match`, and
 * `range.end` closes nothing. The parser reads it the same way
 * (`Parser::member_name`), and only when nothing stands between the dot and
 * the word. Such a word is handed on with its dot, so that it is no keyword
 * to anything that asks.
 */
function* rawTokens(text: string, limit: number): Generator<Token> {
  let dotEnd = -1;
  for (const token of scan(text, limit)) {
    if (dotEnd === token.start && isIdentStart(token.word[0])) {
      yield { word: "." + token.word, start: token.start };
    } else {
      yield token;
    }
    dotEnd =
      token.word === "." || token.word === "?."
        ? token.start + token.word.length
        : -1;
  }
}

function* scan(text: string, limit: number): Generator<Token> {
  const end = Math.min(limit, text.length);
  let i = 0;
  while (i < end) {
    const c = text[i];

    if (isSpace(c)) {
      i++;
      continue;
    }

    // Comments: `--[[ … ]]` block, `--` line. Checked before the `-` operator.
    if (c === "-" && text[i + 1] === "-") {
      if (text[i + 2] === "[" && text[i + 3] === "[") {
        const close = text.indexOf("]]", i + 4);
        i = close < 0 ? text.length : close + 2;
      } else {
        const nl = text.indexOf("\n", i + 2);
        i = nl < 0 ? text.length : nl;
      }
      continue;
    }

    // Both quote styles, as in Lua; the opening quote is the only one that
    // closes the literal, and an unterminated one stops at the newline.
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length) {
        const ch = text[j];
        if (ch === "\\") {
          j += 2;
        } else if (ch === c) {
          j++;
          break;
        } else if (ch === "\n") {
          break;
        } else {
          j++;
        }
      }
      i = j;
      continue;
    }

    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text[j])) j++;
      yield { word: text.slice(i, j), start: i };
      i = j;
      continue;
    }

    if (isDigit(c)) {
      let j = i + 1;
      while (j < text.length && (isIdentPart(text[j]) || text[j] === ".")) j++;
      yield { word: text.slice(i, j), start: i };
      i = j;
      continue;
    }

    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    if (THREE_CHAR_OPS.has(three)) {
      yield { word: three, start: i };
      i += 3;
    } else if (TWO_CHAR_OPS.has(two)) {
      yield { word: two, start: i };
      i += 2;
    } else {
      yield { word: c, start: i };
      i++;
    }
  }
}

const THREE_CHAR_OPS = new Set(["...", "..=", "<<=", ">>="]);
// `<<` and `>>` have to be here, not just for tidiness: `<` is a
// TYPE_POSITION token, so a shift tokenized as two `<`s would read as an open
// generic argument list and indent the next line as a type.
const TWO_CHAR_OPS = new Set([
  "..",
  "<<",
  ">>",
  "&=",
  "|=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "^=",
  "?.",
  "??",
  "==",
  "!=",
  "<=",
  ">=",
  "->",
  "=>",
]);

function isSpace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
}

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function isIdentStart(c: string): boolean {
  return c === "_" || /\p{L}/u.test(c);
}

function isIdentPart(c: string): boolean {
  return c === "_" || /[\p{L}\p{N}]/u.test(c);
}
