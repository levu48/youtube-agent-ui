"""Durable background jobs for engine commands.

* A job row is persisted (``queued``) before any process is spawned.
* One active (queued or running) job per project; a global concurrency limit (default 1);
  extra jobs wait with an explicit ``queued`` status, FIFO.
* Every lifecycle transition and every output line is persisted as a ``job_events`` row
  whose integer id is the SSE event id, so clients can replay with ``Last-Event-ID``.
* Cancellation signals only the tracked process group: SIGINT (the engine handles it and
  exits 130), then SIGTERM, then SIGKILL after grace periods.
* On startup, jobs left ``queued``/``running`` by a previous backend become ``interrupted``.
  Success is never inferred from a dead PID.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import signal
import subprocess
import uuid
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.db import Database, utcnow
from app.engine import commands
from app.engine.errors import classify, engine_error_line, redact
from app.engine.process import (
    FAST_STEPS,
    group_alive,
    signal_group,
    terminate_group,
    wait_exit,
)
from app.engine.runner import EngineCLI, EngineUnavailable
from app.errors import ApiError
from app.schemas import TERMINAL_STATUSES, JobDetail, JobEventOut, JobOut

log = logging.getLogger("ytagent_ui.jobs")

MAX_LOG_EVENTS = 5000
MAX_LINE = 8000
EVENT_PAGE = 1000
_ACTIVE = ("queued", "running")
ARCHIVED_MESSAGE = "This project is archived and read-only. Unarchive it first."


SUCCESS_MESSAGES = {
    "draft": "Draft generation finished",
    "research-plan": "Claim inventory prepared",
    "research-collect": "Source collection finished",
    "research-add-url": "Source added",
    "visuals-plan": "Visual plan written",
    "visuals-acquire": "Image search finished",
    "visuals-slide": "Slide drafted: review or edit its text",
    "narrate": "Narration finished",
    "production-build": "Preview build finished",
    "production-candidate": "Release candidate built",
    "production-publish": "Final package published",
}

# Job types whose exit 16 is a refusal, not a gate report: ``resume`` exits 16 when a blocker
# stopped it before building anything (engine P1, ``production_blocked``).
GATE_IS_FAILURE = {"production-build", "production-candidate", "production-publish"}
BUILD_JOBS = GATE_IS_FAILURE
RELEASE_JOBS = {
    "production-candidate": "The engine stopped at or before the release candidate. Nothing "
    "was published. A candidate may have been built: see the release section and the log for "
    "the engine's findings.",
    "production-publish": "The engine stopped before publishing, so nothing was published "
    "(output/ is unchanged). See the log and the release section for its findings.",
}
# A release candidate build stops at the package stage, exit 16 (engine P1/P2), when G4 is not
# approved for the candidate it built: the candidate exists and waits for the final review.
G4_WAITING = {
    "needs_final_review": "Release candidate built: it needs the final review (G4) before it "
    "can be published",
    # The engine reports a rejection before it compares candidates (orchestrator.py, P2), so
    # this is also the code for a new candidate built after a rejection: never claim which.
    "final_review_rejected": "Release candidate built: the final review's current decision is "
    "a rejection, so the engine holds the release until a new review. Watch this candidate and "
    "review it",
    "final_review_stale": "Release candidate built: it needs a new final review (G4), because "
    "the earlier review was for another candidate",
}
MEDIA_STAGES = ("narration", "render", "captions", "composite", "package")

# research-add-url outcomes (engine research/fetch.py) for a page that was not saved, in words.
NOT_SAVED = {
    "too_large": "the page is larger than the engine's size limit",
    "robots_disallowed": "the site's robots.txt does not allow it",
    "bad_mime": "it is not an HTML page",
    "no_text": "the page has no readable text",
    "fetch_error": "the request failed",
    "host_not_allowed": "its host was not confirmed",
    "metadata_only": "only its metadata was recorded",
    "url_refused": "the URL was refused",
}


def _success(job_type: str, stdout: list[str]) -> tuple[str, str | None, str | None]:
    """(message, error_message, error_code) for a job the engine finished (exit 0). An added
    URL whose page was not saved is reported as such, from the engine's own ``--json`` result
    (no ``snapshot_id``, with its ``outcome`` and ``detail``), never as a plain success."""
    message = SUCCESS_MESSAGES.get(job_type, "Finished")
    if job_type == "narrate":
        return _narrate_success(stdout, message)
    if job_type in BUILD_JOBS:
        return _build_success(job_type, stdout, message)
    if job_type != "research-add-url":
        return message, None, None
    doc = _json_result(stdout)
    if doc is None:
        return message, None, None
    outcome = str(doc.get("outcome") or "")
    if doc.get("snapshot_id"):
        return "Source added and its page saved", None, None
    if outcome == "queued":
        return "Source added to the queue (not fetched yet)", None, None
    why = NOT_SAVED.get(outcome, f"the engine reported {outcome or 'no snapshot'}")
    detail = redact(str(doc.get("detail") or ""))[:300] or None
    return f"Source recorded, but its page was not saved: {why}", detail, "page_not_saved"


def _narrate_success(stdout: list[str], fallback: str) -> tuple[str, str | None, str | None]:
    """The engine's own counts (D-125). A result whose state could not be read again after
    the commit (``refresh_required``) is still a success; the studio reloads it."""
    doc = _json_result(stdout)
    if doc is None:
        return fallback, None, None
    generated, cached = int(doc.get("generated") or 0), int(doc.get("cached") or 0)
    if doc.get("status") == "already_current":
        message = f"Narration already current ({cached} scene(s) reused)"
    else:
        message = f"Narration published: {generated} scene(s) generated, {cached} reused"
    if doc.get("refresh_required"):
        return message, "Published; reload the studio to read the new state.", None
    return message, None, None


def _build_success(
    job_type: str, stdout: list[str], fallback: str
) -> tuple[str, str | None, str | None]:
    """The engine's own account of a ``resume --through package`` run (engine P1): the stages
    it ran and reused, or that everything was already current."""
    doc = _json_result(stdout)
    if doc is None:
        return fallback, None, None
    stages = doc.get("stages") if isinstance(doc.get("stages"), dict) else {}
    reused_all = doc.get("reused") if isinstance(doc.get("reused"), list) else []
    media = [k for k in MEDIA_STAGES if k in stages]  # the build's own stages, not the gates
    reused = [k for k in media if k in reused_all]
    ran = [k for k in media if k not in reused_all]
    status, stopped = doc.get("status"), doc.get("stopped_at")
    if status != "completed" or stopped:
        where = f" at {str(stopped)[:40]}" if stopped else ""
        return f"Build ended{where} (engine status: {str(status)[:40]})", None, None
    if job_type == "production-candidate":  # G4 approved what it rebuilt (refused up front)
        msg = "The engine rebuilt the approved candidate and published the final package"
        return msg, None, None
    if job_type == "production-publish":
        if doc.get("already_current"):
            msg = "Final package already published for this candidate: nothing changed"
            return msg, None, None
        video = "output/video.mp4" in (doc.get("deliverables") or {})
        where = ": output/video.mp4 and its files" if video else ""
        return f"Final package published{where}", None, None
    if doc.get("already_current"):
        return f"Preview already current ({len(reused)} stage(s) reused)", None, None
    return f"Preview built: {len(ran)} stage(s) run, {len(reused)} reused", None, None


def _g4_stop(job_type: str, rc: int, stdout: list[str]) -> str | None:
    """The G4 code of a release run that stopped only because G4 does not approve the
    candidate it built (exit 16, ``production_blocked`` whose every blocker is one G4 code),
    else None."""
    if job_type not in ("production-candidate", "production-publish") or rc != 16:
        return None
    err = _json_error(stdout)
    if not err or err.get("code") != "production_blocked":
        return None
    details = err.get("details") if isinstance(err.get("details"), dict) else {}
    findings = details.get("findings") if isinstance(details.get("findings"), list) else []
    blockers = [f for f in findings if isinstance(f, dict) and f.get("severity") == "blocker"]
    codes = {f.get("code") for f in blockers}
    if len(codes) != 1 or not codes <= set(G4_WAITING):
        return None
    return codes.pop()


def _g4_waiting(job_type: str, rc: int, stdout: list[str]) -> str | None:
    """A candidate build that stopped for G4: the candidate is built and waits for the final
    review (a success), in the engine's terms; else None."""
    if job_type != "production-candidate":
        return None
    code = _g4_stop(job_type, rc, stdout)
    return G4_WAITING[code] if code else None


# Publishing rebuilds what is needed and publishes only the very candidate G4 approved
# (engine P2: the package stage judges G4 on the candidate the run built or reused). When G4
# does not approve that candidate, the run stops there with nothing published; why, by code.
PUBLISH_NEEDS_REVIEW = {
    "final_review_stale": "Nothing was published: the candidate this run built or reused is "
    "not the one the final review approved. It needs the final review (G4) before it can be "
    "published",
    "final_review_rejected": "Nothing was published: the final review's current decision is a "
    "rejection",
    "needs_final_review": "Nothing was published: the candidate has no final review (G4) yet",
}
# The engine refuses a release run whose inputs moved under it, exit 9 ``concurrency``, in two
# places (orchestrator.py, P2): "release inputs changed while the candidate was checked" (after
# G4 approves the candidate the run wrote, when the previous manifest bound chapters files that
# this one drops or binds with other bytes: e.g. the way back to an approved candidate without
# chapters, or to its narration settings) and "... while the package was being prepared";
# nothing is published either way.
RELEASE_INPUTS_MOVED = "release inputs changed while"
RELEASE_RETRY = {
    "production-candidate": "The engine reports that the release inputs changed during the "
    "run, so it stopped. Nothing was published. Run the build again.",
    "production-publish": "The engine reports that the release inputs changed during the run, "
    "so nothing was published (output/ is unchanged). Publish again; if the approval or the "
    "candidate changed, it needs a new review first.",
}


# A failed engine command that answered with the ``--json`` error envelope: its code is more
# precise than the exit code (exit 9 covers a revision change as well as a busy project).
ENGINE_JSON_ERRORS = {
    "revision_mismatch": "The project changed since you loaded it (another action, the CLI or "
    "a job). Nothing was recorded. Reload, then try again.",
    "preview_mismatch": "What this search would contact changed since you confirmed it. "
    "Nothing was contacted. Check again and confirm the new list.",
    "recovery_required": "An interrupted engine publication must be recovered in the CLI "
    "first. Nothing was done.",
    "partial_acquire_failure": "Some image requests failed; the scenes that completed were "
    "recorded.",
    "g1_not_current": "The draft approval (G1) is not current. Approve the draft again first.",
    "catalog_untrusted": "The candidate catalogue was changed outside the engine, so nothing "
    "in it is trusted until a search rebuilds it.",
    # narration (D-125)
    "narration_superseded": "The draft or its visuals changed while narrating, so nothing was "
    "published. The completed audio is kept and reused next time.",
    "audio_modified": "Audio generated earlier was changed by hand; it is kept and never "
    "replaced from the browser. Resolve it in the CLI.",
    "voice_not_installed": "The chosen voice is not installed. Nothing was narrated.",
    "provider_unavailable": "The local voice engine (Piper) is not installed. Nothing was "
    "narrated.",
    "ffmpeg_missing": "ffmpeg is not installed. Nothing was narrated.",
    "tts_failed": "Some scenes could not be narrated, so nothing was published. Completed "
    "scenes are cached and reused next time.",
    # production (engine P1)
    "production_blocked": "The engine found a blocker before building anything. Nothing was "
    "built; see the log for what to fix.",
    "settings_changed": "The narration settings changed while the engine was reading them. "
    "Nothing was built. Reload, then try again.",
    "concurrency": "Another engine run is using this project. Nothing was built; try again "
    "when it has finished.",
}


@dataclass
class Event:
    id: int
    job_id: str
    type: str
    data: dict[str, Any]
    created_at: str

    def out(self) -> JobEventOut:
        return JobEventOut(id=self.id, type=self.type, data=self.data, created_at=self.created_at)


class JobManager:
    def __init__(
        self,
        db: Database,
        cli: EngineCLI,
        *,
        logs_dir: Path,
        max_concurrent: int = 1,
        cancel_grace: float = 10.0,
        on_finished=None,
    ) -> None:
        self.db = db
        self.cli = cli
        self.logs_dir = logs_dir
        self.max_concurrent = max_concurrent
        self.cancel_grace = cancel_grace
        self.on_finished = on_finished
        self._procs: dict[str, asyncio.subprocess.Process] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._terminators: dict[str, asyncio.Task] = {}
        self._subs: dict[str, set[asyncio.Queue]] = defaultdict(set)
        self._wake = asyncio.Event()
        self._worker: asyncio.Task | None = None
        self._stopping = False
        # Projects held by a short engine mutation (e.g. draft-approve) outside the job queue.
        self._reserved: set[str] = set()

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.reconcile()
        self._worker = asyncio.create_task(self._loop(), name="job-worker")
        self._wake.set()

    async def stop(self, timeout: float = 15.0) -> None:
        """Interrupt running engine processes and wait briefly for them to exit."""
        self._stopping = True
        if self._worker:
            self._worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._worker
        for job_id, proc in list(self._procs.items()):
            self._terminate(job_id, proc, grace=min(self.cancel_grace, 5.0))
        tasks = list(self._tasks.values())
        if tasks:
            await asyncio.wait(tasks, timeout=timeout)

    def reconcile(self) -> int:
        """Mark jobs orphaned by a previous backend run as interrupted."""
        rows = self.db.query(
            "SELECT * FROM jobs WHERE status IN ('queued', 'running') ORDER BY created_at"
        )
        for row in rows:
            if row["status"] == "queued":
                msg = "The backend restarted before this job started. Start it again if needed."
            else:
                msg = "The backend restarted while this job was running; its outcome is unknown."
                if row["pid"] and _process_matches(row["pid"], row["process_started"]):
                    signal_group(row["pid"], signal.SIGINT)
                    msg = (
                        "The backend restarted while this job was running; the engine process "
                        "was interrupted. Run the draft again to let the engine recover."
                    )
            with self.db.tx() as c:
                c.execute(
                    "UPDATE jobs SET status='interrupted', finished_at=?, message=?, "
                    "error_code='interrupted' WHERE id=? AND status IN ('queued','running')",
                    (utcnow(), msg, row["id"]),
                )
            self._emit(
                row["id"],
                "completed",
                {"status": "interrupted", "message": msg, "exit_code": row["exit_code"]},
            )
        return len(rows)

    # ------------------------------------------------------------------ submit / query

    def submit(self, project_id: str, job_type: str, args: list[str], meta: dict) -> JobOut:
        commands.assert_allowlisted(args)
        if project_id in self._reserved:
            raise ApiError(
                409,
                "project_busy",
                "Another action on this project is in progress. Try again in a moment.",
            )
        job_id = str(uuid.uuid4())
        now = utcnow()
        payload = json.dumps({"args": args, **meta})
        with self.db.tx() as c:
            archived = c.execute(
                "SELECT archived_at FROM projects WHERE id=?", (project_id,)
            ).fetchone()
            if archived and archived["archived_at"]:
                raise ApiError(409, "project_archived", ARCHIVED_MESSAGE)
            active = c.execute(
                "SELECT id FROM jobs WHERE project_id=? AND status IN ('queued','running')",
                (project_id,),
            ).fetchone()
            if active:
                raise ApiError(
                    409,
                    "job_conflict",
                    "This project already has a queued or running job.",
                    {"job_id": active["id"]},
                )
            c.execute(
                "INSERT INTO jobs(id, project_id, job_type, status, command_args_json, "
                "created_at, message, log_path) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)",
                (
                    job_id,
                    project_id,
                    job_type,
                    payload,
                    now,
                    "Waiting to start",
                    str(self.logs_dir / f"{job_id}.log"),
                ),
            )
        self._emit(job_id, "status", {"status": "queued", "message": "Waiting to start"})
        self._wake.set()
        return self.get(job_id)

    @contextmanager
    def exclusive(self, project_id: str, *, allow_archived: bool = False) -> Iterator[None]:
        """Hold a project for a short engine mutation: refused while a job is queued or
        running, and no job can be submitted until it is released. (The engine's own lock
        still guards against CLI runs outside the UI.)"""
        if project_id in self._reserved:
            raise ApiError(409, "project_busy", "Another action on this project is in progress.")
        active = self.active_for(project_id)
        if active:
            raise ApiError(
                409,
                "job_conflict",
                "A job is queued or running for this project. Wait for it to finish.",
                {"job_id": active.id},
            )
        self._reserved.add(project_id)
        try:
            # Checked again under the reservation: an archive that landed while this request
            # was being received (an upload, a pre-check) must still stop the write.
            if not allow_archived:
                row = self.db.query_one(
                    "SELECT archived_at FROM projects WHERE id=?", (project_id,)
                )
                if row and row["archived_at"]:
                    raise ApiError(409, "project_archived", ARCHIVED_MESSAGE)
            yield
        finally:
            self._reserved.discard(project_id)

    def _row(self, job_id: str):
        try:
            uuid.UUID(job_id)
        except (ValueError, TypeError):
            raise ApiError(404, "job_not_found", "Unknown job.") from None
        row = self.db.query_one("SELECT * FROM jobs WHERE id=?", (job_id,))
        if row is None:
            raise ApiError(404, "job_not_found", "Unknown job.")
        return row

    def get(self, job_id: str) -> JobOut:
        return _job_out(self._row(job_id))

    def detail(self, job_id: str, limit: int = 200) -> JobDetail:
        job = self.get(job_id)
        rows = self.db.query(
            "SELECT * FROM (SELECT * FROM job_events WHERE job_id=? ORDER BY id DESC LIMIT ?) "
            "ORDER BY id",
            (job_id, limit + 1),
        )
        truncated = len(rows) > limit
        events = [_event(r).out() for r in rows[-limit:]]
        return JobDetail(**job.model_dump(), events=events, events_truncated=truncated)

    def list(self, *, project_id: str | None = None, limit: int = 20) -> list[JobOut]:
        if project_id:
            rows = self.db.query(
                "SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT ?",
                (project_id, limit),
            )
        else:
            rows = self.db.query("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,))
        return [_job_out(r) for r in rows]

    def active_for(self, project_id: str) -> JobOut | None:
        row = self.db.query_one(
            "SELECT * FROM jobs WHERE project_id=? AND status IN ('queued','running') "
            "ORDER BY created_at DESC LIMIT 1",
            (project_id,),
        )
        return _job_out(row) if row else None

    def last_activity(self, project_id: str) -> str | None:
        row = self.db.query_one(
            "SELECT MAX(COALESCE(finished_at, started_at, created_at)) AS t FROM jobs "
            "WHERE project_id=?",
            (project_id,),
        )
        return row["t"] if row else None

    def events_after(self, job_id: str, after: int, limit: int = EVENT_PAGE) -> list[Event]:
        rows = self.db.query(
            "SELECT * FROM job_events WHERE job_id=? AND id>? ORDER BY id LIMIT ?",
            (job_id, after, limit),
        )
        return [_event(r) for r in rows]

    # ------------------------------------------------------------------ subscriptions

    def subscribe(self, job_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=2000)
        self._subs[job_id].add(q)
        return q

    def unsubscribe(self, job_id: str, q: asyncio.Queue) -> None:
        subs = self._subs.get(job_id)
        if subs is not None:
            subs.discard(q)
            if not subs:
                self._subs.pop(job_id, None)

    def _emit(self, job_id: str, event_type: str, data: dict[str, Any]) -> Event:
        now = utcnow()
        with self.db.tx() as c:
            cur = c.execute(
                "INSERT INTO job_events(job_id, event_type, payload_json, created_at) "
                "VALUES (?, ?, ?, ?)",
                (job_id, event_type, json.dumps(data, ensure_ascii=False), now),
            )
            ev = Event(int(cur.lastrowid), job_id, event_type, data, now)
        for q in list(self._subs.get(job_id, ())):
            try:
                q.put_nowait(ev)
            except asyncio.QueueFull:
                # Slow consumer: drop it; the SSE stream re-reads from the database.
                self.unsubscribe(job_id, q)
        return ev

    # ------------------------------------------------------------------ cancel

    async def cancel(self, job_id: str) -> JobOut:
        row = self._row(job_id)
        if row["status"] in TERMINAL_STATUSES:
            raise ApiError(409, "job_finished", f"The job has already {row['status']}.")
        if row["status"] == "queued":
            with self.db.tx() as c:
                cur = c.execute(
                    "UPDATE jobs SET status='cancelled', finished_at=?, cancel_requested=1, "
                    "message='Cancelled before it started' WHERE id=? AND status='queued'",
                    (utcnow(), job_id),
                )
                changed = cur.rowcount
            if changed:
                self._emit(
                    job_id,
                    "completed",
                    {
                        "status": "cancelled",
                        "exit_code": None,
                        "message": "Cancelled before it started",
                    },
                )
                return self.get(job_id)
            row = self._row(job_id)  # it started meanwhile; fall through
        if not row["cancel_requested"]:
            with self.db.tx() as c:
                c.execute("UPDATE jobs SET cancel_requested=1 WHERE id=?", (job_id,))
            self._emit(job_id, "cancel_requested", {"message": "Stopping the engine process…"})
        proc = self._procs.get(job_id)
        if proc is not None:
            self._terminate(job_id, proc, grace=self.cancel_grace)
        return self.get(job_id)

    def _terminate(self, job_id: str, proc: asyncio.subprocess.Process, *, grace: float) -> None:
        if job_id in self._terminators:
            return
        self._terminators[job_id] = asyncio.create_task(self._escalate(proc, grace))

    async def _escalate(self, proc: asyncio.subprocess.Process, grace: float) -> None:
        # Signal the whole process group (launcher and descendants) until it is empty.
        steps = ((signal.SIGINT, grace), (signal.SIGTERM, 5.0), (signal.SIGKILL, 5.0))
        await terminate_group(proc, steps)

    # ------------------------------------------------------------------ worker

    async def _loop(self) -> None:
        while not self._stopping:
            await self._wake.wait()
            self._wake.clear()
            while len(self._tasks) < self.max_concurrent and not self._stopping:
                row = self._claim_next()
                if row is None:
                    break
                task = asyncio.create_task(self._run(row), name=f"job-{row['id']}")
                self._tasks[row["id"]] = task
                task.add_done_callback(lambda _t, jid=row["id"]: self._done(jid))

    def _done(self, job_id: str) -> None:
        self._tasks.pop(job_id, None)
        self._procs.pop(job_id, None)
        self._terminators.pop(job_id, None)
        self._wake.set()

    def _claim_next(self):
        with self.db.tx() as c:
            row = c.execute(
                "SELECT * FROM jobs WHERE status='queued' AND project_id NOT IN "
                "(SELECT project_id FROM jobs WHERE status='running') "
                "ORDER BY created_at LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            c.execute(
                "UPDATE jobs SET status='running', started_at=?, message=? WHERE id=?",
                (utcnow(), "Starting the engine", row["id"]),
            )
        self._emit(row["id"], "status", {"status": "running", "message": "Starting the engine"})
        return self.db.query_one("SELECT * FROM jobs WHERE id=?", (row["id"],))

    async def _run(self, row) -> None:
        job_id = row["id"]
        args = json.loads(row["command_args_json"])["args"]
        log_path = Path(row["log_path"])
        try:
            proc = await self.cli.spawn(args)
        except (EngineUnavailable, commands.ArgumentError) as exc:
            self._finish(
                job_id,
                "failed",
                None,
                "The engine could not be started.",
                redact(str(exc)),
                "engine_unavailable",
            )
            return
        self._procs[job_id] = proc
        started = await _process_start(proc.pid)
        with self.db.tx() as c:
            c.execute(
                "UPDATE jobs SET pid=?, process_started=?, message=? WHERE id=?",
                (proc.pid, started, "Engine running", job_id),
            )
        self._emit(
            job_id, "status", {"status": "running", "message": "Engine running", "pid": proc.pid}
        )
        if self._row(job_id)["cancel_requested"]:
            self._terminate(job_id, proc, grace=self.cancel_grace)

        counter = {"n": 0, "truncated": False}
        stderr_tail: list[str] = []
        stdout_tail: list[str] = []
        with open(log_path, "a", encoding="utf-8") as logf:
            pumps = asyncio.gather(
                self._pump(job_id, proc.stdout, "stdout", logf, counter, stdout_tail),
                self._pump(job_id, proc.stderr, "stderr", logf, counter, stderr_tail),
            )
            rc = await wait_exit(proc)
            # The launcher has exited. A descendant that is still alive could hold the output
            # pipes open (and keep writing engine files): make sure the whole group is gone.
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(asyncio.shield(pumps), timeout=2.0)
            terminator = self._terminators.get(job_id)
            if terminator is not None:
                await terminator
            if group_alive(proc.pid):
                logf.write(f"{utcnow()} [ui] stopping engine processes left after exit\n")
                await terminate_group(proc, FAST_STEPS)
            await pumps
            logf.write(f"{utcnow()} [exit] {rc}\n")

        cancel_requested = bool(self._row(job_id)["cancel_requested"])
        cls = classify(rc)
        engine_msg = engine_error_line("\n".join(stderr_tail))
        if rc == 0:
            message, err, code = _success(row["job_type"], stdout_tail)
            status = "succeeded"
        elif cancel_requested:
            status, message, err, code = "cancelled", "Cancelled by user", None, "cancelled"
        elif (waiting := _g4_waiting(row["job_type"], rc, stdout_tail)) is not None:
            status, message, err, code = "succeeded", waiting, None, "awaiting_final_review"
        elif row["job_type"] == "production-publish" and (
            g4 := _g4_stop(row["job_type"], rc, stdout_tail)
        ):
            message = PUBLISH_NEEDS_REVIEW[g4]
            status, err, code = "failed", None, "needs_new_review"
        elif cls.expected_gate and row["job_type"] not in GATE_IS_FAILURE:
            status, message, err, code = "succeeded", cls.summary, engine_msg, cls.code
        elif rc in (130, 143) or rc < 0:  # 143: resume's SIGTERM handler (engine P1)
            status = "interrupted"
            message = "The engine process was interrupted"
            if self._stopping:
                message = "Interrupted because the backend stopped"
            err, code = engine_msg, "interrupted"
        else:
            status, message, err, code = "failed", cls.summary, engine_msg, cls.code
            jcode = _json_error_code(stdout_tail)
            if jcode is None and rc == 16 and row["job_type"] in GATE_IS_FAILURE:
                # A long refusal (``--json`` is indented) can lose its first line from the
                # kept stdout tail; exit 16 from resume is always production_blocked (P1).
                jcode = "production_blocked"
            if jcode in ENGINE_JSON_ERRORS:
                message, code = ENGINE_JSON_ERRORS[jcode], jcode
            if jcode == "production_blocked" and row["job_type"] in RELEASE_JOBS:
                # A release run can stop late (the package stage, G4): stages may have run.
                message = RELEASE_JOBS[row["job_type"]]
            if jcode == "concurrency" and row["job_type"] in RELEASE_RETRY:
                je = _json_error(stdout_tail) or {}
                if RELEASE_INPUTS_MOVED in str(je.get("message") or ""):
                    message, code = RELEASE_RETRY[row["job_type"]], "release_inputs_moved"
        self._finish(job_id, status, rc, message, err, code)

    async def _pump(self, job_id, stream, name, logf, counter, tail) -> None:
        while True:
            try:
                raw = await stream.readline()
            except ValueError:
                raw = b"[output line too long; truncated]\n"
            if not raw:
                return
            text = redact(raw.decode("utf-8", "replace").rstrip("\r\n"), limit=MAX_LINE)
            ts = utcnow()
            logf.write(f"{ts} [{name}] {text}\n")
            logf.flush()
            if tail is not None:
                tail.append(text)
                del tail[: -(400 if name == "stdout" else 50)]
            counter["n"] += 1
            if counter["n"] <= MAX_LOG_EVENTS:
                self._emit(
                    job_id,
                    "log",
                    {"sequence": counter["n"], "stream": name, "message": text, "ts": ts},
                )
            elif not counter["truncated"]:
                counter["truncated"] = True
                self._emit(
                    job_id,
                    "log_truncated",
                    {"message": f"More than {MAX_LOG_EVENTS} lines; see the log file."},
                )

    def _finish(self, job_id, status, rc, message, err, code) -> None:
        with self.db.tx() as c:
            c.execute(
                "UPDATE jobs SET status=?, exit_code=?, finished_at=?, message=?, "
                "error_message=?, error_code=? WHERE id=?",
                (status, rc, utcnow(), message, err, code, job_id),
            )
        self._emit(
            job_id,
            "completed",
            {
                "status": status,
                "exit_code": rc,
                "message": message,
                "error_message": err,
                "error_code": code,
            },
        )
        if self.on_finished:
            try:
                self.on_finished(self._row(job_id)["project_id"])
            except Exception:  # pragma: no cover - callbacks must not break the worker
                log.exception("on_finished callback failed")


# ---------------------------------------------------------------------- helpers


def _json_result(lines: list[str]) -> dict | None:
    """The engine's ``--json`` success result (``ok: true``) at the end of stdout, or None."""
    for i in range(len(lines) - 1, -1, -1):
        if not lines[i].startswith("{"):
            continue
        try:
            doc = json.loads("\n".join(lines[i:]))
        except ValueError:
            continue
        return doc if isinstance(doc, dict) and doc.get("ok") is True else None
    return None


def _json_error(lines: list[str]) -> dict | None:
    """The engine's ``--json`` error envelope (``ok: false``) at the end of stdout."""
    for i in range(len(lines) - 1, -1, -1):
        if not lines[i].startswith("{"):
            continue
        try:
            doc = json.loads("\n".join(lines[i:]))
        except ValueError:
            continue
        err = doc.get("error") if isinstance(doc, dict) and doc.get("ok") is False else None
        return err if isinstance(err, dict) else None
    return None


def _json_error_code(lines: list[str]) -> str | None:
    """The ``error.code`` of the engine's ``--json`` error envelope at the end of stdout."""
    code = (_json_error(lines) or {}).get("code")
    return code if isinstance(code, str) else None


def _job_out(row) -> JobOut:
    meta = json.loads(row["command_args_json"] or "{}")
    return JobOut(
        id=row["id"],
        project_id=row["project_id"],
        type=row["job_type"],
        status=row["status"],
        created_at=row["created_at"],
        started_at=row["started_at"],
        finished_at=row["finished_at"],
        exit_code=row["exit_code"],
        message=row["message"],
        error_message=row["error_message"],
        error_code=row["error_code"],
        cancel_requested=bool(row["cancel_requested"]),
        provider=meta.get("provider"),
        model=meta.get("model"),
        from_stage=meta.get("from_stage"),
    )


def _event(row) -> Event:
    return Event(
        int(row["id"]),
        row["job_id"],
        row["event_type"],
        json.loads(row["payload_json"]),
        row["created_at"],
    )


_PS = "/bin/ps"


def _ps_identity(pid: int) -> str | None:
    try:
        out = subprocess.run(
            [_PS, "-o", "pgid=,lstart=", "-p", str(int(pid))],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    line = out.stdout.strip()
    if not line:
        return None
    pgid, _, start = line.partition(" ")
    if pgid.strip() != str(pid):  # we only ever track process-group leaders
        return None
    return " ".join(start.split())


async def _process_start(pid: int) -> str | None:
    return await asyncio.to_thread(_ps_identity, pid)


def _process_matches(pid: int, recorded: str | None) -> bool:
    """Guard against PID reuse: same pid, still a group leader, same start time."""
    if not recorded:
        return False
    return _ps_identity(pid) == recorded
