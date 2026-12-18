import { tokenize, type Token } from "./lexer.ts";
import { EvalError, type Path, type Value } from "./value.ts";

export type BinaryOp = "+" | "-" | "*" | "/" | "//" | "%";
export type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";

export type Ast =
  | { k: "lit"; value: Value }
  | { k: "name"; parts: string[] }
  | { k: "neg"; arg: Ast }
  | { k: "not"; arg: Ast }
  | { k: "and" | "or"; left: Ast; right: Ast }
  | { k: "bin"; op: BinaryOp; left: Ast; right: Ast }
  | { k: "cmp"; op: CompareOp; left: Ast; right: Ast }
  | { k: "call"; name: string; args: Ast[] };

const COMPARE_OPS = new Set<string>(["==", "!=", "<", "<=", ">", ">="]);
const ADD_OPS = new Set<string>(["+", "-"]);
const MUL_OPS = new Set<string>(["*", "/", "//", "%"]);

function describe(tk: Token): string {
  return tk.t === "end" ? "end of expression" : tk.t === "num" ? tk.v.toString() : JSON.stringify(tk.v);
}

class Parser {
  private i = 0;
  private readonly tokens: Token[];

  constructor(
    private readonly src: string,
    private readonly path: Path,
  ) {
    this.tokens = tokenize(src, path);
  }

  parse(): Ast {
    const e = this.or();
    if (this.peek().t !== "end") this.fail(`unexpected ${describe(this.peek())}`);
    return e;
  }

  private peek(): Token {
    return this.tokens[this.i]!;
  }

  private isOp(ops: Set<string>): boolean {
    const tk = this.peek();
    return tk.t === "op" && ops.has(tk.v);
  }

  private isToken(t: "op" | "kw", v: string): boolean {
    const tk = this.peek();
    return tk.t === t && tk.v === v;
  }

  private fail(what: string): never {
    throw new EvalError("EVL-01", this.path, `expression "${this.src}": ${what}`);
  }

  private next(): Token {
    return this.tokens[this.i++]!;
  }

  private expectOp(v: string): void {
    if (!this.isToken("op", v)) this.fail(`expected "${v}", found ${describe(this.peek())}`);
    this.i++;
  }

  private opValue(): string {
    return (this.next() as { v: string }).v;
  }

  private or(): Ast {
    let e = this.and();
    while (this.isToken("kw", "or")) {
      this.i++;
      e = { k: "or", left: e, right: this.and() };
    }
    return e;
  }

  private and(): Ast {
    let e = this.not();
    while (this.isToken("kw", "and")) {
      this.i++;
      e = { k: "and", left: e, right: this.not() };
    }
    return e;
  }

  private not(): Ast {
    if (this.isToken("kw", "not")) {
      this.i++;
      return { k: "not", arg: this.not() };
    }
    return this.cmp();
  }

  private cmp(): Ast {
    const left = this.add();
    if (!this.isOp(COMPARE_OPS)) return left;
    const op = this.opValue() as CompareOp;
    const e: Ast = { k: "cmp", op, left, right: this.add() };
    if (this.isOp(COMPARE_OPS)) this.fail("comparisons cannot be chained");
    return e;
  }

  private add(): Ast {
    let e = this.mul();
    while (this.isOp(ADD_OPS)) e = { k: "bin", op: this.opValue() as BinaryOp, left: e, right: this.mul() };
    return e;
  }

  private mul(): Ast {
    let e = this.unary();
    while (this.isOp(MUL_OPS)) e = { k: "bin", op: this.opValue() as BinaryOp, left: e, right: this.unary() };
    return e;
  }

  private unary(): Ast {
    if (this.isToken("op", "-")) {
      this.i++;
      return { k: "neg", arg: this.unary() };
    }
    return this.primary();
  }

  private primary(): Ast {
    const tk = this.peek();
    switch (tk.t) {
      case "num":
      case "str":
        this.i++;
        return { k: "lit", value: tk.v };
      case "kw":
        if (tk.v === "true" || tk.v === "false") {
          this.i++;
          return { k: "lit", value: tk.v === "true" };
        }
        break;
      case "op":
        if (tk.v === "(") {
          this.i++;
          const e = this.or();
          this.expectOp(")");
          return e;
        }
        break;
      case "name":
        this.i++;
        return this.isToken("op", "(") ? this.call(tk.v) : this.name(tk.v);
      case "end":
        break;
    }
    return this.fail(`${describe(tk)} is not allowed here`);
  }

  private call(name: string): Ast {
    this.i++;
    const args: Ast[] = [];
    if (!this.isToken("op", ")")) {
      args.push(this.or());
      while (this.isToken("op", ",")) {
        this.i++;
        args.push(this.or());
      }
    }
    this.expectOp(")");
    return { k: "call", name, args };
  }

  private name(first: string): Ast {
    const parts = [first];
    while (this.isToken("op", ".")) {
      this.i++;
      const tk = this.next();
      if (tk.t !== "name") this.fail(`expected a name after ".", found ${describe(tk)}`);
      parts.push(tk.v);
    }
    return { k: "name", parts };
  }
}

const cache = new Map<string, Ast>();

export function parseExpr(src: string, path: Path): Ast {
  let ast = cache.get(src);
  if (ast === undefined) {
    ast = new Parser(src, path).parse();
    cache.set(src, ast);
  }
  return ast;
}
