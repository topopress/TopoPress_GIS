/**
 * TopoPress GIS — Standard Raster Calculator Engine (QGIS & Global Mapper Compatible)
 *
 * Features:
 * - Safe, zero-eval recursive-descent lexer, parser & AST evaluator
 * - Supports QGIS band references ("Layer Name@1") AND Global Mapper aliases (B1, B2, ...)
 * - Arithmetic (+, -, *, /, ^, %), Comparisons (<, <=, >, >=, =, ==, !=, <>),
 *   Logical (AND, OR, NOT, &&, ||, !), Conditionals (if, coalesce, isnodata, nodata),
 *   and Math/Trig functions (abs, sqrt, ln, log10, exp, pow, sin, cos, tan, asin, acos,
 *   atan, atan2, deg2rad, rad2deg, round, floor, ceil, sign, min, max, mean, clamp)
 * - Multi-band GeoTIFF reader so RGB/NIR imagery & multi-band rasters expose @1, @2, @3, @4...
 * - Optional polygon crop boundary masking (cells outside crop polygon become transparent NoData)
 */

import { fromArrayBuffer } from 'geotiff';
import type { BBox, CropPolygonMask, ElevationGridData } from './types';
import {
  bboxGroundMeters,
  parseDEMFile,
  sampleElevationGridAt,
  type DemExtentMode,
  type DemResampleMode,
  type DemResolutionMode,
} from './demCompare';
import { pointInCropMask } from './polygonCrop';

const FT_TO_M = 0.3048;
const M_TO_FT = 3.280839895;

export interface RasterBandInput {
  /** Unique band ID */
  id: string;
  /** Short Global Mapper-style alias, e.g. "B1", "B2" */
  alias: string;
  /** QGIS-style display reference without quotes, e.g. "Site_DEM@1" */
  refName: string;
  /** Source layer or file name */
  layerName: string;
  /** 1-based band index */
  bandIndex: number;
  /** Optional band hint (e.g. "Band 1 (Elevation)" or "Band 4 (NIR)") */
  bandLabel?: string;
  /** Underlying float32 raster grid */
  grid: ElevationGridData;
  /** True if backed by a layer already in the project */
  fromProject: boolean;
}

export type RasterCalcExtentMode = DemExtentMode | 'reference' | 'view';
export type RasterCalcValueUnits = 'meters' | 'feet' | 'raw';

export interface RasterCalcOptions {
  expression: string;
  extentMode: RasterCalcExtentMode;
  referenceBandId?: string;
  viewBBox: BBox;
  resampleMode: DemResampleMode;
  resolutionMode: DemResolutionMode;
  /** Desired ground cell size in meters when resolutionMode === 'custom-ground' */
  customCellSizeM?: number;
  customCols?: number;
  customRows?: number;
  maxDimension?: number;
  /**
   * Controls input/output unit interpretation:
   * - 'meters': evaluate grid values in meters (raw ElevationGridData values)
   * - 'feet': convert elevation inputs to feet during formula evaluation, then store output back in meters
   * - 'raw': unitless / spectral / binary mask — evaluate raw grid values and keep output unscaled
   */
  valueUnits: RasterCalcValueUnits;
  /** Optional polygon crop boundary — only evaluate inside polygon, mask outside to NaN */
  cropPolygon?: CropPolygonMask | null;
}

export interface RasterCalcStats {
  cols: number;
  rows: number;
  totalCells: number;
  validCells: number;
  noDataCells: number;
  coveragePct: number;
  minVal: number;
  maxVal: number;
  meanVal: number;
  stdDevVal: number;
  cellSizeXM: number;
  cellSizeYM: number;
  referencedBandRefs: string[];
  croppedByLabel?: string;
  croppedOutCells?: number;
  elapsedMs: number;
}

export interface RasterCalcResult {
  grid: ElevationGridData;
  stats: RasterCalcStats;
  /** True when the output values are unitless/index/mask rather than terrain elevation */
  isUnitless: boolean;
  /** True when output spans negative & positive values (good candidate for diverging palette) */
  hasSignedValues: boolean;
}

/* ============================================================================
 * Tokenizer & Recursive-Descent Parser (Safe AST — No eval / Function)
 * ========================================================================== */

type TokenType =
  | 'NUMBER'
  | 'BAND_REF'
  | 'IDENT'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export type ExprNode =
  | { kind: 'number'; value: number }
  | { kind: 'band'; bandIndex: number; refLabel: string }
  | { kind: 'unary'; op: '-' | '+' | 'NOT'; arg: ExprNode }
  | {
      kind: 'binary';
      op:
        | '+'
        | '-'
        | '*'
        | '/'
        | '^'
        | '%'
        | '<'
        | '<='
        | '>'
        | '>='
        | '='
        | '!='
        | 'AND'
        | 'OR';
      left: ExprNode;
      right: ExprNode;
    }
  | { kind: 'call'; fn: string; args: ExprNode[] };

export interface ExpressionValidationResult {
  valid: boolean;
  error?: string;
  errorPos?: number;
  ast?: ExprNode;
  referencedBandIndices: number[];
}

const SUPPORTED_FUNCTIONS: Record<string, { minArgs: number; maxArgs: number }> = {
  abs: { minArgs: 1, maxArgs: 1 },
  sqrt: { minArgs: 1, maxArgs: 1 },
  ln: { minArgs: 1, maxArgs: 1 },
  log: { minArgs: 1, maxArgs: 2 },
  log10: { minArgs: 1, maxArgs: 1 },
  exp: { minArgs: 1, maxArgs: 1 },
  pow: { minArgs: 2, maxArgs: 2 },
  sin: { minArgs: 1, maxArgs: 1 },
  cos: { minArgs: 1, maxArgs: 1 },
  tan: { minArgs: 1, maxArgs: 1 },
  asin: { minArgs: 1, maxArgs: 1 },
  acos: { minArgs: 1, maxArgs: 1 },
  atan: { minArgs: 1, maxArgs: 1 },
  atan2: { minArgs: 2, maxArgs: 2 },
  deg2rad: { minArgs: 1, maxArgs: 1 },
  rad2deg: { minArgs: 1, maxArgs: 1 },
  round: { minArgs: 1, maxArgs: 2 },
  floor: { minArgs: 1, maxArgs: 1 },
  ceil: { minArgs: 1, maxArgs: 1 },
  sign: { minArgs: 1, maxArgs: 1 },
  min: { minArgs: 2, maxArgs: 32 },
  max: { minArgs: 2, maxArgs: 32 },
  mean: { minArgs: 2, maxArgs: 32 },
  avg: { minArgs: 2, maxArgs: 32 },
  clamp: { minArgs: 3, maxArgs: 3 },
  if: { minArgs: 3, maxArgs: 3 },
  isnodata: { minArgs: 1, maxArgs: 1 },
  nodata: { minArgs: 0, maxArgs: 0 },
  coalesce: { minArgs: 2, maxArgs: 16 },
  fillnodata: { minArgs: 2, maxArgs: 2 },
  not: { minArgs: 1, maxArgs: 1 },
};

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Quoted QGIS band reference: "Layer Name@1" or 'Layer Name@1'
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let buf = '';
      while (i < n && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < n) {
          buf += input[i + 1];
          i += 2;
        } else {
          buf += input[i++];
        }
      }
      if (i >= n || input[i] !== quote) {
        throw { message: `Unterminated quoted raster reference starting at character ${start + 1}.`, pos: start };
      }
      i++; // consume closing quote
      tokens.push({ type: 'BAND_REF', value: buf.trim(), pos: start });
      continue;
    }

    // Numeric literal (including decimals and scientific notation like 1e-4)
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(input[i + 1]))) {
      const start = i;
      while (i < n && /[0-9.]/.test(input[i])) i++;
      if (i < n && (input[i] === 'e' || input[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < n && (input[i] === '+' || input[i] === '-')) i++;
        if (i < n && /[0-9]/.test(input[i])) {
          while (i < n && /[0-9]/.test(input[i])) i++;
        } else {
          i = expStart;
        }
      }
      const raw = input.slice(start, i);
      if (Number.isNaN(Number(raw))) {
        throw { message: `Invalid number "${raw}" at character ${start + 1}.`, pos: start };
      }
      tokens.push({ type: 'NUMBER', value: raw, pos: start });
      continue;
    }

    // Two-character operators
    const two = input.slice(i, i + 2);
    if (
      two === '<=' ||
      two === '>=' ||
      two === '!=' ||
      two === '<>' ||
      two === '==' ||
      two === '&&' ||
      two === '||' ||
      two === '**'
    ) {
      const norm =
        two === '<>'
          ? '!='
          : two === '=='
            ? '='
            : two === '&&'
              ? 'AND'
              : two === '||'
                ? 'OR'
                : two === '**'
                  ? '^'
                  : two;
      tokens.push({ type: 'OP', value: norm, pos: i });
      i += 2;
      continue;
    }

    // Single-character operators & delimiters
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: ch, pos: i++ });
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ch, pos: i++ });
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ch, pos: i++ });
      continue;
    }
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '^' ||
      ch === '%' ||
      ch === '<' ||
      ch === '>' ||
      ch === '='
    ) {
      tokens.push({ type: 'OP', value: ch, pos: i++ });
      continue;
    }
    if (ch === '!') {
      tokens.push({ type: 'OP', value: 'NOT', pos: i++ });
      continue;
    }

    // Identifiers (functions, keywords AND/OR/NOT, constants PI/E/NODATA, aliases B1/B2, or unquoted name@1)
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_@]/.test(input[i])) i++;
      const word = input.slice(start, i);
      const upper = word.toUpperCase();
      if (upper === 'AND' || upper === 'OR' || upper === 'NOT') {
        tokens.push({ type: 'OP', value: upper, pos: start });
      } else {
        tokens.push({ type: 'IDENT', value: word, pos: start });
      }
      continue;
    }

    throw { message: `Unexpected character "${ch}" at position ${i + 1}.`, pos: i };
  }

  tokens.push({ type: 'EOF', value: '', pos: n });
  return tokens;
}

function resolveBandIndex(rawRef: string, bands: RasterBandInput[]): number {
  const cleaned = rawRef.trim();
  const lower = cleaned.toLowerCase();

  // Exact refName match ("Layer Name@1")
  let idx = bands.findIndex((b) => b.refName.toLowerCase() === lower);
  if (idx >= 0) return idx;

  // Short alias match ("B1", "B2", ...)
  idx = bands.findIndex((b) => b.alias.toLowerCase() === lower);
  if (idx >= 0) return idx;

  // Layer name without @1 suffix (matches band 1 of that layer)
  idx = bands.findIndex((b) => b.bandIndex === 1 && b.layerName.toLowerCase() === lower);
  if (idx >= 0) return idx;

  return -1;
}

/**
 * Parse and validate a QGIS / Global Mapper raster calculator expression.
 */
export function validateRasterExpression(
  expression: string,
  bands: RasterBandInput[]
): ExpressionValidationResult {
  const trimmed = expression.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Enter a raster expression (e.g. "DEM_A@1" - "DEM_B@1" or (B4 - B1) / (B4 + B1)).',
      errorPos: 0,
      referencedBandIndices: [],
    };
  }

  let tokens: Token[];
  try {
    tokens = tokenize(trimmed);
  } catch (err: unknown) {
    const e = err as { message?: string; pos?: number };
    return {
      valid: false,
      error: e?.message ?? 'Invalid expression syntax.',
      errorPos: e?.pos ?? 0,
      referencedBandIndices: [],
    };
  }

  let cursor = 0;
  const referencedSet = new Set<number>();

  const peek = () => tokens[cursor];
  const next = () => tokens[cursor++];

  const parseOr = (): ExprNode => {
    let left = parseAnd();
    while (peek().type === 'OP' && peek().value === 'OR') {
      next();
      const right = parseAnd();
      left = { kind: 'binary', op: 'OR', left, right };
    }
    return left;
  };

  const parseAnd = (): ExprNode => {
    let left = parseNot();
    while (peek().type === 'OP' && peek().value === 'AND') {
      next();
      const right = parseNot();
      left = { kind: 'binary', op: 'AND', left, right };
    }
    return left;
  };

  const parseNot = (): ExprNode => {
    if (peek().type === 'OP' && peek().value === 'NOT') {
      next();
      return { kind: 'unary', op: 'NOT', arg: parseNot() };
    }
    return parseComparison();
  };

  const parseComparison = (): ExprNode => {
    let left = parseAdditive();
    while (
      peek().type === 'OP' &&
      (peek().value === '<' ||
        peek().value === '<=' ||
        peek().value === '>' ||
        peek().value === '>=' ||
        peek().value === '=' ||
        peek().value === '!=')
    ) {
      const op = next().value as '<' | '<=' | '>' | '>=' | '=' | '!=';
      const right = parseAdditive();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseAdditive = (): ExprNode => {
    let left = parseMultiplicative();
    while (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value as '+' | '-';
      const right = parseMultiplicative();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseMultiplicative = (): ExprNode => {
    let left = parsePower();
    while (
      peek().type === 'OP' &&
      (peek().value === '*' || peek().value === '/' || peek().value === '%')
    ) {
      const op = next().value as '*' | '/' | '%';
      const right = parsePower();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parsePower = (): ExprNode => {
    const base = parseUnary();
    if (peek().type === 'OP' && peek().value === '^') {
      next();
      const exp = parsePower(); // right-associative
      return { kind: 'binary', op: '^', left: base, right: exp };
    }
    return base;
  };

  const parseUnary = (): ExprNode => {
    if (peek().type === 'OP' && (peek().value === '-' || peek().value === '+')) {
      const op = next().value as '-' | '+';
      return { kind: 'unary', op, arg: parseUnary() };
    }
    return parsePrimary();
  };

  const parsePrimary = (): ExprNode => {
    const tok = peek();

    if (tok.type === 'NUMBER') {
      next();
      return { kind: 'number', value: Number(tok.value) };
    }

    if (tok.type === 'BAND_REF') {
      next();
      const idx = resolveBandIndex(tok.value, bands);
      if (idx < 0) {
        throw {
          message: `Unknown raster band "${tok.value}". Double-click a raster band from the list on the left to insert a valid reference.`,
          pos: tok.pos,
        };
      }
      referencedSet.add(idx);
      return { kind: 'band', bandIndex: idx, refLabel: bands[idx].refName };
    }

    if (tok.type === 'IDENT') {
      next();
      const lower = tok.value.toLowerCase();

      // Function call: ident(...)
      if (peek().type === 'LPAREN') {
        next(); // consume '('
        const spec = SUPPORTED_FUNCTIONS[lower];
        if (!spec) {
          throw {
            message: `Unknown function "${tok.value}()". Supported functions include if, abs, sqrt, min, max, mean, ln, log10, sin, cos, clamp, isnodata, coalesce, nodata.`,
            pos: tok.pos,
          };
        }
        const args: ExprNode[] = [];
        if (peek().type !== 'RPAREN') {
          args.push(parseOr());
          while (peek().type === 'COMMA') {
            next();
            args.push(parseOr());
          }
        }
        if (peek().type !== 'RPAREN') {
          throw {
            message: `Missing closing ")" for function ${tok.value}().`,
            pos: peek().pos,
          };
        }
        next(); // consume ')'

        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected =
            spec.minArgs === spec.maxArgs
              ? `${spec.minArgs}`
              : `${spec.minArgs}–${spec.maxArgs}`;
          throw {
            message: `Function ${tok.value}() expects ${expected} argument${spec.maxArgs === 1 ? '' : 's'}, got ${args.length}.`,
            pos: tok.pos,
          };
        }
        return { kind: 'call', fn: lower, args };
      }

      // Built-in constants
      if (lower === 'pi') return { kind: 'number', value: Math.PI };
      if (lower === 'e') return { kind: 'number', value: Math.E };
      if (lower === 'nodata' || lower === 'nan') return { kind: 'number', value: Number.NaN };

      // Band alias (B1, B2...) or unquoted layer@1 reference
      const idx = resolveBandIndex(tok.value, bands);
      if (idx >= 0) {
        referencedSet.add(idx);
        return { kind: 'band', bandIndex: idx, refLabel: bands[idx].refName };
      }

      throw {
        message: `Unrecognized identifier "${tok.value}". Use quotes like "Layer@1" or a band alias like B1.`,
        pos: tok.pos,
      };
    }

    if (tok.type === 'LPAREN') {
      next();
      const inner = parseOr();
      if (peek().type !== 'RPAREN') {
        throw {
          message: `Missing closing parenthesis ")" near character ${peek().pos + 1}.`,
          pos: peek().pos,
        };
      }
      next();
      return inner;
    }

    throw {
      message:
        tok.type === 'EOF'
          ? 'Expression ended unexpectedly. Check for trailing operators.'
          : `Unexpected token "${tok.value}" at character ${tok.pos + 1}.`,
      pos: tok.pos,
    };
  };

  try {
    const ast = parseOr();
    if (peek().type !== 'EOF') {
      const leftover = peek();
      return {
        valid: false,
        error: `Unexpected "${leftover.value}" at character ${leftover.pos + 1}. Did you miss an operator?`,
        errorPos: leftover.pos,
        referencedBandIndices: Array.from(referencedSet),
      };
    }
    return {
      valid: true,
      ast,
      referencedBandIndices: Array.from(referencedSet),
    };
  } catch (err: unknown) {
    const e = err as { message?: string; pos?: number };
    return {
      valid: false,
      error: e?.message ?? 'Invalid expression syntax.',
      errorPos: e?.pos ?? 0,
      referencedBandIndices: Array.from(referencedSet),
    };
  }
}

/* ============================================================================
 * Fast AST Evaluator (per-cell Float64 evaluation with IEEE NaN = NoData)
 * ========================================================================== */

function evalAstNode(node: ExprNode, bandValues: Float64Array): number {
  switch (node.kind) {
    case 'number':
      return node.value;

    case 'band':
      return bandValues[node.bandIndex];

    case 'unary': {
      const v = evalAstNode(node.arg, bandValues);
      if (Number.isNaN(v)) return Number.NaN;
      if (node.op === '-') return -v;
      if (node.op === '+') return v;
      return v === 0 ? 1 : 0;
    }

    case 'binary': {
      const l = evalAstNode(node.left, bandValues);
      const r = evalAstNode(node.right, bandValues);
      if (Number.isNaN(l) || Number.isNaN(r)) return Number.NaN;
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return Math.abs(r) < 1e-12 ? Number.NaN : l / r;
        case '%':
          return Math.abs(r) < 1e-12 ? Number.NaN : l % r;
        case '^': {
          const res = Math.pow(l, r);
          return Number.isFinite(res) ? res : Number.NaN;
        }
        case '<':
          return l < r ? 1 : 0;
        case '<=':
          return l <= r ? 1 : 0;
        case '>':
          return l > r ? 1 : 0;
        case '>=':
          return l >= r ? 1 : 0;
        case '=':
          return Math.abs(l - r) <= 1e-9 ? 1 : 0;
        case '!=':
          return Math.abs(l - r) > 1e-9 ? 1 : 0;
        case 'AND':
          return l !== 0 && r !== 0 ? 1 : 0;
        case 'OR':
          return l !== 0 || r !== 0 ? 1 : 0;
      }
      return Number.NaN;
    }

    case 'call': {
      const fn = node.fn;
      if (fn === 'nodata') return Number.NaN;

      if (fn === 'isnodata') {
        const v = evalAstNode(node.args[0], bandValues);
        return Number.isFinite(v) ? 0 : 1;
      }

      if (fn === 'if') {
        const cond = evalAstNode(node.args[0], bandValues);
        if (!Number.isFinite(cond)) return Number.NaN;
        return cond !== 0
          ? evalAstNode(node.args[1], bandValues)
          : evalAstNode(node.args[2], bandValues);
      }

      if (fn === 'coalesce' || fn === 'fillnodata') {
        for (let i = 0; i < node.args.length; i++) {
          const v = evalAstNode(node.args[i], bandValues);
          if (Number.isFinite(v)) return v;
        }
        return Number.NaN;
      }

      // Multi-arg aggregates ignore NaN if at least one valid arg? Wait: standard QGIS/GM
      // min/max/mean across bands should work gracefully when all valid or ignore NoData cleanly.
      if (fn === 'min' || fn === 'max' || fn === 'mean' || fn === 'avg') {
        let validCount = 0;
        let minV = Infinity;
        let maxV = -Infinity;
        let sumV = 0;
        for (let i = 0; i < node.args.length; i++) {
          const v = evalAstNode(node.args[i], bandValues);
          if (Number.isFinite(v)) {
            validCount++;
            sumV += v;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
        }
        if (validCount === 0) return Number.NaN;
        if (fn === 'min') return minV;
        if (fn === 'max') return maxV;
        return sumV / validCount;
      }

      if (fn === 'clamp') {
        const x = evalAstNode(node.args[0], bandValues);
        const lo = evalAstNode(node.args[1], bandValues);
        const hi = evalAstNode(node.args[2], bandValues);
        if (!Number.isFinite(x) || !Number.isFinite(lo) || !Number.isFinite(hi)) return Number.NaN;
        return Math.max(lo, Math.min(hi, x));
      }

      const a = evalAstNode(node.args[0], bandValues);
      if (!Number.isFinite(a)) return Number.NaN;

      switch (fn) {
        case 'abs':
          return Math.abs(a);
        case 'sqrt':
          return a < 0 ? Number.NaN : Math.sqrt(a);
        case 'ln':
          return a <= 0 ? Number.NaN : Math.log(a);
        case 'log10':
          return a <= 0 ? Number.NaN : Math.log10(a);
        case 'log': {
          if (a <= 0) return Number.NaN;
          if (node.args.length === 2) {
            const base = evalAstNode(node.args[1], bandValues);
            if (!Number.isFinite(base) || base <= 0 || base === 1) return Number.NaN;
            return Math.log(a) / Math.log(base);
          }
          return Math.log10(a);
        }
        case 'exp': {
          const r = Math.exp(a);
          return Number.isFinite(r) ? r : Number.NaN;
        }
        case 'pow': {
          const b = evalAstNode(node.args[1], bandValues);
          if (!Number.isFinite(b)) return Number.NaN;
          const r = Math.pow(a, b);
          return Number.isFinite(r) ? r : Number.NaN;
        }
        case 'sin':
          return Math.sin(a);
        case 'cos':
          return Math.cos(a);
        case 'tan':
          return Math.tan(a);
        case 'asin':
          return a < -1 || a > 1 ? Number.NaN : Math.asin(a);
        case 'acos':
          return a < -1 || a > 1 ? Number.NaN : Math.acos(a);
        case 'atan':
          return Math.atan(a);
        case 'atan2': {
          const b = evalAstNode(node.args[1], bandValues);
          return Number.isFinite(b) ? Math.atan2(a, b) : Number.NaN;
        }
        case 'deg2rad':
          return (a * Math.PI) / 180;
        case 'rad2deg':
          return (a * 180) / Math.PI;
        case 'round': {
          if (node.args.length === 2) {
            const dec = evalAstNode(node.args[1], bandValues);
            if (!Number.isFinite(dec)) return Number.NaN;
            const p = Math.pow(10, Math.round(dec));
            return Math.round(a * p) / p;
          }
          return Math.round(a);
        }
        case 'floor':
          return Math.floor(a);
        case 'ceil':
          return Math.ceil(a);
        case 'sign':
          return a > 0 ? 1 : a < 0 ? -1 : 0;
        case 'not':
          return a === 0 ? 1 : 0;
        default:
          return Number.NaN;
      }
    }
  }
}

/* ============================================================================
 * Multi-Band GeoTIFF & Single-Band DEM File Loader for Raster Calculator
 * ========================================================================== */

/**
 * Load all bands from a local GeoTIFF (.tif/.tiff) or single-band DEM (.asc/.grd/.dem/.xyz)
 * so multi-band imagery (RGB, RGB+NIR, multispectral) exposes @1, @2, @3, @4 in the calculator.
 */
export async function parseRasterFileBands(
  file: File,
  verticalUnit: 'auto' | 'm' | 'ft',
  fallbackBBox: BBox
): Promise<Array<{ bandIndex: number; bandLabel?: string; grid: ElevationGridData }>> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext !== 'tif' && ext !== 'tiff' && ext !== 'geotiff') {
    const grid = await parseDEMFile(file, verticalUnit, fallbackBBox);
    return [{ bandIndex: 1, bandLabel: 'Band 1', grid }];
  }

  // First parse band 1 using the battle-tested CRS-aware parseDEMFile
  const primaryGrid = await parseDEMFile(file, verticalUnit, fallbackBBox);

  // Check if the GeoTIFF has multiple bands (samplesPerPixel > 1)
  try {
    const buf = await file.arrayBuffer();
    const tiff = await fromArrayBuffer(buf);
    const image = await tiff.getImage();
    const bandCount = Math.min(8, Math.max(1, image.getSamplesPerPixel?.() ?? 1));
    if (bandCount <= 1) {
      return [{ bandIndex: 1, bandLabel: 'Band 1', grid: primaryGrid }];
    }

    const noDataVal = image.getGDALNoData();
    const outCols = primaryGrid.cols;
    const outRows = primaryGrid.rows;
    const sampleIndices = Array.from({ length: bandCount }, (_, i) => i);
    const rasters = await image.readRasters({
      samples: sampleIndices,
      width: outCols,
      height: outRows,
      interleave: false,
    });

    const bandHints =
      bandCount === 3
        ? ['Red', 'Green', 'Blue']
        : bandCount === 4
          ? ['Red', 'Green', 'Blue', 'NIR / Alpha']
          : [];

    const results: Array<{ bandIndex: number; bandLabel?: string; grid: ElevationGridData }> = [];
    for (let b = 0; b < bandCount; b++) {
      const bandArr = rasters[b] as ArrayLike<number> | undefined;
      if (!bandArr || bandArr.length < outCols * outRows) continue;
      const values = new Float32Array(outCols * outRows);
      let minM = Infinity;
      let maxM = -Infinity;
      let valid = 0;
      for (let i = 0; i < outCols * outRows; i++) {
        const raw = Number(bandArr[i]);
        const isNd =
          !Number.isFinite(raw) ||
          (noDataVal != null && Math.abs(raw - noDataVal) <= Math.max(1e-5, Math.abs(noDataVal) * 1e-6)) ||
          raw <= -9998.5;
        if (isNd) {
          values[i] = Number.NaN;
        } else {
          values[i] = raw;
          if (raw < minM) minM = raw;
          if (raw > maxM) maxM = raw;
          valid++;
        }
      }
      if (valid === 0) {
        minM = 0;
        maxM = 1;
      }
      const hint = bandHints[b] ? `Band ${b + 1} (${bandHints[b]})` : `Band ${b + 1}`;
      results.push({
        bandIndex: b + 1,
        bandLabel: hint,
        grid: {
          ...primaryGrid,
          values,
          minM,
          maxM,
          source: `GeoTIFF ${hint} (${file.name})`,
        },
      });
    }

    if (results.length > 0) return results;
  } catch {
    // Fall back cleanly to single primary band
  }

  return [{ bandIndex: 1, bandLabel: 'Band 1', grid: primaryGrid }];
}

/* ============================================================================
 * Spatial Extent Resolution & Full Grid Evaluation Engine
 * ========================================================================== */

interface CoordRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function getRect(grid: ElevationGridData, useNative: boolean): CoordRect {
  if (useNative && grid.nativeBounds) return grid.nativeBounds;
  return {
    minX: grid.bbox.minLon,
    minY: grid.bbox.minLat,
    maxX: grid.bbox.maxLon,
    maxY: grid.bbox.maxLat,
  };
}

/**
 * Evaluate a Raster Calculator expression across a spatial grid, with full
 * support for QGIS/Global Mapper operators, functions, custom resolution,
 * and optional polygon boundary cropping.
 */
export function evaluateRasterCalculator(
  bands: RasterBandInput[],
  options: RasterCalcOptions
): RasterCalcResult {
  const t0 = performance.now();

  const validation = validateRasterExpression(options.expression, bands);
  if (!validation.valid || !validation.ast) {
    throw new Error(validation.error || 'Invalid raster calculator expression.');
  }

  const ast = validation.ast;
  const refIndices = validation.referencedBandIndices;
  const activeBands =
    refIndices.length > 0
      ? refIndices.map((idx) => bands[idx])
      : bands.length > 0
        ? [bands[0]]
        : [];

  // Determine whether all referenced bands share a non-geographic local native coordinate space
  const allHaveNative =
    activeBands.length > 0 &&
    options.extentMode !== 'view' &&
    activeBands.every((b) => !b.grid.georeferenced && Boolean(b.grid.nativeBounds)) &&
    new Set(activeBands.map((b) => b.grid.nativeCrs ?? 'LOCAL')).size === 1;

  // 1. Resolve Target Extent (Union / Intersection / Reference Band / Current View)
  let targetRect: CoordRect;
  let targetBBox: BBox;

  const refBand = options.referenceBandId
    ? bands.find((b) => b.id === options.referenceBandId)
    : activeBands[0];

  if (options.extentMode === 'view' || activeBands.length === 0) {
    targetBBox = { ...options.viewBBox };
    targetRect = {
      minX: targetBBox.minLon,
      minY: targetBBox.minLat,
      maxX: targetBBox.maxLon,
      maxY: targetBBox.maxLat,
    };
  } else if (options.extentMode === 'reference' && refBand) {
    targetRect = getRect(refBand.grid, allHaveNative);
    targetBBox = { ...refBand.grid.bbox };
  } else {
    const rects = activeBands.map((b) => getRect(b.grid, allHaveNative));
    if (options.extentMode === 'intersection') {
      targetRect = {
        minX: Math.max(...rects.map((r) => r.minX)),
        minY: Math.max(...rects.map((r) => r.minY)),
        maxX: Math.min(...rects.map((r) => r.maxX)),
        maxY: Math.min(...rects.map((r) => r.maxY)),
      };
      if (targetRect.maxX <= targetRect.minX || targetRect.maxY <= targetRect.minY) {
        throw new Error(
          'Referenced raster bands do not overlap spatially. Switch Output Extent to "Union (Combined Area)" or pick a Reference Layer.'
        );
      }
    } else {
      targetRect = {
        minX: Math.min(...rects.map((r) => r.minX)),
        minY: Math.min(...rects.map((r) => r.minY)),
        maxX: Math.max(...rects.map((r) => r.maxX)),
        maxY: Math.max(...rects.map((r) => r.maxY)),
      };
    }

    if (!allHaveNative) {
      targetBBox = {
        minLon: targetRect.minX,
        minLat: targetRect.minY,
        maxLon: targetRect.maxX,
        maxLat: targetRect.maxY,
      };
    } else {
      const baseNative = activeBands[0].grid.nativeBounds!;
      const baseBBox = activeBands[0].grid.bbox;
      const sx = (baseBBox.maxLon - baseBBox.minLon) / Math.max(1e-9, baseNative.maxX - baseNative.minX);
      const sy = (baseBBox.maxLat - baseBBox.minLat) / Math.max(1e-9, baseNative.maxY - baseNative.minY);
      targetBBox = {
        minLon: baseBBox.minLon + (targetRect.minX - baseNative.minX) * sx,
        maxLon: baseBBox.minLon + (targetRect.maxX - baseNative.minX) * sx,
        minLat: baseBBox.minLat + (targetRect.minY - baseNative.minY) * sy,
        maxLat: baseBBox.minLat + (targetRect.maxY - baseNative.minY) * sy,
      };
    }
  }

  // 2. Apply Polygon Crop Boundary (tightens output extent & prepares cell mask)
  const cropPoly = options.cropPolygon ?? null;
  if (cropPoly) {
    if (refIndices.length === 0) {
      // Constant expression with a crop polygon -> use crop polygon bbox directly
      targetBBox = { ...cropPoly.bbox };
      targetRect = {
        minX: targetBBox.minLon,
        minY: targetBBox.minLat,
        maxX: targetBBox.maxLon,
        maxY: targetBBox.maxLat,
      };
    } else {
      const clippedBBox: BBox = {
        minLon: Math.max(targetBBox.minLon, cropPoly.bbox.minLon),
        minLat: Math.max(targetBBox.minLat, cropPoly.bbox.minLat),
        maxLon: Math.min(targetBBox.maxLon, cropPoly.bbox.maxLon),
        maxLat: Math.min(targetBBox.maxLat, cropPoly.bbox.maxLat),
      };
      if (clippedBBox.maxLon <= clippedBBox.minLon || clippedBBox.maxLat <= clippedBBox.minLat) {
        throw new Error(
          `Crop polygon "${cropPoly.label}" does not overlap the raster calculator extent. Choose a polygon inside the raster bounds or draw a new crop polygon over your rasters.`
        );
      }

      if (!allHaveNative) {
        targetRect = {
          minX: clippedBBox.minLon,
          minY: clippedBBox.minLat,
          maxX: clippedBBox.maxLon,
          maxY: clippedBBox.maxLat,
        };
      } else {
        const oldLonSpan = Math.max(1e-9, targetBBox.maxLon - targetBBox.minLon);
        const oldLatSpan = Math.max(1e-9, targetBBox.maxLat - targetBBox.minLat);
        const natW = targetRect.maxX - targetRect.minX;
        const natH = targetRect.maxY - targetRect.minY;
        targetRect = {
          minX: targetRect.minX + ((clippedBBox.minLon - targetBBox.minLon) / oldLonSpan) * natW,
          maxX: targetRect.minX + ((clippedBBox.maxLon - targetBBox.minLon) / oldLonSpan) * natW,
          minY: targetRect.minY + ((clippedBBox.minLat - targetBBox.minLat) / oldLatSpan) * natH,
          maxY: targetRect.minY + ((clippedBBox.maxLat - targetBBox.minLat) / oldLatSpan) * natH,
        };
      }
      targetBBox = clippedBBox;
    }
  }

  // 3. Determine Output Grid Dimensions
  const ground = allHaveNative
    ? {
        widthM: Math.max(1e-3, targetRect.maxX - targetRect.minX),
        heightM: Math.max(1e-3, targetRect.maxY - targetRect.minY),
      }
    : bboxGroundMeters(targetBBox);

  const maxDim = Math.max(64, Math.min(2048, options.maxDimension ?? 1024));
  let outCols = 256;
  let outRows = 256;

  if (options.resolutionMode === 'custom-dims') {
    outCols = Math.max(4, Math.min(maxDim, Math.round(options.customCols ?? 256)));
    outRows = Math.max(4, Math.min(maxDim, Math.round(options.customRows ?? 256)));
  } else if (options.resolutionMode === 'custom-ground') {
    const cellM = Math.max(0.05, options.customCellSizeM ?? 1.0);
    outCols = Math.max(4, Math.round(ground.widthM / cellM));
    outRows = Math.max(4, Math.round(ground.heightM / cellM));
    if (outCols > maxDim || outRows > maxDim) {
      const s = Math.min(maxDim / outCols, maxDim / outRows);
      outCols = Math.max(4, Math.round(outCols * s));
      outRows = Math.max(4, Math.round(outRows * s));
    }
  } else if (activeBands.length > 0) {
    // Auto: finest cell spacing across referenced rasters (or reference layer if extentMode === 'reference')
    const sampleSet =
      options.extentMode === 'reference' && refBand ? [refBand] : activeBands;
    let finestDx = Infinity;
    let finestDy = Infinity;
    for (const b of sampleSet) {
      const r = getRect(b.grid, allHaveNative);
      const dx = (r.maxX - r.minX) / Math.max(1, b.grid.cols);
      const dy = (r.maxY - r.minY) / Math.max(1, b.grid.rows);
      if (dx > 0 && dx < finestDx) finestDx = dx;
      if (dy > 0 && dy < finestDy) finestDy = dy;
    }
    outCols = Math.max(4, Math.round((targetRect.maxX - targetRect.minX) / finestDx));
    outRows = Math.max(4, Math.round((targetRect.maxY - targetRect.minY) / finestDy));
    if (outCols > maxDim || outRows > maxDim) {
      const s = Math.min(maxDim / outCols, maxDim / outRows);
      outCols = Math.max(4, Math.round(outCols * s));
      outRows = Math.max(4, Math.round(outRows * s));
    }
  }

  // 4. Evaluate Expression Cell-by-Cell
  const totalCells = outCols * outRows;
  const values = new Float32Array(totalCells);
  const bandScratch = new Float64Array(Math.max(1, bands.length));

  const cellStepX = (targetRect.maxX - targetRect.minX) / outCols;
  const cellStepY = (targetRect.maxY - targetRect.minY) / outRows;
  const geoStepLon = (targetBBox.maxLon - targetBBox.minLon) / outCols;
  const geoStepLat = (targetBBox.maxLat - targetBBox.minLat) / outRows;
  const interp = options.resampleMode;

  const inputScale = options.valueUnits === 'feet' ? M_TO_FT : 1.0;
  const outputToStoredScale = options.valueUnits === 'feet' ? FT_TO_M : 1.0;

  let validCells = 0;
  let croppedOutCells = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  let sumVal = 0;
  let sumSqVal = 0;
  let minStored = Infinity;
  let maxStored = -Infinity;

  for (let row = 0; row < outRows; row++) {
    const cy = targetRect.maxY - (row + 0.5) * cellStepY;
    const geoLat = targetBBox.maxLat - (row + 0.5) * geoStepLat;
    for (let col = 0; col < outCols; col++) {
      const outIdx = row * outCols + col;

      if (cropPoly) {
        const geoLon = targetBBox.minLon + (col + 0.5) * geoStepLon;
        if (!pointInCropMask(geoLon, geoLat, cropPoly)) {
          values[outIdx] = Number.NaN;
          croppedOutCells++;
          continue;
        }
      }

      const cx = targetRect.minX + (col + 0.5) * cellStepX;
      for (let i = 0; i < refIndices.length; i++) {
        const bIdx = refIndices[i];
        const sampled = sampleElevationGridAt(
          bands[bIdx].grid,
          cx,
          cy,
          interp,
          allHaveNative
        );
        bandScratch[bIdx] = Number.isFinite(sampled) ? sampled * inputScale : Number.NaN;
      }

      const computed = evalAstNode(ast, bandScratch);
      if (Number.isFinite(computed)) {
        const stored = computed * outputToStoredScale;
        values[outIdx] = stored;
        validCells++;
        if (computed < minVal) minVal = computed;
        if (computed > maxVal) maxVal = computed;
        sumVal += computed;
        sumSqVal += computed * computed;
        if (stored < minStored) minStored = stored;
        if (stored > maxStored) maxStored = stored;
      } else {
        values[outIdx] = Number.NaN;
      }
    }
  }

  if (validCells === 0) {
    throw new Error(
      'Expression produced 0 valid cells (all cells evaluated to NoData or division by zero). Check that your rasters overlap or use coalesce() / isnodata() for partial coverage.'
    );
  }

  const meanVal = sumVal / validCells;
  const variance = Math.max(0, sumSqVal / validCells - meanVal * meanVal);
  const stdDevVal = Math.sqrt(variance);
  const cellSizeXM = ground.widthM / outCols;
  const cellSizeYM = ground.heightM / outRows;

  const trimmedExpr = options.expression.trim();
  const resultGrid: ElevationGridData = {
    cols: outCols,
    rows: outRows,
    bbox: targetBBox,
    nativeBounds: allHaveNative ? targetRect : undefined,
    nativeCrs: allHaveNative ? activeBands[0].grid.nativeCrs : 'EPSG:4326',
    values,
    minM: minStored,
    maxM: maxStored,
    noDataValue: -9999,
    source: cropPoly
      ? `Raster Calculator: ${trimmedExpr} (cropped to ${cropPoly.label})`
      : `Raster Calculator: ${trimmedExpr}`,
    originalVerticalUnit: options.valueUnits === 'feet' ? 'ft' : 'm',
    georeferenced: !allHaveNative,
  };

  return {
    grid: resultGrid,
    isUnitless: options.valueUnits === 'raw',
    hasSignedValues: minVal < 0 && maxVal > 0,
    stats: {
      cols: outCols,
      rows: outRows,
      totalCells,
      validCells,
      noDataCells: totalCells - validCells,
      coveragePct: (validCells / totalCells) * 100,
      minVal,
      maxVal,
      meanVal,
      stdDevVal,
      cellSizeXM,
      cellSizeYM,
      referencedBandRefs: refIndices.map((idx) => bands[idx].refName),
      croppedByLabel: cropPoly?.label,
      croppedOutCells: cropPoly ? croppedOutCells : undefined,
      elapsedMs: Math.round(performance.now() - t0),
    },
  };
}
