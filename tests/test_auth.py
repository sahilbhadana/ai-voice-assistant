"""Authentication and access-control tests.

Run from the repository root:
    python -m unittest discover -s tests -v

Uses a temporary SQLite database and stubs the LLM, so neither PostgreSQL nor Ollama is needed.
"""
import os
import tempfile
import unittest
from unittest import mock

_DB_DIR = tempfile.mkdtemp()
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(_DB_DIR, 'test.db')}"
os.environ["APP_SECRET_KEY"] = "test-secret-key"
os.environ["ALLOW_PUBLIC_REGISTRATION"] = "false"
os.environ["ENABLE_REMINDER_SCHEDULER"] = "false"

from fastapi.routing import APIRoute  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db.database import SessionLocal  # noqa: E402
from app.db.models import Doctor, Slot  # noqa: E402
from app.main import app  # noqa: E402
from app.services import auth_service  # noqa: E402

# Endpoints that are reachable without a bearer token, and why.
PUBLIC_ENDPOINTS = {
    ("GET", "/"),                              # health check
    ("GET", "/auth/setup"),                    # sign-in page asks whether the first admin exists
    ("POST", "/auth/register"),                # first-admin bootstrap only; closed afterwards
    ("POST", "/auth/login"),
    ("POST", "/appointments/action"),          # authorised by a signed, expiring action token
    ("GET", "/appointments/cancel/{token}"),   # authorised by a signed, expiring action token
}

PASSWORD = "correct-horse-battery"


def _fill_path(path):
    return (path.replace("{user_id}", "1").replace("{session_id}", "abc")
                .replace("{patient_email}", "a@example.com").replace("{appointment_id}", "1")
                .replace("{token}", "x"))


class AuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)
        db = SessionLocal()
        doctor = Doctor(name="Dr. Test", specialization="cardiologist")
        db.add(doctor)
        db.flush()
        db.add_all([Slot(doctor_id=doctor.id, time=t) for t in ("10:00", "11:00")])
        db.commit()
        db.close()

        # Bootstrap the first admin through the public endpoint.
        response = cls.client.post("/auth/register", json={
            "name": "First Admin", "email": "admin@example.com", "password": PASSWORD, "role": "patient",
        })
        assert response.status_code == 200, response.text
        cls.admin_token = response.json()["access_token"]
        cls.admin_role = response.json()["user"]["role"]

        for role in ("patient", "receptionist", "analyst"):
            created = cls.client.post("/auth/users", headers=cls.auth(cls.admin_token), json={
                "name": f"Test {role}", "email": f"{role}@example.com", "password": PASSWORD, "role": role,
            })
            assert created.status_code == 200, created.text
            assert "access_token" not in created.json()

    @staticmethod
    def auth(token):
        return {"Authorization": f"Bearer {token}"}

    def login(self, email, password=PASSWORD):
        return self.client.post("/auth/login", json={"email": email, "password": password})

    def token_for(self, role):
        response = self.login(f"{role}@example.com")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["access_token"]

    def setUp(self):
        auth_service._failed_logins.clear()
        auth_service._locked_until.clear()

    # --- Every endpoint needs a token ---

    def test_every_non_public_endpoint_rejects_anonymous_requests(self):
        checked = 0
        for route in app.routes:
            if not isinstance(route, APIRoute):
                continue
            for method in route.methods:
                if (method, route.path) in PUBLIC_ENDPOINTS:
                    continue
                response = self.client.request(method, _fill_path(route.path), json={})
                self.assertEqual(response.status_code, 401, f"{method} {route.path} returned {response.status_code}")
                checked += 1
        self.assertGreater(checked, 20)

    def test_forged_token_is_rejected(self):
        response = self.client.get("/auth/me", headers=self.auth("eyJzdWIiOjF9.forged"))
        self.assertEqual(response.status_code, 401)

    # --- Who can sign up and sign in ---

    def test_first_account_became_admin_even_when_another_role_was_requested(self):
        self.assertEqual(self.admin_role, "admin")

    def test_public_registration_is_closed_after_setup(self):
        response = self.client.post("/auth/register", json={
            "name": "Stranger", "email": "stranger@example.com", "password": PASSWORD, "role": "patient",
        })
        self.assertEqual(response.status_code, 403)
        self.assertFalse(self.client.get("/auth/setup").json()["needs_setup"])

    def test_wrong_password_is_rejected(self):
        self.assertEqual(self.login("patient@example.com", "wrong-password").status_code, 401)

    def test_login_is_case_insensitive_on_email(self):
        self.assertEqual(self.login("Patient@Example.com").status_code, 200)

    def test_repeated_failures_lock_the_account(self):
        for _ in range(auth_service.MAX_FAILED_LOGINS):
            self.login("receptionist@example.com", "wrong-password")
        locked = self.login("receptionist@example.com")
        self.assertEqual(locked.status_code, 429)
        self.assertIn("Retry-After", locked.headers)

    def test_disabled_user_cannot_sign_in_and_existing_token_stops_working(self):
        created = self.client.post("/auth/users", headers=self.auth(self.admin_token), json={
            "name": "Temp Doctor", "email": "temp-doctor@example.com", "password": PASSWORD, "role": "doctor",
        }).json()["user"]
        token = self.login("temp-doctor@example.com").json()["access_token"]

        disabled = self.client.patch(f"/auth/users/{created['id']}", headers=self.auth(self.admin_token), json={"is_active": False})
        self.assertEqual(disabled.status_code, 200, disabled.text)

        self.assertEqual(self.login("temp-doctor@example.com").status_code, 401)
        self.assertEqual(self.client.get("/auth/me", headers=self.auth(token)).status_code, 401)

    def test_admin_cannot_disable_themselves(self):
        me = self.client.get("/auth/me", headers=self.auth(self.admin_token)).json()
        response = self.client.patch(f"/auth/users/{me['id']}", headers=self.auth(self.admin_token), json={"is_active": False})
        self.assertEqual(response.status_code, 400)

    # --- Roles ---

    def test_non_admins_cannot_manage_users_or_read_audit_logs(self):
        for role in ("patient", "receptionist", "analyst"):
            token = self.token_for(role)
            self.assertEqual(self.client.get("/auth/users", headers=self.auth(token)).status_code, 403, role)
            self.assertEqual(self.client.get("/audit/logs", headers=self.auth(token)).status_code, 403, role)

    def test_patient_cannot_read_another_patients_history(self):
        token = self.token_for("patient")
        response = self.client.post("/history", headers=self.auth(token), json={"patient_email": "someone@example.com"})
        self.assertEqual(response.status_code, 403)

    def test_analyst_cannot_book(self):
        token = self.token_for("analyst")
        response = self.client.post("/book", headers=self.auth(token), json={
            "patient_name": "X", "patient_email": "x@example.com", "doctor_specialization": "cardiologist", "time": "10:00",
        })
        self.assertEqual(response.status_code, 403)

    # --- Chat ---

    def test_chat_session_cannot_be_used_by_another_user(self):
        patient = self.token_for("patient")
        receptionist = self.token_for("receptionist")
        first = self.client.post("/chat", headers=self.auth(patient), json={"session_id": "s-owned", "text": "hello"})
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post("/chat", headers=self.auth(receptionist), json={"session_id": "s-owned", "text": "hello"})
        self.assertEqual(second.status_code, 403)

    def test_patient_chat_skips_name_and_email_and_books_for_their_account(self):
        token = self.token_for("patient")
        replies = [
            ("hi", {}),
            ("1", {}),
            ("skip", {}),
            ("cardiologist", {"intent": None, "doctor_specialization": "cardiologist", "time_preference": None, "time": None}),
            ("11 am", {"intent": None, "doctor_specialization": None, "time_preference": None, "time": "11:00"}),
        ]
        last = None
        with mock.patch("app.services.conversation_service.send_booking_confirmation", return_value=False):
            for text, extracted in replies:
                with mock.patch("app.services.conversation_service.extract_intent", return_value=extracted):
                    last = self.client.post("/chat", headers=self.auth(token), json={"session_id": "s-patient", "text": text})
                    self.assertEqual(last.status_code, 200, last.text)
                    if text == "1":
                        self.assertIn("phone", last.json()["response"].lower())

        body = last.json()
        self.assertIn("booking_result", body)
        self.assertIn("could not send", body["response"])
        history = self.client.post("/history", headers=self.auth(token), json={"patient_email": "patient@example.com"}).json()
        self.assertTrue(any(a["appointment_time"] == "11:00" for a in history["appointments"]))


if __name__ == "__main__":
    unittest.main()
