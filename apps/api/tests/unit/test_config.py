from smart_capex_api.config import Settings


def test_cors_origins_are_explicitly_parsed() -> None:
    settings = Settings(api_cors_origins="http://one.invalid,http://two.invalid")
    assert settings.api_cors_origins == ("http://one.invalid", "http://two.invalid")
    assert "*" not in settings.api_cors_origins
