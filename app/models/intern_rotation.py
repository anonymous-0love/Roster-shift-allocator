"""InternRotation model — one row per FMGE intern's department block."""
from datetime import datetime
from sqlalchemy import Column, Integer, String, DateTime, Date, Text, Boolean, ForeignKey
from sqlalchemy.orm import relationship

from app.db.database import Base


class InternRotation(Base):
    """A single department-block rotation for an FMGE intern.

    Source-of-truth for the "no same department within the intern's 12-month
    program" rule. Distinct from History (aggregate stats) and Schedule
    (per-day shifts).
    """

    __tablename__ = "intern_rotations"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    employee_id = Column(Integer, ForeignKey("employees.id"), nullable=False, index=True)
    department_id = Column(Integer, ForeignKey("departments.id"), nullable=False, index=True)

    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)

    # 'manual' = entered via UI, 'csv' = bulk import, 'generated' = scheduler
    source = Column(String(20), default="manual", nullable=False)
    # True when the user accepted a same-department-in-year conflict warning.
    is_override = Column(Boolean, default=False, nullable=False)
    notes = Column(Text, default="")

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    employee = relationship("Employee", back_populates="rotations")
    department = relationship("Department")

    def __repr__(self) -> str:
        return (
            f"<InternRotation id={self.id} emp={self.employee_id} "
            f"dept={self.department_id} {self.start_date}..{self.end_date}>"
        )
