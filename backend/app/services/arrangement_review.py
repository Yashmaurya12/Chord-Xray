"""Optional JSON review. Timing and chord provenance are checked locally."""
import json
import urllib.request

from pydantic import BaseModel, ConfigDict, Field
from app.services.arrangement import transpose

PROMPT = """Review the supplied cleaned chord/bar data. Return only JSON matching the schema.
Do not invent chords or extend unsupported sequences. Ignore passing chords and unreliable guesses.
Keep playable shapes and the same sounding key. Simplify only when a supported simpler form
keeps the harmony. Lower confidence and explain uncertainty when evidence is weak.
Preserve the loop length and chord positions. Strum directions are practice suggestions."""


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Bar(StrictModel):
    bar: int = Field(ge=1, le=8)
    chord: str
    shape: str


class Strumming(StrictModel):
    pattern: str
    feel: str
    note: str


class Section(StrictModel):
    name: str
    progression: list[str]


class Review(StrictModel):
    key: str
    capo: int = Field(ge=0, le=7)
    loop_length_bars: int = Field(ge=0, le=8)
    progression: list[Bar] = Field(max_length=8)
    unique_chords: list[str] = Field(max_length=5)
    strumming: Strumming
    sections: list[Section]
    confidence: float = Field(ge=0, le=1)
    notes: str = Field(max_length=1000)


def review_arrangement(result, endpoint="", token=""):
    if not endpoint or not result["progression"]:
        return result
    schema = Review.model_json_schema()
    data = json.dumps({"prompt": PROMPT, "schema": schema, "analysis": result}).encode()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        request = urllib.request.Request(endpoint, data=data, headers=headers, method="POST")
        with urllib.request.urlopen(request, timeout=12) as response:
            review = Review.model_validate_json(response.read(65537))
        reviewed = review.model_dump()
        for key in ("key", "loop_length_bars", "unique_chords", "sections", "strumming"):
            if reviewed[key] != result[key]:
                return result
        if [(bar.bar, bar.chord) for bar in review.progression] != [
                (bar["bar"], bar["chord"]) for bar in result["progression"]]:
            return result
        if any(bar.shape != transpose(bar.chord, -review.capo) for bar in review.progression):
            return result
        if review.confidence > result["confidence"]:
            return result
        return {**result, **reviewed}
    except (OSError, ValueError):
        return result
