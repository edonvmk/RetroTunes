export interface EvalContextNamespaces {
  rtunes: Record<string, number>;
  bliss: Record<string, number>;
  sonic: Record<string, number>;
  genre: Record<string, number>;
  lb: Record<string, number>;
  pop: Record<string, number>;
  track: Record<string, number>;
  user: Record<string, number>;
}

export class SandboxSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxSecurityError';
  }
}

export class SandboxSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxSyntaxError';
  }
}

export class SandboxStepLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxStepLimitError';
  }
}

export const MAX_AST_NODES = 500;
export const MAX_EVAL_STEPS = 500;

const ALLOWED_NAMESPACES = new Set(['rtunes', 'bliss', 'sonic', 'genre', 'lb', 'pop', 'track', 'user']);
const FORBIDDEN_IDENTIFIERS = new Set([
  'eval',
  'function',
  'Function',
  'process',
  'require',
  'global',
  'globalThis',
  'window',
  'self',
  'this',
  'constructor',
  '__proto__',
  'prototype',
  'module',
  'exports',
  'fetch',
  'import',
  'while',
  'for',
  'do',
  'new',
  'class',
  'delete',
  'throw',
  'try',
  'catch',
  'await',
  'async',
]);

const MATH_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  ln: (x) => (x > 0 ? Math.log(x) : 0),
  log10: (x) => (x > 0 ? Math.log10(x) : 0),
  sqrt: (x) => (x >= 0 ? Math.sqrt(x) : 0),
  abs: (x) => Math.abs(x),
  min: (...args) => (args.length > 0 ? Math.min(...args) : 0),
  max: (...args) => (args.length > 0 ? Math.max(...args) : 0),
  clamp: (x, lo, hi) => Math.max(lo ?? 0, Math.min(hi ?? 1, x)),
  pow: (base, exp) => {
    const r = Math.pow(base, exp);
    return Number.isFinite(r) ? r : 0;
  },
  round: (x) => Math.round(x),
};

type TokenType =
  | 'number'
  | 'ident'
  | 'op'
  | 'paren'
  | 'brace'
  | 'comma'
  | 'semi'
  | 'dot'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    // Comments: // or /* ... */
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch, pos: i++ });
      continue;
    }
    if (ch === '{' || ch === '}') {
      tokens.push({ type: 'brace', value: ch, pos: i++ });
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch, pos: i++ });
      continue;
    }
    if (ch === ';') {
      tokens.push({ type: 'semi', value: ch, pos: i++ });
      continue;
    }
    if (ch === '.') {
      tokens.push({ type: 'dot', value: ch, pos: i++ });
      continue;
    }

    // Multi-char operators
    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }

    if ('+-*/%^<>!='.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i++ });
      continue;
    }

    // Numbers (digits and optional decimal)
    if (ch >= '0' && ch <= '9') {
      const start = i;
      let hasDot = false;
      while (i < len) {
        const c = src[i];
        if (c >= '0' && c <= '9') {
          i++;
        } else if (c === '.' && !hasDot && src[i + 1] >= '0' && src[i + 1] <= '9') {
          hasDot = true;
          i++;
        } else {
          break;
        }
      }
      tokens.push({ type: 'number', value: src.slice(start, i), pos: start });
      continue;
    }

    // Identifiers & keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (i < len) {
        const c = src[i];
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_'
        ) {
          i++;
        } else {
          break;
        }
      }
      const ident = src.slice(start, i);
      if (FORBIDDEN_IDENTIFIERS.has(ident)) {
        throw new SandboxSecurityError(`Forbidden identifier "${ident}" is not allowed in eGenius sandbox.`);
      }
      tokens.push({ type: 'ident', value: ident, pos: start });
      continue;
    }

    throw new SandboxSyntaxError(`Unexpected character "${ch}" at position ${i}.`);
  }

  tokens.push({ type: 'eof', value: '', pos: len });
  return tokens;
}

export type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'member'; ns: string; prop: string }
  | { kind: 'unary'; op: string; arg: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'call'; fn: string; args: ExprNode[] };

export type StmtNode =
  | { kind: 'let'; name: string; value: ExprNode }
  | { kind: 'assign'; name: string; value: ExprNode }
  | { kind: 'return'; value: ExprNode }
  | { kind: 'if'; cond: ExprNode; thenBranch: StmtNode[]; elseBranch: StmtNode[] }
  | { kind: 'expr'; value: ExprNode };

export interface CompiledAst {
  mode: 'expression' | 'script';
  expr?: ExprNode;
  statements?: StmtNode[];
  nodeCount: number;
}

class Parser {
  private pos = 0;
  public nodeCount = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.tokens.length - 1, this.pos + offset)];
  }

  private consume(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  private expect(type: TokenType, value?: string): Token {
    const t = this.peek();
    if (t.type !== type || (value !== undefined && t.value !== value)) {
      throw new SandboxSyntaxError(
        `Expected ${value || type} at pos ${t.pos}, got "${t.value || t.type}".`
      );
    }
    return this.consume();
  }

  private countNode(): void {
    this.nodeCount++;
    if (this.nodeCount > MAX_AST_NODES) {
      throw new SandboxStepLimitError(
        `Expression exceeds maximum AST size of ${MAX_AST_NODES} nodes.`
      );
    }
  }

  parseExpression(): ExprNode {
    return this.parseOr();
  }

  parseProgram(): StmtNode[] {
    const stmts: StmtNode[] = [];
    while (this.peek().type !== 'eof') {
      if (this.peek().type === 'semi') {
        this.consume();
        continue;
      }
      stmts.push(this.parseStatement());
    }
    return stmts;
  }

  private parseStatement(): StmtNode {
    const tok = this.peek();
    this.countNode();

    if (tok.type === 'ident' && tok.value === 'let') {
      this.consume();
      const nameTok = this.expect('ident');
      if (ALLOWED_NAMESPACES.has(nameTok.value)) {
        throw new SandboxSecurityError(`Cannot shadow read-only namespace "${nameTok.value}".`);
      }
      this.expect('op', '=');
      const value = this.parseExpression();
      if (this.peek().type === 'semi') this.consume();
      return { kind: 'let', name: nameTok.value, value };
    }

    if (tok.type === 'ident' && tok.value === 'return') {
      this.consume();
      const value = this.parseExpression();
      if (this.peek().type === 'semi') this.consume();
      return { kind: 'return', value };
    }

    if (tok.type === 'ident' && tok.value === 'if') {
      this.consume();
      this.expect('paren', '(');
      const cond = this.parseExpression();
      this.expect('paren', ')');
      const thenBranch = this.parseBlock();
      let elseBranch: StmtNode[] = [];
      if (this.peek().type === 'ident' && this.peek().value === 'else') {
        this.consume();
        if (this.peek().type === 'ident' && this.peek().value === 'if') {
          elseBranch = [this.parseStatement()];
        } else {
          elseBranch = this.parseBlock();
        }
      }
      return { kind: 'if', cond, thenBranch, elseBranch };
    }

    if (tok.type === 'ident' && this.peek(1).type === 'op' && this.peek(1).value === '=') {
      const nameTok = this.consume();
      if (ALLOWED_NAMESPACES.has(nameTok.value)) {
        throw new SandboxSecurityError(`Cannot overwrite read-only namespace "${nameTok.value}".`);
      }
      this.consume(); // '='
      const value = this.parseExpression();
      if (this.peek().type === 'semi') this.consume();
      return { kind: 'assign', name: nameTok.value, value };
    }

    const expr = this.parseExpression();
    if (this.peek().type === 'semi') this.consume();
    return { kind: 'expr', value: expr };
  }

  private parseBlock(): StmtNode[] {
    this.expect('brace', '{');
    const stmts: StmtNode[] = [];
    while (!(this.peek().type === 'brace' && this.peek().value === '}')) {
      if (this.peek().type === 'eof') {
        throw new SandboxSyntaxError('Unterminated block "{ ... }".');
      }
      if (this.peek().type === 'semi') {
        this.consume();
        continue;
      }
      stmts.push(this.parseStatement());
    }
    this.expect('brace', '}');
    return stmts;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.peek().type === 'op' && this.peek().value === '||') {
      this.countNode();
      const op = this.consume().value;
      const right = this.parseAnd();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEq();
    while (this.peek().type === 'op' && this.peek().value === '&&') {
      this.countNode();
      const op = this.consume().value;
      const right = this.parseEq();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseEq(): ExprNode {
    let left = this.parseRel();
    while (this.peek().type === 'op' && (this.peek().value === '==' || this.peek().value === '!=')) {
      this.countNode();
      const op = this.consume().value;
      const right = this.parseRel();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseRel(): ExprNode {
    let left = this.parseAdd();
    while (
      this.peek().type === 'op' &&
      (this.peek().value === '<' ||
        this.peek().value === '<=' ||
        this.peek().value === '>' ||
        this.peek().value === '>=')
    ) {
      this.countNode();
      const op = this.consume().value;
      const right = this.parseAdd();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseAdd(): ExprNode {
    let left = this.parseMul();
    while (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      this.countNode();
      const op = this.consume().value;
      const right = this.parseMul();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMul(): ExprNode {
    let left = this.parsePow();
    while (
      this.peek().type === 'op' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      this.countNode();
      const op = this.consume().value;
      const right = this.parsePow();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parsePow(): ExprNode {
    const left = this.parseUnary();
    if (this.peek().type === 'op' && this.peek().value === '^') {
      this.countNode();
      this.consume();
      const right = this.parsePow();
      return { kind: 'binary', op: '^', left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (
      this.peek().type === 'op' &&
      (this.peek().value === '-' || this.peek().value === '+' || this.peek().value === '!')
    ) {
      this.countNode();
      const op = this.consume().value;
      const arg = this.parseUnary();
      return { kind: 'unary', op, arg };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    this.countNode();

    if (tok.type === 'number') {
      this.consume();
      return { kind: 'num', value: Number(tok.value) };
    }

    if (tok.type === 'paren' && tok.value === '(') {
      this.consume();
      const inner = this.parseExpression();
      this.expect('paren', ')');
      return inner;
    }

    if (tok.type === 'ident') {
      this.consume();
      if (tok.value === 'true') return { kind: 'num', value: 1 };
      if (tok.value === 'false') return { kind: 'num', value: 0 };

      // Function call: fn(a, b, ...)
      if (this.peek().type === 'paren' && this.peek().value === '(') {
        if (!Object.prototype.hasOwnProperty.call(MATH_FUNCTIONS, tok.value)) {
          throw new SandboxSecurityError(`Function "${tok.value}" is not permitted in eGenius sandbox.`);
        }
        this.consume();
        const args: ExprNode[] = [];
        if (!(this.peek().type === 'paren' && this.peek().value === ')')) {
          args.push(this.parseExpression());
          while (this.peek().type === 'comma') {
            this.consume();
            args.push(this.parseExpression());
          }
        }
        this.expect('paren', ')');
        return { kind: 'call', fn: tok.value, args };
      }

      // Namespace member: ns.prop
      if (this.peek().type === 'dot') {
        this.consume();
        const propTok = this.expect('ident');
        if (!ALLOWED_NAMESPACES.has(tok.value)) {
          throw new SandboxSecurityError(`Namespace "${tok.value}" is not allowed.`);
        }
        return { kind: 'member', ns: tok.value, prop: propTok.value };
      }

      if (ALLOWED_NAMESPACES.has(tok.value)) {
        throw new SandboxSyntaxError(`Namespace "${tok.value}" must be indexed with a property (e.g. ${tok.value}.sim).`);
      }

      return { kind: 'var', name: tok.value };
    }

    throw new SandboxSyntaxError(`Unexpected token "${tok.value || tok.type}" at pos ${tok.pos}.`);
  }
}

export function compileExpression(src: string): CompiledAst {
  const tokens = tokenize(src || '0');
  const parser = new Parser(tokens);
  const expr = parser.parseExpression();
  if (tokens[parser['pos']]?.type !== 'eof') {
    const leftover = tokens[parser['pos']];
    throw new SandboxSyntaxError(`Unexpected trailing token "${leftover.value}" at pos ${leftover.pos}.`);
  }
  return { mode: 'expression', expr, nodeCount: parser.nodeCount };
}

export function compileScript(src: string): CompiledAst {
  const tokens = tokenize(src || 'return 0;');
  const parser = new Parser(tokens);
  const statements = parser.parseProgram();
  return { mode: 'script', statements, nodeCount: parser.nodeCount };
}

function makeReadOnlyNamespaces(ctx: EvalContextNamespaces): Record<string, Record<string, number>> {
  const root: Record<string, Record<string, number>> = Object.create(null);
  for (const ns of ALLOWED_NAMESPACES) {
    const srcNs = (ctx as unknown as Record<string, Record<string, number>>)[ns] || {};
    const frozenNs: Record<string, number> = Object.create(null);
    for (const [k, v] of Object.entries(srcNs)) {
      frozenNs[k] = typeof v === 'number' && Number.isFinite(v) ? v : 0;
    }
    root[ns] = Object.freeze(frozenNs);
  }
  return Object.freeze(root);
}

export function evaluateCompiled(
  ast: CompiledAst,
  ctx: EvalContextNamespaces,
  maxSteps = MAX_EVAL_STEPS
): number {
  const namespaces = makeReadOnlyNamespaces(ctx);
  const locals = new Map<string, number>();
  let steps = 0;

  const tick = () => {
    steps++;
    if (steps > maxSteps) {
      throw new SandboxStepLimitError(`Exceeded sandbox evaluation limit (${maxSteps} steps).`);
    }
  };

  const evalExpr = (node: ExprNode): number => {
    tick();
    switch (node.kind) {
      case 'num':
        return node.value;
      case 'var': {
        if (!locals.has(node.name)) {
          throw new SandboxSyntaxError(`Undefined variable "${node.name}".`);
        }
        return locals.get(node.name)!;
      }
      case 'member': {
        const nsObj = namespaces[node.ns];
        if (!nsObj || !Object.prototype.hasOwnProperty.call(nsObj, node.prop)) {
          return 0;
        }
        return nsObj[node.prop];
      }
      case 'unary': {
        const val = evalExpr(node.arg);
        if (node.op === '-') return -val;
        if (node.op === '+') return +val;
        if (node.op === '!') return val ? 0 : 1;
        return val;
      }
      case 'binary': {
        if (node.op === '&&') {
          return evalExpr(node.left) ? (evalExpr(node.right) ? 1 : 0) : 0;
        }
        if (node.op === '||') {
          return evalExpr(node.left) ? 1 : evalExpr(node.right) ? 1 : 0;
        }
        const l = evalExpr(node.left);
        const r = evalExpr(node.right);
        switch (node.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            return Math.abs(r) < 1e-9 ? 0 : l / r;
          case '%':
            return Math.abs(r) < 1e-9 ? 0 : l % r;
          case '^': {
            const p = Math.pow(l, r);
            return Number.isFinite(p) ? p : 0;
          }
          case '==':
            return Math.abs(l - r) < 1e-9 ? 1 : 0;
          case '!=':
            return Math.abs(l - r) >= 1e-9 ? 1 : 0;
          case '<':
            return l < r ? 1 : 0;
          case '<=':
            return l <= r ? 1 : 0;
          case '>':
            return l > r ? 1 : 0;
          case '>=':
            return l >= r ? 1 : 0;
          default:
            return 0;
        }
      }
      case 'call': {
        const fn = MATH_FUNCTIONS[node.fn];
        if (!fn) {
          throw new SandboxSecurityError(`Function "${node.fn}" is not permitted.`);
        }
        const args = node.args.map((a) => evalExpr(a));
        const res = fn(...args);
        return Number.isFinite(res) ? res : 0;
      }
    }
  };

  if (ast.mode === 'expression') {
    const val = ast.expr ? evalExpr(ast.expr) : 0;
    return Number.isFinite(val) ? val : 0;
  }

  let returnedValue: number | null = null;
  let lastExprVal = 0;

  const execBlock = (stmts: StmtNode[]): void => {
    for (const stmt of stmts) {
      if (returnedValue !== null) return;
      tick();
      switch (stmt.kind) {
        case 'let':
          locals.set(stmt.name, evalExpr(stmt.value));
          break;
        case 'assign':
          if (!locals.has(stmt.name)) {
            throw new SandboxSyntaxError(`Cannot assign to undeclared variable "${stmt.name}"; use "let".`);
          }
          locals.set(stmt.name, evalExpr(stmt.value));
          break;
        case 'return':
          returnedValue = evalExpr(stmt.value);
          return;
        case 'if':
          if (evalExpr(stmt.cond) !== 0) {
            execBlock(stmt.thenBranch);
          } else if (stmt.elseBranch.length > 0) {
            execBlock(stmt.elseBranch);
          }
          break;
        case 'expr':
          lastExprVal = evalExpr(stmt.value);
          break;
      }
    }
  };

  execBlock(ast.statements || []);
  const finalVal = returnedValue !== null ? returnedValue : lastExprVal;
  return Number.isFinite(finalVal) ? finalVal : 0;
}

export function createSampleEvalContext(): EvalContextNamespaces {
  return {
    rtunes: {
      composite: 0.82,
      scene: 0.78,
      era: 0.9,
      variant_sim: 1.0,
    },
    bliss: {
      euclidean_sim: 0.84,
      cosine_sim: 0.86,
      chain_step_sim: 0.81,
      hex_match: 1,
      csls: 0.78,
      z_sim: 0.8,
      bpm_ratio: 0.95,
    },
    sonic: {
      hex_match: 1,
      hex_prefix_match: 0.75,
      sim: 0.82,
      csls: 0.78,
      z_sim: 0.8,
      bpm_ratio: 0.95,
      energy: 0.72,
      tempo: 0.65,
      grit: 0.58,
      brightness: 0.6,
      low_end: 0.7,
      dynamics: 0.55,
      harmony: 0.68,
      rhythm: 0.74,
    },
    genre: {
      raw: 0.7,
      pmi: 0.62,
      asym_cosine: 0.76,
    },
    lb: {
      track_plays: 33660,
      track_listeners: 4822,
      artist_top_plays: 326314,
      artist_total_plays: 1200000,
      replay_ratio: 6.98,
      similar_artist: 0.85,
      radio_score: 0.88,
    },
    pop: {
      relative: 0.75,
      log_ratio: 0.78,
      rarity: 0.65,
    },
    track: {
      year: 2005,
      era_sim: 0.9,
      duration: 245,
      is_live: 0,
      is_instrumental: 0,
      variant_sim: 1.0,
    },
    user: {
      loved: 1,
      rating: 5,
      play_count: 12,
      taste_likeliness: 0.84,
    },
  };
}

export function validateEGeniusExpression(payload: {
  mode: 'expression' | 'script';
  code: string;
}): { valid: boolean; nodeCount?: number; sampleOutput?: number; error?: string } {
  try {
    const trimmed = (payload.code || '').trim();
    if (!trimmed) {
      return { valid: false, error: 'Expression or script cannot be empty.' };
    }
    const compiled =
      payload.mode === 'script' ? compileScript(trimmed) : compileExpression(trimmed);
    const sampleOutput = evaluateCompiled(compiled, createSampleEvalContext(), MAX_EVAL_STEPS);
    return {
      valid: true,
      nodeCount: compiled.nodeCount,
      sampleOutput: Math.round(sampleOutput * 100000) / 100000,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
