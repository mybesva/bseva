"""Centralized booking preparation / Samagri localization (no runtime AI translation)."""
from __future__ import annotations

import json
import re
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.i18n import FALLBACK_LANG, SUPPORTED_LANGS, normalize_lang as _normalize_lang

SECTION_CUSTOMER = "customer_arrange"
SECTION_INCLUDED = "included_bseva"
SECTION_PRASADAM = "prasadam"
SECTION_VENUE = "home_venue"
SECTION_OPTIONAL = "optional"

PROVIDER_CUSTOMER = "CUSTOMER"
PROVIDER_BSEVA = "BSEVA"
PROVIDER_PUJARI = "PUJARI"
PROVIDER_INCLUDED = "INCLUDED_IN_SAMAGRI_PACKAGE"
PROVIDER_OPTIONAL = "OPTIONAL"

DEFAULT_DISCLAIMER = {
    "en": "Requirements may vary based on family tradition / Veda Shakha / regional practice. Your assigned Pujari may confirm final requirements.",
    "hi": "पारिवारिक परंपरा / वेद शाखा / क्षेत्रीय रीति के अनुसार आवश्यकताएँ बदल सकती हैं। नियुक्त पुजारी अंतिम सूची की पुष्टि कर सकते हैं।",
    "te": "కుటుంబ సాంప్రదాయం / వేద శాఖ / ప్రాంతీయ ఆచారం బట్టి అవసరాలు మారవచ్చు. మీకు కేటాయించిన పుజారి తుది జాబితాను నిర్ధారించవచ్చు.",
    "mr": "कुटुंबीय परंपरा / वेद शाखा / प्रादेशिक रीतीनुसार आवश्यकता बदलू शकतात. नेमलेले पुजारी अंतिम यादी निश्चित करू शकतात.",
    "kn": "ಕುಟುಂಬ ಸಂಪ್ರದಾಯ / ವೇದ ಶಾಖೆ / ಪ್ರಾದೇಶಿಕ ಆಚಾರದಂತೆ ಅಗತ್ಯಗಳು ಬದಲಾಗಬಹುದು. ನಿಯೋಜಿತ ಪೂಜಾರಿ ಅಂತಿಮ ಪಟ್ಟಿ ದೃಢಪಡಿಸಬಹುದು.",
    "ta": "குடும்ப பாரம்பரியம் / வேத சாகை / பிராந்திய வழக்கத்தின்படி தேவைகள் மாறலாம். நியமிக்கப்பட்ட பூசாரி இறுதி பட்டியலை உறுதி செய்யலாம்.",
}

PENDING_MSG = {
    "en": "Your detailed Samagri checklist will be confirmed shortly.",
    "hi": "आपकी विस्तृत सामग्री सूची शीघ्र पुष्टि की जाएगी।",
    "te": "మీ వివరమైన సామగ్రి జాబితా త్వరలో నిర్ధారించబడుతుంది.",
    "mr": "तुमची तपशीलवार सामग्री यादी लवकरच निश्चित होईल.",
    "kn": "ನಿಮ್ಮ ವಿವರವಾದ ಸಾಮಗ್ರಿ ಪಟ್ಟಿ ಶೀಘ್ರದಲ್ಲೇ ದೃಢಪಡುತ್ತದೆ.",
    "ta": "உங்கள் விரிவான சாமக்ரி பட்டியல் விரைவில் உறுதி செய்யப்படும்.",
}


def normalize_lang(code: str | None) -> str:
    return _normalize_lang(code)


def customer_preferred_language(db: Session, customer_id: str) -> str:
    row = db.execute(
        text(
            """
            SELECT COALESCE(cp.preferred_language, u.preferred_language, 'en') AS lang
            FROM users u
            LEFT JOIN customer_profiles cp ON cp.user_id = u.id
            WHERE u.id = CAST(:id AS uuid)
            """
        ),
        {"id": customer_id},
    ).first()
    return normalize_lang(row[0] if row else FALLBACK_LANG)


def _pick_translation(translations: dict[str, str], lang: str) -> str:
    return translations.get(lang) or translations.get(FALLBACK_LANG) or next(iter(translations.values()), "")


def _category_purchased(
    category: str,
    *,
    samagri_purchased: bool,
    alankaram_purchased: bool,
    food_purchased: bool,
) -> bool:
    cat = (category or "PUJA_SAMAGRI").upper()
    if cat in ("PRASADAM", "FOOD", "FOOD_PRASADAM"):
        return food_purchased
    if cat in ("ALANKARAM", "DECORATION"):
        return alankaram_purchased
    return samagri_purchased


def _section_for(category: str, provided_by: str, purchased: bool) -> str:
    cat = (category or "PUJA_SAMAGRI").upper()
    prov = (provided_by or PROVIDER_CUSTOMER).upper()
    if cat in ("PRASADAM", "FOOD", "FOOD_PRASADAM"):
        if purchased and prov in (PROVIDER_INCLUDED, PROVIDER_BSEVA, PROVIDER_PUJARI):
            return SECTION_INCLUDED
        return SECTION_PRASADAM
    if cat == "HOME_VENUE":
        return SECTION_VENUE
    if cat == "OPTIONAL" or prov == PROVIDER_OPTIONAL:
        return SECTION_OPTIONAL
    if prov in (PROVIDER_INCLUDED, PROVIDER_BSEVA) and purchased:
        return SECTION_INCLUDED
    if prov == PROVIDER_BSEVA and not purchased:
        # Kit not purchased — customer must arrange equivalent items
        return SECTION_CUSTOMER
    if prov == PROVIDER_PUJARI:
        return SECTION_INCLUDED if purchased else SECTION_CUSTOMER
    if prov == PROVIDER_INCLUDED and not purchased:
        return SECTION_CUSTOMER
    return SECTION_CUSTOMER


def _quantity_text(raw: dict[str, Any], unit: str) -> str:
    """"50g" / "15 pcs" already carry their real unit; imported rows have a generic one in `unit`."""
    stored = str(raw.get("qty_small") or "").strip()
    if re.search(r"[^\d.\s]", stored):
        return stored
    qty = raw.get("quantity")
    if qty is None:
        return ""
    try:
        qf = float(qty)
    except (TypeError, ValueError):
        return ""
    q_str = str(int(qf)) if qf == int(qf) else str(qf)
    return f"{q_str} {unit}" if unit else q_str


def load_service_preparation_master(db: Session, service_id: str, lang: str) -> dict[str, Any]:
    lang = normalize_lang(lang)
    svc = db.execute(
        text(
            """
            SELECT s.id, COALESCE(NULLIF(st.name, ''), s.name) AS name, s.slug,
                   s.samagri_review_status, s.samagri_provider, s.alankaram_provider, s.food_provider,
                   s.samagri_price_paise, s.alankaram_price_paise, s.food_price_paise
            FROM services s
            LEFT JOIN service_translations st
              ON st.service_id = s.id AND st.language_code = :lang
            WHERE s.id = CAST(:id AS uuid)
            """
        ),
        {"id": service_id, "lang": lang},
    ).mappings().first()
    if not svc:
        return {"ok": False, "error": "service_not_found"}

    content = db.execute(
        text(
            """
            SELECT * FROM service_preparation_content
            WHERE service_id = CAST(:sid AS uuid) AND language_code = :lang
            """
        ),
        {"sid": service_id, "lang": lang},
    ).mappings().first()
    if not content and lang != FALLBACK_LANG:
        content = db.execute(
            text(
                """
                SELECT * FROM service_preparation_content
                WHERE service_id = CAST(:sid AS uuid) AND language_code = :lang
                """
            ),
            {"sid": service_id, "lang": FALLBACK_LANG},
        ).mappings().first()

    items = db.execute(
        text(
            """
            SELECT ss.*, si.item_key, si.name AS item_name_en, si.unit AS item_default_unit,
                   t.item_name AS translated_name, t.notes AS translated_notes
            FROM service_samagri ss
            JOIN samagri_items si ON si.id = ss.samagri_item_id
            LEFT JOIN samagri_item_translations t
              ON t.samagri_item_id = si.id AND t.language_code = :lang
            WHERE ss.service_id = CAST(:sid AS uuid)
              AND COALESCE(ss.active, TRUE) = TRUE
              AND si.active = TRUE
            ORDER BY ss.sort_order, si.name
            """
        ),
        {"sid": service_id, "lang": lang},
    ).mappings().all()

    # Fallback names if translation missing for non-en
    if lang != FALLBACK_LANG:
        enriched = []
        for it in items:
            d = dict(it)
            if not d.get("translated_name"):
                fb = db.execute(
                    text(
                        """
                        SELECT item_name, notes FROM samagri_item_translations
                        WHERE samagri_item_id = CAST(:id AS uuid) AND language_code = 'en'
                        """
                    ),
                    {"id": str(d["samagri_item_id"])},
                ).mappings().first()
                if fb:
                    d["translated_name"] = fb["item_name"]
                    d["translated_notes"] = d.get("translated_notes") or fb.get("notes")
            enriched.append(d)
        items = enriched

    return {
        "ok": True,
        "service": dict(svc),
        "content": dict(content) if content else None,
        "items": [dict(i) for i in items],
        "language": lang,
        "verified": (svc.get("samagri_review_status") or "UNVERIFIED") == "VERIFIED",
    }


def package_flags_from_booking(booking: dict) -> dict[str, bool]:
    # Opt-in via charge > 0 OR explicit request flags (when price was 0 but customer asked)
    sam = int(booking.get("samagri_charge_paise") or 0) > 0 or bool(booking.get("samagri_requested"))
    alan = int(booking.get("alankaram_charge_paise") or 0) > 0 or bool(booking.get("alankaram_requested"))
    food = int(booking.get("food_charge_paise") or 0) > 0 or bool(booking.get("food_requested"))
    return {"samagri_purchased": sam, "alankaram_purchased": alan, "food_purchased": food}


def build_preparation_view(
    master: dict[str, Any],
    *,
    samagri_purchased: bool,
    alankaram_purchased: bool = False,
    food_purchased: bool = False,
    lang: str,
) -> dict[str, Any]:
    lang = normalize_lang(lang)
    if not master.get("ok"):
        return {"verified": False, "pending_message": PENDING_MSG.get(lang, PENDING_MSG["en"]), "sections": {}}

    verified = bool(master.get("verified"))
    content = master.get("content") or {}
    service = master.get("service") or {}
    disclaimer = content.get("disclaimer") or DEFAULT_DISCLAIMER.get(lang, DEFAULT_DISCLAIMER["en"])
    addon_selections = [
        {
            "key": "samagri",
            "label": "Samagri Package",
            "selected": samagri_purchased,
            "provider": str(service.get("samagri_provider") or PROVIDER_BSEVA).upper(),
        },
        {
            "key": "alankaram",
            "label": "Alankaram",
            "selected": alankaram_purchased,
            "provider": str(service.get("alankaram_provider") or PROVIDER_BSEVA).upper(),
        },
        {
            "key": "food",
            "label": "Food / Prasadam",
            "selected": food_purchased,
            "provider": str(service.get("food_provider") or PROVIDER_BSEVA).upper(),
        },
    ]
    selected_addons = [item for item in addon_selections if item["selected"]]

    if not verified:
        provider_supplied = [
            {**item, "type": "addon"}
            for item in selected_addons
            if item["provider"] != PROVIDER_CUSTOMER
        ]
        customer_arranged = [
            {**item, "type": "addon"}
            for item in selected_addons
            if item["provider"] == PROVIDER_CUSTOMER
        ]
        return {
            "snapshot_version": 2,
            "verified": False,
            "language": lang,
            "pending_message": PENDING_MSG.get(lang, PENDING_MSG["en"]),
            "disclaimer": disclaimer,
            "display_name": content.get("display_name") or (master.get("service") or {}).get("name"),
            "samagri_purchased": samagri_purchased,
            "alankaram_purchased": alankaram_purchased,
            "food_purchased": food_purchased,
            "selected_addons": selected_addons,
            "provider_supplied": provider_supplied,
            "customer_arranged": customer_arranged,
            "sections": {},
            "items": [],
        }

    sections: dict[str, list] = {
        SECTION_INCLUDED: [],
        SECTION_CUSTOMER: [],
        SECTION_PRASADAM: [],
        SECTION_VENUE: [],
        SECTION_OPTIONAL: [],
    }
    flat = []
    for raw in master.get("items") or []:
        provided_by = (raw.get("provided_by") or PROVIDER_CUSTOMER).upper()
        # Legacy boolean mapping
        if raw.get("customer_provided") and provided_by == PROVIDER_CUSTOMER:
            provided_by = PROVIDER_CUSTOMER
        category = (raw.get("category") or "PUJA_SAMAGRI").upper()
        purchased = _category_purchased(
            category,
            samagri_purchased=samagri_purchased,
            alankaram_purchased=alankaram_purchased,
            food_purchased=food_purchased,
        )
        # Older master rows defaulted to CUSTOMER even though the selected
        # add-on supplies that category. Preserve every explicit customer or
        # venue responsibility, but correct implicit legacy defaults.
        if (
            purchased
            and category != "HOME_VENUE"
            and provided_by == PROVIDER_CUSTOMER
            and not bool(raw.get("customer_provided"))
        ):
            provider_key = (
                "food_provider"
                if category in ("PRASADAM", "FOOD", "FOOD_PRASADAM")
                else "alankaram_provider"
                if category in ("ALANKARAM", "DECORATION")
                else "samagri_provider"
            )
            provided_by = str(service.get(provider_key) or PROVIDER_BSEVA).upper()
        # Kit-only lines stay in the list when the kit wasn't bought: the customer's recommended samagri list is
        # the complete list (_section_for puts them with the items the customer arranges).
        section = _section_for(category, provided_by, purchased)
        name = raw.get("translated_name") or raw.get("item_name_en") or raw.get("name") or "Item"
        qty = raw.get("quantity")
        unit = raw.get("unit") or raw.get("item_default_unit") or ""
        qty_text = _quantity_text(raw, unit)
        label = f"{name} — {qty_text}" if qty_text else name
        item = {
            "item_key": raw.get("item_key"),
            "name": name,
            "label": label,
            "quantity_text": qty_text or None,
            "quantity": float(qty) if qty is not None else None,
            "unit": unit or None,
            "category": category,
            "provided_by": provided_by,
            "section": section,
            "optional": bool(raw.get("optional")),
            "required": bool(raw.get("required", True)),
            "notes": raw.get("translated_notes") or raw.get("notes") or raw.get("instructions"),
            "sort_order": int(raw.get("sort_order") or 0),
        }
        sections[section].append(item)
        flat.append(item)

    provider_supplied = list(sections[SECTION_INCLUDED])
    customer_arranged = [
        *sections[SECTION_CUSTOMER],
        *sections[SECTION_PRASADAM],
        *sections[SECTION_VENUE],
    ]
    for addon in selected_addons:
        summary = {**addon, "type": "addon"}
        if addon["provider"] == PROVIDER_CUSTOMER:
            customer_arranged.append(summary)
        else:
            provider_supplied.append(summary)

    return {
        "snapshot_version": 2,
        "verified": True,
        "language": lang,
        "display_name": content.get("display_name") or (master.get("service") or {}).get("name"),
        "preparation_notes": content.get("preparation_notes"),
        "special_instructions": content.get("special_instructions"),
        "prasadam_notes": content.get("prasadam_notes"),
        "venue_notes": content.get("venue_notes"),
        "disclaimer": disclaimer,
        "samagri_purchased": samagri_purchased,
        "alankaram_purchased": alankaram_purchased,
        "food_purchased": food_purchased,
        "selected_addons": selected_addons,
        "provider_supplied": provider_supplied,
        "customer_arranged": customer_arranged,
        "sections": sections,
        "items": flat,
        "pending_message": None,
    }


SECTION_RECOMMENDED = "recommended"
SECTION_KEEP_READY = "keep_ready"
KIT_NOTE = {
    "en": "You've chosen the B-Seva Samagri Kit. Your Pujari will bring the complete puja kit with them.",
    "hi": "आपने B-Seva सामग्री किट चुनी है। आपके पुजारी पूरी पूजा किट साथ लाएँगे।",
    "te": "మీరు B-Seva సామగ్రి కిట్‌ను ఎంచుకున్నారు. మీ పుజారి పూర్తి పూజా కిట్‌ను తమతో తీసుకువస్తారు.",
    "mr": "तुम्ही B-Seva सामग्री किट निवडली आहे. तुमचे पुजारी संपूर्ण पूजा किट सोबत आणतील.",
    "kn": "ನೀವು B-Seva ಸಾಮಗ್ರಿ ಕಿಟ್ ಆಯ್ಕೆ ಮಾಡಿದ್ದೀರಿ. ನಿಮ್ಮ ಪೂಜಾರಿ ಸಂಪೂರ್ಣ ಪೂಜಾ ಕಿಟ್ ತರುತ್ತಾರೆ.",
    "ta": "நீங்கள் B-Seva சாமக்ரி கிட்டைத் தேர்ந்தெடுத்துள்ளீர்கள். உங்கள் பூசாரி முழு பூஜை கிட்டையும் கொண்டு வருவார்.",
    "ml": "നിങ്ങൾ B-Seva സാമഗ്രി കിറ്റ് തിരഞ്ഞെടുത്തു. നിങ്ങളുടെ പൂജാരി പൂർണ്ണ പൂജാ കിറ്റ് കൊണ്ടുവരും.",
}
_SAMAGRI_CATEGORIES_EXCLUDED = ("PRASADAM", "FOOD", "FOOD_PRASADAM", "ALANKARAM", "DECORATION")


def customer_preparation_view(preparation: dict[str, Any] | None) -> dict[str, Any] | None:
    """What the customer is shown (email, receipt, booking page). The pujari and admins keep the full view.

    - Samagri kit NOT chosen: one complete "Recommended Samagri" list (every item, optional ones marked), with no
      "you arrange" / "in the kit" split. Items from other add-ons they did buy (alankaram, food) stay "Included".
    - Samagri kit chosen: a note that the Pujari brings the complete kit, then only what the customer keeps ready
      at home ("keep_ready"); the kit's own items are not listed."""
    if not preparation or not preparation.get("verified"):
        return preparation
    sections = preparation.get("sections") or {}
    included = list(sections.get(SECTION_INCLUDED) or [])
    customer = [*(sections.get(SECTION_CUSTOMER) or []), *(sections.get(SECTION_PRASADAM) or []),
                *(sections.get(SECTION_VENUE) or [])]
    optional = [{**it, "optional": True} for it in (sections.get(SECTION_OPTIONAL) or [])]
    lang = normalize_lang(preparation.get("language"))
    out = dict(preparation)
    out["audience"] = "customer"
    if preparation.get("samagri_purchased"):
        # The kit's items (puja samagri supplied with the kit) are the Pujari's to bring.
        other_addon_items = [
            it for it in included if str(it.get("category") or "PUJA_SAMAGRI").upper() in _SAMAGRI_CATEGORIES_EXCLUDED
        ]
        out["kit_selected"] = True
        out["kit_note"] = KIT_NOTE.get(lang, KIT_NOTE["en"])
        out["sections"] = {
            SECTION_INCLUDED: other_addon_items,
            SECTION_KEEP_READY: customer,
            SECTION_OPTIONAL: [it for it in optional if str(it.get("provided_by") or "").upper() != PROVIDER_BSEVA],
        }
    else:
        out["kit_selected"] = False
        out["kit_note"] = None
        out["sections"] = {
            SECTION_INCLUDED: included,
            SECTION_RECOMMENDED: [*customer, *optional],
        }
    out["provider_supplied"] = out["sections"].get(SECTION_INCLUDED) or []
    out["customer_arranged"] = []
    return out


def pujari_preparation_view(preparation: dict[str, Any] | None) -> dict[str, Any] | None:
    """What the pujari is shown: only what they bring. The customer's own list ("what you need to arrange") is
    written to the customer, so it is left out."""
    if not preparation:
        return preparation
    included = list((preparation.get("sections") or {}).get(SECTION_INCLUDED) or [])
    out = dict(preparation)
    out["audience"] = "pujari"
    out["sections"] = {SECTION_INCLUDED: included}
    out["items"] = included
    out["customer_arranged"] = []
    # These notes speak to the customer too ("Your assigned Pujari may confirm…").
    for key in ("preparation_notes", "special_instructions", "venue_notes", "prasadam_notes", "disclaimer"):
        out[key] = None
    return out


def checklist_item_label(item: dict[str, Any]) -> str:
    label = str(item.get("label") or item.get("name") or "Item")
    if item.get("optional") and item.get("section") != SECTION_OPTIONAL:
        return f"{label} (optional)"
    return label


def checklist_groups(preparation: dict[str, Any] | None) -> list[tuple[str, list[dict[str, Any]]]]:
    """What the customer is told on the receipt and booking email, in display order: the complete recommended
    list when they didn't choose the kit, or the kit note and what to keep ready when they did."""
    if not preparation:
        return []
    view = customer_preparation_view(preparation)
    if view and view.get("audience") == "customer":
        secs = view.get("sections") or {}
        if view.get("kit_selected"):
            groups = [
                ("Your Samagri Kit", [{"label": view.get("kit_note")}]),
                ("Please Keep These Ready at Home", secs.get(SECTION_KEEP_READY) or []),
                ("Included in Your Booking", secs.get(SECTION_INCLUDED) or []),
                ("Optional Items", secs.get(SECTION_OPTIONAL) or []),
            ]
        else:
            name = view.get("display_name")
            groups = [
                (f"Recommended Samagri for {name}" if name else "Recommended Samagri", secs.get(SECTION_RECOMMENDED) or []),
                ("Included in Your Booking", secs.get(SECTION_INCLUDED) or []),
            ]
        return [(label, items) for label, items in groups if items]
    sections = preparation.get("sections") or {}
    groups = [
        ("Included in Your Booking", sections.get(SECTION_INCLUDED) or preparation.get("provider_supplied") or []),
        (
            "You Need to Arrange",
            preparation.get("customer_arranged")
            or [
                *(sections.get(SECTION_CUSTOMER) or []),
                *(sections.get(SECTION_PRASADAM) or []),
                *(sections.get(SECTION_VENUE) or []),
            ],
        ),
        ("Optional Items", sections.get(SECTION_OPTIONAL) or []),
    ]
    return [(label, items) for label, items in groups if items]


def enrich_legacy_preparation_snapshot(
    payload: dict[str, Any],
    *,
    header: dict[str, Any],
    service: dict[str, Any],
) -> dict[str, Any]:
    """Upgrade old frozen payload shape and ownership without changing its copy."""
    content = {
        key: payload.get(key) or header.get(key)
        for key in (
            "preparation_notes",
            "special_instructions",
            "prasadam_notes",
            "venue_notes",
            "disclaimer",
        )
    }
    master = {
        "ok": True,
        "verified": bool(payload.get("verified", header.get("verified"))),
        "service": {
            **service,
            "name": payload.get("display_name") or header.get("service_name"),
        },
        "content": content,
        "items": list(payload.get("items") or []),
    }
    upgraded = build_preparation_view(
        master,
        samagri_purchased=bool(
            payload.get("samagri_purchased", header.get("samagri_purchased"))
        ),
        alankaram_purchased=bool(
            payload.get("alankaram_purchased", header.get("alankaram_purchased"))
        ),
        food_purchased=bool(payload.get("food_purchased", header.get("food_purchased"))),
        lang=str(payload.get("language") or header.get("language_code") or FALLBACK_LANG),
    )
    return {**payload, **upgraded}


def create_booking_preparation_snapshot(
    db: Session,
    *,
    booking_id: str,
    booking: dict,
    service_id: str,
    customer_id: str,
) -> dict[str, Any]:
    lang = customer_preferred_language(db, customer_id)
    master = load_service_preparation_master(db, service_id, lang)
    flags = package_flags_from_booking(booking)
    # If samagri_provider on service is included and customer paid total with component 0,
    # treat purchased when booking has samagri_charge or service default included after quote
    if not flags["samagri_purchased"]:
        # Infer from service if main booking used included provider and charge column missing historically
        svc = master.get("service") or {}
        if (svc.get("samagri_provider") or "").lower() == "included" and int(svc.get("samagri_price_paise") or 0) > 0:
            # only if charge was rolled into total — we don't know; leave false unless charge set
            pass

    view = build_preparation_view(
        master,
        samagri_purchased=flags["samagri_purchased"],
        alankaram_purchased=flags["alankaram_purchased"],
        food_purchased=flags["food_purchased"],
        lang=lang,
    )
    svc_name = view.get("display_name") or (master.get("service") or {}).get("name") or booking.get("service_name")
    review = (master.get("service") or {}).get("samagri_review_status") or "UNVERIFIED"
    verified = bool(view.get("verified"))

    # Clear prior snapshot rows for this booking (idempotent recreate)
    db.execute(text("DELETE FROM booking_samagri_snapshot WHERE booking_id = CAST(:id AS uuid)"), {"id": booking_id})
    db.execute(text("DELETE FROM booking_preparation_snapshot WHERE booking_id = CAST(:id AS uuid)"), {"id": booking_id})

    content = master.get("content") or {}
    db.execute(
        text(
            """
            INSERT INTO booking_preparation_snapshot (
              booking_id, language_code, service_name, review_status,
              samagri_purchased, alankaram_purchased, food_purchased,
              preparation_notes, special_instructions, prasadam_notes, venue_notes, disclaimer,
              verified, payload
            ) VALUES (
              CAST(:bid AS uuid), :lang, :sname, :rev,
              :sam, :alan, :food,
              :prep, :spec, :pras, :venue, :disc,
              :ver, CAST(:payload AS jsonb)
            )
            """
        ),
        {
            "bid": booking_id,
            "lang": lang,
            "sname": svc_name,
            "rev": review,
            "sam": flags["samagri_purchased"],
            "alan": flags["alankaram_purchased"],
            "food": flags["food_purchased"],
            "prep": view.get("preparation_notes") or content.get("preparation_notes"),
            "spec": view.get("special_instructions") or content.get("special_instructions"),
            "pras": view.get("prasadam_notes") or content.get("prasadam_notes"),
            "venue": view.get("venue_notes") or content.get("venue_notes"),
            "disc": view.get("disclaimer"),
            "ver": verified,
            "payload": json.dumps(view, default=str),
        },
    )

    if verified:
        for it in view.get("items") or []:
            db.execute(
                text(
                    """
                    INSERT INTO booking_samagri_snapshot (
                      booking_id, name, required, optional, customer_provided, instructions, sort_order,
                      quantity, unit, category, provided_by, language_code, item_key, section
                    ) VALUES (
                      CAST(:b AS uuid), :n, :req, :opt, :cp, :ins, :ord,
                      :qty, :unit, :cat, :prov, :lang, :ikey, :sec
                    )
                    """
                ),
                {
                    "b": booking_id,
                    "n": it["name"],
                    "req": it.get("required", True),
                    "opt": it.get("optional", False),
                    "cp": it.get("provided_by") == PROVIDER_CUSTOMER,
                    "ins": it.get("notes"),
                    "ord": it.get("sort_order") or 0,
                    "qty": it.get("quantity"),
                    "unit": it.get("unit"),
                    "cat": it.get("category"),
                    "prov": it.get("provided_by"),
                    "lang": lang,
                    "ikey": it.get("item_key"),
                    "sec": it.get("section"),
                },
            )
    return view


def get_booking_preparation(db: Session, booking_id: str, preferred_language: str | None = None) -> dict[str, Any]:
    """Return frozen snapshot when present; else live master (for preview)."""
    header = db.execute(
        text("SELECT * FROM booking_preparation_snapshot WHERE booking_id = CAST(:id AS uuid)"),
        {"id": booking_id},
    ).mappings().first()
    if header:
        payload = header.get("payload") or {}
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except Exception:
                payload = {}
        # Prefer payload; enrich with row-level items if needed
        if payload.get("sections"):
            out = dict(payload)
        else:
            rows = db.execute(
                text(
                    """
                    SELECT * FROM booking_samagri_snapshot
                    WHERE booking_id = CAST(:id AS uuid)
                    ORDER BY sort_order, name
                    """
                ),
                {"id": booking_id},
            ).mappings().all()
            sections: dict[str, list] = {k: [] for k in (
                SECTION_INCLUDED, SECTION_CUSTOMER, SECTION_PRASADAM, SECTION_VENUE, SECTION_OPTIONAL
            )}
            items = []
            for r in rows:
                it = {
                    "name": r["name"],
                    "label": r["name"] + (
                        f" — {r['quantity']} {r['unit']}" if r.get("quantity") is not None else ""
                    ),
                    "quantity": float(r["quantity"]) if r.get("quantity") is not None else None,
                    "unit": r.get("unit"),
                    "category": r.get("category"),
                    "provided_by": r.get("provided_by"),
                    "section": r.get("section") or SECTION_CUSTOMER,
                    "optional": r.get("optional"),
                    "required": r.get("required"),
                    "notes": r.get("instructions"),
                }
                sections.setdefault(it["section"], []).append(it)
                items.append(it)
            out = {
                "verified": bool(header.get("verified")),
                "language": header.get("language_code") or FALLBACK_LANG,
                "display_name": header.get("service_name"),
                "preparation_notes": header.get("preparation_notes"),
                "special_instructions": header.get("special_instructions"),
                "prasadam_notes": header.get("prasadam_notes"),
                "venue_notes": header.get("venue_notes"),
                "disclaimer": header.get("disclaimer"),
                "samagri_purchased": header.get("samagri_purchased"),
                "alankaram_purchased": header.get("alankaram_purchased"),
                "food_purchased": header.get("food_purchased"),
                "provider_supplied": sections[SECTION_INCLUDED],
                "customer_arranged": [
                    *sections[SECTION_CUSTOMER],
                    *sections[SECTION_PRASADAM],
                    *sections[SECTION_VENUE],
                ],
                "sections": sections,
                "items": items,
                "pending_message": None if header.get("verified") else PENDING_MSG.get(
                    normalize_lang(header.get("language_code")), PENDING_MSG["en"]
                ),
            }
        if int(out.get("snapshot_version") or 0) < 2 or any(
            key not in out for key in ("provider_supplied", "customer_arranged", "selected_addons")
        ):
            svc = db.execute(
                text(
                    """
                    SELECT s.samagri_provider, s.alankaram_provider, s.food_provider
                    FROM bookings b
                    JOIN services s ON s.id = b.service_id
                    WHERE b.id = CAST(:id AS uuid)
                    """
                ),
                {"id": booking_id},
            ).mappings().first()
            out = enrich_legacy_preparation_snapshot(
                out,
                header=dict(header),
                service=dict(svc) if svc else {},
            )
        out["from_snapshot"] = True
        out["review_status"] = header.get("review_status")
        return out

    # No snapshot yet — live preview (e.g. admin)
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        return {"verified": False, "error": "booking_not_found", "sections": {}}
    lang = normalize_lang(preferred_language) if preferred_language else customer_preferred_language(db, str(b["customer_id"]))
    master = load_service_preparation_master(db, str(b["service_id"]), lang)
    flags = package_flags_from_booking(dict(b))
    view = build_preparation_view(
        master,
        samagri_purchased=flags["samagri_purchased"],
        alankaram_purchased=flags["alankaram_purchased"],
        food_purchased=flags["food_purchased"],
        lang=lang,
    )
    view["from_snapshot"] = False
    return view
