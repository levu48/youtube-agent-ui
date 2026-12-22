"""Request bodies of the production API (M6 UI-A and UI-B). Strict: unknown fields are refused.

Render settings are never request fields (decision 2). A release build either builds the
release candidate (``publish`` false) or publishes the approved one (``publish`` true,
decision 5); both are ``resume --through package --mode release``, and the backend checks the
engine's G4 status for the one asked for. G4 itself is ``ReviewRequest`` (engine P2)."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas import HEX64


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class BuildRequest(_Strict):
    """``resume --through package --mode M --expect-revision R --json [--chapters]``
    (``/plan`` adds ``--dry-run``). ``publish`` (release only): publish the candidate G4
    approved. When the approval (the decision the engine will act on) is of the current
    candidate manifest, that manifest's chapters setting is used (the request's is ignored);
    when it is of another candidate, ``chapters`` chooses the setting the rebuild uses (the
    engine publishes only the approved candidate)."""

    mode: Literal["preview", "release"]
    expected_revision: Annotated[str, Field(pattern=HEX64)]
    chapters: bool = False
    publish: bool = False

    @model_validator(mode="after")
    def _publish_is_release(self) -> BuildRequest:
        if self.publish and self.mode != "release":
            raise ValueError("publish applies to the release mode only")
        return self


ChecklistItem = Annotated[str, Field(max_length=500)]


class ReviewRequest(_Strict):
    """``production-review --json --expect-revision R --expect-candidate C --reviewer N
    --decision D [--comment T] [--confirm-checklist]`` (engine P2, decision 4).
    ``confirmed_checklist``: the items the reviewer ticked; approving needs exactly the
    engine's checklist, as the state the dialog was opened from reported it;
    ``shown_checklist``: that checklist, as the dialog showed it."""

    expected_revision: Annotated[str, Field(pattern=HEX64)]
    expected_candidate: Annotated[str, Field(pattern=HEX64)]
    decision: Literal["approve", "reject"]
    reviewer: Annotated[str, Field(min_length=1, max_length=200)]
    comment: Annotated[str | None, Field(max_length=4000)] = None
    confirmed_checklist: Annotated[list[ChecklistItem], Field(max_length=20)] = []
    # The checklist the dialog showed (optional): tells a changed engine checklist from an
    # incomplete confirmation.
    shown_checklist: Annotated[list[ChecklistItem] | None, Field(max_length=20)] = None
