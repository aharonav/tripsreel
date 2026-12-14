import json, sys
sys.path.insert(0, "services/api")
from app.routers.jobs import _carry_selection
from app.schemas import SelectionEditsRequest

class J:  # stand-in for the ORM row
    def __init__(self, ej): self.edits_json = ej

prev = json.dumps({"pin": ["a", "b", "c"], "exclude": ["z"], "length_sec": 30})

# 1. Only the length changed → the hand-picked list must survive.
out = _carry_selection(J(prev), SelectionEditsRequest(exclude=[], pin=[], length_sec=90))
assert out.pin == ["a", "b", "c"], out.pin
assert out.exclude == ["z"], out.exclude
assert out.length_sec == 90

# 2. The user re-touched the tiles → their new list wins outright.
out = _carry_selection(J(prev), SelectionEditsRequest(exclude=["c"], pin=["a", "d"], length_sec=90))
assert out.pin == ["a", "d"] and out.exclude == ["c"]

# 3. Never curated → nothing to carry, the AI stays free to pick.
out = _carry_selection(J(json.dumps({"pin": [], "exclude": []})), SelectionEditsRequest(exclude=[], pin=[]))
assert out.pin == []
out = _carry_selection(J(None), SelectionEditsRequest(exclude=[], pin=[]))
assert out.pin == []
# 4. Corrupt stored edits must not take the endpoint down.
out = _carry_selection(J("{not json"), SelectionEditsRequest(exclude=[], pin=[]))
assert out.pin == []
# 5. The STARRED shot is a standing instruction — a length-only re-roll must not lose it, or the
#    AI re-picks the hero and the drop wanders off the moment the user chose.
prev2 = json.dumps({"pin": ["a"], "feature": "cake", "order": ["a", "b"]})
out = _carry_selection(J(prev2), SelectionEditsRequest(length_sec=90))
assert out.feature == "cake" and out.order == ["a", "b"], (out.feature, out.order)
# 6. Re-starring something else overrides it.
out = _carry_selection(J(prev2), SelectionEditsRequest(feature="sunset"))
assert out.feature == "sunset"
print("all 6 carry-selection cases pass")
# 7. DIRECTOR MODE is a standing instruction too: the mode, the stars and the song's in-point all
#    survive a re-roll that only changed something else — otherwise one length change would hand
#    the user's ordered reel back to the AI.
prev3 = json.dumps({"mode": "director", "order": ["a", "b", "c"], "pin": ["a", "b", "c"],
                    "highlights": ["b"], "music_start_sec": 42.5})
out = _carry_selection(J(prev3), SelectionEditsRequest(length_sec=60))
assert out.mode == "director" and out.highlights == ["b"] and out.music_start_sec == 42.5, (out.mode, out.highlights, out.music_start_sec)
assert out.order == ["a", "b", "c"]
# 8. Re-starring sends the whole list and replaces it; a new in-point (even 0) replaces the old one.
out = _carry_selection(J(prev3), SelectionEditsRequest(highlights=["a", "c"], music_start_sec=0))
assert out.highlights == ["a", "c"] and out.music_start_sec == 0
# 9. The worker reads the mode off the stored edits; anything else (or garbage) is the story cut.
from app.queue.tasks import _is_director
assert _is_director(prev3) is True
assert _is_director(prev2) is False
assert _is_director(None) is False and _is_director("{nope") is False
print("all 9 carry-selection cases pass")


# ── plan_story's selection remap on a director reel ────────────────────────────────────────────
from app.queue.tasks import _fold_new_media  # noqa: E402

# 10. Director: ids renumbered by the re-plan are rewritten IN ORDER, and the merge's new photos
#     join at the END — never dropped (director plays only what `order` names).
ej = _fold_new_media(
    {"mode": "director", "order": ["m1", "m2", "m3"], "pin": ["m1", "m2", "m3"], "highlights": ["m2"],
     "feature": "m2", "zoom_focus": {"m3": {"x": 0.2, "y": 0.4}}, "exclude": []},
    {"m1": "n1", "m2": "n2", "m3": "n3"}, ["n4", "n5"])
assert ej["order"] == ["n1", "n2", "n3", "n4", "n5"], ej["order"]
assert ej["pin"] == ["n1", "n2", "n3", "n4", "n5"]
assert ej["highlights"] == ["n2"] and ej["feature"] == "n2"
assert ej["zoom_focus"] == {"n3": {"x": 0.2, "y": 0.4}}
# 11. Story mode: remap only — the planner decides where additions go.
ej = _fold_new_media({"order": ["m1"], "pin": ["m1"]}, {"m1": "n1"}, ["n9"])
assert ej["order"] == ["n1"] and ej["pin"] == ["n1"]
# 12. A new photo the user un-selected (exclude) is not appended.
ej = _fold_new_media({"mode": "director", "order": ["m1"], "exclude": ["n7"]}, {"m1": "m1"}, ["n7", "n8"])
assert ej["order"] == ["m1", "n8"], ej["order"]
print("all 12 carry-selection cases pass")
