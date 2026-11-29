"""Request bodies of the narration API (M5 UI-A). Strict: unknown fields are refused.

Ranges are the engine's (``NarrationSettings`` and the providers' speed range, D-125). The
engine validates every value again; these bounds only refuse obviously wrong input early."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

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
