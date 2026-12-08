"""Documents are 10% of the pujari profile completion: Aadhaar always, the driving licence only when the pujari says
they have one. Without them a pujari can't reach 100% (submit, auto-verify)."""
from app.profile_utils import (
    DOCUMENTS_WEIGHT,
    PUJARI_REQUIRED,
    pujari_completion,
    pujari_profile_missing_required,
    pujari_required_documents,
)


def _full(**extra) -> dict:
    row = {k: "x" for k in PUJARI_REQUIRED}
    row.update({"latitude": 12.9, "longitude": 77.6, "experience_years": 5, "languages": '["te"]'})
    row.update(extra)
    return row


def test_weight_is_ten_percent():
    assert DOCUMENTS_WEIGHT == 10


def test_all_fields_but_no_aadhaar_is_90():
    assert pujari_completion(_full(), set()) == 90
    assert pujari_completion(_full(), None) == 90  # unknown documents count as none uploaded


def test_aadhaar_completes_the_profile():
    assert pujari_completion(_full(), {"identity"}) == 100
    assert pujari_completion(_full(), {"identity", "certificate"}) == 100


def test_licence_needed_only_when_the_pujari_has_one():
    assert pujari_required_documents(_full()) == ["identity"]
    assert pujari_required_documents(_full(licence_type="none")) == ["identity"]
    for kind in ("driving_licence", "cab_commercial", " Driving_Licence "):
        assert pujari_required_documents(_full(licence_type=kind)) == ["identity", "driving_licence"]


def test_with_licence_each_document_is_half_of_ten():
    row = _full(licence_type="driving_licence")
    assert pujari_completion(row, set()) == 90
    assert pujari_completion(row, {"identity"}) == 95
    assert pujari_completion(row, {"driving_licence"}) == 95
    assert pujari_completion(row, {"identity", "driving_licence"}) == 100


def test_documents_count_even_when_fields_are_empty():
    assert pujari_completion({}, set()) == 0
    assert pujari_completion({}, {"identity"}) == 10


def test_missing_list_names_the_documents():
    row = _full(licence_type="driving_licence")
    assert pujari_profile_missing_required(row, set()) == ["identity_document", "driving_licence_document"]
    assert pujari_profile_missing_required(row, {"identity"}) == ["driving_licence_document"]
    assert pujari_profile_missing_required(row, {"identity", "driving_licence"}) == []
    # Without documents passed (the submit check), only fields are listed.
    assert pujari_profile_missing_required(row) == []
