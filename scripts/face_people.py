"""Face coverage analyzer → people.json.

Detects faces in each photo (OpenCV YuNet), embeds them (SFace), and greedily clusters the
embeddings into distinct people across the whole trip. Output tells the Story Engine which
people appear in which media, so the cut can guarantee everyone gets screen time.

    python3 scripts/face_people.py <media_dir> [out.json]

Output JSON:
  { "people": N,
    "byFile":   { "IMG-0001.jpg": [0, 2], ... },   # which person-ids appear in each file
    "personFiles": { "0": ["IMG-0001.jpg", ...], ... } }
"""
from __future__ import annotations
import sys, json, glob, os
import numpy as np
import cv2

THR = 0.363          # SFace cosine: ≥ this = same identity (OpenCV default)
MAX_DIM = 720        # downscale for speed
MIN_FACE = 36        # ignore tiny background faces (px, in the downscaled image)
IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp")

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "..", "assets", "models")


def _load():
    # Score threshold 0.5, not YuNet's usual 0.7. At 0.7 it found faces in only 56 of 120 real trip
    # photos (142 faces) — people turned away, in sunglasses, small in frame or backlit were missed,
    # so genuine group shots scored as scenery and the cut preferred views over people. 0.5 finds
    # ~18% more (168 faces, 64 photos). Deliberately NOT 0.3, which finds 249 but starts inventing
    # faces — and a phantom face becomes a phantom person in the coverage clustering.
    det = cv2.FaceDetectorYN.create(os.path.join(MODELS, "yunet.onnx"), "", (320, 320), 0.5, 0.3, 5000)
    rec = cv2.FaceRecognizerSF.create(os.path.join(MODELS, "sface.onnx"), "")
    return det, rec


_W_DET = None
_W_REC = None


def _init_worker():
    global _W_DET, _W_REC
    _W_DET, _W_REC = _load()


def _work(path):
    embs, focus = _embeddings_for(path, _W_DET, _W_REC)
    return os.path.basename(path), embs, focus


def _embeddings_for(path, det, rec):
    # cv2.imread applies EXIF orientation by default, so faces are in the SAME upright frame the
    # renderer shows — the normalized focal point below transfers directly to CSS object-position.
    img = cv2.imread(path)
    if img is None:
        return [], None
    h, w = img.shape[:2]
    scale = min(1.0, MAX_DIM / max(h, w))
    if scale < 1.0:
        img = cv2.resize(img, (int(w * scale), int(h * scale)))
        h, w = img.shape[:2]
    det.setInputSize((w, h))
    _, faces = det.detect(img)
    out = []
    centers = []  # normalized face centers (0..1) → the crop focal point
    if faces is None:
        return out, None
    for f in faces:
        if f[2] < MIN_FACE or f[3] < MIN_FACE:  # bbox w,h
            continue
        feat = rec.feature(rec.alignCrop(img, f)).flatten().astype(np.float32)
        n = np.linalg.norm(feat)
        if n > 0:
            out.append(feat / n)
            centers.append((float((f[0] + f[2] / 2) / w), float((f[1] + f[3] / 2) / h)))
    # Focal point = centroid of the faces, so a cover-crop to 9:16 keeps the people in frame instead
    # of blindly cropping the geometric center (which loses an off-centre subject). Plain floats so
    # the result is JSON-serializable (cv2 gives numpy float32).
    focus = None
    if centers:
        focus = [round(sum(c[0] for c in centers) / len(centers), 3), round(sum(c[1] for c in centers) / len(centers), 3)]
    return out, focus


def cluster(face_list):
    """face_list: [(file, embedding)]. Greedy cosine clustering. Returns {file:set(ids)},
    list of centroids."""
    centroids: list[np.ndarray] = []
    counts: list[int] = []
    by_file: dict[str, set[int]] = {}
    for file, emb in face_list:
        cid = -1
        best = THR
        for i, c in enumerate(centroids):
            cos = float(np.dot(emb, c))
            if cos >= best:
                best, cid = cos, i
        if cid < 0:
            cid = len(centroids)
            centroids.append(emb.copy())
            counts.append(1)
        else:  # running mean centroid, renormalized
            counts[cid] += 1
            centroids[cid] += (emb - centroids[cid]) / counts[cid]
            centroids[cid] /= (np.linalg.norm(centroids[cid]) or 1)
        by_file.setdefault(file, set()).add(cid)
    return by_file, centroids, counts


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print("usage: face_people.py <media_dir> [out.json]", file=sys.stderr)
        sys.exit(2)
    media_dir = args[0]
    out_path = args[1] if len(args) > 1 else None
    files = sorted(f for f in glob.glob(os.path.join(media_dir, "*"))
                   if os.path.splitext(f)[1].lower() in IMG_EXT)
    # Parallelize detection+embedding across cores (each worker loads its own models). This is
    # the slow part of the plan phase; on 8 cores it's ~5–6x faster with no quality change.
    from multiprocessing import Pool
    faces = []
    focus_by_file: dict[str, list[float]] = {}
    workers = min(8, (os.cpu_count() or 2))
    with Pool(workers, initializer=_init_worker) as pool:
        for fname, embs, focus in pool.imap_unordered(_work, files, chunksize=4):
            faces.extend((fname, e) for e in embs)
            if focus:
                focus_by_file[fname] = focus
    by_file, centroids, counts = cluster(faces)
    # Keep only people who appear in >=2 photos (drop one-off false faces).
    keep = {i for i, c in enumerate(counts) if c >= 2}
    remap = {old: new for new, old in enumerate(sorted(keep))}
    by_file_clean = {f: sorted(remap[i] for i in ids if i in keep) for f, ids in by_file.items()}
    by_file_clean = {f: ids for f, ids in by_file_clean.items() if ids}
    person_files: dict[str, list[str]] = {}
    for f, ids in by_file_clean.items():
        for i in ids:
            person_files.setdefault(str(i), []).append(f)
    result = {"people": len(remap), "byFile": by_file_clean, "personFiles": person_files, "focus": focus_by_file,
              "files": [os.path.basename(f) for f in files]}
    text = json.dumps(result, indent=2)
    if out_path:
        open(out_path, "w").write(text)
        print(f"wrote {out_path}: {len(remap)} people across {len(by_file_clean)} photos, {len(faces)} faces", file=sys.stderr)
    else:
        print(text)


if __name__ == "__main__":
    main()
