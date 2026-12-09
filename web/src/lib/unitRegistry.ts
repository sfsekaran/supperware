// TypeScript port of api/app/services/ingredient_parser/unit_registry.rb,
// used by step scaling (see stepScaling.ts) for client-side unit math.

export type NormalizedUnit = 'ml' | 'g';

export interface UnitInfo {
  canonical: string;
  normalized: NormalizedUnit | null;
  factor: number | null;
}

const entry = (canonical: string, normalized: NormalizedUnit | null, factor: number | null): UnitInfo =>
  ({ canonical, normalized, factor });

export const UNIT_REGISTRY: Record<string, UnitInfo> = {
  // Volume
  teaspoon: entry('teaspoon', 'ml', 4.929),
  teaspoons: entry('teaspoon', 'ml', 4.929),
  tsp: entry('teaspoon', 'ml', 4.929),
  t: entry('teaspoon', 'ml', 4.929),
  tablespoon: entry('tablespoon', 'ml', 14.787),
  tablespoons: entry('tablespoon', 'ml', 14.787),
  tbsp: entry('tablespoon', 'ml', 14.787),
  tbs: entry('tablespoon', 'ml', 14.787),
  tb: entry('tablespoon', 'ml', 14.787),
  cup: entry('cup', 'ml', 236.588),
  cups: entry('cup', 'ml', 236.588),
  c: entry('cup', 'ml', 236.588),
  'fluid ounce': entry('fl oz', 'ml', 29.574),
  'fluid ounces': entry('fl oz', 'ml', 29.574),
  'fl oz': entry('fl oz', 'ml', 29.574),
  floz: entry('fl oz', 'ml', 29.574),
  pint: entry('pint', 'ml', 473.176),
  pints: entry('pint', 'ml', 473.176),
  pt: entry('pint', 'ml', 473.176),
  quart: entry('quart', 'ml', 946.353),
  quarts: entry('quart', 'ml', 946.353),
  qt: entry('quart', 'ml', 946.353),
  gallon: entry('gallon', 'ml', 3785.41),
  gallons: entry('gallon', 'ml', 3785.41),
  gal: entry('gallon', 'ml', 3785.41),
  liter: entry('liter', 'ml', 1000),
  liters: entry('liter', 'ml', 1000),
  litre: entry('liter', 'ml', 1000),
  litres: entry('liter', 'ml', 1000),
  l: entry('liter', 'ml', 1000),
  milliliter: entry('ml', 'ml', 1),
  milliliters: entry('ml', 'ml', 1),
  millilitre: entry('ml', 'ml', 1),
  millilitres: entry('ml', 'ml', 1),
  ml: entry('ml', 'ml', 1),

  // Weight
  gram: entry('gram', 'g', 1),
  grams: entry('gram', 'g', 1),
  g: entry('gram', 'g', 1),
  kilogram: entry('kilogram', 'g', 1000),
  kilograms: entry('kilogram', 'g', 1000),
  kg: entry('kilogram', 'g', 1000),
  ounce: entry('ounce', 'g', 28.3495),
  ounces: entry('ounce', 'g', 28.3495),
  oz: entry('ounce', 'g', 28.3495),
  pound: entry('pound', 'g', 453.592),
  pounds: entry('pound', 'g', 453.592),
  lb: entry('pound', 'g', 453.592),
  lbs: entry('pound', 'g', 453.592),

  // Count / descriptive (no SI normalization)
  pinch: entry('pinch', null, null),
  pinches: entry('pinch', null, null),
  dash: entry('dash', null, null),
  dashes: entry('dash', null, null),
  handful: entry('handful', null, null),
  handfuls: entry('handful', null, null),
  clove: entry('clove', null, null),
  cloves: entry('clove', null, null),
  slice: entry('slice', null, null),
  slices: entry('slice', null, null),
  piece: entry('piece', null, null),
  pieces: entry('piece', null, null),
  sprig: entry('sprig', null, null),
  sprigs: entry('sprig', null, null),
  stalk: entry('stalk', null, null),
  stalks: entry('stalk', null, null),
  can: entry('can', null, null),
  cans: entry('can', null, null),
  jar: entry('jar', null, null),
  jars: entry('jar', null, null),
  package: entry('package', null, null),
  packages: entry('package', null, null),
  pkg: entry('package', null, null),
  sheet: entry('sheet', null, null),
  sheets: entry('sheet', null, null),
  stick: entry('stick', null, null),
  sticks: entry('stick', null, null),
  head: entry('head', null, null),
  heads: entry('head', null, null),
  bunch: entry('bunch', null, null),
  bunches: entry('bunch', null, null),
  drop: entry('drop', null, null),
  drops: entry('drop', null, null),
};

export function lookupUnit(str: string): UnitInfo | null {
  return UNIT_REGISTRY[str.toLowerCase().trim()] ?? null;
}

export type UnitClass = 'volume' | 'weight' | 'count';

export function unitClassOf(info: UnitInfo): UnitClass {
  if (info.normalized === 'ml') return 'volume';
  if (info.normalized === 'g') return 'weight';
  return 'count';
}

// canonical singular → plural spelling is derived by callers from UNIT_PLURALS
// (see recipeUtils.ts); the registry intentionally has no plural map of its own
// so that abbreviations like 'ml' never expand to spelled-out plurals.

// Unicode vulgar fractions → decimal (same table as api/.../fraction_normalizer.rb)
export const VULGAR_FRACTIONS: Record<string, number> = {
  '¼': 0.25, '½': 0.5, '¾': 0.75,
  '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
  '⅙': 1 / 6, '⅚': 5 / 6,
  '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8,
};

export const VULGAR_CHAR_CLASS = '¼½¾⅓⅔⅛⅜⅝⅞⅙⅚⅕⅖⅗⅘';

/**
 * Parse a quantity token: "1 3/4" | "3/4" | "½" | "2" | "1.5" → number, else null.
 */
export function parseQuantityToken(token: string): number | null {
  const t = token.trim().toLowerCase();
  if (VULGAR_FRACTIONS[t] !== undefined) return VULGAR_FRACTIONS[t];
  let m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = t.match(/^(\d+)\/(\d+)$/);
  if (m) return Number(m[1]) / Number(m[2]);
  m = t.match(/^\d+(\.\d+)?$/);
  if (m) return Number(m[0]);
  return null;
}
