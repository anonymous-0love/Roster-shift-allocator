"""FMGE intern + rotation API endpoints."""
from datetime import date
from typing import Optional
from fastapi import APIRouter, File, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.dependencies import DBSession
from app.core.auth_deps import CurrentUser
from app.core.exceptions import ValidationException
from app.services.intern_service import InternService

router = APIRouter()


class RotationCreate(BaseModel):
    department_id: int
    start_date: date
    end_date: date
    notes: str = ""
    allow_override: bool = False
    source: str = Field("manual", pattern="^(manual|csv|generated)$")


class RotationUpdate(BaseModel):
    department_id: Optional[int] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    notes: Optional[str] = None
    allow_override: bool = False


class EligibilityCheck(BaseModel):
    department_id: int


class GenerateRequest(BaseModel):
    mode: str = Field("next", pattern="^(next|year)$")
    block_days: int = Field(30, ge=1, le=365)


def _rot_out(rot) -> dict:
    return {
        "id": rot.id,
        "employee_id": rot.employee_id,
        "department_id": rot.department_id,
        "department_name": rot.department.name if rot.department else None,
        "start_date": rot.start_date.isoformat(),
        "end_date": rot.end_date.isoformat(),
        "source": rot.source,
        "is_override": rot.is_override,
        "notes": rot.notes or "",
    }


def _intern_out(emp, rotations: list) -> dict:
    return {
        "id": emp.id,
        "name": emp.name,
        "email": emp.email,
        "role": emp.role,
        "roster_type": emp.roster_type,
        "intern_start_date": emp.intern_start_date.isoformat() if emp.intern_start_date else None,
        "intern_end_date": emp.intern_end_date.isoformat() if emp.intern_end_date else None,
        "rotation_count": len(rotations),
        "departments_covered": sorted({r.department_id for r in rotations}),
    }


# ── Listing ────────────────────────────────────────────────────────────────

@router.get("/")
def list_interns(
    db: DBSession,
    current_user: CurrentUser,
    roster_type: Optional[str] = Query(None),
):
    """List all FMGE interns belonging to the current user."""
    svc = InternService(db, current_user.id)
    interns = svc.list_interns(roster_type=roster_type)
    out = []
    for emp in interns:
        rotations = svc.list_rotations(emp.id)
        out.append(_intern_out(emp, rotations))
    return out


@router.get("/{employee_id}/rotations")
def list_rotations(employee_id: int, db: DBSession, current_user: CurrentUser):
    svc = InternService(db, current_user.id)
    rotations = svc.list_rotations(employee_id)
    return [_rot_out(r) for r in rotations]


# ── Eligibility ────────────────────────────────────────────────────────────

@router.post("/{employee_id}/rotations/check")
def check_eligibility(
    employee_id: int,
    payload: EligibilityCheck,
    db: DBSession,
    current_user: CurrentUser,
):
    """Returns whether this intern can be assigned to this department without
    repeating it within their FMGE year. Used by the UI to warn before saving.
    """
    svc = InternService(db, current_user.id)
    conflict = svc.find_conflicting_rotation(employee_id, payload.department_id)
    if conflict is None:
        return {"eligible": True, "conflict": None}
    return {
        "eligible": False,
        "conflict": _rot_out(conflict),
    }


# ── Create / update / delete ───────────────────────────────────────────────

@router.post("/{employee_id}/rotations", status_code=201)
def create_rotation(
    employee_id: int,
    payload: RotationCreate,
    db: DBSession,
    current_user: CurrentUser,
):
    svc = InternService(db, current_user.id)
    rot = svc.create_rotation(
        employee_id=employee_id,
        department_id=payload.department_id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        source=payload.source,
        notes=payload.notes,
        allow_override=payload.allow_override,
    )
    return _rot_out(rot)


@router.put("/rotations/{rotation_id}")
def update_rotation(
    rotation_id: int,
    payload: RotationUpdate,
    db: DBSession,
    current_user: CurrentUser,
):
    svc = InternService(db, current_user.id)
    data = payload.model_dump(exclude={"allow_override"}, exclude_none=True)
    rot = svc.update_rotation(rotation_id, data, allow_override=payload.allow_override)
    return _rot_out(rot)


@router.delete("/rotations/{rotation_id}", status_code=204)
def delete_rotation(rotation_id: int, db: DBSession, current_user: CurrentUser):
    InternService(db, current_user.id).delete_rotation(rotation_id)


@router.get("/rotations/calendar")
def list_rotations_calendar(
    db: DBSession,
    current_user: CurrentUser,
    roster_type: Optional[str] = Query(None),
    start_date: date = Query(...),
    end_date: date = Query(...),
):
    """All rotations across all FMGE interns overlapping the date range.
    Used by the schedule calendar to render intern blocks alongside daily shifts.
    """
    svc = InternService(db, current_user.id)
    rotations = svc.list_rotations_in_range(
        start_date=start_date, end_date=end_date, roster_type=roster_type,
    )
    return [
        {
            **_rot_out(r),
            "intern_name": r.employee.name if r.employee else None,
        }
        for r in rotations
    ]


@router.get("/rotations/import/template")
def download_csv_template():
    """Return a CSV template the user can edit and re-upload."""
    return Response(
        content=InternService.CSV_TEMPLATE,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="intern_rotations_template.csv"'},
    )


@router.post("/rotations/import")
async def import_rotations_csv(
    db: DBSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
):
    """Bulk-import rotations from a CSV file. See template for the schema."""
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise ValidationException("Upload a .csv file.")
    raw = await file.read()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValidationException("CSV must be UTF-8 encoded.")

    svc = InternService(db, current_user.id)
    result = svc.import_rotations_csv(text)
    return {
        "imported_count": len(result["imported"]),
        "overridden_count": len(result["overridden"]),
        "skipped_count": len(result["skipped"]),
        "imported": [_rot_out(r) for r in result["imported"]],
        "overridden": result["overridden"],
        "skipped": result["skipped"],
    }


@router.post("/{employee_id}/rotations/generate")
def generate_rotations(
    employee_id: int,
    payload: GenerateRequest,
    db: DBSession,
    current_user: CurrentUser,
):
    """Auto-fill the intern's empty rotation blocks.

    mode='next' assigns one department (earliest empty block);
    mode='year' fills every empty block remaining in the FMGE year.
    Returns the newly-created rotations and any blocks that couldn't be filled.
    """
    svc = InternService(db, current_user.id)
    result = svc.generate_rotations(
        employee_id=employee_id,
        mode=payload.mode,
        block_days=payload.block_days,
    )
    return {
        "created": [_rot_out(r) for r in result["created"]],
        "unfilled": result["unfilled"],
    }
