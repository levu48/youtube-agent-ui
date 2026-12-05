"""Request bodies of the narration API (M5 UI-A and UI-B). Strict: unknown fields are refused.

Ranges are the engine's (``NarrationSettings`` and the providers' speed range, D-125). The
engine validates every value again; these bounds only refuse obviously wrong input early."""

from __future__ import annotations

import re
import unicodedata
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from app.engine import commands
from app.schemas import HEX64

SCENE_ID = commands.SCENE_ID_RE.pattern
VOICE_ID = commands.VOICE_ID_RE.pattern


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class SettingChanges(_Strict):
    provider: Literal["local", "fixture"] | None = None
    voice: Annotated[str, Field(pattern=VOICE_ID)] | None = None
    speed: Annotated[float, Field(ge=0.5, le=2.0)] | None = None
    pause_sentence_ms: Annotated[int, Field(ge=0, le=3000)] | None = None
    pause_paragraph_ms: Annotated[int, Field(ge=0, le=5000)] | None = None
    pause_comma_ms: Annotated[int, Field(ge=0, le=3000)] | None = None
    pause_semicolon_ms: Annotated[int, Field(ge=0, le=3000)] | None = None
    target_lufs: Annotated[float, Field(ge=-40.0, le=-5.0)] | None = None


class NarrationSettingsRequest(_Strict):
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    settings: SettingChanges

    def changes(self) -> dict[str, object]:
        return self.settings.model_dump(exclude_none=True)


_SceneIds = Annotated[
    list[Annotated[str, Field(pattern=SCENE_ID)]], Field(max_length=commands.MAX_NARRATE_SCENES)
]


class NarrationPlanRequest(_Strict):
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    scene_ids: _SceneIds = []


class NarrateRequest(_Strict):
    """Narrate with the plan the reviewer confirmed: the same revision and scenes."""

    expected_revision: Annotated[str, Field(pattern=HEX64)]
    scene_ids: _SceneIds = []


# ---------------------------------------------------------------------- N2 (D-126)

# production/models.py VOICE_ACKNOWLEDGEMENT: sent exactly; the real-engine integration test
# proves this copy is the engine's (a clearance recorded with it is accepted by the gate).
VOICE_ACKNOWLEDGEMENT = (
    "I understand this is my rights attestation, not tool-verified legal advice."
)
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")  # newlines and tabs are kept
_LINE_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def _text(v: object, *, line: bool) -> object:
    if isinstance(v, str):
        if (_LINE_CONTROL if line else _CONTROL).search(v):
            raise ValueError("contains control characters")
        v = unicodedata.normalize("NFC", v).strip()
        if not v:
            raise ValueError("is required")
    return v


Line = Annotated[str, AfterValidator(lambda v: _text(v, line=True))]
Para = Annotated[str, AfterValidator(lambda v: _text(v, line=False))]


class PreviewRequest(_Strict):
    """``narrate-preview``: one scene, with the saved settings or with overrides for this
    preview only (never saved)."""

    expected_revision: Annotated[str, Field(pattern=HEX64)]
    scene_id: Annotated[str, Field(pattern=SCENE_ID)]
    overrides: SettingChanges = SettingChanges()

    def override_values(self) -> dict[str, object]:
        return self.overrides.model_dump(exclude_none=True)


class ClearanceSet(_Strict):
    """Clear the voice the reviewer saw: its id, provider and exact weights."""

    action: Literal["set"]
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    voice_id: Annotated[str, Field(pattern=VOICE_ID)]
    provider: Literal["local", "fixture"]
    expected_weights_sha256: Annotated[str, Field(pattern=HEX64)]
    reviewer: Annotated[Line, Field(min_length=1, max_length=200)]
    evidence: Annotated[
        list[Annotated[Line, Field(min_length=1, max_length=2000)]],
        Field(min_length=1, max_length=commands.MAX_CLEARANCE_EVIDENCE),
    ]
    rationale: Annotated[Para, Field(min_length=1, max_length=4000)]
    acknowledgement: Annotated[Line, Field(min_length=1, max_length=500)]
    expires_at: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")] | None = None


class ClearanceRevoke(_Strict):
    action: Literal["revoke"]
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    reviewer: Annotated[Line, Field(min_length=1, max_length=200)]
    reason: Annotated[Para, Field(min_length=1, max_length=4000)]


VoiceClearanceRequest = Annotated[ClearanceSet | ClearanceRevoke, Field(discriminator="action")]
