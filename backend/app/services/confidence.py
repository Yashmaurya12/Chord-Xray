"""Optional confidence calibration fitted only from labeled examples."""
import json
from pathlib import Path


def fit_isotonic_calibration(samples):
    """Fit a small PAV isotonic map from (raw confidence, correct) samples."""
    points = sorted((min(1.0, max(0.0, float(x))), float(bool(y))) for x, y in samples)
    if len(points) < 2:
        raise ValueError("At least two labeled confidence samples are required")
    blocks = []
    for raw, correct in points:
        blocks.append([raw, raw, correct, 1])
        while len(blocks) > 1:
            previous, current = blocks[-2:]
            if previous[2] / previous[3] <= current[2] / current[3]:
                break
            blocks[-2:] = [[previous[0], current[1], previous[2] + current[2], previous[3] + current[3]]]
    x = [0.0]
    y = [blocks[0][2] / blocks[0][3]]
    for low, high, positives, count in blocks:
        value = positives / count
        x.extend((low, high))
        y.extend((value, value))
    x.append(1.0)
    y.append(blocks[-1][2] / blocks[-1][3])
    # Duplicate x knots are valid for piecewise interpolation; collapse them monotonically.
    compact_x, compact_y = [], []
    for raw, calibrated in zip(x, y):
        if compact_x and raw == compact_x[-1]:
            compact_y[-1] = calibrated
        else:
            compact_x.append(raw)
            compact_y.append(calibrated)
    return {"method": "isotonic", "x": compact_x, "y": compact_y, "samples": len(points)}


def load_calibration(path: Path | None):
    if not path:
        return None
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        x, y = payload["x"], payload["y"]
        if len(x) < 2 or len(x) != len(y):
            raise ValueError("Calibration curve needs matching x/y knots")
        if any(a > b for a, b in zip(x, x[1:])) or any(a > b for a, b in zip(y, y[1:])):
            raise ValueError("Calibration curve must be monotonic")
        return payload
    except (OSError, ValueError, KeyError, TypeError) as exc:
        import logging
        logging.getLogger(__name__).warning("confidence_calibration_unavailable path=%s reason=%s", path, exc)
        return None


def calibrate_confidence(raw: float, curve) -> float | None:
    if not curve:
        return None
    import numpy as np
    return float(np.clip(np.interp(float(raw), curve["x"], curve["y"]), 0, 1))
