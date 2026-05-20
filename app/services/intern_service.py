"""Service layer for FMGE intern rotations."""
import csv
import io
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.employee import Employee
from app.models.department import Department
from app.models.intern_rotation import InternRotation
from app.core.exceptions import NotFoundException, ValidationException
from app.utils.logger import get_logger

logger = get_logger(__name__)


class InternService:
    """CRUD + eligibility checks for InternRotation, scoped per user."""

    def __init__(self, db: Session, user_id: int):
        self.db = db
        self.user_id = user_id

    # ── Helpers ────────────────────────────────────────────────────────────

    def _get_intern(self, employee_id: int) -> Employee:
        emp = (
            self.db.query(Employee)
            .filter(Employee.user_id == self.user_id, Employee.id == employee_id)
            .first()
        )
        if not emp:
            raise NotFoundException("Employee", employee_id)
        if not emp.is_intern:
            raise ValidationException(f"Employee id={employee_id} is not marked as an FMGE intern.")
        if not emp.intern_start_date:
            raise ValidationException(
                f"Intern id={employee_id} has no intern_start_date — set one before adding rotations."
            )
        return emp

    def _get_department(self, department_id: int) -> Department:
        dept = self.db.query(Department).filter(Department.id == department_id).first()
        if not dept:
            raise NotFoundException("Department", department_id)
        return dept

    # ── Eligibility ────────────────────────────────────────────────────────

    def find_conflicting_rotation(
        self,
        employee_id: int,
        department_id: int,
        exclude_rotation_id: Optional[int] = None,
    ) -> Optional[InternRotation]:
        """Return any existing rotation that puts this intern in this department
        within their FMGE year. None means the (intern, department) is eligible.
        """
        intern = self._get_intern(employee_id)
        window_start = intern.intern_start_date
        window_end = intern.intern_end_date  # start + 365d

        q = (
            self.db.query(InternRotation)
            .filter(
                InternRotation.user_id == self.user_id,
                InternRotation.employee_id == employee_id,
                InternRotation.department_id == department_id,
                # Any rotation whose start falls inside the FMGE window
                InternRotation.start_date >= window_start,
                InternRotation.start_date < window_end,
            )
        )
        if exclude_rotation_id is not None:
            q = q.filter(InternRotation.id != exclude_rotation_id)
        return q.first()

    # ── List / get ─────────────────────────────────────────────────────────

    def list_interns(self, roster_type: Optional[str] = None) -> list[Employee]:
        q = (
            self.db.query(Employee)
            .filter(Employee.user_id == self.user_id, Employee.is_intern == True)  # noqa: E712
        )
        if roster_type:
            q = q.filter(Employee.roster_type == roster_type)
        return q.order_by(Employee.name).all()

    def list_rotations(self, employee_id: int) -> list[InternRotation]:
        self._get_intern(employee_id)
        return (
            self.db.query(InternRotation)
            .filter(
                InternRotation.user_id == self.user_id,
                InternRotation.employee_id == employee_id,
            )
            .order_by(InternRotation.start_date)
            .all()
        )

    def list_rotations_in_range(
        self,
        start_date: date,
        end_date: date,
        roster_type: Optional[str] = None,
    ) -> list[InternRotation]:
        """All rotations across all interns in the current user's account that
        overlap [start_date, end_date]. Used by the schedule calendar view.
        """
        q = (
            self.db.query(InternRotation)
            .join(Employee, Employee.id == InternRotation.employee_id)
            .filter(
                InternRotation.user_id == self.user_id,
                InternRotation.start_date <= end_date,
                InternRotation.end_date >= start_date,
            )
        )
        if roster_type:
            q = q.filter(Employee.roster_type == roster_type)
        return q.order_by(InternRotation.start_date).all()

    def get_rotation(self, rotation_id: int) -> InternRotation:
        rot = (
            self.db.query(InternRotation)
            .filter(
                InternRotation.user_id == self.user_id,
                InternRotation.id == rotation_id,
            )
            .first()
        )
        if not rot:
            raise NotFoundException("InternRotation", rotation_id)
        return rot

    # ── Mutate ─────────────────────────────────────────────────────────────

    def create_rotation(
        self,
        employee_id: int,
        department_id: int,
        start_date: date,
        end_date: date,
        source: str = "manual",
        notes: str = "",
        allow_override: bool = False,
    ) -> InternRotation:
        intern = self._get_intern(employee_id)
        self._get_department(department_id)

        if start_date > end_date:
            raise ValidationException("start_date must be on or before end_date.")

        conflict = self.find_conflicting_rotation(employee_id, department_id)
        is_override = False
        if conflict is not None:
            if not allow_override:
                raise ValidationException(
                    f"{intern.name} has already been rotated in this department "
                    f"({conflict.start_date} – {conflict.end_date}) within their FMGE year. "
                    "Pass allow_override=true to record this anyway."
                )
            is_override = True

        rot = InternRotation(
            user_id=self.user_id,
            employee_id=employee_id,
            department_id=department_id,
            start_date=start_date,
            end_date=end_date,
            source=source,
            notes=notes or "",
            is_override=is_override,
        )
        self.db.add(rot)
        self.db.commit()
        self.db.refresh(rot)
        logger.info(
            "Created InternRotation id=%d emp=%d dept=%d override=%s",
            rot.id, employee_id, department_id, is_override,
        )
        return rot

    def update_rotation(
        self,
        rotation_id: int,
        data: dict,
        allow_override: bool = False,
    ) -> InternRotation:
        rot = self.get_rotation(rotation_id)

        new_dept_id = data.get("department_id", rot.department_id)
        new_start = data.get("start_date", rot.start_date)
        new_end = data.get("end_date", rot.end_date)

        if new_start > new_end:
            raise ValidationException("start_date must be on or before end_date.")

        if new_dept_id != rot.department_id:
            conflict = self.find_conflicting_rotation(
                rot.employee_id, new_dept_id, exclude_rotation_id=rot.id,
            )
            if conflict is not None and not allow_override:
                raise ValidationException(
                    "This intern already has a rotation in that department within the FMGE year. "
                    "Pass allow_override=true to record this anyway."
                )
            rot.is_override = conflict is not None

        rot.department_id = new_dept_id
        rot.start_date = new_start
        rot.end_date = new_end
        if "notes" in data:
            rot.notes = data["notes"] or ""
        self.db.commit()
        self.db.refresh(rot)
        return rot

    def delete_rotation(self, rotation_id: int) -> None:
        rot = self.get_rotation(rotation_id)
        self.db.delete(rot)
        self.db.commit()
        logger.info("Deleted InternRotation id=%d", rotation_id)

    # ── CSV import ─────────────────────────────────────────────────────────

    CSV_COLUMNS = ("intern_email", "department_name", "start_date", "end_date", "notes", "allow_override")
    CSV_TEMPLATE = (
        "intern_email,department_name,start_date,end_date,notes,allow_override\n"
        "kiran@hospital.com,Cardiology,2026-04-01,2026-04-30,FMGE block 4,false\n"
        "kiran@hospital.com,Neurology,2026-05-01,2026-05-31,,false\n"
    )

    @staticmethod
    def _parse_date(value: str) -> date:
        return datetime.strptime(value.strip(), "%Y-%m-%d").date()

    @staticmethod
    def _parse_bool(value: str) -> bool:
        return value.strip().lower() in {"1", "true", "yes", "y", "t"}

    def import_rotations_csv(self, csv_text: str) -> dict:
        """Bulk-import rotations from a CSV string.

        Rows are processed in order and committed individually so later rows
        can detect conflicts against earlier rows in the same file. Returns a
        per-row report with imported / skipped / overridden counts.
        """
        # Decode BOM if present
        if csv_text.startswith("﻿"):
            csv_text = csv_text[1:]

        reader = csv.DictReader(io.StringIO(csv_text))
        if not reader.fieldnames:
            raise ValidationException("CSV is empty or missing a header row.")
        missing = {"intern_email", "department_name", "start_date", "end_date"} - set(reader.fieldnames)
        if missing:
            raise ValidationException(f"CSV is missing required columns: {sorted(missing)}.")

        # Pre-fetch employees + departments for this user/roster to avoid N+1.
        interns_by_email = {
            e.email.lower(): e
            for e in self.db.query(Employee)
            .filter(Employee.user_id == self.user_id, Employee.is_intern == True)  # noqa: E712
            .all()
        }
        all_departments = self.db.query(Department).all()
        depts_by_key = {
            (d.name.lower(), d.roster_type): d for d in all_departments
        }

        imported: list[InternRotation] = []
        overridden: list[dict] = []
        skipped: list[dict] = []

        for row_num, row in enumerate(reader, start=2):  # row 1 = header
            try:
                email = (row.get("intern_email") or "").strip().lower()
                dept_name = (row.get("department_name") or "").strip()
                start_str = (row.get("start_date") or "").strip()
                end_str = (row.get("end_date") or "").strip()
                notes = (row.get("notes") or "").strip()
                allow_override = self._parse_bool(row.get("allow_override") or "")

                if not (email and dept_name and start_str and end_str):
                    raise ValidationException("Missing required field(s) on this row.")

                intern = interns_by_email.get(email)
                if not intern:
                    raise ValidationException(f"No FMGE intern with email '{email}' in your account.")
                if not intern.intern_start_date:
                    raise ValidationException(f"Intern '{email}' has no intern_start_date set.")

                dept = depts_by_key.get((dept_name.lower(), intern.roster_type))
                if not dept:
                    raise ValidationException(
                        f"No '{dept_name}' department for roster '{intern.roster_type}'."
                    )

                start_date = self._parse_date(start_str)
                end_date = self._parse_date(end_str)
                if start_date > end_date:
                    raise ValidationException("start_date is after end_date.")

                conflict = self.find_conflicting_rotation(intern.id, dept.id)
                if conflict is not None and not allow_override:
                    skipped.append({
                        "row": row_num,
                        "intern_email": email,
                        "department_name": dept_name,
                        "reason": (
                            f"Conflict — same department within FMGE year "
                            f"({conflict.start_date}..{conflict.end_date}). "
                            "Set allow_override=true to import anyway."
                        ),
                    })
                    continue

                rot = InternRotation(
                    user_id=self.user_id,
                    employee_id=intern.id,
                    department_id=dept.id,
                    start_date=start_date,
                    end_date=end_date,
                    source="csv",
                    is_override=conflict is not None,
                    notes=notes,
                )
                self.db.add(rot)
                self.db.commit()
                self.db.refresh(rot)
                imported.append(rot)
                if conflict is not None:
                    overridden.append({
                        "row": row_num,
                        "intern_email": email,
                        "department_name": dept_name,
                    })
            except ValidationException as exc:
                self.db.rollback()
                skipped.append({
                    "row": row_num,
                    "intern_email": (row.get("intern_email") or "").strip(),
                    "department_name": (row.get("department_name") or "").strip(),
                    "reason": exc.message,
                })
            except ValueError as exc:
                self.db.rollback()
                skipped.append({
                    "row": row_num,
                    "intern_email": (row.get("intern_email") or "").strip(),
                    "department_name": (row.get("department_name") or "").strip(),
                    "reason": f"Invalid value: {exc}",
                })

        logger.info(
            "CSV import: imported=%d overridden=%d skipped=%d",
            len(imported), len(overridden), len(skipped),
        )
        return {"imported": imported, "overridden": overridden, "skipped": skipped}

    # ── Generation ─────────────────────────────────────────────────────────

    def generate_rotations(
        self,
        employee_id: int,
        mode: str = "next",
        block_days: int = 30,
    ) -> dict:
        """Auto-fill empty rotation blocks for an FMGE intern.

        mode='next' fills only the chronologically earliest empty block;
        mode='year' fills every empty block in the intern's FMGE year.

        Never overrides — only assigns departments the intern hasn't done yet.
        Returns a summary with created rotations and any blocks left unfilled
        (e.g. no eligible departments remain).
        """
        if mode not in {"next", "year"}:
            raise ValidationException("mode must be 'next' or 'year'.")
        if block_days < 1 or block_days > 365:
            raise ValidationException("block_days must be between 1 and 365.")

        intern = self._get_intern(employee_id)
        roster_type = intern.roster_type
        window_start = intern.intern_start_date
        window_end = intern.intern_end_date  # start + 365d

        # Build the full block calendar.
        blocks: list[tuple[date, date]] = []
        cursor = window_start
        while cursor < window_end:
            block_end = min(cursor + timedelta(days=block_days - 1), window_end - timedelta(days=1))
            blocks.append((cursor, block_end))
            cursor = cursor + timedelta(days=block_days)

        # Existing rotations: used both to find empty blocks and to exclude depts.
        existing = (
            self.db.query(InternRotation)
            .filter(
                InternRotation.user_id == self.user_id,
                InternRotation.employee_id == employee_id,
            )
            .all()
        )
        covered_dept_ids = {r.department_id for r in existing}

        def overlaps_existing(b_start: date, b_end: date) -> bool:
            return any(
                r.start_date <= b_end and r.end_date >= b_start
                for r in existing
            )

        empty_blocks = [b for b in blocks if not overlaps_existing(*b)]
        if mode == "next":
            empty_blocks = empty_blocks[:1]

        # Candidate departments: active, same roster, not yet covered.
        # Prioritise high rotation_priority first (the FMGE essentials).
        candidates = (
            self.db.query(Department)
            .filter(
                Department.roster_type == roster_type,
                Department.is_active == True,  # noqa: E712
                ~Department.id.in_(covered_dept_ids) if covered_dept_ids else True,
            )
            .order_by(Department.rotation_priority.desc(), Department.name)
            .all()
        )

        created: list[InternRotation] = []
        unfilled: list[dict] = []
        for b_start, b_end in empty_blocks:
            if not candidates:
                unfilled.append({
                    "start_date": b_start.isoformat(),
                    "end_date": b_end.isoformat(),
                    "reason": "No eligible departments remain in the FMGE year.",
                })
                continue
            dept = candidates.pop(0)
            rot = InternRotation(
                user_id=self.user_id,
                employee_id=employee_id,
                department_id=dept.id,
                start_date=b_start,
                end_date=b_end,
                source="generated",
                is_override=False,
                notes=f"Auto-generated ({mode}).",
            )
            self.db.add(rot)
            created.append(rot)

        if created:
            self.db.commit()
            for r in created:
                self.db.refresh(r)
        logger.info(
            "Generated %d rotations for intern_id=%d mode=%s (unfilled=%d)",
            len(created), employee_id, mode, len(unfilled),
        )
        return {"created": created, "unfilled": unfilled}
