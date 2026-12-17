from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from app.db.database import SessionLocal
from app.services.access_control import require_roles
from app.services.audit_service import write_audit_log
from app.services.llm_service import extract_intent
from app.services.booking_service import book_appointment

router = APIRouter()

# DB dependency
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class AIBookRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    # Staff may book on behalf of a patient; patients always book for themselves.
    patient_name: Optional[str] = None
    patient_email: Optional[str] = None


@router.post("/ai/book")
def ai_book(
    req: AIBookRequest,
    db: Session = Depends(get_db),
    user=Depends(require_roles("admin", "receptionist", "patient"))
):
    if user.role == "patient":
        patient_name, patient_email = user.name, user.email
    else:
        if not req.patient_name or not req.patient_email:
            raise HTTPException(status_code=400, detail="patient_name and patient_email are required when staff book")
        patient_name, patient_email = req.patient_name, req.patient_email

    extracted = extract_intent(req.text)
    if extracted.get("unavailable"):
        raise HTTPException(status_code=503, detail="Language model is unavailable")
    if "error" in extracted:
        raise HTTPException(status_code=400, detail={"error": "Failed to extract intent", "details": extracted})
    if not extracted.get("doctor_specialization") or not extracted.get("time"):
        raise HTTPException(status_code=400, detail={"error": "Please include a specialization and a time", "extracted": extracted})

    result = book_appointment(
        db,
        patient_name=patient_name,
        patient_email=patient_email,
        specialization=extracted.get("doctor_specialization"),
        time=extracted.get("time")
    )

    if "error" in result:
        raise HTTPException(status_code=400, detail=result["error"])

    write_audit_log(db, user, "ai_book_appointment", "appointment", result["appointment"]["id"])
    return {
        "input": req.text,
        "extracted": extracted,
        "booking_result": result
    }
