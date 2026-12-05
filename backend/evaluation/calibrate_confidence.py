"""Fit an isotonic confidence map from user-supplied labeled chord samples.

Input JSON: {"samples": [{"raw_confidence": 0.7, "correct": true}, ...]}.
"""
import argparse
import json
from pathlib import Path

from app.services.confidence import fit_isotonic_calibration


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("samples", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    payload = json.loads(args.samples.read_text(encoding="utf-8"))
    samples = payload.get("samples", payload)
    curve = fit_isotonic_calibration([
        (sample["raw_confidence"], sample["correct"]) for sample in samples
    ])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(curve, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "samples": curve["samples"],
                      "method": curve["method"]}))


if __name__ == "__main__":
    main()
