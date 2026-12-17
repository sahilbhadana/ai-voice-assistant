from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from app.api.routes import router
from app.db.database import engine, Base
from app.api.ai_routes import router as ai_router
from app.api.ai_booking_routes import router as ai_booking_router
from app.api.chat_routes import router as chat_router
from app.services.reminder_scheduler import start_reminder_scheduler

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

Base.metadata.create_all(bind=engine)

app = FastAPI()


@app.on_event("startup")
def startup():
    start_reminder_scheduler()

@app.get("/")
def root():
    return {"message": "AI Voice Assistant API is running", "ui": "/ui/"}


app.include_router(router)
app.include_router(ai_router)
app.include_router(ai_booking_router)
app.include_router(chat_router)

if FRONTEND_DIR.is_dir():
    app.mount("/ui", StaticFiles(directory=FRONTEND_DIR, html=True), name="ui")
