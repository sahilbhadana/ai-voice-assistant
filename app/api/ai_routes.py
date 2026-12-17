from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.services.access_control import get_current_user
from app.services.llm_service import extract_intent

router = APIRouter()


class ExtractRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    language: str = "en"


@router.post("/ai/extract")
def extract(req: ExtractRequest, user=Depends(get_current_user)):
    result = extract_intent(req.text, req.language)
    if result.get("unavailable"):
        raise HTTPException(status_code=503, detail="Language model is unavailable")
    return result
