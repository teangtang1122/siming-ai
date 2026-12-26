"""Startup recovery for interrupted context index rebuild jobs."""
from __future__ import annotations

from sqlalchemy.orm import Session

from ..database.models import ContextRebuildJob, ContextRebuildProject
from .context_orchestrator import ContextOrchestrator


def mark_interrupted_context_rebuilds(db: Session) -> int:
    """Requeue context rebuild jobs interrupted by process shutdown/crash."""
    stuck_jobs = (
        db.query(ContextRebuildJob)
        .filter(ContextRebuildJob.status == "running")
        .all()
    )
    if not stuck_jobs:
        return 0
    orchestrator = ContextOrchestrator(db)
    for job in stuck_jobs:
        stuck_projects = (
            db.query(ContextRebuildProject)
            .filter(
                ContextRebuildProject.job_id == job.id,
                ContextRebuildProject.status == "running",
            )
            .all()
        )
        for row in stuck_projects:
            row.status = "queued"
            row.started_at = None
        job.status = "queued"
        job.started_at = None
        orchestrator._sync_rebuild_operation(job, message="检测到中断的索引重建任务，已重新排队")
    db.flush()
    return len(stuck_jobs)
