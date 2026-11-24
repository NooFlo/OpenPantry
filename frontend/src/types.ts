export type Unit = "pcs" | "g" | "kg" | "ml" | "l";

/** "binary" = only in stock vs not in stock; "qty" = rounded stock count */
export type TrackingMode = "binary" | "qty";

export interface Item {
  id: string;
  name: string;
  category: string;
  quantity: number;
  unit: Unit;
  minQuantity: number;
  packageSize: number;
  /** How much you buy per purchase (overrides package size on the shopping
   *  list). null = same as one package. */
  buyAmount?: number | null;
  /** Off by default: only these items land on the shopping list once empty. */
  autoRestock?: boolean;
  barcode?: string;
  /** All product barcodes that hit this item; `barcode` is the primary. */
  barcodes?: string[];
  /** Whole packages in stock (bottles, packs) — qty mode only, derived in
   *  the backend. Piece items count pieces; exact ml/g stay in `quantity`. */
  packageCount?: number | null;
  /** Bilingual concept tag from the food catalog ("cumin", "cinnamon_stick").
   *  Set by the matcher, editable by hand. */
  conceptId?: string | null;
  /** Display name of the concept ("Kreuzkümmel", "Zimtstangen"). */
  conceptLabel?: string | null;
  /** Brand-free generic name ("Basmatireis") — the identity recipes and
   *  barcode products are matched against; derived, then editable. */
  genericName?: string | null;
  uncertain?: boolean;
  /** Projected stock: quantity minus what planned, un-cooked meals still
   *  need. Drives the "might be running low" prompt; falls back to quantity
   *  when the projection is absent. */
  estimate?: number;
  /** What planned meals still need (the projection's own deduction). */
  committed?: number;
  /** Backend-computed low flag from the projection — preferred by isLow(). */
  low?: boolean;
  /** Plan-driven dip: the alarm is crossed only after the planned meals
   *  cook. Drives the "might be running low" Yes/No prompt on Home. */
  lowProjected?: boolean;
  trackingMode: TrackingMode;
  /** Grams per single piece — the rate recipe gram lines convert with. */
  pieceWeightG?: number | null;
}

/** The canonical categories — chips in the pickers, order matters. */
export const CANONICAL_CATEGORIES: string[] = [
  "Produce", "Dairy", "Meat", "Drinks", "Spices", "Baking", "Pantry", "Household",
];

export interface ItemPatch {
  min_quantity?: number;
  package_size?: number;
  buy_amount?: number;
  auto_restock?: boolean;
  tracking_mode?: TrackingMode;
  barcode?: string;
  name?: string;
  category?: string;
  /** catalog concept id; "" clears the tag */
  concept_id?: string;
  /** Brand-free generic name; "" re-derives it from the display name. */
  generic_name?: string;
}

/** Manual item creation — everything optional except the name. */
export interface ItemCreatePayload {
  name: string;
  category?: string;
  unit?: Unit;
  quantity?: number;
  min_quantity?: number;
  package_size?: number;
  buy_amount?: number;
  tracking_mode?: TrackingMode;
  barcode?: string;
  concept_id?: string;
}

/** One box of a custom label design: mm offsets within the tape's printable
 *  area and a point-based font size (LabelGenerator coordinates). */
export interface LabelElement {
  id: string;
  /** "name" | "category" | "barcode" of the item, free "text", a "qr" of the
   *  consume link, or an "ean" graphic of the product barcode. */
  field: LabelField;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSizePt: number;
  /** Content for field === "text" (empty otherwise). */
  text?: string;
}

export type LabelField = "name" | "category" | "barcode" | "text" | "qr" | "ean";

export const LABEL_FIELDS: { id: LabelField; label: string; hint: string }[] = [
  { id: "name", label: "Name", hint: "The item's name" },
  { id: "category", label: "Category", hint: "The item's category" },
  { id: "barcode", label: "Barcode", hint: "The primary EAN digits" },
  { id: "text", label: "Text", hint: "Anything you type" },
  { id: "qr", label: "QR Code", hint: "QR to the item's consume page" },
  { id: "ean", label: "EAN Code", hint: "EAN-13 graphic of the barcode" },
];

/** A saved custom label design: element boxes + label width + tape. */
export interface CustomLabelDesign {
  elements: LabelElement[];
  widthMm: number;
  tape: 12 | 24;
}

/** List entry: an item with a custom label (sort by createdAt — most
 *  recently added first). */
export interface CustomLabelInfo {
  itemId: string;
  createdAt: string;
  updatedAt: string;
}

/** Scanner control code (single source of truth: the backend's set). */
export interface ControlCodeInfo {
  key: "bought" | "trash";
  code: string;
  label: string;
  hint: string;
}

/** Preset layouts (LabelGenerator's presets minus the Gridfinity one). */
export interface LabelPreset {
  id: "mm12" | "mm24" | "storage24";
  label: string;
  tape: 12 | 24;
  widthMm: number;
  elements: LabelElement[];
}

export interface Ingredient {
  id: string;
  raw: string;
  amount?: number;
  unit?: string;
  itemId?: string;
  tracked: boolean;
  suggestion?: string;
  /** shared id of an "and/or" alternative group ("rice or naan") */
  altGroup?: string;
  /** the picked option of its group; only it is shopped/deducted */
  selected?: boolean;
  /** nice-to-have row: never blocks cooking, shopped only when picked
   *  at week-plan placement; green-ringed when in stock. */
  optional?: boolean;
}

/** One unmatched recipe ingredient, aggregated across all recipes
 *  (settings > Missing items). Grouped by the food: catalog concept when
 *  the cascade knows it, normalized cleaned name otherwise. */
export interface MissingGroup {
  key: string;
  name: string;
  conceptId?: string;
  conceptLabel?: string;
  recipeCount: number;
  rowCount: number;
  sampleRaw: string;
  recipes: { id: string; title: string }[];
}

export interface MissingMergeResult {
  updated: number;
  itemName: string;
  recipes: { id: string; title: string }[];
}

/** A quantified ingredient mention in a step's text: the character span
 *  where it appears. The UI renders a live-scaled "(qty)" in accent color
 *  behind the span — the RESULT of the formula, never the formula itself
 *  (X = the scaled total amount of the ingredient). */
export interface StepLink {
  ingredientId: string;
  start: number;
  end: number;
  name: string;
  /** Optional amount formula in X, e.g. "X*0.4" (40 % of the total). */
  formula?: string;
  /** True when this mention shows what earlier uses left of the
   *  ingredient (the "leftover amount"). */
  leftover?: boolean;
}

export interface Recipe {
  id: string;
  title: string;
  source: string;
  basePortions: number;
  ingredients: Ingredient[];
  steps: string[];
  /** one StepLink list per step, same order as `steps` */
  stepIngredients?: StepLink[][];
  prepMinutes?: number;
  cookMinutes?: number;
  totalMinutes?: number;
  cuisine?: string;
  category?: string;
  tags?: string[];
  imageUrl?: string;
  favorite?: boolean;
  createdAt?: string;
}

export type ReceiptStatus = "processing" | "review" | "done";

/** Manual recipe edit: one ingredient line from the edit form. An `id`
 *  present in the recipe with an unchanged `raw` keeps its match. */
export interface RecipeEditIngredient {
  id?: string;
  raw: string;
}

/** One structured row of the recipe builder: typed name, amount and
 *  unit (g/pcs toggle), plus an optional shared `altToken` — rows with
 *  the same token form one pick-one "and/or" alternative group.
 *  `optional` marks nice-to-have rows (never blocking, picked per plan). */
export interface BuilderIngredient {
  id?: string;
  name: string;
  amount?: number | null;
  unit?: string | null;
  altToken?: string | null;
  optional?: boolean;
}

/** Own-recipe creation payload ("Recipes → Add recipe → Own"). */
export interface ManualRecipePayload {
  title: string;
  source?: string;
  basePortions: number;
  ingredients: BuilderIngredient[];
  steps: string[];
}

export interface RecipeEditPatch {
  title?: string;
  source?: string;
  base_portions?: number;
  /** Structured builder rows (a `name` per row) or legacy plain-text lines. */
  ingredients?: RecipeEditIngredient[] | BuilderIngredient[];
  steps?: string[];
}

export interface ReceiptItem {
  id: string;
  rawName: string;
  quantity: number;
  suggestion?: string;
  status: "matched" | "pending";
}

export interface Receipt {
  id: string;
  store: string;
  date: string;
  total: number;
  status: ReceiptStatus;
  items: ReceiptItem[];
}

export interface ShoppingListEntry {
  itemId: string;
  name: string;
  amount: number;
  unit: Unit;
  /** Whole packages the buy amount rounds up to (1 = loose amount). */
  packages?: number;
  /** The exact requirement driving this line, in the item's unit. */
  requirement?: number;
}

export type Tab = "home" | "inventory" | "recipes" | "plan";

export interface PlanPerson {
  id: string;
  name: string;
}

export interface PlanningFill {
  id: string;
  mealId: string;
  recipeId?: string | null;
  recipeTitle?: string | null;
  preparedId?: string | null;
  preparedName?: string | null;
  personId?: string | null;
  personName?: string | null;
  portions: number;
  prepMultiplier: number;
}

export interface PlanningMeal {
  id: string;
  weekStart: string;
  day: number;
  meal: string;
  persons: PlanPerson[];
  fills: PlanningFill[];
}

export interface PreparedMeal {
  id: string;
  name: string;
  recipeId?: string | null;
  portions: number;
  manual: boolean;
  placed: number;
  available: number;
}

export interface WeekPlan {
  weekStart: string;
  persons: PlanPerson[];
  meals: PlanningMeal[];
  prepared: PreparedMeal[];
}

export interface PlanShoppingEntry {
  itemId?: string | null;
  name: string;
  amount: number;
  unit: Unit;
}

export interface ModelChoice {
  provider: "local" | "cloud";
  model: string;
}

export interface Settings {
  receiptsModel: ModelChoice;
  recipesModel: ModelChoice;
  cloudBaseUrl: string;
  cloudModel: string;
  cloudKeySet: boolean;
  haUrl: string;
  haEntity: string;
  haKeySet: boolean;
  planningEnabled: boolean;
  /** Base URL baked into label QRs & consume links ("" = auto-detect LAN IP). */
  labelBaseUrl: string;
}

export interface SettingsPatch {
  receiptsModel?: ModelChoice;
  recipesModel?: ModelChoice;
  cloudBaseUrl?: string;
  cloudModel?: string;
  cloudApiKey?: string;
  haUrl?: string;
  haToken?: string;
  haEntity?: string;
  planningEnabled?: boolean;
  labelBaseUrl?: string;
}

export interface ModelList {
  local: string[];
  llmAvailable: boolean;
}

export interface ScanLogEntry {
  id: number;
  at: string;
  kind: string;
  barcode?: string | null;
  itemId?: string | null;
  itemName?: string | null;
}

export interface PendingBarcode {
  barcode: string;
  /** Which scanner mode was active when this was scanned unknown:
   *  "bought" -> naming stocks a package, "consume" -> starts empty. */
  lastIntent?: "bought" | "consume" | null;
  /** null for OFF misses — the user names the product in the sheet. */
  name: string | null;
  /** True when Open Food Facts doesn't know this barcode at all. */
  offMiss?: boolean;
  brand?: string | null;
  quantity?: string | null;
  categories?: string[];
  imageUrl?: string | null;
  source?: string;
  suggestions: { id: string; name: string; reason: string }[];
}
