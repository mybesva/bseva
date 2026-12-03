from app.profile_utils import PUJARI_REQUIRED, pujari_profile_missing_required


def _complete() -> dict:
    row = {key: "x" for key in PUJARI_REQUIRED}
    row.update({"latitude": 17.4, "longitude": 78.5, "experience_years": 5, "languages": '["Telugu"]'})
    return row


def test_complete_profile_has_nothing_missing():
    assert pujari_profile_missing_required(_complete()) == []


def test_missing_fields_are_listed_by_key():
    row = _complete()
    row.update({"gotra": "", "pincode": None, "latitude": None, "languages": "[]"})
    missing = pujari_profile_missing_required(row)
    assert {"gotra", "pincode", "latitude", "languages"} <= set(missing)
    assert "city" not in missing


def test_qualification_year_needed_only_with_a_qualification():
    row = _complete()
    assert "qualification_year" not in pujari_profile_missing_required(row)
    row["qualifications"] = '["panchadasha"]'
    assert "qualification_year" in pujari_profile_missing_required(row)
