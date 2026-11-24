"""Own-recipe builder: structured CRUD without the LLM import pipeline.

Covered here (the API-side counterpart of the full-page editor):
- POST /api/recipes/manual creates a recipe from typed fields
- exact pantry names match, unknown names become new pantry items
- shared alt tokens build pick-one "and/or" groups
- qty brackets in steps are parsed deterministically: "(500 g)" plain
  mentions, "(X*0.4)" formulas, "(rest)" leftovers — the bracket is
  stripped from the stored text, the viewer renders the live amount
- PATCHing the structured fields re-saves any recipe through the same
  path (round-trip: unchanged rows keep their match and wording)
"""

import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

os.environ.setdefault("PANTRY_DB", os.path.join(tempfile.mkdtemp(), "builder-test.db"))

from fastapi.testclient import TestClient  # noqa: E402

from app.db import init_db  # noqa: E402
from app.main import app  # noqa: E402
from app import seed  # noqa: E402  # noqa: E402


@pytest.fixture(scope="module")
def client():
    init_db()
    seed.seed_if_empty()
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def _no_llm(monkeypatch):
    from app import llm
    monkeypatch.setattr(llm, "generate_json", lambda *args, **kwargs: None)


def _unique(name: str) -> str:
    return name


def test_manual_create_parses_formula_rest_and_qty_brackets(client):
    body = {
        "title": "Baukastensuppe",
        "base_portions": 2,
        "ingredients": [
            {"name": "Mampfenwurz", "amount": 500, "unit": "g"},
            {"name": "Bröselrank", "amount": 2, "unit": "pcs"},
        ],
        "steps": [
            "Die Mampfenwurz (X*0.4) anbraten.",
            "Die Bröselrank (2 pcs) zerkleinern.",
            "Restliche Mampfenwurz (rest) zugeben.",
        ],
    }
    recipe = client.post("/api/recipes/manual", json=body).json()
    # step texts are stored without the brackets — the viewer adds the
    # live quantity itself, never the formula
    assert recipe["steps"] == [
        "Die Mampfenwurz anbraten.",
        "Die Bröselrank zerkleinern.",
        "Restliche Mampfenwurz zugeben.",
    ]
    links = recipe["stepIngredients"]
    by_raw = {i["raw"]: i for i in recipe["ingredients"]}
    root = by_raw["500 g Mampfenwurz"]
    step0 = links[0]
    assert len(step0) == 1
    assert step0[0]["ingredientId"] == root["id"]
    assert step0[0]["formula"] == "X*0.4"
    # "Restliche Mampfenwurz": mention span covers only the food name
    step2 = links[2]
    assert step2[0]["ingredientId"] == root["id"]
    assert step2[0]["leftover"] is True
    assert "formula" not in step2[0]
    span = recipe["steps"][2][step2[0]["start"]:step2[0]["end"]]
    assert span.lower() == "mampfenwurz"
    step1 = links[1]
    assert step1[0]["ingredientId"] == by_raw["2 Bröselrank"]["id"]
    assert "formula" not in step1[0] and not step1[0].get("leftover")


def test_manual_create_unknown_name_becomes_an_item(client):
    body = {
        "title": "Neue Welt",
        "base_portions": 1,
        "ingredients": [{"name": "Quarzbohne", "amount": 100, "unit": "g"}],
        "steps": ["Alles mischen."],
    }
    recipe = client.post("/api/recipes/manual", json=body).json()
    row = recipe["ingredients"][0]
    assert row["itemId"]
    items = {i["id"]: i for i in client.get("/api/items").json()}
    created = items[row["itemId"]]
    assert created["name"] == "Quarzbohne"
    assert created["unit"] == "g"
    # the new item is immediately stockable via the regular flows
    assert client.post(f"/api/items/{created['id']}/restock", json={"amount": 5}).status_code == 200


def test_manual_create_alternative_groups_from_tokens(client):
    body = {
        "title": "Beilagenprobe",
        "base_portions": 4,
        "ingredients": [
            {"name": "Kartoffelchips", "amount": 200, "unit": "g", "alt_token": "side"},
            {"name": "Grünkerne", "amount": 150, "unit": "g", "alt_token": "side"},
            {"name": "Einsame Streifen", "alt_token": "lonely"},
        ],
        "steps": ["Anrichten."],
    }
    recipe = client.post("/api/recipes/manual", json=body).json()
    rows = recipe["ingredients"]
    chips, kernels = rows[0], rows[1]
    assert chips["altGroup"] == kernels["altGroup"]
    assert sum(1 for r in rows if r.get("selected")) == 1  # first option is the pick
    # a token with a single row dissolves into a plain line
    assert not rows[2]["altGroup"]


def test_manual_create_staple_water_is_untracked(client):
    body = {
        "title": "Wasserprobe",
        "base_portions": 4,
        "ingredients": [
            {"name": "Wasser", "amount": 1, "unit": "l"},
            {"name": "Trüffelbrühe", "amount": 100, "unit": "ml"},
        ],
        "steps": ["Kochen."],
    }
    recipe = client.post("/api/recipes/manual", json=body)
    assert recipe.status_code == 200
    rows = {i["raw"]: i for i in recipe.json()["ingredients"]}
    assert not rows["1 l Wasser"]["tracked"]
    assert rows["100 ml Trüffelbrühe"]["tracked"]
    # staples with an amount are never bought either — "500 ml Wasser"
    # must not turn into a shopping list line
    result = client.post(
        f"/api/recipes/{recipe.json()['id']}/add-missing", json={"portions": 4}).json()
    assert not any("Wasser" in e["name"] for e in result)


def test_structured_patch_roundtrip_keeps_matches_and_wording(client):
    created = client.post("/api/recipes/manual", json={
        "title": "Rundreise",
        "base_portions": 4,
        "ingredients": [{"name": "Silberlauf", "amount": 300, "unit": "g"}],
        "steps": ["Den Silberlauf (X/2) verteilen."],
    }).json()
    row = created["ingredients"][0]
    # the editor re-sends the same row (id + parsed fields) with brackets re-baked
    re_saved = client.patch(f"/api/recipes/{created['id']}", json={
        "title": "Rundreise 2",
        "base_portions": 2,
        "ingredients": [{"id": row["id"], "name": "Silberlauf", "amount": 300, "unit": "g"}],
        "steps": ["Den Silberlauf (X/2) verteilen und ziehen lassen."],
    }).json()
    assert re_saved["title"] == "Rundreise 2"
    assert re_saved["ingredients"][0]["raw"] == "300 g Silberlauf"
    assert re_saved["ingredients"][0]["itemId"] == row["itemId"]
    assert re_saved["steps"] == ["Den Silberlauf verteilen und ziehen lassen."]
    link = re_saved["stepIngredients"][0][0]
    assert link["formula"] == "X/2"


def test_structured_patch_can_edit_amounts(client):
    created = client.post("/api/recipes/manual", json={
        "title": "Zweite Runde",
        "base_portions": 4,
        "ingredients": [{"name": "Goldlauf", "amount": 300, "unit": "g"}],
        "steps": [],
    }).json()
    row = created["ingredients"][0]
    updated = client.patch(f"/api/recipes/{created['id']}", json={
        "ingredients": [{"id": row["id"], "name": "Goldlauf", "amount": 450, "unit": "g"}],
        "steps": created["steps"],
    }).json()
    assert updated["ingredients"][0]["raw"] == "450 g Goldlauf"
    assert updated["ingredients"][0]["amount"] == 450


def test_builder_units_follow_item_alignment(client):
    """A g row on a kg item (seeded Kartoffeln): the aligned number takes
    the item's unit, and the editor's round-trip of that aligned row is
    idempotent — wording, amount and match all survive."""
    recipe = client.post("/api/recipes/manual", json={
        "title": "Kiloauflauf", "base_portions": 4,
        "ingredients": [{"name": "Kartoffeln", "amount": 800, "unit": "g"}],
        "steps": ["Kartoffeln (X*0.5) kochen."],
    }).json()
    row = recipe["ingredients"][0]
    assert row["itemId"]
    assert row["amount"] == pytest.approx(0.8)  # aligned into the kg item
    assert row["unit"] == "kg"  # the label followed the number
    # the editor re-sends the aligned row exactly as it loaded it
    updated = client.patch(f"/api/recipes/{recipe['id']}", json={
        "ingredients": [{"id": row["id"], "name": "Kartoffeln", "amount": 0.8, "unit": "kg"}],
        "steps": ["Kartoffeln (X*0.5) kochen."],
    }).json()
    again = updated["ingredients"][0]
    assert again["raw"] == row["raw"]
    assert again["amount"] == pytest.approx(0.8)
    assert again["itemId"] == row["itemId"]
    assert updated["stepIngredients"][0][0]["formula"] == "X*0.5"


def test_manual_create_validation(client):
    assert client.post("/api/recipes/manual", json={
        "title": "", "base_portions": 2, "ingredients": [{"name": "X"}],
        "steps": [],
    }).status_code == 422
    assert client.post("/api/recipes/manual", json={
        "title": "Leer", "base_portions": 0, "ingredients": [{"name": "X"}],
        "steps": [],
    }).status_code == 422
    assert client.post("/api/recipes/manual", json={
        "title": "Namenslos", "base_portions": 2, "ingredients": [],
        "steps": [],
    }).status_code == 422


def test_optional_rows_flagged_and_never_consumed_or_shopped(client):
    """Optional rows: flagged, matched like any row, but cooking never
    consumes them, add-missing never buys them, and a structured re-save
    keeps the flag."""
    recipe = client.post("/api/recipes/manual", json={
        "title": "Schmückkuchen", "base_portions": 4,
        "ingredients": [
            {"name": "Mehl", "amount": 500, "unit": "g"},
            {"name": "Essbare Blüten", "amount": 10, "unit": "g", "optional": True},
        ],
        "steps": ["Backen."],
    }).json()
    rows = {i["raw"]: i for i in recipe["ingredients"]}
    opt = rows["10 g Essbare Blüten"]
    assert opt["optional"] is True
    assert rows["500 g Mehl"]["optional"] is False
    assert opt["itemId"]  # unknown optional names still become items

    # stocked optionals are not consumed by cooking
    stocked = client.post(f"/api/items/{opt['itemId']}/restock", json={"amount": 2}).json()
    client.post(f"/api/recipes/{recipe['id']}/cook", json={"portions": 4})
    items = {i["id"]: i for i in client.get("/api/items").json()}
    assert items[opt["itemId"]]["quantity"] == stocked["quantity"]  # untouched

    # add-missing buys the required row's item, never the optional one
    mehl_row = rows["500 g Mehl"]
    client.delete(f"/api/items/{mehl_row['itemId']}")
    result = client.post(f"/api/recipes/{recipe['id']}/add-missing", json={"portions": 4}).json()
    assert not any(e["itemId"] == opt["itemId"] for e in result)

    # a structured re-save keeps the optional flag
    updated = client.patch(f"/api/recipes/{recipe['id']}", json={
        "ingredients": [
            {"id": mehl_row["id"], "name": "Mehl", "amount": 500, "unit": "g"},
            {"id": opt["id"], "name": "Essbare Blüten", "amount": 10, "unit": "g", "optional": True},
        ],
        "steps": ["Backen."],
    }).json()
    kept = {i["raw"]: i for i in updated["ingredients"]}
    assert kept["500 g Mehl"]["optional"] is False
    assert kept["10 g Essbare Blüten"]["optional"] is True


def test_optional_row_not_in_shopping_list_when_empty(client):
    recipe = client.post("/api/recipes/manual", json={
        "title": "Poussierprobe", "base_portions": 2,
        "ingredients": [{"name": "Poussierstaub", "amount": 5, "unit": "g", "optional": True}],
        "steps": [],
    }).json()
    opt = recipe["ingredients"][0]
    assert opt["optional"] is True and opt["itemId"]
    # the optional item is out of stock (quantity 0) — still never bought
    result = client.post(f"/api/recipes/{recipe['id']}/add-missing", json={"portions": 2}).json()
    assert not any(e["itemId"] == opt["itemId"] for e in result)


# a 1x1 red PNG — the smallest valid picture to exercise upload endpoints
import zlib


def _tiny_png() -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return len(data).to_bytes(4, "big") + tag + data + (zlib.crc32(tag + data) & 0xFFFFFFFF).to_bytes(4, "big")

    ihdr = chunk(b"IHDR", (1).to_bytes(4, "big") + (1).to_bytes(4, "big") + b"\x08\x02\x00\x00\x00")
    idat = chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
    return b"\x89PNG\r\n\x1a\n" + ihdr + idat + chunk(b"IEND", b"")


def test_recipe_image_upload_serve_replace_and_remove(client):
    recipe = client.post("/api/recipes/manual", json={
        "title": "Bilderkuchen", "base_portions": 2,
        "ingredients": [{"name": "Mehlzeile"}], "steps": [],
    }).json()
    rid = recipe["id"]

    # not an image
    bad = client.post(f"/api/recipes/{rid}/image", content=b"nope",
                      headers={"Content-Type": "text/plain"})
    assert bad.status_code == 415

    # upload
    up = client.post(f"/api/recipes/{rid}/image", content=_tiny_png(),
                     headers={"Content-Type": "image/png"})
    assert up.status_code == 200
    updated = up.json()
    assert updated["imageUrl"].startswith("/api/recipe-images/")
    first_file = updated["imageUrl"].rsplit("/", 1)[1]
    assert first_file.endswith(".png")

    # the stored, relative URL is served back
    served = client.get(updated["imageUrl"])
    assert served.status_code == 200
    assert served.content == _tiny_png()

    # replacing swaps the file
    second = client.post(f"/api/recipes/{rid}/image", content=_tiny_png(),
                         headers={"Content-Type": "image/png"}).json()
    second_file = second["imageUrl"].rsplit("/", 1)[1]
    assert second_file != first_file
    assert client.get("/api/recipe-images/" + first_file).status_code == 404

    # unknown image files are not reachable by path games
    assert client.get("/api/recipe-images/..%2Fpantry.db").status_code in (404, 422)

    # removing clears the url and deletes the file
    cleared = client.delete(f"/api/recipes/{rid}/image").json()
    assert cleared["imageUrl"] is None
    assert client.get("/api/recipe-images/" + second_file).status_code == 404

    # deleting the recipe cleans up its local file
    up = client.post(f"/api/recipes/{rid}/image", content=_tiny_png(),
                     headers={"Content-Type": "image/png"}).json()
    assert client.delete(f"/api/recipes/{rid}").status_code == 200
    assert client.get(up["imageUrl"]).status_code == 404
