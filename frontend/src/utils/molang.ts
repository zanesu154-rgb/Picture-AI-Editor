/**
 * Lightweight, safe recursive-descent Molang expression evaluator for MCBE
 * render_controllers, part_visibility, and UI bone animations.
 */

export type MolangVars = Record<string, number>;

type Token =
  | { kind: 'num'; val: number }
  | { kind: 'id'; val: string }
  | { kind: 'op'; val: string };

const TOKEN_RE =
  /\s*(?:(\d+(?:\.\d+)?)|([a-zA-Z_][\w.]*)|(==|!=|<=|>=|&&|\|\||\?\?|[()?:!<>+\-*/,]))/y;

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let idx = 0;
  while (idx < src.length) {
    TOKEN_RE.lastIndex = idx;
    const m = TOKEN_RE.exec(src);
    if (!m) {
      idx++;
      continue;
    }
    if (m[1] !== undefined) {
      tokens.push({ kind: 'num', val: parseFloat(m[1]) });
    } else if (m[2] !== undefined) {
      const low = m[2].toLowerCase();
      if (low === 'true') tokens.push({ kind: 'num', val: 1 });
      else if (low === 'false') tokens.push({ kind: 'num', val: 0 });
      else tokens.push({ kind: 'id', val: low });
    } else if (m[3] !== undefined) {
      tokens.push({ kind: 'op', val: m[3] });
    }
    idx = TOKEN_RE.lastIndex;
  }
  return tokens;
}

const astCache = new Map<string, Token[]>();

export function evalMolang(expr: unknown, vars: MolangVars): number {
  if (typeof expr === 'number') return Number.isFinite(expr) ? expr : 0;
  if (typeof expr === 'boolean') return expr ? 1 : 0;
  if (typeof expr !== 'string') return 0;
  const trimmed = expr.trim();
  if (!trimmed) return 0;
  const asNum = Number(trimmed);
  if (!Number.isNaN(asNum)) return asNum;

  let tokens = astCache.get(trimmed);
  if (!tokens) {
    tokens = tokenize(trimmed);
    if (astCache.size > 2000) astCache.clear();
    astCache.set(trimmed, tokens);
  }
  if (tokens.length === 0) return 0;

  let pos = 0;
  const peek = () => tokens![pos];
  const next = () => tokens![pos++];

  function parseTernary(): number {
    const cond = parseNullish();
    if (peek()?.kind === 'op' && peek()?.val === '?') {
      next();
      const tVal = parseTernary();
      if (peek()?.kind === 'op' && peek()?.val === ':') {
        next();
        const fVal = parseTernary();
        return cond ? tVal : fVal;
      }
      return cond ? tVal : 0;
    }
    return cond;
  }

  function parseNullish(): number {
    let left = parseOr();
    while (peek()?.kind === 'op' && peek()?.val === '??') {
      next();
      const right = parseOr();
      left = Number.isFinite(left) ? left : right;
    }
    return left;
  }

  function parseOr(): number {
    let left = parseAnd();
    while (peek()?.kind === 'op' && peek()?.val === '||') {
      next();
      const right = parseAnd();
      left = left || right ? 1 : 0;
    }
    return left;
  }

  function parseAnd(): number {
    let left = parseEq();
    while (peek()?.kind === 'op' && peek()?.val === '&&') {
      next();
      const right = parseEq();
      left = left && right ? 1 : 0;
    }
    return left;
  }

  function parseEq(): number {
    let left = parseCmp();
    while (peek()?.kind === 'op' && (peek()?.val === '==' || peek()?.val === '!=')) {
      const op = next().val;
      const right = parseCmp();
      left = op === '==' ? (left === right ? 1 : 0) : left !== right ? 1 : 0;
    }
    return left;
  }

  function parseCmp(): number {
    let left = parseAdd();
    while (peek()?.kind === 'op' && ['<', '<=', '>', '>='].includes(peek()!.val as string)) {
      const op = next().val;
      const right = parseAdd();
      if (op === '<') left = left < right ? 1 : 0;
      else if (op === '<=') left = left <= right ? 1 : 0;
      else if (op === '>') left = left > right ? 1 : 0;
      else left = left >= right ? 1 : 0;
    }
    return left;
  }

  function parseAdd(): number {
    let left = parseMul();
    while (peek()?.kind === 'op' && (peek()?.val === '+' || peek()?.val === '-')) {
      const op = next().val;
      const right = parseMul();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMul(): number {
    let left = parseUnary();
    while (peek()?.kind === 'op' && (peek()?.val === '*' || peek()?.val === '/')) {
      const op = next().val;
      const right = parseUnary();
      left = op === '*' ? left * right : right === 0 ? 0 : left / right;
    }
    return left;
  }

  function parseUnary(): number {
    if (peek()?.kind === 'op' && peek()?.val === '!') {
      next();
      return parseUnary() ? 0 : 1;
    }
    if (peek()?.kind === 'op' && peek()?.val === '-') {
      next();
      return -parseUnary();
    }
    if (peek()?.kind === 'op' && peek()?.val === '+') {
      next();
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) return 0;
    if (tok.kind === 'num') {
      next();
      return tok.val;
    }
    if (tok.kind === 'op' && tok.val === '(') {
      next();
      const val = parseTernary();
      if (peek()?.kind === 'op' && peek()?.val === ')') next();
      return val;
    }
    if (tok.kind === 'id') {
      next();
      const name = tok.val;
      // Function call like math.clamp(a, b, c)
      if (peek()?.kind === 'op' && peek()?.val === '(') {
        next();
        const args: number[] = [];
        while (peek() && !(peek()?.kind === 'op' && peek()?.val === ')')) {
          args.push(parseTernary());
          if (peek()?.kind === 'op' && peek()?.val === ',') next();
          else break;
        }
        if (peek()?.kind === 'op' && peek()?.val === ')') next();
        return evalMathFn(name, args);
      }
      // Normalize variable prefixes (variable.foo -> v.foo, temp.foo -> t.foo)
      const short = name
        .replace(/^variable\./, 'v.')
        .replace(/^temp\./, 't.')
        .replace(/^query\./, 'q.')
        .replace(/^context\./, 'c.');
      return vars[short] ?? vars[name] ?? 0;
    }
    next();
    return 0;
  }

  try {
    const val = parseTernary();
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function evalMathFn(name: string, args: number[]): number {
  const a = args[0] ?? 0;
  const b = args[1] ?? 0;
  const c = args[2] ?? 0;
  switch (name) {
    case 'math.abs':
      return Math.abs(a);
    case 'math.floor':
      return Math.floor(a);
    case 'math.ceil':
      return Math.ceil(a);
    case 'math.round':
      return Math.round(a);
    case 'math.min':
      return Math.min(a, b);
    case 'math.max':
      return Math.max(a, b);
    case 'math.clamp':
      return Math.max(b, Math.min(c, a));
    case 'math.sin':
      return Math.sin((a * Math.PI) / 180);
    case 'math.cos':
      return Math.cos((a * Math.PI) / 180);
    case 'math.mod':
      return b === 0 ? 0 : ((a % b) + b) % b;
    default:
      return 0;
  }
}

/**
 * Evaluate MCBE render_controller `part_visibility` wildcard rules for a bone name.
 * Rules are applied sequentially (later matching rules override earlier ones).
 */
export function evalPartVisibility(
  boneName: string,
  rules: Record<string, unknown>[],
  vars: MolangVars
): boolean {
  let visible = true;
  for (const rule of rules) {
    for (const [pattern, expr] of Object.entries(rule)) {
      if (wildcardMatch(pattern, boneName)) {
        visible = Boolean(evalMolang(expr, vars));
      }
    }
  }
  return visible;
}

function wildcardMatch(pattern: string, text: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === text;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(text);
}
