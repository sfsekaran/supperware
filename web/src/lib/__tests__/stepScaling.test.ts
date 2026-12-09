import { describe, expect, it } from 'vitest';
import { scaleStepText } from '../stepScaling';
import type { Ingredient } from '../recipeUtils';

function ing(over: Partial<Ingredient> & { id: number }): Ingredient {
  return {
    position: 1,
    group_name: null,
    raw_text: '',
    quantity: null,
    quantity_max: null,
    unit: null,
    weight_grams: null,
    ingredient_name: null,
    preparation_notes: null,
    is_optional: false,
    ...over,
  };
}

function fullText(segs: ReturnType<typeof scaleStepText>): string {
  return segs.map((s) => s.text).join('');
}

const water20 = ing({ id: 1, ingredient_name: 'water', raw_text: '20 grams of water', quantity: 20, unit: 'g' });
const milkHalfCup = ing({ id: 2, ingredient_name: 'milk', raw_text: '1/2 cup of milk', quantity: 0.5, unit: 'cup' });
const flourCup = ing({ id: 3, ingredient_name: 'flour', raw_text: '1 cup of flour', quantity: 1, unit: 'cup' });

describe('scaleStepText', () => {
  it('scales a weight mention in the step', () => {
    const segs = scaleStepText('Bring 20 grams of water to a boil', 1.5, [water20]);
    expect(fullText(segs)).toBe('Bring 30 grams of water to a boil');
    expect(segs.some((s) => s.scaled)).toBe(true);
  });

  it('scales fractions and singularizes the unit when the result is 1', () => {
    const segs = scaleStepText('Stir in ½ cup of milk until smooth', 2, [milkHalfCup]);
    expect(fullText(segs)).toBe('Stir in 1 cup of milk until smooth');
  });

  it('pluralizes the unit when scaling up from 1', () => {
    const segs = scaleStepText('Whisk in 1 cup of flour', 2, [flourCup]);
    expect(fullText(segs)).toBe('Whisk in 2 cups of flour');
  });

  it('leaves scale 1 untouched', () => {
    const segs = scaleStepText('Bring 20 grams of water to a boil', 1, [water20]);
    expect(segs).toEqual([{ text: 'Bring 20 grams of water to a boil', scaled: false }]);
  });

  it('does not scale times or temperatures', () => {
    const segs = scaleStepText('Preheat oven to 200°C and bake for 10 minutes', 2, [water20, milkHalfCup]);
    expect(fullText(segs)).toBe('Preheat oven to 200°C and bake for 10 minutes');
  });

  it('treats "180 C" as a temperature, not cups', () => {
    const segs = scaleStepText('Heat the milk to 180 C', 2, [milkHalfCup]);
    // no "milk" quantity before the mention; the 180 C must stay
    expect(fullText(segs)).toBe('Heat the milk to 180 C');
  });

  it('scales a sub-batch in a different unit (ml vs cup)', () => {
    // ½ cup ≈ 118 ml; step restates in ml
    const segs = scaleStepText('Pour in 118 ml of milk first', 2, [milkHalfCup]);
    expect(fullText(segs)).toBe('Pour in 236 ml of milk first');
  });

  it('rejects a step quantity larger than the ingredient list allows', () => {
    const segs = scaleStepText('Stir in 1 1/2 cups of milk', 2, [milkHalfCup]);
    expect(fullText(segs)).toBe('Stir in 1 1/2 cups of milk');
  });

  it('scales every mention of an ingredient in a step', () => {
    const segs = scaleStepText('Add 20 grams of water, then stir in another 10 grams of water', 2, [water20]);
    expect(fullText(segs)).toBe('Add 40 grams of water, then stir in another 20 grams of water');
  });

  it('scales countable ingredients given as bare numbers (2 eggs)', () => {
    const eggs = ing({ id: 4, ingredient_name: 'eggs', raw_text: '2 eggs', quantity: 2, unit: null });
    const segs = scaleStepText('Crack 2 eggs into the bowl', 1.5, [eggs]);
    expect(fullText(segs)).toBe('Crack 3 eggs into the bowl');
  });

  it('rounds scaled counts to whole numbers (2 eggs @1.25 → 3, not 2.5)', () => {
    const eggs = ing({ id: 4, ingredient_name: 'eggs', raw_text: '2 eggs', quantity: 2, unit: null });
    const segs = scaleStepText('Crack 2 eggs into the bowl', 1.25, [eggs]);
    expect(fullText(segs)).toBe('Crack 3 eggs into the bowl');
  });

  it('documented limitation: bare count nouns outside the registry stay plural at 1 ("1 eggs")', () => {
    const eggs = ing({ id: 4, ingredient_name: 'eggs', raw_text: '2 eggs', quantity: 2, unit: null });
    const segs = scaleStepText('Crack 2 eggs into the bowl', 0.5, [eggs]);
    expect(fullText(segs)).toBe('Crack 1 eggs into the bowl');
  });

  it('singularizes registry count units when scaling down to 1 (2 slices → 1 slice)', () => {
    const segs = scaleStepText('Add 2 slices of onion to the pan', 0.5, [
      ing({ id: 10, ingredient_name: 'onion', raw_text: '2 slices of onion', quantity: 2, unit: 'slice' }),
    ]);
    expect(fullText(segs)).toBe('Add 1 slice of onion to the pan');
  });

  it('does not highlight a count that rounds back to its original value', () => {
    const segs = scaleStepText('Add 1 slice of onion to the pan', 1.25, [
      ing({ id: 10, ingredient_name: 'onion', raw_text: '1 slice of onion', quantity: 1, unit: 'slice' }),
    ]);
    expect(fullText(segs)).toBe('Add 1 slice of onion to the pan');
    expect(segs.every((s) => !s.scaled)).toBe(true);
  });

  it('does not scale a bare number larger than the listed count', () => {
    const eggs = ing({ id: 4, ingredient_name: 'eggs', raw_text: '2 eggs', quantity: 2, unit: null });
    const segs = scaleStepText('Use 3 eggs for the batter', 1.5, [eggs]);
    expect(fullText(segs)).toBe('Use 3 eggs for the batter');
  });

  it('scales via a short name when the step uses a longer phrase', () => {
    const sugar = ing({ id: 5, ingredient_name: 'granulated sugar', raw_text: '200 g of granulated sugar', quantity: 200, unit: 'g' });
    const segs = scaleStepText('Add 200 g of the granulated sugar to the pan', 2, [sugar]);
    expect(fullText(segs)).toBe('Add 400 g of the granulated sugar to the pan');
  });

  it('scales even when two ingredients share the mentioned short name (uniform scale makes it safe)', () => {
    const white = ing({ id: 6, ingredient_name: 'white sugar', raw_text: '100 g of white sugar', quantity: 100, unit: 'g' });
    const brown = ing({ id: 7, ingredient_name: 'brown sugar', raw_text: '50 g of brown sugar', quantity: 50, unit: 'g' });
    // 100 g validates against white sugar (≤ 1.1×100); the rewrite only touches the number,
    // so it is correct no matter which sugar the step meant
    const segs = scaleStepText('Add 100 g of the sugar to the pan', 2, [white, brown]);
    expect(fullText(segs)).toBe('Add 200 g of the sugar to the pan');
  });

  it('disambiguates "brown sugar" between white and brown sugar', () => {
    const white = ing({ id: 6, ingredient_name: 'white sugar', raw_text: '100 g of white sugar', quantity: 100, unit: 'g' });
    const brown = ing({ id: 7, ingredient_name: 'brown sugar', raw_text: '100 g of brown sugar', quantity: 100, unit: 'g' });
    const segs = scaleStepText('Stir in 100 g of brown sugar', 1.5, [white, brown]);
    expect(fullText(segs)).toBe('Stir in 150 g of brown sugar');
  });

  it('does not scale a quantity whose unit does not match the ingredient class', () => {
    // water is measured in grams (weight); "200 ml of water" is a different measure
    // and 200 ml > 20 g cannot be validated → left alone
    const segs = scaleStepText('Add 200 ml of water', 2, [water20]);
    expect(fullText(segs)).toBe('Add 200 ml of water');
  });

  it('keeps a unit in grams when the ingredient list has a weight', () => {
    const segs = scaleStepText('Weigh out 300 g of flour', 2, [
      ing({ id: 8, ingredient_name: 'flour', raw_text: '2 cups (300 g) of flour', quantity: 2, unit: 'cup', weight_grams: 300 }),
    ]);
    expect(fullText(segs)).toBe('Weigh out 600 g of flour');
  });

  it('handles ranges (quantity_max) as sub-batch ceilings', () => {
    const segs = scaleStepText('Add 2 cups of water gradually', 1.5, [
      ing({ id: 9, ingredient_name: 'water', raw_text: '2-3 cups of water', quantity: 2, quantity_max: 3, unit: 'cup' }),
    ]);
    expect(fullText(segs)).toBe('Add 3 cups of water gradually');
  });

  it('leaves text unchanged when no ingredient names appear', () => {
    const segs = scaleStepText('Bake for 20 minutes, then rest for 10', 1.5, [water20]);
    expect(fullText(segs)).toBe('Bake for 20 minutes, then rest for 10');
  });

  it('marks only the changed span as scaled', () => {
    const segs = scaleStepText('Bring 20 grams of water to a boil', 1.5, [water20]);
    expect(segs.map((s) => `${s.scaled ? '*' : ''}${s.text}`)).toEqual([
      'Bring ', '*30 grams', ' of water to a boil',
    ]);
  });

  it('scales steps when the same ingredient appears as multiple entries (poolish/levain/dough)', () => {
    const ings = [
      ing({ id: 1, ingredient_name: 'King Arthur Bread Flour', quantity: 100, unit: 'g' }),
      ing({ id: 2, ingredient_name: 'Water', quantity: 100, unit: 'g' }),
      ing({ id: 3, ingredient_name: 'Instant Yeast', quantity: 0.19, unit: 'g' }),
      ing({ id: 4, ingredient_name: 'King Arthur Bread Flour', quantity: 37.5, unit: 'g' }),
      ing({ id: 5, ingredient_name: 'Water', quantity: 37.5, unit: 'g' }),
      ing({ id: 6, ingredient_name: 'King Arthur Bread Flour', quantity: 587.5, unit: 'g' }),
      ing({ id: 7, ingredient_name: 'Water', quantity: 337.5, unit: 'g' }),
      ing({ id: 8, ingredient_name: 'Instant Yeast', quantity: 0.19, unit: 'g' }),
      ing({ id: 9, ingredient_name: 'Sourdough Starter', quantity: 6.25, unit: 'g' }),
    ];
    // every quantity below is a sub-batch of at least one entry → scales
    const s1 = scaleStepText(
      'Make Poolish mixing 80 g of flour, 80 g of water, and 0.15 g of instant yeast to container.', 1.25, ings,
    );
    expect(fullText(s1)).toBe(
      'Make Poolish mixing 100 g of flour, 100 g of water, and 0.19 g of instant yeast to container.',
    );
    const s3 = scaleStepText(
      'Make Levain from your sourdough starter. Add 5 g of your starter, 30 g of flour, and 37.5 g of water and mix till you get a paste.',
      1.25, ings,
    );
    expect(fullText(s3)).toBe(
      'Make Levain from your sourdough starter. Add 6.25 g of your starter, 37.5 g of flour, and 46.88 g of water and mix till you get a paste.',
    );
  });

  it('scales un-anchored per-piece weight notes against the total recipe weight', () => {
    // "(~450g - 470 g)" — glued units, no ingredient name nearby, but each value
    // fits under the total weight (587.5 + 337.5 = 925 g)
    const ings = [
      ing({ id: 1, ingredient_name: 'King Arthur Bread Flour', quantity: 587.5, unit: 'g' }),
      ing({ id: 2, ingredient_name: 'Water', quantity: 337.5, unit: 'g' }),
    ];
    const segs = scaleStepText('Divide the dough into two equal pieces (~450g - 470 g).', 1.25, ings);
    expect(fullText(segs)).toBe('Divide the dough into two equal pieces (~562.5g - 587.5 g).');
  });

  it('does not scale a weight above the total recipe weight', () => {
    const ings = [
      ing({ id: 1, ingredient_name: 'King Arthur Bread Flour', quantity: 587.5, unit: 'g' }),
      ing({ id: 2, ingredient_name: 'Water', quantity: 337.5, unit: 'g' }),
    ];
    const segs = scaleStepText('The finished loaves weigh about 2000 g each.', 1.25, ings);
    expect(fullText(segs)).toBe('The finished loaves weigh about 2000 g each.');
  });

  it('keeps the glue between number and unit when scaling ("80g")', () => {
    const segs = scaleStepText('Add 80g of flour to the bowl', 2, [
      ing({ id: 1, ingredient_name: 'flour', quantity: 100, unit: 'g' }),
    ]);
    expect(fullText(segs)).toBe('Add 160g of flour to the bowl');
  });

  it('does not let the fallback override the anchored path\u2019s decision', () => {
    // 1000 g > 1.1×587.5 → the anchored flour claim rejects it; the fallback must
    // not rescale it. 400 g is NOT in the flour mention's window → fallback scales it.
    const segs = scaleStepText('Add 1000 g of flour, then divide into pieces (~400 g each).', 1.25, [
      ing({ id: 1, ingredient_name: 'flour', quantity: 587.5, unit: 'g' }),
    ]);
    expect(fullText(segs)).toBe('Add 1000 g of flour, then divide into pieces (~500 g each).');
  });

  it('never touches volume in the fallback ("2 L pot" is kitchenware)', () => {
    const segs = scaleStepText('Bake the loaves in a 2 L pot', 2, [
      ing({ id: 1, ingredient_name: 'flour', quantity: 587.5, unit: 'g' }),
    ]);
    expect(fullText(segs)).toBe('Bake the loaves in a 2 L pot');
  });
});
