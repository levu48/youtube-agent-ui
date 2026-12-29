"""Archived projects are read-only: every state-changing request on one is refused here,
before any route runs, except the requests that unarchive or delete it."""

from __future__ import annotations

import re

from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from app.errors import envelope

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
_PROJECT_PATH = re.compile(r"^/api/v1/projects/([^/]+)(?:/(.*))?$")
# What an archived project still allows (besides reading it).
ALLOWED_ON_ARCHIVED = frozenset({"archive", "unarchive", "delete"})


class ArchiveGuardMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if request.method not in SAFE_METHODS:
            m = _PROJECT_PATH.match(request.url.path)
            if m and (m.group(2) or "") not in ALLOWED_ON_ARCHIVED:
                ctx = getattr(request.app.state, "ctx", None)
                if ctx is not None and ctx.projects.is_archived(m.group(1)):
                    return JSONResponse(
                        envelope(
                            "project_archived",
                            "This project is archived and read-only. Unarchive it first.",
                        ),
                        status_code=409,
                    )
        return await call_next(request)
