// Scales quantities embedded in step text (e.g. "boil 20 grams of water")
// using the recipe's ingredient list as the anchor.
//
// A number in a step is only rewritten when it is provably a quantity of a
// known ingredient:
//   1. an ingredient name (or its last token) must appear in the step, and
//   2. a number must appear shortly before that mention, either
//      a) followed by a unit word that is in the same measure class as the
//         ingredient's own quantity (sub-batches allowed: the step quantity
//         may be <= the ingredient quantity, since linear scaling is still
//         correct for partial additions), or
//      b) a bare number when the ingredient is counted (e.g. "2 eggs").
//
// Experimental fallback: a weight number (g/kg/oz/…) that is NOT near any
// ingredient mention is scaled too, if it is <= 1.1× the TOTAL weight of all
// ingredients (e.g. "pieces (~450g - 470 g)" — per-piece weights). Weight only,
// on purpose: volume ("2 L pot") and bare counts are never touched here. This
// can over-scale an unlisted item's weight ("200 g of gelatin" when gelatin
// is missing from the list); accepted as a trade-off for catching per-piece
// notes. A number the mention-path already looked at is never re-claimed.
//
// Everything else (times, temperatures, unrelated counts) is left untouched.

import { type Ingredient, formatQuantity, UNIT_PLURALS } from './recipeUtils';
import {
  lookupUnit, unitClassOf, parseQuantityToken, VULGAR_FRACTIONS,
  type UnitInfo,
} from './unitRegistry';

export interface ScaledSegment {
  text: string;
  /** true when this segment contains a scaled quantity (for UI highlighting) */
  scaled: boolean;
}

const WINDOW_CHARS = 48;      // how far back from a mention to look for "number unit"
const VOLUME_TOL = 0.10;      // sub-batch allowance when comparing step vs ingredient
const COUNT_TOL = 1.05;       // counts must essentially match (rounding tolerance)
const MAX_FILLER_WORDS = 4;   // max words between the unit and the mention

const STOPWORDS = new Set(['the', 'a', 'an', 'of']);
// Words allowed between a unit and the ingredient mention ("20 grams of the water")
const FILLER = new Set(['of', 'the', 'a', 'an', 'and', 'some', 'any', 'plus', 'with', 'your', 'my', 'our', 'their', 'bit', 'little']);

interface IndexedIngredient {
  id: number;
  tokens: string[];           // significant (non-stopword) lowercase name tokens
  volumeMax: number | null;   // max quantity in ml
  weightMax: number | null;   // max quantity in g (includes weight_grams)
  countMax: number | null;    // max count (unitless or count-unit quantities)
}

interface Mention {
  ing: IndexedIngredient;
  start: number;
  end: number;
  precedingWord: string | null;
  isFull: boolean;
}

interface QtyHit {
  qtyStart: number;
  qtyEnd: number;
  unitStart: number;          // -1 for bare counts
  unitEnd: number;
  stepQty: number;
  unitText: string;           // '' for bare counts
  trailing: string;           // punctuation that followed the unit token
}

interface Claim extends QtyHit {
  ingredientId: number | null;   // null → total-weight fallback claim
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nameTokens(name: string): string[] {
  return name.toLowerCase().split(/\s+/).filter((w) => w.length > 0 && !STOPWORDS.has(w));
}

// raw_text fallback: strip a leading "½ cup of …" measure so we match on the name
function stripLeadingMeasure(raw: string): string {
  const s = raw.trim();
  const m = s.match(/^[¼½¾⅓⅔⅛⅜⅝⅞⅙⅚⅕⅖⅗⅘]*(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)/);
  if (!m) return s;
  const rest = s.slice(m[0].length);
  const stripped = rest.replace(/^\s*[a-zA-Z]+\s*(?:of\s+|the\s+|,?\s*)?/, '').trim();
  return stripped || s;
}

function buildIndex(ingredients: Ingredient[]): IndexedIngredient[] {
  const out: IndexedIngredient[] = [];
  for (const ing of ingredients) {
    const name = (ing.ingredient_name ?? '').trim() || stripLeadingMeasure(ing.raw_text);
    const tokens = nameTokens(name);
    if (tokens.length === 0) continue;
    const idx: IndexedIngredient = { id: ing.id, tokens, volumeMax: null, weightMax: null, countMax: null };
    const consider = (value: number | null) => {
      if (value === null) return;
      const info = ing.unit ? lookupUnit(ing.unit) : null;
      if (info) {
        const v = value * (info.factor ?? 1);
        if (unitClassOf(info) === 'volume') idx.volumeMax = Math.max(idx.volumeMax ?? 0, v);
        else if (unitClassOf(info) === 'weight') idx.weightMax = Math.max(idx.weightMax ?? 0, v);
        else idx.countMax = Math.max(idx.countMax ?? 0, value);
      } else {
        idx.countMax = Math.max(idx.countMax ?? 0, value);
      }
    };
    consider(ing.quantity);
    consider(ing.quantity_max);
    if (ing.weight_grams !== null) idx.weightMax = Math.max(idx.weightMax ?? 0, ing.weight_grams);
    out.push(idx);
  }
  return out;
}

function findSpans(text: string, pattern: string): { start: number; end: number; precedingWord: string | null }[] {
  const re = new RegExp(pattern, 'gi');
  const out: { start: number; end: number; precedingWord: string | null }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const before = text.slice(0, start);
    const wm = before.match(/(\S+)\s*$/);
    let precedingWord: string | null = null;
    if (wm) precedingWord = (wm[1].replace(/[^a-z0-9]/gi, '') || null)?.toLowerCase() ?? null;
    out.push({ start, end, precedingWord });
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function collectMentions(text: string, index: IndexedIngredient[]): Mention[] {
  const mentions: Mention[] = [];
  const fullSpans: { ing: IndexedIngredient; start: number; end: number }[] = [];
  for (const ing of index) {
    for (const s of findSpans(text, `\\b${ing.tokens.map(escapeRe).join('\\s+')}\\b`)) {
      mentions.push({ ...s, ing, isFull: true });
      fullSpans.push({ ing, start: s.start, end: s.end });
    }
    if (ing.tokens.length > 1) {
      for (const s of findSpans(text, `\\b${escapeRe(ing.tokens[ing.tokens.length - 1])}\\b`)) {
        mentions.push({ ...s, ing, isFull: false });
      }
    }
  }

  // A short-name match contained inside another ingredient's full-name match
  // is that other ingredient ("add the whole milk" → not the plain "milk").
  // (No rejection for shared short names: since we only rewrite the number and
  // every claim scales by the same factor, same-name ambiguity is harmless —
  // see resolveClaims.)
  const kept: Mention[] = [];
  for (const m of mentions) {
    if (m.isFull) { kept.push(m); continue; }
    const insideOther = fullSpans.some((f) => f.ing !== m.ing && f.start <= m.start && m.end <= f.end);
    if (!insideOther) kept.push(m);
  }
  return kept;
}

interface Token { start: number; end: number; word: string; clean: string }

// A token like "(~450g" or "470g):" — number and unit glued together
const GLUED = /^(\d+(?:\.\d+)?)([A-Za-z][A-Za-z°/]*)$/;

function cleanToken(word: string): string {
  return word
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}]+$/u, '');
}

function tokenizeWindow(text: string, winStart: number, winEnd: number): Token[] {
  const slice = text.slice(winStart, winEnd);
  const tokens: Token[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(slice)) !== null) {
    const word = m[0];
    const clean = cleanToken(word);
    const t: Token = { start: winStart + m.index, end: winStart + m.index + word.length, word, clean };
    // Split glued "450g" / "(~450g" into a number token + a unit token so the
    // rest of the pipeline sees them the same as space-separated pairs.
    if (clean.length >= 2 && parseQuantityToken(clean) === null && lookupUnit(clean) === null) {
      const gm = GLUED.exec(clean);
      if (gm && lookupUnit(gm[2])) {
        const leadStrip = word.length - word.replace(/^[^\p{L}\p{N}]+/u, '').length;
        const numStart = t.start + leadStrip;   // cleanToken dropped "(~" etc.
        const unitStart = numStart + gm[1].length;
        tokens.push(
          { start: numStart, end: unitStart, word: gm[1], clean: gm[1] },
          { start: unitStart, end: t.end, word: word.slice(unitStart - t.start), clean: gm[2] },
        );
        continue;
      }
    }
    tokens.push(t);
  }
  return tokens;
}

interface ParsedNumber { value: number; start: number; end: number }

// span of the actual number text inside a token (skips "(~" prefixes, "," suffixes)
function numericSpan(t: Token): { start: number; end: number } {
  const lead = t.word.length - t.word.replace(/^[^\p{L}\p{N}]+/u, '').length;
  const trail = t.word.length - t.word.replace(/[^\p{L}\p{N}]+$/u, '').length;
  return { start: t.start + lead, end: t.end - trail };
}

function readNumber(tokens: Token[], i: number): ParsedNumber | null {
  if (i < 0) return null;
  const t = tokens[i];
  const slash = t.clean.match(/^(\d+)\/(\d+)$/);
  if (slash && i >= 1 && /^\d+$/.test(tokens[i - 1].clean)) {
    const first = numericSpan(tokens[i - 1]);
    const last = numericSpan(t);
    return { value: Number(tokens[i - 1].clean) + Number(slash[1]) / Number(slash[2]), start: first.start, end: last.end };
  }
  const v = parseQuantityToken(t.clean);
  if (v === null) return null;
  const s = numericSpan(t);
  return { value: v, start: s.start, end: s.end };
}

function passesClass(info: UnitInfo, qty: number, ing: IndexedIngredient): boolean {
  const cls = unitClassOf(info);
  if (cls === 'volume') {
    return ing.volumeMax !== null && qty * (info.factor ?? 0) <= ing.volumeMax * (1 + VOLUME_TOL);
  }
  if (cls === 'weight') {
    return ing.weightMax !== null && qty * (info.factor ?? 0) <= ing.weightMax * (1 + VOLUME_TOL);
  }
  return ing.countMax !== null && qty <= ing.countMax * COUNT_TOL;
}

function isTemperatureUnit(text: string, token: Token): boolean {
  const before = text[token.start - 1];
  if (before === '°' || before === '\u00B0') return true;            // 200 °C
  return token.word.length === 1 && token.word === 'C';               // "180 C"
}

/**
 * Find the quantity that governs the mention at `mentionStart`:
 *  mode A — "number + unit word" shortly before the mention (filler words between)
 *  mode B — a bare number directly before the mention (countable ingredients)
 */
function findQty(text: string, mentionStart: number, ing: IndexedIngredient): QtyHit | null {
  const winStart = Math.max(0, mentionStart - WINDOW_CHARS);
  const tokens = tokenizeWindow(text, winStart, mentionStart);
  const filler = new Set(FILLER);
  for (const t of ing.tokens) filler.add(t);

  // mode A: last registry unit in the window, all following tokens are filler
  for (let i = tokens.length - 1; i >= 0; i--) {
    const info = lookupUnit(tokens[i].clean);
    if (!info) continue;
    if (isTemperatureUnit(text, tokens[i])) continue;
    let between = 0;
    let ok = true;
    for (let j = i + 1; j < tokens.length; j++) {
      between += 1;
      if (!filler.has(tokens[j].clean.toLowerCase())) { ok = false; break; }
    }
    if (!ok || between > MAX_FILLER_WORDS) continue;
    const qty = readNumber(tokens, i - 1);
    if (qty === null) continue;
    if (!passesClass(info, qty.value, ing)) continue;
    // split raw token into [punct][unit][punct] so output keeps the unit clean
    const lead = tokens[i].word.length - tokens[i].word.replace(/^[^\p{L}\p{N}]+/u, '').length;
    const trailLen = tokens[i].word.length - tokens[i].clean.length - lead;
    return {
      qtyStart: qty.start,
      qtyEnd: qty.end,
      unitStart: tokens[i].start + lead,
      unitEnd: tokens[i].end - trailLen,
      stepQty: qty.value,
      unitText: tokens[i].word.slice(lead, tokens[i].word.length - trailLen),
      trailing: tokens[i].word.slice(tokens[i].word.length - trailLen),
    };
  }

  // mode B: bare count directly before the mention ("add 2 eggs")
  if (ing.countMax === null || tokens.length === 0) return null;
  const last = tokens[tokens.length - 1];
  const bare = /^\d+(\.\d+)?$/.test(last.clean)
    || VULGAR_FRACTIONS[last.clean] !== undefined
    || /^\d+\/\d+$/.test(last.clean);
  if (!bare) return null;
  const qty = readNumber(tokens, tokens.length - 1);
  if (qty === null) return null;
  if (!passesClass({ canonical: 'count', normalized: null, factor: null }, qty.value, ing)) return null;
  return {
    qtyStart: qty.start,
    qtyEnd: qty.end,
    unitStart: -1,
    unitEnd: -1,
    stepQty: qty.value,
    unitText: '',
    trailing: '',
  };
}

function resolveClaims(claims: Claim[]): Claim[] {
  const effEnd = (c: Claim) => (c.unitEnd >= 0 ? c.unitEnd : c.qtyEnd);
  const sorted = [...claims].sort((a, b) => a.qtyStart - b.qtyStart || effEnd(a) - effEnd(b));
  const chosen: Claim[] = [];
  for (const c of sorted) {
    if (chosen.length === 0) { chosen.push(c); continue; }
    const prev = chosen[chosen.length - 1];
    if (c.qtyStart < effEnd(prev)) {
      // Same number span claimed again (often by several entries of the same
      // ingredient, e.g. Water 100g / 37.5g / 337.5g in a poolish/levain/dough
      // recipe): the rewrite only touches the number, so keep one claim.
      const sameSpan = c.qtyStart === prev.qtyStart && effEnd(c) === effEnd(prev) && c.stepQty === prev.stepQty;
      if (!sameSpan) chosen.pop(); // genuinely different overlapping spans → reject both
      continue;
    }
    chosen.push(c);
  }
  return chosen;
}

// Experimental fallback (see header): scale un-anchored WEIGHT numbers that fit
// under the total recipe weight. Weight only — never volume ("2 L pot") or
// bare counts. Pairs already inside a mention window are skipped: the anchored
// path made the call on those, accept or reject.
interface Span { start: number; end: number }

function fallbackClaims(text: string, index: IndexedIngredient[], considered: Span[]): Claim[] {
  const totalWeight = index.reduce((sum, i) => sum + (i.weightMax ?? 0), 0);
  if (totalWeight <= 0) return [];
  const tokens = tokenizeWindow(text, 0, text.length);
  const out: Claim[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const info = lookupUnit(tokens[i].clean);
    if (!info || unitClassOf(info) !== 'weight') continue;
    if (isTemperatureUnit(text, tokens[i])) continue;
    const qty = readNumber(tokens, i - 1);
    if (qty === null) continue;
    if (considered.some((c) => c.start < tokens[i].end && c.end > qty.start)) continue;
    if (qty.value * (info.factor ?? 0) > totalWeight * (1 + VOLUME_TOL)) continue;
    const lead = tokens[i].word.length - tokens[i].word.replace(/^[^\p{L}\p{N}]+/u, '').length;
    const trailLen = tokens[i].word.length - tokens[i].clean.length - lead;
    out.push({
      qtyStart: qty.start,
      qtyEnd: qty.end,
      unitStart: tokens[i].start + lead,
      unitEnd: tokens[i].end - trailLen,
      stepQty: qty.value,
      unitText: tokens[i].word.slice(lead, tokens[i].word.length - trailLen),
      trailing: tokens[i].word.slice(tokens[i].word.length - trailLen),
      ingredientId: null,
    });
  }
  return out;
}

function displayUnit(unitText: string, scaledVal: number): string {
  if (!unitText) return '';
  const info = lookupUnit(unitText);
  if (!info) return unitText;
  if (Math.abs(scaledVal - 1) < 1e-9) return info.canonical;   // 2 grams @0.5 → "1 gram"
  const plural = UNIT_PLURALS[unitText.toLowerCase()];        // 1 cup @2 → "2 cups" ('ml' stays 'ml')
  if (plural) return plural;
  return unitText;
}

/**
 * Rewrite the quantities in a step instruction for the given scale.
 * Returns segments so the UI can highlight scaled numbers. A single non-scaled
 * segment is returned when nothing changes.
 */
export function scaleStepText(instruction: string, scale: number, ingredients: Ingredient[]): ScaledSegment[] {
  if (!instruction) return [];
  if (scale === 1 || ingredients.length === 0) return [{ text: instruction, scaled: false }];

  const index = buildIndex(ingredients);
  const claims: Claim[] = [];
  const considered: Span[] = [];
  for (const m of collectMentions(instruction, index)) {
    considered.push({ start: Math.max(0, m.start - WINDOW_CHARS), end: m.start });
    const hit = findQty(instruction, m.start, m.ing);
    if (hit) claims.push({ ...hit, ingredientId: m.ing.id });
  }
  claims.push(...fallbackClaims(instruction, index, considered));
  const chosen = resolveClaims(claims);
  if (chosen.length === 0) return [{ text: instruction, scaled: false }];

  const segs: ScaledSegment[] = [];
  let cursor = 0;
  for (const c of chosen) {
    // Counts are discrete (you can't use 2.5 eggs): round to whole numbers.
    // Weights/volumes stay continuous. If rounding lands back on the original
    // value (1 clove × 1.25 → 1), the text didn't change → don't highlight.
    const unitInfo = c.unitText ? lookupUnit(c.unitText) : null;
    const isCount = c.unitText === '' || (unitInfo !== null && unitClassOf(unitInfo) === 'count');
    const shownVal = isCount ? Math.round(c.stepQty * scale) : c.stepQty * scale;
    const scaledQty = isCount ? String(shownVal) : formatQuantity(c.stepQty, scale);
    const changed = scaledQty !== formatQuantity(c.stepQty, 1);
    const unitOut = displayUnit(c.unitText, shownVal);
    const spanEnd = c.unitEnd >= 0 ? c.unitEnd + c.trailing.length : c.qtyEnd;
    // preserve the original spacing between number and unit ("450g" stays glued)
    const gap = c.unitStart >= 0 ? instruction.slice(c.qtyEnd, c.unitStart) : '';
    if (c.qtyStart > cursor) segs.push({ text: instruction.slice(cursor, c.qtyStart), scaled: false });
    segs.push({ text: unitOut ? `${scaledQty}${gap}${unitOut}${c.trailing}` : scaledQty, scaled: changed });
    cursor = spanEnd;
  }
  if (cursor < instruction.length) segs.push({ text: instruction.slice(cursor), scaled: false });
  return segs;
}
