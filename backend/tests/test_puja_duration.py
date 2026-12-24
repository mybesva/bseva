"""Premium can have its own duration; blank means the same as Standard."""
import inspect

import pytest
from pydantic import ValidationError

from app.puja_duration import package_duration_minutes
from app.routers import admin
from app.schemas import ServiceIn


def test_premium_uses_its_own_duration_only_when_set():
    service = {"duration_minutes": 90, "premium_duration_minutes": 180}
    assert package_duration_minutes(service, "premium") == 180
    assert package_duration_minutes(service, "standard") == 90
    assert package_duration_minutes({**service, "premium_duration_minutes": None}, "premium") == 90
    assert package_duration_minutes({}, "premium") == 90


def test_too_short_premium_duration_is_refused():
    base = {"name": "Test Puja", "slug": "test-puja", "required_level": 1}
    assert ServiceIn(**base).premium_duration_minutes is None
    with pytest.raises(ValidationError):
        ServiceIn(**base, premium_duration_minutes=0)


def test_older_admin_apps_do_not_clear_it():
    assert "premium_duration_minutes" not in ServiceIn(name="Test Puja", slug="test-puja", required_level=1).model_fields_set
    assert "ELSE premium_duration_minutes END" in inspect.getsource(admin.update_service)
