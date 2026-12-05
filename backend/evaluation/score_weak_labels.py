"""Compare the saved before and after results against user-verified weak labels."""
import json
from collections import Counter
from pathlib import Path

from evaluation.metrics import chord_root_agreement, key_accuracy_category


HERE = Path(__file__).resolve().parent


def score(results_path, labels_by_id):
    results = json.loads(results_path.read_text(encoding="utf-8"))
    report = []
    for song in results["songs"]:
        label = labels_by_id.get(song["track_id"])
        if not label or label["label_status"] != "weak":
            continue
        predicted_key = song.get("key") or song.get("key_chroma")
        report.append({
            "title": song["title"],
            "predicted_key": predicted_key,
            "key_category": key_accuracy_category(predicted_key, label["key_candidates"]),
            "root_agreement": chord_root_agreement(song.get("chord_set", []), label["chord_set"]),
        })
    key_counts = Counter(item["key_category"] for item in report)
    chord_scores = [item["root_agreement"] for item in report]
    return {
        "file": results_path.name,
        "weak_labeled_song_count": len(report),
        "verified_titles": [item["title"] for item in report],
        "key_categories": {name: key_counts[name] for name in
                           ("exact", "relative", "parallel", "semitone_off", "other")},
        "mean_root_precision": sum(item["root_precision"] for item in chord_scores)
                              / max(1, len(chord_scores)),
        "mean_root_recall": sum(item["root_recall"] for item in chord_scores)
                            / max(1, len(chord_scores)),
        "songs": report,
    }


def main():
    labels = json.loads((HERE / "real-song-weak-labels.json").read_text(encoding="utf-8"))
    labels_by_id = {song["track_id"]: song for song in labels["songs"]}
    before = score(HERE / "results-pipeline-before.json", labels_by_id)
    after = score(HERE / "results-after.json", labels_by_id)
    report = {"before": before, "after": after,
              "note": "Metrics use only the four user-verified weak labels; unverified songs are excluded."}
    rendered = json.dumps(report, indent=2)
    (HERE / "weak-label-score.json").write_text(rendered, encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
