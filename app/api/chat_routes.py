from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from app.db.database import SessionLocal
from app.services.access_control import require_roles
from app.services.conversation_service import handle_conversation
from app.services.state_manager import claim_session, is_new_session, update_session

router = APIRouter()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class ChatRequest(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=100)
    text: str = Field(..., min_length=1, max_length=1000)


@router.post("/chat")
def chat(
    req: ChatRequest,
    db: Session = Depends(get_db),
    user=Depends(require_roles("admin", "receptionist", "patient"))
):
    if not claim_session(req.session_id, user.id):
        raise HTTPException(status_code=403, detail="This chat session belongs to another user")

    # Patients book for themselves: take name and email from their account instead of asking.
    if user.role == "patient" and is_new_session(req.session_id):
        update_session(req.session_id, {"patient_name": user.name, "patient_email": user.email})

    return handle_conversation(req.session_id, req.text, db)
