from app.platform_config import _DEFAULTS


def test_samagri_note_defaults_to_blank_so_translations_are_used():
    assert _DEFAULTS["pujari_customer_arranges_samagri_text"] == ""


def test_public_config_exposes_samagri_note():
    import inspect

    from app.routers import lifecycle

    assert "pujari_customer_arranges_samagri_text" in inspect.getsource(lifecycle.public_config)
