"""Selling the samagri kit on Standard/virtual bookings is a per-puja switch, off by default."""
import inspect
from pathlib import Path

from app.pricing import premium_includes_samagri
from app.routers import admin
from app.schemas import ServiceIn

MIGRATIONS = Path(__file__).resolve().parents[2] / "supabase" / "migrations"


def test_off_for_every_puja_by_default():
    sql = (MIGRATIONS / "052_service_samagri_kit_addon.sql").read_text()
    assert "samagri_kit_addon_enabled BOOLEAN NOT NULL DEFAULT FALSE" in sql


def test_older_admin_apps_do_not_reset_the_switch():
    assert ServiceIn.model_fields["samagri_kit_addon_enabled"].default is None
    assert "COALESCE(CAST(:sam_kit AS boolean), samagri_kit_addon_enabled)" in inspect.getsource(admin.update_service)


def test_premium_kit_does_not_depend_on_the_switch():
    service = {"samagri_available": True, "samagri_kit_addon_enabled": False}
    assert premium_includes_samagri(service, "premium", "in_person")
    assert not premium_includes_samagri(service, "premium", "virtual")
    assert not premium_includes_samagri(service, "standard", "in_person")
