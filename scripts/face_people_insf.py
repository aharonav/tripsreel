#!/usr/bin/env python3
"""Face coverage + identity via InsightFace (RetinaFace detect + ArcFace embed).

Drop-in replacement for face_people.py — SAME output contract:
  { "people": N,
    "byFile":      { "IMG-0001.jpg": [0, 2], ... },   # person-ids in each photo
    "personFiles": { "0": ["IMG-0001.jpg", ...], ... },
    "focus":       { "IMG-0001.jpg": [cx, cy], ... } } # normalized face centroid, for 9:16 crop

Why swap from YuNet/SFace: measured on a real 227-photo trip, YuNet found 136 faces in 70 photos
and missed the 23-person group dinner entirely; InsightFace found 297 faces in 113 photos and caught
that group shot. More faces → better people-vs-scenery ranking, better "everyone appears once"
coverage, and a real biggest-group finale. Cost: slower (~50s vs ~10s single-process), but it runs
concurrently with the Gemini brief so wall-clock impact is small.
"""
import sys, os, glob, json
import numpy as np

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}
# ArcFace normed embeddings: same-person cosine distance is small. eps 0.6 with DBSCAN merged a real
# trip into ~20 clusters (12 core), which matched the actual group; tighter over-split, looser merged
# different people. min_samples=2 drops one-off faces (a passer-by, a false detection).
DBSCAN_EPS = float(os.environ.get("FACE_EPS", "0.6"))
# 512 is the sweet spot: it kept the SAME 11-person group finale and 12 core people as 640 on a real
# trip, for ~8s less (46s vs 54s). 640 finds ~30 more distant/tiny faces that don't change the reel;
# 320 starts missing real crew. Override with FACE_DET_SIZE.
DET_SIZE = int(os.environ.get("FACE_DET_SIZE", "512"))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print("usage: face_people_insf.py <media_dir> [out.json]", file=sys.stderr)
        sys.exit(2)
    media_dir, out_path = args[0], (args[1] if len(args) > 1 else None)
    files = sorted(f for f in glob.glob(os.path.join(media_dir, "*"))
                   if os.path.splitext(f)[1].lower() in IMG_EXT)

    import cv2
    from insightface.app import FaceAnalysis
    app = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
    app.prepare(ctx_id=-1, det_size=(DET_SIZE, DET_SIZE))

    embs = []                     # (filename, embedding)
    focus_by_file: dict[str, list[float]] = {}
    # How far the faces reach, left edge of the leftmost box → right edge of the rightmost (0..1 of
    # the image width). A centroid alone can't tell a tight couple from a 10-person line-up: the
    # renderer pans across this span when it's wider than the 9:16 frame can show at once.
    span_by_file: dict[str, list[float]] = {}
    n_faces = 0
    for f in files:
        im = cv2.imread(f)
        if im is None:
            continue
        h, w = im.shape[:2]
        # Detection runs at DET_SIZE internally, so full-res input just slows imread + the internal
        # resize. Cap the long edge at ~1600px first — big speedup, no effect on faces this size.
        m = max(h, w)
        if m > 1600:
            s = 1600 / m
            im = cv2.resize(im, (int(w * s), int(h * s)))
            h, w = im.shape[:2]
        try:
            fs = app.get(im)
        except Exception:
            continue
        if not fs:
            continue
        fname = os.path.basename(f)
        n_faces += len(fs)
        # Focus = centroid of all face-box centres, normalized 0..1 — the 9:16 crop focal point.
        cxs, cys = [], []
        for face in fs:
            x1, y1, x2, y2 = face.bbox
            cxs.append(((x1 + x2) / 2) / w)
            cys.append(((y1 + y2) / 2) / h)
            embs.append((fname, face.normed_embedding))
        focus_by_file[fname] = [round(float(np.mean(cxs)), 3), round(float(np.mean(cys)), 3)]
        lefts = [max(0.0, float(face.bbox[0]) / w) for face in fs]
        rights = [min(1.0, float(face.bbox[2]) / w) for face in fs]
        span_by_file[fname] = [round(min(lefts), 3), round(max(rights), 3)]

    # Cluster embeddings → people.
    by_file: dict[str, list[int]] = {}
    n_people = 0
    if embs:
        from sklearn.cluster import DBSCAN
        X = np.array([e for _, e in embs])
        labels = DBSCAN(eps=DBSCAN_EPS, min_samples=2, metric="cosine").fit_predict(X)
        # Keep clusters with >=2 photos (same rule as the old script); renumber 0..k.
        from collections import defaultdict
        photos_of = defaultdict(set)
        for (fname, _), lab in zip(embs, labels):
            if lab >= 0:
                photos_of[lab].add(fname)
        keep = sorted(p for p, ph in photos_of.items() if len(ph) >= 2)
        remap = {old: new for new, old in enumerate(keep)}
        n_people = len(remap)
        tmp: dict[str, set] = defaultdict(set)
        for (fname, _), lab in zip(embs, labels):
            if lab in remap:
                tmp[fname].add(remap[lab])
        by_file = {f: sorted(ids) for f, ids in tmp.items() if ids}

    person_files: dict[str, list[str]] = {}
    for f, ids in by_file.items():
        for i in ids:
            person_files.setdefault(str(i), []).append(f)

    result = {"people": n_people, "byFile": by_file, "personFiles": person_files, "focus": focus_by_file, "span": span_by_file,
              "files": [os.path.basename(f) for f in files]}
    text = json.dumps(result, indent=2)
    if out_path:
        open(out_path, "w").write(text)
        print(f"wrote {out_path}: {n_people} people across {len(by_file)} photos, {n_faces} faces (InsightFace)", file=sys.stderr)
    else:
        print(text)


if __name__ == "__main__":
    main()
