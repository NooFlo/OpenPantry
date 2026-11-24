# OpenPantry

Self-hosted home food and consumables inventory.

## How it works

- **Receipts in:** forward grocery receipt mails to a polled IMAP mailbox. OCR (Tesseract) + a local LLM (Ollama) extract line items; they land in a review queue.
- **Generic product catalog:** barcodes and receipt lines map to generic items ("Bad Reichenhaller Jodarmes Salz" → *Salz*), with LLM/fuzzy suggestions confirmed once by the user.
- **Barcode product lookups (backend):** scanning an unknown barcode queries Open Food Facts (plus Open Beauty/Open Products Facts for cosmetics and household goods), caches the product in SQLite and proposes generic-catalog mappings — `POST /api/barcode/lookup`, the `GET /api/barcode/pending` review queue and `POST /api/barcode/assign` to confirm a mapping. Germany's store brands dominate usage, so name/category matching runs on containment and token heuristics, and every lookup is fetched at most once (negative results re-check after two weeks).
- **BOUGHT-mode auto-stocking:** an unknown EAN scanned in BOUGHT mode creates the item from its Open Food Facts data (name, category from taxonomy hints, package size from the quantity) and stocks +1 — zero-interaction unboxing. A second EAN with an identical OFF product name attaches to the existing item instead of duplicating it; products OFF doesn't know stay in the review popup for manual naming.
- **Live review popup:** any browser with the app open polls the review queue; when a scanned barcode has no item mapping, a popup shows the product's Open Food Facts data (image, name, brand) with one-tap suggestions or "create a new item" with the OFF package size. Assignments are permanent; the ✕ on a card removes the queue entry everywhere. The
popup re-opens on every new unknown scan (`GET /api/scan/events` ring buffer).
- **Barcode scan modes (control-code stickers):** a USB scanner bridge (keyboard-wedge scanners) runs on the Rock5 — its source is versioned in [`scanner-bridge/`](scanner-bridge/) with a systemd unit and install notes; scanning one of the printed control codes from `GET /print/control-codes` — BOUGHT, TRASH in the GS1 in-store EAN range — switches what subsequent product scans do: restock a package or the default package consumption. TRASH *is* consume: scanning it switches back to the default, and each product scan deducts one package (no separate CONSUME sticker and no zero-and-reorder mode; the NFC "container empty" tag flow still zeroes tagged containers). The mode is sticky until the next control code and logged per scan; unknown barcodes land in the Open Food Facts review queue regardless of mode. The bridge fetches its control-code digits from the backend at startup, so a code change in `labels.py` propagates with a service restart — no script edit.
- **Multiple barcodes per item:** one generic inventory item backs many product barcodes — Aldi/REWE/Edeka egg cartons all deduct from the same "Eier" stock. Item settings list the attached barcodes with per-code removal and an add field (`POST/DELETE /api/items/{id}/barcodes`); a barcode can only ever point at one item (409 on clashes).
- **Custom labels & Epson export:** each item's settings sheet has a "Create custom label" checkbox; checking it links a label design to exactly that item and shows an "Edit label" button. The editor (a full-screen port of [LabelGenerator](https://github.com/NooFlo/LabelGenerator)'s drag-and-drop editor, Gridfinity preset omitted: mm-precise element boxes, per-element point font sizes, snapping, presets for 12/24 mm tape, live backend-rendered preview) saves the design; unchecking the checkbox deletes it. Fields resolve against the item (name, category, barcode digits, a QR to the consume page, free text). The Inventory screen's barcode icon opens the full-page **Labels & barcodes** view: the two editable BOUGHT/TRASH sticker designs (design only — the code digits stay fixed so the wedge bridge keeps working; EAN/QR variants, A4 sheet and `.lemd` strip), plus every item with a custom label sorted by most recently added, with checkboxes for batch-printing an Epson `.lemd` strip (dashed cut marks, imports into the Epson Label Editor mobile app over Bluetooth). There is no fixed-template item-label flow anymore — labels are strictly per-item opt-in.
- **Stock out:** scan the product barcode or open the NFC/QR tag URL (`/c/<item>`) on your phone to record consumption. Each item can also expose a copyable NFC link for tags, QR stickers and the Shortcuts app.
- **Tracking modes:** each item is either binary (in stock / not in stock) or quantity-tracked (a rounded stock count, no gram-level values in the UI). Enter several packages of one product from a receipt and it switches to quantity tracking automatically; switch it manually in the item's settings sheet. Exact per-recipe amounts (g, ml, …) are still stored in the background for deductions and the low-stock prognosis.
- **Low-stock alarms:** every item carries an alarm threshold (minimum quantity / "when empty"). Below it, the item surfaces on Home as a "might be running low" card to confirm Yes/No and lands on the shopping list. Thresholds are adjusted with steppers in the item's settings sheet.
- **Recipes:** paste a link or recipe text; a standardized format stores ingredients per base portions. Search, category filter chips and newest/quickest/A–Z sorts; recipes imported from a link can be refreshed to re-pull tags, times and the photo; wide screens show the list and the detail side by side. The list highlights recipes that can be made with current stock (orange) vs. greyed-out ones showing how many portions are possible; missing ingredients can be added to the shopping list, scaled by the selected portions and rounded up to package sizes.
- **Per-ingredient stock check:** the recipe detail walks every ingredient against current stock — in-stock ingredients show orange with a checked box, missing ones are greyed out, and unmapped ingredients offer one-tap suggestions to map them to inventory items. Staples that every kitchen has (water) are never stock-tracked and always count as available.
- **Generic names:** every item and every recipe ingredient row carries a computed brand-free identity (`items.generic_name`, [`backend/app/naming.py`](backend/app/naming.py)) — "Alnatura Bio Basmatireis 500 g" becomes *Basmatireis*. Derived deterministically at ingestion (concept label first, cleaning as fallback), shown in the item detail, editable per item; renames re-derive it while it is still auto-derived and `POST /api/items`-level curation always wins.
- **Concept catalog (ingredient ↔ item matching):** a curated bilingual registry of food concepts ([`backend/app/catalog.py`](backend/app/catalog.py), reviewable in git) bridges English recipe lines to German product items ("cinnamon sticks" → *Zimtstangen*, "peanut oil" → *Erdnussöl*). Every import resolves through a ranked cascade: identity (auto-matched), form variants (*Kardamom Saat* for green pods, with a usage note), in-blend ("cloves" → they're in your five-spice mix), siblings (smoked ↔ sweet paprika with a sensory-drift note), blend-from-stocked-components ("mix your own garam masala"), buy-name (a German shopping name for known-but-missing food) and unknown. Spice traps are decided by data, never by fuzzing (*Kümmel* ≠ *Kreuzkümmel* ≠ *Koriander*). `POST /api/catalog/standardize` re-runs the cascade over every recipe (confirmed matches are preserved) and tags every item with its concept; BOUGHT scans reuse existing items of the same concept before creating duplicates. Equipment lines and page noise never enter the ingredient list; references to things the recipe itself prepares ("cooked rice", "see my recipe") become untracked availability rows.
- **Alternative ingredients ("and/or"):** ingredient lines like "Basmati rice and/or naan to serve" are split at import into their options, shown as one pick-one card. The picked option is what goes on the shopping list when it's missing (an unpicked group waits until one is chosen) and the one "Cooked this" deducts; a group counts as in stock as soon as any option is available.
- **Recipe editing:** every recipe — imported or link-refreshed — opens in the full-page **recipe builder** (top right of the recipe detail): base portions (the multiplier for the live scaling), structured ingredient rows — name with pantry autocomplete, amount and a g/pcs toggle, unknown names become pantry items on save so products/barcodes can be attached later, "+ option" builds pick-one "and/or" alternative groups — and step fields with add/remove. Steps stay plain text: typing an ingredient that is part of the recipe inserts its quantity bracket behind the mention ("Add potatos (500 g)"); the bracket accepts an X formula ("X*0.4", X = the portion-scaled total) and a repeated mention offers the **leftover amount** (what earlier uses left). The stored step texts stay clean — the viewer renders the computed result only, scaled live by the portions stepper. The builder is also reachable from Add recipe → "Own recipe", and the API round-trip is LLM-free (`POST /api/recipes/manual`, structured rows on `PATCH /api/recipes/{id}`).
- **Live step quantities:** at import, quantified ingredient mentions in the step texts are recorded as character spans (LLM proposes paraphrases like "the marinade"; deterministic word-boundary matching validates and places them — an ingredient's name can never be stolen by a wrong alias). The recipe UI renders a live "(qty)" in accent color behind every mention, scaled by the portions stepper and shown in household units (0.25 kg → 250 g; 2 portions of a 120 g/4-portion recipe → `60 g`). Ingredient rows display in the same smart units; the spans re-derive whenever steps or ingredient lines are edited.
- **Cooking:** "Cooked this" deducts used ingredients; items that fall low afterwards appear on Home as "might be running low" (a weak signal the user confirms with Yes/No, overridden by any barcode scan).
- **Food prep planning (optional):** a toggle in the Home screen's settings (gear icon) switches on a Planning tab: a weekly Kanban calendar (Mon–Sun columns) where every day always carries fixed **Lunch** and **Dinner** slots (created for each fetched week, spanning all persons — new persons are attached to every slot; slots cannot be deleted, re-adding them reuses them), with extra meals (breakfast, snacks) on top. The columns share grid rows, so the slots align horizontally across the week. Recipes and "Prepared meals" (frozen food/leftovers, added manually or generated) are picked from the left menu — dropping one **places it directly**, and a planned meal shows as one joint field per slot (a full-width entry with the total portions). While a drag hovers a slot, the field splits into an "Everyone" strip plus one half per person, so a drop can target a single person instead — tagged fills stay grouped under their person's name while everyone's share remains the joint entry. A prepared batch with enough portions dropped for everyone feeds all persons automatically; dropping onto a day column with several meals opens the picker. Tapping instead opens the sheet, which also offers the **Food Prep** multiplier: the multiplied ingredient quantities go on the week's shopping list and land as a portion batch under Prepared meals, placeable across days (availability is tracked, over-placement is rejected). The "Week list" button aggregates everything needed for the week (incl. prep, stock- and package-aware) and can merge it into the regular shopping list. The whole feature is removable via the settings toggle.
- **Model settings:** the receipts and recipes areas each let you pick which model runs the extraction — any installed Ollama model, or a cloud model via an OpenAI-compatible API (base URL, model, API key; defaults to Mistral's API). The key is stored server-side and never returned by the API.
- **Responsive layout:** mobile-first PWA with a bottom tab bar; from ~1180 px the app switches to a sidebar navigation with master-detail panes (recipe list + detail, inventory list + item detail).

The LLM only proposes; deterministic code validates and commits. The SQLite database is the single source of truth.

## Layout

```
frontend/   Mobile-first PWA (React + Vite + TypeScript)
backend/    FastAPI + SQLite: REST API, recipe import (schema.org → LLM → heuristic fallback),
            receipt OCR/extraction, IMAP polling worker, NFC/QR consume landing pages,
            Home Assistant shopping-list push, per-stage ingestion timing traces
scanner-bridge/  Rock5 keyboard-wedge scanner daemon (evdev) + systemd unit:
            sticky BOUGHT/TRASH control-code modes → /api/scan routes
tests       backend/tests (pytest), frontend typecheck via build
```

## Running

```bash
cp .env.example .env      # optional: IMAP credentials, Ollama model
docker compose up --build -d
# UI on http://<rock5a>:8321, pull the LLM once: docker compose exec ollama ollama pull qwen2.5:3b-instruct
```

Without Docker:

```bash
cd frontend && npm install && npm run build
cd ../backend && pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8321   # serves the API and the built frontend
```

The database is seeded with demo data on first start. Ollama and IMAP are optional: without them, recipe import falls back to a deterministic parser and receipts wait unprocessed.

## Development

```bash
cd frontend && npm run dev        # dev server with /api proxied to :8321
cd backend && python -m pytest tests/ -q
```

All frontend data flows through `src/api.ts`, which maps 1:1 to the backend's `/api` endpoints.
