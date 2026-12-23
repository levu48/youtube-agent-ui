"""Request bodies of the production API (M6 UI-A). Strict: unknown fields are refused.

UI-A builds previews only: ``mode`` accepts ``preview`` and nothing else (the release
candidate, G4 and publication are UI-B, after the engine's G4 contract P2). Render settings
are never request fields (decision 2)."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas import HEX64


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class BuildRequest(_Strict):
    """``resume --through package --mode preview --expect-revision R --json [--chapters]``
    (``/plan`` adds ``--dry-run``)."""

    mode: Literal["preview"]
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    chapters: bool = False
