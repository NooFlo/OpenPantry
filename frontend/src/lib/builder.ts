import type { Ingredient, Recipe } from "../types";
import { baseIngredientName } from "./cooking";

/** "2,5" / "2.5" -> 2.5; anything else (empty, formula text, "-") -> null. */
export function parseAmount(value: string): number | null {
  const text = value.trim().replace(",", ".");
  if (!text || !/^\d+(?:\.\d+)?$/.test(text)) return null;
  const parsed = parseFloat(text);
  return parsed > 0 ? parsed : null;
}

/** Trimmed number for composing raw line words / brackets ("2.50" -> "2.5"). */
export function formatNumber(value: number): string {
  return String(parseFloat(value.toFixed(3)));
}

/** Qty bracket content for an amount + unit: pieces stay bare ("(2)"),
 *  metric units keep theirs ("(500 g)"). */
export function qtyBracketContent(amount: number, unit?: string | null): string {
  const clean = (unit || "").trim().toLowerCase();
  return clean === "pcs" || clean === ""
    ? formatNumber(amount)
    : `${formatNumber(amount)} ${clean}`;
}

const LEFTOVER_WORDS = new Set(["rest", "leftover", "übrig", "remainder"]);
const FORMULA_SAFE_RE = /^[xX0-9+\-*/().,%\s]+$/;
const QTY_RE = /^\d+(?:[.,]\d+)?\s*[a-zäöüß.]{0,10}$/;

export type BracketKind =
  | { kind: "formula"; formula: string }
  | { kind: "leftover" }
  | { kind: "qty" };

/** Bracket content behind an ingredient mention -> plain qty, an X formula
 *  or the leftover marker. Mirrors the backend parser (`_bracket_kind`). */
export function bracketKind(content: string): BracketKind | null {
  const text = content.trim();
  const low = text.toLowerCase();
  if (LEFTOVER_WORDS.has(low)) return { kind: "leftover" };
  if (low.includes("x")) {
    return FORMULA_SAFE_RE.test(text)
      ? { kind: "formula", formula: text.replace(/\s+/g, "") }
      : null;
  }
  return QTY_RE.test(low) ? { kind: "qty" } : null;
}

export interface ScannedMention {
  rowKey: string;
  name: string;
  /** mention span of the name, bracket excluded */
  start: number;
  end: number;
  /** " (" span incl. parentheses */
  bracketStart: number;
  bracketEnd: number;
  bracket: BracketKind;
}

export interface MentionRow {
  key: string;
  name: string;
  amount: string;
  unit: string;
}

/** All valid mentions in a step text: an ingredient name (word-boundary,
 *  case-insensitive) directly followed by a parseable qty bracket. Mirrors
 *  the backend (`_parse_builder_mentions`) so what the editor shows is
 *  exactly what saving stores. */
export function scanStepMentions(text: string, rows: MentionRow[]): ScannedMention[] {
  const named = rows
    .filter((r) => r.name.trim())
    .map((r) => ({ key: r.key, name: r.name.trim(), amount: r.amount, unit: r.unit }))
    .sort((a, b) => b.name.length - a.name.length);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const taken: [number, number][] = [];
  const mentions: ScannedMention[] = [];
  for (const row of named) {
    const re = new RegExp(`(^|[^\\w])(${esc(row.name)})(?![\\w])`, "gi");
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const start = match.index + match[1].length;
      const end = start + row.name.length;
      if (taken.some(([s, e]) => start < e && end > s)) continue;
      const after = text.slice(end, end + 30); // longest bracket: " (…)" up to 24 content chars
      const bracketMatch = /^ {0,2}\(([^)]{1,24})\)/.exec(after);
      if (!bracketMatch) continue;
      const bracket = bracketKind(bracketMatch[1]);
      if (!bracket) continue;
      taken.push([start, end + bracketMatch[0].length]);
      mentions.push({
        rowKey: row.key,
        name: row.name,
        start,
        end,
        bracketStart: end + bracketMatch[0].indexOf("("),
        bracketEnd: end + bracketMatch[0].indexOf(")") + 1,
        bracket,
      });
    }
  }
  return mentions.sort((a, b) => a.start - b.start);
}

/** Which rows are repeated mentions: some earlier mention (earlier step,
 *  or earlier in the same step) already referenced them. Those get the
 *  "Leftover amount" option in the editor. */
export function repeatedMentionRowKeys(steps: string[], rows: MentionRow[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const text of steps) {
    for (const mention of scanStepMentions(text, rows)) {
      if (seen.has(mention.rowKey)) repeated.add(mention.rowKey);
      seen.add(mention.rowKey);
    }
  }
  return repeated;
}

/** Bracket inserted while typing, freshly after the recognized name.
 *  Returns the raw base amount ("(500 g)") or null when the row carries
 *  no parsable amount yet. */
export function mentionBracket(row: MentionRow): string | null {
  const amount = parseAmount(row.amount);
  if (amount == null) return null;
  return `(${qtyBracketContent(amount, row.unit)})`;
}

/** Re-bake the stored step texts for the editor: each recorded mention
 *  gets its placeholder bracket back ("(500 g)", "(X*0.4)", "(rest)").
 *  Saving re-parses them with the deterministic backend parser. */
export function bakeStepTexts(recipe: Recipe): string[] {
  return recipe.steps.map((text, i) => {
    const links = [...(recipe.stepIngredients?.[i] ?? [])].sort((a, b) => b.start - a.start);
    let out = text;
    for (const link of links) {
      const ing: Ingredient | undefined = recipe.ingredients.find((x) => x.id === link.ingredientId);
      if (!ing) continue;
      let bracket: string | null = null;
      if (link.formula) bracket = `(${link.formula})`;
      else if (link.leftover) bracket = "(rest)";
      else if (ing.amount != null) bracket = `(${qtyBracketContent(ing.amount, ing.unit)})`;
      if (!bracket) continue;
      out = out.slice(0, link.end) + " " + bracket + out.slice(link.end);
    }
    return out;
  });
}

/** Ingredient mask fields from a stored recipe row: name parsed from the
 *  raw line plus its stored amount and unit. Matched rows carry their
 *  number in the ITEM's unit (the import/match alignment), so the item's
 *  unit is the honest label — "800 g Kartoffeln" on a kg item loads as
 *  0.8 kg, and saving that round-trips unchanged. */
export function rowFromIngredient(
  ing: Ingredient,
  items?: { id: string; unit?: string | null }[]
): { name: string; amount: string; unit: string } {
  const item = items?.find((i) => i.id === ing.itemId);
  return {
    name: baseIngredientName(ing.raw),
    amount: ing.amount != null ? formatNumber(ing.amount) : "",
    unit: ((ing.itemId ? item?.unit : ing.unit) || ing.unit || "pcs").trim().toLowerCase(),
  };
}

/** Downscale a picked/captured photo before upload: JPEG at ~1600 px on the
 *  long edge. Camera pictures (HEIC, 12 MP) shrink to a few hundred KB and
 *  become displayable everywhere; if decoding fails the original is sent
 *  unchanged. */
export async function downscaleImage(
  file: File,
  maxDimension = 1600,
  quality = 0.85
): Promise<{ blob: Blob; type: string }> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob) return { blob, type: "image/jpeg" };
  } catch {
    // not decodable here (exotic format/codec): upload as-is
  }
  return { blob: file, type: file.type || "image/jpeg" };
}
