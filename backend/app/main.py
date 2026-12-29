import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError, ProgrammingError, SQLAlchemyError

from app.config import settings
from app import env_loader  # noqa: F401 — load .env into os.environ
from app import access_log
from app.routers import (
    account,
    admin_compliance,
    admin_insights,
    admin_security,
    admin,
    admin_pujari,
    admin_seva,
    auth,
    bookings,
    captcha,
    consultations,
    customer,
    lifecycle,
    meetings,
    notifications,
    ops,
    payments,
    payouts,
    devices,
    promos,
    pujari,
    reports,
    seva,
    support,
    temples,
    tickets,
    wallet,
    whatsapp_webhook,
)
from app.routers import app_versions as app_versions_router
from app.routers import head_bookings
from app.routers import food as food_router
from app.routers import news as news_router
from app.routers import sections as sections_router


logger = logging.getLogger("bseva.api")
# Query strings (e.g. the WhatsApp webhook verify token) never reach the access log.
access_log.install()

@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Schema migrations are NOT run on cold start (Vercel serverless).
    # Run separately: `cd backend && python -c "from app.schema_migrate import ensure_schema; ensure_schema()"`
    # or apply SQL under supabase/migrations/.
    try:
        from app.services.firebase_notifications import init_firebase

        init_firebase()
    except Exception:
        pass
    yield


app = FastAPI(title="BSeva API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_origin_regex=(
        r"https?://(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?"
        if settings.environment == "development"
        else None
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(auth.router, prefix="/api/v1")
app.include_router(account.router, prefix="/api/v1")
app.include_router(captcha.router, prefix="/api/v1")
app.include_router(admin_compliance.router, prefix="/api/v1")
app.include_router(bookings.router, prefix="/api/v1")
app.include_router(admin_security.router, prefix="/api/v1")
app.include_router(meetings.router, prefix="/api/v1")
app.include_router(wallet.router, prefix="/api/v1")
app.include_router(wallet.admin_router, prefix="/api/v1")
app.include_router(admin.router, prefix="/api/v1")
app.include_router(temples.router, prefix="/api/v1")
app.include_router(admin_pujari.router, prefix="/api/v1")
app.include_router(customer.router, prefix="/api/v1")
app.include_router(pujari.router, prefix="/api/v1")
app.include_router(lifecycle.router, prefix="/api/v1")
app.include_router(consultations.router, prefix="/api/v1")
app.include_router(ops.router, prefix="/api/v1")
app.include_router(head_bookings.router, prefix="/api/v1")
app.include_router(reports.router, prefix="/api/v1")
app.include_router(admin_insights.router, prefix="/api/v1")
app.include_router(promos.router, prefix="/api/v1")
app.include_router(support.router, prefix="/api/v1")
app.include_router(tickets.router, prefix="/api/v1")
app.include_router(notifications.router, prefix="/api/v1")
app.include_router(seva.router, prefix="/api/v1")
app.include_router(admin_seva.router, prefix="/api/v1")
app.include_router(whatsapp_webhook.router, prefix="/api/v1")
app.include_router(payments.router, prefix="/api/v1")
app.include_router(payouts.router, prefix="/api/v1")
app.include_router(devices.router, prefix="/api/v1")
app.include_router(app_versions_router.router, prefix="/api/v1")
app.include_router(news_router.router, prefix="/api/v1")
app.include_router(food_router.router, prefix="/api/v1")
app.include_router(sections_router.router, prefix="/api/v1")

try:
    from fastapi.staticfiles import StaticFiles
    from app.catalog_images import public_images_root

    _images = public_images_root()
    if _images and _images.is_dir():
        app.mount("/images", StaticFiles(directory=str(_images)), name="catalog-images")
except Exception:
    pass


def _read_only_mode() -> bool:
    return os.environ.get("READ_ONLY_MODE", "").strip().lower() in ("1", "true", "yes")


@app.middleware("http")
async def read_only_freeze(request: Request, call_next):
    # Cutover write freeze: reads keep working, every write (and the cron endpoints, which mutate on GET) gets 503.
    path = request.url.path
    if _read_only_mode() and path.startswith("/api/") and (
        request.method not in ("GET", "HEAD", "OPTIONS") or path.startswith("/api/v1/ops/cron/")
    ):
        return JSONResponse(
            status_code=503,
            content={"detail": "B-Seva is being upgraded. Please try again in a few minutes.", "code": "MAINTENANCE"},
            headers={"Retry-After": "600"},
        )
    return await call_next(request)


@app.exception_handler(OperationalError)
async def database_unavailable(_request: Request, _exc: OperationalError):
    return JSONResponse(
        status_code=503,
        content={
            "detail": "The database is temporarily unavailable. Please try again shortly.",
        },
    )


def _database_error_response(request: Request, exc: SQLAlchemyError, label: str) -> JSONResponse:
    # Driver messages name tables, columns and constraints; only local development shows them to the client.
    msg = str(getattr(exc, "orig", None) or exc).split("\n")[0][:240]
    logger.error("%s on %s %s: %s", label, request.method, request.url.path, msg)
    if (settings.environment or "").strip().lower() == "development":
        return JSONResponse(status_code=500, content={"detail": f"{label}: {msg}"})
    return JSONResponse(status_code=500, content={"detail": "Something went wrong. Please try again."})


@app.exception_handler(ProgrammingError)
async def database_schema_error(request: Request, exc: ProgrammingError):
    return _database_error_response(request, exc, "Database schema error")


@app.exception_handler(SQLAlchemyError)
async def database_error(request: Request, exc: SQLAlchemyError):
    return _database_error_response(request, exc, "Database error")


@app.get("/health")
@app.get("/api/health")
def health():
    return {"ok": True, "service": "bseva-api"}


@app.get("/api/ready")
def ready():
    """Readiness for deploy health gates: the database answers and the app version is known."""
    import os

    from sqlalchemy import text as _text

    from app.db import engine

    try:
        with engine.connect() as conn:
            conn.execute(_text("SELECT 1"))
    except Exception:
        return JSONResponse(status_code=503, content={"ok": False, "database": "unavailable"})
    return {
        "ok": True,
        "database": "ok",
        "environment": settings.environment,
        "version": os.environ.get("APP_VERSION", "unknown"),
    }
