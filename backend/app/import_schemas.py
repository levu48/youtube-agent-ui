"""Request bodies for importing an author's text (engine D-141, ``ytagent draft-import``)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.engine import commands


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FollowUp(_Strict):
    """The draft job to queue after a successful import: the storyboard step after a script
    (the scenes' visual descriptions), or the full draft from the outline after notes."""

    provider: Literal["ollama", "fixture"] = "ollama"
    model: str | None = Field(default=None, max_length=128)

    @field_validator("model")
    @classmethod
    def _model(cls, v: str | None) -> str | None:
        if v is None:
            return None
        try:
            return commands.check_model(v)
        except commands.ArgumentError as exc:
            raise ValueError(str(exc)) from None


class ImportPreview(_Strict):
    """A dry run: what the import would write, or why the engine refuses the text."""

    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    mode: Literal["script", "notes"] = "script"
    # Characters, a first bound; the engine's limit is 256 KiB of UTF-8 (checked again).
    markdown: str = Field(min_length=1, max_length=commands.MAX_IMPORT_BYTES)


class ImportRequest(ImportPreview):
    """The import itself. ``confirm_replace`` is the person's confirmation that a script
    import replaces the current outline and script; ``follow_up`` queues the next draft job."""

    confirm_replace: bool = False
    follow_up: FollowUp | None = None
    # Notes over a person's outline or script: the confirmed regeneration (owner decision,
    # 2026-12-31). Only used when the engine reports edited files; never defaulted.
    confirm_replace_edits: bool = False


class RegenerateFromNotes(FollowUp):
    """Write the outline and script again from the project's source notes (``draft
    --from-stage outline``), at the revision the person saw. ``confirm_replace_edits`` is
    required when a person wrote or edited the outline or script."""

    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirm_replace_edits: bool = False
