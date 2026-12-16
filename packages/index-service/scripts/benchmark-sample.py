#!/usr/bin/env python3
"""Turn MaliciousSkillBench rows into the archives and manifest `benchmark` reads.

Input is primary.parquet (needs pyarrow) or the same rows as .jsonl. Each sample is one
SKILL.md, so it measures detection in skill text only, never in bundled scripts or plugins.
The rows are hostile by design: they are written into archives and never run.
"""
import argparse, collections, gzip, hashlib, io, json, pathlib, re, tarfile

MAX_BYTES = 256 * 1024
ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def rows(path):
    if path.suffix == ".jsonl":
        with path.open(encoding="utf-8") as f:
            yield from (json.loads(line) for line in f if line.strip())
    else:
        import pyarrow.parquet as pq

        columns = ["benchmark_id", "label", "skill_text", "public_skill_text", "source_id"]
        for batch in pq.ParquetFile(path).iter_batches(columns=columns, batch_size=500):
            yield from batch.to_pylist()


def draw(candidates, per_label, seed):
    """Per label, take turns across sources so one large source cannot fill the sample."""
    chosen = []
    for label in ("malicious", "benign"):
        by_source = collections.defaultdict(list)
        for c in candidates:
            if c["label"] == label:
                by_source[c["source"]].append(c)
        for pool in by_source.values():
            pool.sort(key=lambda c: hashlib.sha256(f"{seed}\0{c['digest']}".encode()).hexdigest())
        queues, taken = [by_source[s] for s in sorted(by_source)], []
        while queues and len(taken) < per_label:
            for queue in queues:
                if queue and len(taken) < per_label:
                    taken.append(queue.pop(0))
            queues = [q for q in queues if q]
        chosen += taken
    return chosen


def archive(name, text):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        info = tarfile.TarInfo(f"{name}/SKILL.md")
        info.size, info.mode = len(text), 0o644
        tar.addfile(info, io.BytesIO(text))
    return gzip.compress(raw.getvalue(), mtime=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rows", type=pathlib.Path)
    parser.add_argument("out", type=pathlib.Path)
    parser.add_argument("--per-label", type=int, default=200)
    parser.add_argument("--seed", default="2026-12")
    args = parser.parse_args()

    candidates, seen, skipped = [], set(), collections.Counter()
    for row in rows(args.rows):
        text = row.get("skill_text") or row.get("public_skill_text")
        label = {"1": "malicious", "0": "benign"}.get(str(row.get("label")))
        ident = str(row.get("benchmark_id"))
        if not text or label is None or not ID.fullmatch(ident):
            skipped["unusable"] += 1
            continue
        data = text.encode("utf-8", "replace")
        digest = hashlib.sha256(data).hexdigest()
        if len(data) > MAX_BYTES or digest in seen:
            skipped["too large" if len(data) > MAX_BYTES else "duplicate"] += 1
            continue
        seen.add(digest)
        candidates.append({"id": ident, "label": label, "source": str(row.get("source_id")), "digest": digest, "data": data})

    args.out.mkdir(parents=True)
    manifest = []
    for c in draw(candidates, args.per_label, args.seed):
        packed, name = archive(c["id"], c["data"]), f"{c['id']}.tar.gz"
        (args.out / name).write_bytes(packed)
        manifest.append({"id": c["id"], "kind": "skill", "label": c["label"], "archive": name, "sha256": hashlib.sha256(packed).hexdigest()})
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    print(json.dumps({"samples": len(manifest), "labels": collections.Counter(m["label"] for m in manifest), "skipped": skipped}))


if __name__ == "__main__":
    main()
