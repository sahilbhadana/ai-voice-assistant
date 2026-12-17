"""Load demo data for a walkthrough: doctors, time slots, one account per role, and sample appointments.

Usage (from the repository root, with DATABASE_URL set):
    python -m scripts.seed_demo --password "choose-a-demo-password"

Safe to run more than once: existing doctors, users and appointments are left alone.
"""
import argparse
import random
from datetime import datetime, timedelta

from app.db.database import Base, SessionLocal, engine
from app.db.models import Appointment, Doctor, Slot, User
from app.services.auth_service import register_user
from app.services.booking_service import book_appointment

DOCTORS = [
    ("Dr. Ananya Sharma", "cardiologist", ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"]),
    ("Dr. Rohan Mehta", "dermatologist", ["10:00", "11:00", "12:00", "15:00", "16:00"]),
    ("Dr. Kavya Rao", "pediatrician", ["09:00", "09:30", "10:00", "10:30", "13:00", "17:00"]),
    ("Dr. Arjun Iyer", "orthopedic", ["09:00", "11:00", "14:00", "16:00"]),
    ("Dr. Meera Nair", "neurologist", ["10:00", "12:00", "15:00"]),
]

ROLES = ["admin", "receptionist", "doctor", "patient", "analyst"]
DEMO_DOMAIN = "clinic.example"

PATIENTS = [
    ("Asha Verma", "asha.verma"), ("Ravi Kumar", "ravi.kumar"), ("Neha Singh", "neha.singh"),
    ("Imran Khan", "imran.khan"), ("Priya Das", "priya.das"), ("Vikram Joshi", "vikram.joshi"),
    ("Sara Thomas", "sara.thomas"), ("Kabir Malhotra", "kabir.malhotra"),
    ("Demo Patient", "patient"),  # the demo patient account, so its history is not empty
]


def seed_doctors(db):
    if db.query(Doctor).first():
        print("Doctors already exist; skipping doctors and slots.")
        return
    for name, specialization, times in DOCTORS:
        doctor = Doctor(name=name, specialization=specialization)
        db.add(doctor)
        db.flush()
        db.add_all([Slot(doctor_id=doctor.id, time=t) for t in times])
    db.commit()
    print(f"Added {len(DOCTORS)} doctors with slots.")


def seed_users(db, password):
    for role in ROLES:
        email = f"{role}@{DEMO_DOMAIN}"
        if db.query(User).filter(User.email == email).first():
            print(f"  {email} already exists")
            continue
        result = register_user(db, f"Demo {role.capitalize()}", email, password, role, allow_staff_roles=True)
        print(f"  {email} ({role})" if "error" not in result else f"  {email}: {result['error']}")


def seed_appointments(db, days=7):
    if db.query(Appointment).first():
        print("Appointments already exist; skipping sample appointments.")
        return
    rng = random.Random(42)
    doctors = db.query(Doctor).all()
    booked = 0
    for offset in range(-days, days + 1):
        day = (datetime.now() + timedelta(days=offset)).strftime("%Y-%m-%d")
        for doctor in doctors:
            times = [slot.time for slot in db.query(Slot).filter(Slot.doctor_id == doctor.id).all()]
            for time in rng.sample(times, k=rng.randint(0, max(1, len(times) // 2))):
                name, handle = rng.choice(PATIENTS)
                result = book_appointment(db, name, f"{handle}@{DEMO_DOMAIN}", doctor.specialization, time, date=day)
                if "error" in result:
                    continue
                booked += 1
                appointment = db.get(Appointment, result["appointment"]["id"])
                roll = rng.random()
                if offset < 0:
                    appointment.status = "completed" if roll < 0.8 else ("no_show" if roll < 0.9 else "cancelled")
                elif roll < 0.1:
                    appointment.status = "cancelled"
                elif roll < 0.2:
                    appointment.status = "rescheduled"
    db.commit()
    print(f"Added {booked} sample appointments from {days} days ago to {days} days ahead.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--password", required=True, help="Password for every demo account (min 8 characters)")
    parser.add_argument("--no-appointments", action="store_true", help="Skip sample appointments")
    args = parser.parse_args()
    if len(args.password) < 8:
        parser.error("--password must be at least 8 characters")

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_doctors(db)
        print("Demo accounts:")
        seed_users(db, args.password)
        if not args.no_appointments:
            seed_appointments(db)
    finally:
        db.close()


if __name__ == "__main__":
    main()
