import type { Ingredient, Item, Recipe } from "../types";
import { isBinary, isInStock } from "./tracking";

export function scaledAmount(ing: Ingredient, recipe: Recipe, portions: number): number | undefined {
  if (ing.amount == null) return undefined;
  return Math.round(((ing.amount * portions) / recipe.basePortions) * 1000) / 1000;
}

/** Rows measured in household words — spoons, cloves, cups, cm pieces
 *  ("0.5 TL Zimt"). Their amount scales with portions in displays and
 *  step qty mentions, but they are never compared numerically against an
 *  item's kg/l/pcs stock: stocked satisfies, empty is missing (mirrors
 *  repo.household_row on the backend). */
const HOUSEHOLD_UNITS = new Set([
  "tsp", "teaspoon", "teaspoons", "tbsp", "tbs", "tbsps", "tablespoon", "tablespoons",
  "el", "tl", "prise", "pinch", "handful", "handvoll", "splash", "sprig", "sprigs",
  "clove", "cloves", "zehe", "zehen", "pod", "pods", "stick", "sticks",
  "scheibe", "scheiben", "slice", "slices", "dose", "dosen", "can", "cans",
  "cup", "cups", "tasse", "tassen", "cm", "mm", "zoll", "inch", "stange", "stangen",
  "bund", "bunch", "beutel", "packung", "packungen", "glas",
]);

export function isHouseholdUnit(ing: Ingredient): boolean {
  const unit = (ing.unit || "").trim().toLowerCase();
  return !!unit && HOUSEHOLD_UNITS.has(unit);
}

/** Binary items cannot be divided into portions: in stock is always enough,
 *  out of stock blocks the recipe entirely. Alternative groups ("rice or
 *  naan") share one slot: satisfied if any option is available, and never
 *  block the recipe harder than the least available option would. */
function memberCapacity(ing: Ingredient, recipe: Recipe, items: Item[]): number | null {
  if (!ing.itemId) return null;
  const item = items.find((i) => i.id === ing.itemId);
  if (!item) return null;
  if (isBinary(item) || ing.amount == null || isHouseholdUnit(ing)) return isInStock(item) ? Infinity : null;
  const per = ing.amount / recipe.basePortions;
  if (per <= 0) return Infinity;
  return Math.floor(item.quantity / per + 1e-9);
}

export function maxPortions(recipe: Recipe, items: Item[]): number {
  let max = Infinity;
  const seenGroups = new Set<string>();
  for (const ing of recipe.ingredients) {
    if (!ing.tracked || ing.optional) continue;
    if (ing.altGroup) {
      if (seenGroups.has(ing.altGroup)) continue;
      seenGroups.add(ing.altGroup);
      // one of the options is enough to serve the recipe
      const members = recipe.ingredients.filter((i) => i.altGroup === ing.altGroup && i.tracked);
      let groupCap: number | null = null;
      for (const member of members) {
        const cap = memberCapacity(member, recipe, items);
        if (cap != null) groupCap = Math.max(groupCap ?? -Infinity, cap);
      }
      if (groupCap === null) return 0;
      max = Math.min(max, groupCap);
      continue;
    }
    if (!ing.itemId) return 0;
    const item = items.find((i) => i.id === ing.itemId);
    if (!item) return 0;
    if (isBinary(item)) {
      if (isInStock(item)) continue;
      return 0;
    }
    if (ing.amount == null || isHouseholdUnit(ing)) {
      // bare-name or household-measure row: no portion math possible —
      // stocked means unlimited, empty blocks the recipe
      // (mirrors memberCapacity/ingredientInStock)
      if (isInStock(item)) continue;
      return 0;
    }
    const per = ing.amount / recipe.basePortions;
    if (per <= 0) continue;
    max = Math.min(max, Math.floor(item.quantity / per + 1e-9));
  }
  return max;
}

export function isCookable(recipe: Recipe, items: Item[], portions: number): boolean {
  return maxPortions(recipe, items) >= portions;
}

export function missingCount(recipe: Recipe, items: Item[], portions: number): number {
  const seen = new Set<string>();
  let count = 0;
  for (const ing of recipe.ingredients) {
    if (!ing.tracked || ing.optional) continue;
    const key = ing.altGroup ?? ing.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ing.altGroup) {
      // one slot per group: missing only when every option is missing
      const members = recipe.ingredients.filter((i) => i.altGroup === ing.altGroup && i.tracked);
      const anyOk = members.some((m) => {
        const item = m.itemId ? items.find((i) => i.id === m.itemId) : undefined;
        return item != null && ingredientInStock(m, recipe, portions, item);
      });
      if (members.length > 0 && !anyOk) count += 1;
      continue;
    }
    const item = ing.itemId ? items.find((i) => i.id === ing.itemId) : undefined;
    const ok = item != null && ingredientInStock(ing, recipe, portions, item);
    if (!ok) count += 1;
  }
  return count;
}

export function missingAmount(ing: Ingredient, recipe: Recipe, portions: number, item: Item): number {
  if (isBinary(item) || ing.amount == null || isHouseholdUnit(ing)) return 0;
  return Math.max(0, (ing.amount * portions) / recipe.basePortions - item.quantity);
}

/** Ingredient satisfied against the item's stock level, honoring its
 *  tracking mode: binary items only need to be in stock, qty items are
 *  compared against the exact recipe amount. Rows without an amount
 *  ("Weizenmehl (Type 550)" typed as a bare name) behave like binary
 *  items: stocked is satisfied, empty is missing. */
export function ingredientInStock(ing: Ingredient, recipe: Recipe, portions: number, item: Item): boolean {
  if (isBinary(item) || ing.amount == null || isHouseholdUnit(ing)) return isInStock(item);
  return missingAmount(ing, recipe, portions, item) <= 1e-9;
}

/** Smart quantity display: household units — below 1 kg/l shows g/ml ("0.06
 *  kg" -> "60 g"); pieces as plain numbers, "2" (or "2 pcs" with unit). */
export function formatQty(amount: number, unit?: string | null, withUnit = false): string {
  const trim = (n: number) => String(parseFloat((Math.round(n * 100) / 100).toFixed(2)));
  if (unit === "kg") return amount >= 1 ? `${trim(amount)} kg` : `${trim(amount * 1000)} g`;
  if (unit === "l") return amount >= 1 ? `${trim(amount)} l` : `${trim(amount * 1000)} ml`;
  return withUnit && unit ? `${trim(amount)} ${unit}` : trim(amount);
}

const AMOUNT_PREFIX_RE = /^[\d.,/\u00bd\u00bc\u00be\u2153\u2154\u215b]+(?:\s+[\d.,/\u00bd\u00bc\u00be\u2153\u2156\u2154\u215b]+)*\s*/;
const UNIT_TOKENS = new Set([
  "g", "gr", "gramm", "kg", "kilogramm", "ml", "milliliter", "cl", "l", "liter",
  "pcs", "piece", "pieces", "stück", "stueck", "stk", "st",
  "tl", "el", "esslöffel", "teelöffel", "prise", "pinch", "handful", "handvoll",
  "tsp", "tsps", "teaspoon", "teaspoons", "tbsp", "tbsps", "tablespoon", "tablespoons",
  "clove", "cloves", "zehe", "zehen", "bund", "bunch", "beutel", "packung", "packungen",
  "dose", "dosen", "can", "cans", "cup", "cups", "tasse", "tassen",
  "flasche", "flaschen", "stange", "stangen", "scheibe", "scheiben", "glas", "gläser",
]);

/** Bare ingredient display name from a raw line: amount, unit and paren-
 *  theticals stripped ("250 g Basmatireis (kalt)" -> "Basmatireis"). Keeps
 *  the raw fallback when nothing applies — never empties the name. */
export function baseIngredientName(raw: string): string {
  let name = raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  name = name.replace(AMOUNT_PREFIX_RE, "");
  const tokens = name.split(" ").filter(Boolean);
  while (tokens.length && UNIT_TOKENS.has(tokens[0].toLowerCase())) tokens.shift();
  const cleaned = tokens.join(" ").trim();
  return cleaned || raw.trim();
}

export interface StepSegment {
  text: string;
  /** live-scaled "(qty)" chip rendered after an ingredient mention */
  isQty?: boolean;
}

const FORMULA_SAFE_RE = /^[xX0-9+\-*/().,%\s]+$/;

/** Evaluate a builder qty formula ("X*0.4", "X/2", "40% X") with X bound
 *  to the ingredient's scaled total amount. Whitelisted characters only —
 *  anything else is a display-less error, and the viewer shows the
 *  computed result, never the formula. */
export function evalQtyFormula(formula: string, x: number): number | undefined {
  if (!formula.trim() || !FORMULA_SAFE_RE.test(formula)) return undefined;
  let expr = formula.trim().replace(/\s+/g, "");
  expr = expr.replace(/(\d+(?:\.\d+)?)%/g, "($1/100)"); // 40% X -> (40/100)*X
  expr = expr.replace(/([0-9.)])[xX]/g, "$1*X"); // 0.4X -> 0.4*X
  expr = expr.replace(/x/g, "X");
  if (!/^[xX0-9+\-*/().]+$/.test(expr)) return undefined;
  try {
    const value = Function(`"use strict"; const X = ${x}; return (${expr});`)();
    return typeof value === "number" && isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Mention display amounts per step, in text order: plain mentions show
 *  the full scaled amount, formulas show (and consume) their result, and
 *  leftover mentions show — and use up — what earlier uses of the same
 *  ingredient have left. Earlier steps count, earlier mentions in the
 *  same step count. */
export function mentionAmounts(recipe: Recipe, portions: number): (number | undefined)[][] {
  const consumed = new Map<string, number>();
  return (recipe.stepIngredients ?? []).map((links) => {
    const ordered = [...(links ?? [])].sort((a, b) => a.start - b.start);
    return ordered.map((link) => {
      const ing = recipe.ingredients.find((i) => i.id === link.ingredientId);
      if (!ing || ing.amount == null) return undefined;
      const total = scaledAmount(ing, recipe, portions);
      if (total == null) return undefined;
      const used = consumed.get(ing.id) ?? 0;
      let value: number | undefined;
      if (link.leftover) {
        value = Math.max(0, Math.round((total - used) * 1000) / 1000);
        consumed.set(ing.id, total); // "the rest" takes the rest
      } else if (link.formula) {
        value = evalQtyFormula(link.formula, total);
        if (value == null) return undefined;
        consumed.set(ing.id, used + Math.round(value * 1000) / 1000);
      } else {
        value = total;
      }
      return Math.round(value * 1000) / 1000;
    });
  });
}

/** Step text sliced at the recorded ingredient mentions, with a formatted
 *  "(qty)" segment behind each — recomputed from the portions on every
 *  render, so the stepper updates all quantities live. Formula and
 *  leftover mentions show their computed result only, never the formula. */
export function stepSegments(
  step: string,
  stepIndex: number,
  recipe: Recipe,
  portions: number
): StepSegment[] {
  const segments: StepSegment[] = [];
  let pos = 0;
  const links = [...(recipe.stepIngredients?.[stepIndex] ?? [])].sort((a, b) => a.start - b.start);
  const amounts = mentionAmounts(recipe, portions)[stepIndex] ?? [];
  const units = new Map(recipe.ingredients.map((i) => [i.id, i.unit]));
  for (const [index, link] of links.entries()) {
    if (link.start < pos || link.start < 0 || link.end > step.length) continue;
    segments.push({ text: step.slice(pos, link.end) });
    const shown = amounts[index];
    if (shown != null)
      segments.push({ text: ` (${formatQty(shown, units.get(link.ingredientId))})`, isQty: true });
    pos = link.end;
  }
  segments.push({ text: step.slice(pos) });
  return segments;
}
