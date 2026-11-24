import { useMemo, useState } from "react";
import type { BuilderIngredient, Item, Recipe } from "../types";
import {
  bakeStepTexts,
  downscaleImage,
  mentionBracket,
  parseAmount,
  rowFromIngredient,
  scanStepMentions,
} from "../lib/builder";
import Autocomplete, { type AutocompleteSuggestion } from "./Autocomplete";
import { IconPlus, IconX } from "./Icons";

export interface RecipeEditorPayload {
  title: string;
  source: string;
  basePortions: number;
  ingredients: BuilderIngredient[];
  steps: string[];
  /** picked photo, already downscaled; uploaded after the recipe save */
  image?: { blob: Blob; type: string } | undefined;
  /** the (existing) picture was removed */
  imageRemoved?: boolean;
}

interface EditorRow {
  key: string;
  id?: string;
  name: string;
  amount: string;
  unit: string;
  /** shared key of an "and/or" option group; null = plain row */
  altKey: string | null;
}

interface EditorStep {
  key: string;
  text: string;
}

interface RecipeEditorProps {
  items: Item[];
  /** null = a brand-new "Own recipe"; an existing recipe opens pre-filled. */
  recipe: Recipe | null;
  onClose: () => void;
  onSave: (payload: RecipeEditorPayload) => Promise<void>;
  /** Only set when editing an existing recipe. */
  onDelete?: () => void;
}

let seq = 0;
const newKey = () => `re-${Date.now().toString(36)}-${seq++}`;

const UNIT_TOGGLE = ["g", "pcs"];

/** Pantry-name suggestions for an ingredient mask. */
function suggestionsFor(items: Item[], value: string): AutocompleteSuggestion[] {
  const q = value.trim().toLowerCase();
  if (!q) return [];
  const out: AutocompleteSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const names = [item.name];
    if (item.genericName && item.genericName.toLowerCase() !== item.name.toLowerCase())
      names.push(item.genericName);
    if (!names.some((n) => n.toLowerCase().includes(q))) continue;
    if (seen.has(item.name.toLowerCase())) continue;
    seen.add(item.name.toLowerCase());
    out.push({ key: item.id, title: item.name, hint: item.category });
    if (out.length >= 6) break;
  }
  return out;
}

/** Full-page recipe builder. Every recipe — imported or own — opens here.
 *  Steps stay plain text: typing an ingredient name that is part of the
 *  recipe inserts its "(qty)" bracket behind it; the bracket accepts an X
 *  formula ("X*0.4" of the scaled total) or "(rest)" for the leftover
 *  amount after earlier uses. The viewer shows computed results only. */
export default function RecipeEditor({ items, recipe, onClose, onSave, onDelete }: RecipeEditorProps) {
  const [title, setTitle] = useState(recipe?.title ?? "");
  const [source, setSource] = useState(recipe?.source ?? "");
  const [basePortions, setBasePortions] = useState(recipe?.basePortions ?? 4);
  const [rows, setRows] = useState<EditorRow[]>(() =>
    recipe
      ? recipe.ingredients
          .filter((ing) => !ing.optional)
          .map((ing) => ({
            key: newKey(),
            id: ing.id,
            ...rowFromIngredient(ing, items),
            altKey: ing.altGroup ?? null,
          }))
      : []
  );
  // optional rows: nice-to-haves, never required to cook, never shopped
  // except when picked at week-plan placement
  const [optionalRows, setOptionalRows] = useState<EditorRow[]>(() =>
    recipe
      ? recipe.ingredients
          .filter((ing) => ing.optional)
          .map((ing) => ({ key: newKey(), id: ing.id, ...rowFromIngredient(ing, items), altKey: null }))
      : []
  );
  const [steps, setSteps] = useState<EditorStep[]>(() =>
    (recipe ? bakeStepTexts(recipe) : [""]).map((text) => ({ key: newKey(), text }))
  );
  const [saving, setSaving] = useState(false);
  const [image, setImage] = useState<{ blob: Blob; type: string } | undefined>(undefined);
  const [imageRemoved, setImageRemoved] = useState(false);
  // pending picture or the recipe's existing photo (web-imported URLs work too)
  const initialImage = recipe?.imageUrl || null;
  const [previewUrl, setPreviewUrl] = useState<string | null>(initialImage);

  /** Picking/capturing: downscale immediately so saving stays fast even
   *  over the phone's camera roll (HEIC, 12 MP). */
  const pickImage = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const scaled = await downscaleImage(file);
    const url = URL.createObjectURL(scaled.blob);
    setPreviewUrl((old) => {
      if (old && old !== initialImage) URL.revokeObjectURL(old);
      return url;
    });
    setImage(scaled);
    setImageRemoved(false);
  };

  const removeImage = () => {
    setPreviewUrl((old) => {
      if (old && old !== initialImage) URL.revokeObjectURL(old);
      return null;
    });
    setImage(undefined);
    setImageRemoved(initialImage != null);
  };

  const mentionRows = useMemo(
    () =>
      [...rows, ...optionalRows].map((r) => ({
        key: r.key,
        name: r.name,
        amount: r.amount,
        unit: r.unit,
      })),
    [rows, optionalRows]
  );

  const namedCount = rows.filter((r) => r.name.trim()).length;
  const canSave = !saving && title.trim() !== "" && namedCount > 0 && basePortions > 0;

  const addRow = () =>
    setRows((prev) => [...prev, { key: newKey(), name: "", amount: "", unit: "g", altKey: null }]);
  const removeRow = (key: string) => setRows((prev) => prev.filter((r) => r.key !== key));
  const updateRow = (key: string, patch: Partial<EditorRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addOptionalRow = () =>
    setOptionalRows((prev) => [...prev, { key: newKey(), name: "", amount: "", unit: "g", altKey: null }]);
  const removeOptionalRow = (key: string) =>
    setOptionalRows((prev) => prev.filter((r) => r.key !== key));
  const updateOptionalRow = (key: string, patch: Partial<EditorRow>) =>
    setOptionalRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** "+ option": the row joins (or forms) an alternative group with a
   *  new blank option right below it — "rice or naan", pick-one. */
  const addOption = (key: string) =>
    setRows((prev) => {
      const index = prev.findIndex((r) => r.key === key);
      if (index < 0) return prev;
      const target = prev[index];
      const altKey = target.altKey ?? newKey();
      const next = prev.map((r, i) => (i === index && !r.altKey ? { ...r, altKey } : r));
      next.splice(index + 1, 0, {
        key: newKey(),
        name: "",
        amount: "",
        unit: target.unit,
        altKey,
      });
      return next;
    });

  const addStep = () => setSteps((prev) => [...prev, { key: newKey(), text: "" }]);
  const removeStep = (key: string) => setSteps((prev) => prev.filter((s) => s.key !== key));

  /** Text changes in a step: if the typing just completed an ingredient
   *  name at the caret, its qty bracket is inserted right behind it
   *  ("Add potatos (500 g)"). */
  const onStepChange = (step: EditorStep, value: string, textarea: HTMLTextAreaElement) => {
    const caret = textarea.selectionStart ?? value.length;
    let next = value;
    let inserted: string | null = null;
    const named = mentionRows
      .filter((r) => r.name.trim() && parseAmount(r.amount) != null)
      .sort((a, b) => b.name.trim().length - a.name.trim().length);
    for (const row of named) {
      const name = row.name.trim();
      const start = caret - name.length;
      if (start < 0) continue;
      if (value.slice(start, caret).toLowerCase() !== name.toLowerCase()) continue;
      const before = start > 0 ? value[start - 1] : "";
      if (/[\wäöüßÄÖÜ]/.test(before)) continue;
      if (value.charAt(caret) === "(") continue; // already bracketed
      const bracket = mentionBracket(row);
      if (!bracket) continue;
      inserted = ` ${bracket}`;
      next = value.slice(0, caret) + inserted + value.slice(caret);
      break;
    }
    setSteps((prev) => prev.map((s) => (s.key === step.key ? { ...s, text: next } : s)));
    if (inserted) {
      const pos = caret + inserted.length;
      requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(pos, pos);
      });
    }
  };

  /** Turn a repeated mention into the leftover amount: what earlier uses
   *  of the ingredient have left. */
  const makeLeftover = (step: EditorStep, bracketStart: number, bracketEnd: number) =>
    setSteps((prev) =>
      prev.map((s) =>
        s.key === step.key
          ? { ...s, text: s.text.slice(0, bracketStart + 1) + "rest" + s.text.slice(bracketEnd - 1) }
          : s
      )
    );

  const doSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave({
        title: title.trim(),
        source: source.trim(),
        basePortions,
        ingredients: [
          ...rows.map((r) => ({
            id: r.id,
            name: r.name.trim(),
            amount: parseAmount(r.amount),
            unit: r.unit,
            altToken: r.altKey,
            optional: false,
          })),
          ...optionalRows
            .filter((r) => r.name.trim())
            .map((r) => ({
              id: r.id,
              name: r.name.trim(),
              amount: parseAmount(r.amount),
              unit: r.unit,
              altToken: null,
              optional: true,
            })),
        ].filter((r) => r.name !== ""),
        steps: steps.map((s) => s.text).filter((t) => t.trim() !== ""),
        image,
        imageRemoved,
      });
      onClose();
    } catch (err) {
      console.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="recipe-editor-overlay" role="dialog" aria-label={recipe ? "Edit recipe" : "Own recipe"}>
      <header className="recipe-editor-header">
        <div>
          <h2 className="sheet-title">{recipe ? recipe.title || "Edit recipe" : "Own recipe"}</h2>
          <p className="sheet-sub">
            Amounts are for the base portions; the viewer scales them live (X in step formulas is the
            scaled total).
          </p>
        </div>
        <div className="recipe-editor-actions">
          {onDelete && (
            <button className="btn btn-danger btn-sm" onClick={onDelete} disabled={saving}>
              Delete
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>
            Close
          </button>
          <button className="btn btn-primary btn-sm" onClick={doSave} disabled={!canSave}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </header>

      <div className="recipe-editor-scroll">
        <div className="recipe-editor-grid">
          <label className="edit-label" htmlFor="re-title">Title</label>
          <input
            id="re-title"
            className="import-input"
            value={title}
            placeholder="e.g. Sonntagssuppe"
            onChange={(e) => setTitle(e.target.value)}
          />

          <label className="edit-label" htmlFor="re-source">Source</label>
          <input
            id="re-source"
            className="import-input"
            value={source}
            placeholder="own recipe"
            onChange={(e) => setSource(e.target.value)}
          />

          <label className="edit-label">Ingredient amounts are for</label>
          <div className="qty-stepper">
            <button onClick={() => setBasePortions((p) => Math.max(1, p - 1))} aria-label="Fewer base portions">
              −
            </button>
            <span className="value">{basePortions} portions</span>
            <button onClick={() => setBasePortions((p) => p + 1)} aria-label="More base portions">
              +
            </button>
          </div>

          <label className="edit-label">Picture</label>
          <div className="re-photo">
            {previewUrl ? (
              <div className="re-photo-preview">
                <img src={previewUrl} alt="" />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm re-photo-remove"
                  onClick={removeImage}
                  aria-label="Remove picture"
                >
                  <IconX size={14} />
                  Remove
                </button>
              </div>
            ) : (
              <div className="re-photo-empty">
                <label className="btn btn-ghost btn-sm">
                  <IconPlus size={13} />
                  {typeof navigator !== "undefined" && /Mobi|Android/i.test(navigator.userAgent)
                    ? "Take photo"
                    : "Camera"}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    hidden
                    onChange={(e) => pickImage(e.target.files)}
                  />
                </label>
                <label className="btn btn-ghost btn-sm">
                  Upload picture
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={(e) => pickImage(e.target.files)}
                  />
                </label>
                <span className="re-photo-hint">
                  {typeof navigator !== "undefined" && /Mobi|Android/i.test(navigator.userAgent)
                    ? "Straight from the camera or the photo library"
                    : "JPG, PNG, HEIC — downscaled automatically"}
                </span>
              </div>
            )}
          </div>

          <label className="edit-label">Ingredients</label>
          <div className="recipe-editor-rows">
            {rows.map((row) => (
              <IngredientEditorRow
                key={row.key}
                row={row}
                items={items}
                onUpdate={(patch) => updateRow(row.key, patch)}
                onRemove={() => removeRow(row.key)}
                onAddOption={() => addOption(row.key)}
              />
            ))}
            <button className="btn btn-ghost btn-sm re-add" onClick={addRow}>
              <IconPlus size={14} />
              Add ingredient
            </button>
          </div>

          <label className="edit-label">Optional ingredients</label>
          <div className="recipe-editor-rows">
            {optionalRows.map((row) => (
              <IngredientEditorRow
                key={row.key}
                row={row}
                items={items}
                onUpdate={(patch) => updateOptionalRow(row.key, patch)}
                onRemove={() => removeOptionalRow(row.key)}
              />
            ))}
            <button className="btn btn-ghost btn-sm re-add" onClick={addOptionalRow}>
              <IconPlus size={14} />
              Add optional ingredient
            </button>
            <p className="re-hint">
              Nice-to-haves: never needed to cook the recipe — pick them when placing it in the
              week plan and they go on the shopping list if not in stock.
            </p>
          </div>

          <label className="edit-label">Steps</label>
          <div className="recipe-editor-steps">
            {steps.map((step, index) => {
              const mentions = scanStepMentions(step.text, mentionRows);
              const priorText = steps.slice(0, index).map((s) => s.text).join("\n");
              const priorMentions = scanStepMentions(priorText, mentionRows);
              return (
                <div className="re-step" key={step.key}>
                  <div className="re-step-row">
                    <span className="re-step-num" aria-hidden="true">{index + 1}</span>
                    <textarea
                      className="import-area edit-input"
                      rows={2}
                      value={step.text}
                      placeholder="Describe this step — type an ingredient name to auto-add its amount, e.g. Add potatos (500 g)"
                      onChange={(e) => onStepChange(step, e.target.value, e.target)}
                    />
                    <button
                      className="btn btn-ghost btn-sm re-remove"
                      aria-label="Remove step"
                      onClick={() => removeStep(step.key)}
                    >
                      <IconX size={14} />
                    </button>
                  </div>
                  {mentions.length > 0 && (
                    <div className="re-mentions">
                      {mentions.map((mention) => {
                        const isRepeat =
                          priorMentions.some((m) => m.rowKey === mention.rowKey) ||
                          mentions.some((m) => m.rowKey === mention.rowKey && m.start < mention.start);
                        return (
                          <span className="re-mention" key={`${mention.start}-${mention.rowKey}`}>
                            <span className="re-mention-name">{mention.name}</span>
                            <span className="re-mention-bracket">
                              {mention.bracket.kind === "formula"
                                ? `(${mention.bracket.formula})`
                                : mention.bracket.kind === "leftover"
                                  ? "(leftover)"
                                  : "(full amount)"}
                            </span>
                            {isRepeat && (
                              <button
                                className="re-mention-leftover"
                                onClick={() => makeLeftover(step, mention.bracketStart, mention.bracketEnd)}
                                title="Show what earlier uses of this ingredient have left"
                              >
                                Leftover amount
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            <button className="btn btn-ghost btn-sm re-add" onClick={addStep}>
              <IconPlus size={14} />
              Add step
            </button>
            <p className="re-hint">
              Formulas: type them into the bracket — X is the scaled total ("X*0.4", "X/2", "40% X").
              A repeated mention of the same ingredient offers the leftover amount.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const unitOptions = (unit: string) => [...UNIT_TOGGLE, ...(UNIT_TOGGLE.includes(unit) ? [] : [unit])];

/** One structured ingredient mask: pantry-autocompleted name, amount and
 *  g/pcs toggle. Normal rows also offer "+ option" (alternative groups);
 *  optional rows are flat. */
function IngredientEditorRow({
  row,
  items,
  onUpdate,
  onRemove,
  onAddOption,
}: {
  row: EditorRow;
  items: Item[];
  onUpdate: (patch: Partial<EditorRow>) => void;
  onRemove: () => void;
  onAddOption?: () => void;
}) {
  return (
    <div className={row.altKey ? "re-row alt" : "re-row"}>
      {row.altKey && <span className="re-or" aria-hidden="true">or</span>}
      <Autocomplete
        className="import-input edit-input"
        value={row.name}
        placeholder="Ingredient — pick from the pantry or type a new one"
        onChange={(value) => onUpdate({ name: value })}
        suggestions={suggestionsFor(items, row.name)}
        onSelect={(s) => onUpdate({ name: s.title })}
      />
      <input
        className="import-input re-amount"
        inputMode="decimal"
        placeholder="500"
        value={row.amount}
        onChange={(e) => onUpdate({ amount: e.target.value })}
        aria-label={`Amount of ${row.name || "ingredient"}`}
      />
      <div className="segmented segmented-compact re-unit" role="group" aria-label="Unit">
        {unitOptions(row.unit).map((unit) => (
          <button
            key={unit}
            className={row.unit === unit ? "active" : ""}
            onClick={() => onUpdate({ unit })}
            aria-pressed={row.unit === unit}
          >
            {unit}
          </button>
        ))}
      </div>
      {onAddOption && (
        <button
          className="btn btn-ghost btn-sm"
          onClick={onAddOption}
          title="Add an alternative option (and/or)"
        >
          + option
        </button>
      )}
      <button
        className="btn btn-ghost btn-sm re-remove"
        aria-label="Remove ingredient"
        onClick={onRemove}
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
