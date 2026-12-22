from datetime import date, datetime, time
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, field_validator

ServiceType = Literal["puja", "chadhava", "pravachan"]
ParticipationMode = Literal["offline", "online", "hybrid"]
PujaEventKind = Literal["group_live", "proxy"]
RegistrationParticipation = Literal["offline", "online"]
FamilyRelationship = Literal["self", "spouse", "parent", "child", "other"]

PreferredLang = Literal["en", "hi", "te", "mr", "ta", "kn", "ml"]
CalendarPref = Literal["lunar", "solar"]


def _coerce_calendar_pref(value):
    if value is None or value == "":
        return value
    return "lunar" if str(value).strip().lower() == "lunar" else "solar"


class RegisterIn(BaseModel):
    account_type: Literal["customer", "pujari"]
    name: str = Field(min_length=2, max_length=120)
    first_name: Optional[str] = Field(default=None, max_length=120)
    middle_name: Optional[str] = Field(default=None, max_length=120)
    last_name: Optional[str] = Field(default=None, max_length=120)
    email: EmailStr
    phone: str = Field(min_length=10, max_length=15)
    password: str = Field(min_length=8, max_length=128)
    otp: str = Field(min_length=4, max_length=8)
    # Set when the code came on WhatsApp through the MSG91 widget (request_token from /auth/phone-otp/request).
    phone_otp_token: Optional[str] = Field(default=None, max_length=2048)
    location: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    language: PreferredLang = "en"
    calendar_preference: CalendarPref = "solar"
    requested_level: Optional[int] = Field(default=None, ge=1, le=6)
    backup_phone: Optional[str] = None
    address: Optional[str] = None
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    country: Optional[str] = "India"
    registration_consent: bool = False
    terms_version: Optional[str] = None
    privacy_version: Optional[str] = None
    referral_code: Optional[str] = Field(default=None, max_length=40)

    @field_validator("calendar_preference", mode="before")
    @classmethod
    def _calendar_pref(cls, value):
        return _coerce_calendar_pref(value) or "solar"


class MePatchIn(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    first_name: Optional[str] = Field(default=None, max_length=120)
    middle_name: Optional[str] = Field(default=None, max_length=120)
    last_name: Optional[str] = Field(default=None, max_length=120)
    preferred_language: Optional[PreferredLang] = None
    calendar_preference: Optional[CalendarPref] = None
    phone: Optional[str] = Field(default=None, min_length=8, max_length=20)

    @field_validator("calendar_preference", mode="before")
    @classmethod
    def _calendar_pref(cls, value):
        return _coerce_calendar_pref(value)


class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class AddressIn(BaseModel):
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    country: Optional[str] = None
    location_label: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class CustomerProfileIn(AddressIn):
    preferred_language: Optional[PreferredLang] = None
    calendar_preference: Optional[CalendarPref] = None
    gstin: Optional[str] = Field(default=None, max_length=15)

    @field_validator("calendar_preference", mode="before")
    @classmethod
    def _calendar_pref(cls, value):
        return _coerce_calendar_pref(value)


class CustomerAddressIn(AddressIn):
    label: Optional[str] = Field(default=None, max_length=80)


class CustomerAddressPatchIn(BaseModel):
    label: Optional[str] = Field(default=None, max_length=80)
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    country: Optional[str] = None
    location_label: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class LoginIn(BaseModel):
    identifier: str
    password: str
    # Which sign-in page sent this. The CAPTCHA switch is chosen by it, so the account must belong to it; no
    # portal gets the stricter of the customer and pujari switches. Admin sign-in is never asked.
    portal: Optional[Literal["customer", "pujari", "admin"]] = None
    # Self-hosted CAPTCHA, when the Super Admin switch for this portal is on (app.captcha_settings).
    captcha_id: Optional[str] = Field(default=None, max_length=128)
    captcha_answer: Optional[str] = Field(default=None, max_length=16)


class OtpRequestIn(BaseModel):
    phone: Optional[str] = None
    email: Optional[EmailStr] = None
    purpose: Literal["register", "login", "verify"] = "register"
    # Registration codes: the account type being registered. It picks the CAPTCHA switch, and the code then
    # registers only that type. Without it the stricter switch applies.
    account_type: Optional[Literal["customer", "pujari"]] = None
    # Self-hosted CAPTCHA, when the Super Admin registration switch is on (app.captcha_settings).
    captcha_id: Optional[str] = Field(default=None, max_length=128)
    captcha_answer: Optional[str] = Field(default=None, max_length=16)


class OtpVerifyIn(BaseModel):
    phone: Optional[str] = None
    email: Optional[EmailStr] = None
    code: str
    purpose: Literal["register", "login", "verify"] = "register"


class PhoneOtpRequestIn(BaseModel):
    """WhatsApp code from the MSG91 OTP widget: to sign in or reset the password (registered mobile) or to register
    (the new mobile)."""
    phone: str = Field(max_length=20)
    purpose: Literal["login", "register", "reset"] = "login"
    portal: Optional[Literal["customer", "pujari"]] = None
    account_type: Optional[Literal["customer", "pujari"]] = None
    captcha_id: Optional[str] = Field(default=None, max_length=128)
    captcha_answer: Optional[str] = Field(default=None, max_length=16)


class PhoneOtpVerifyIn(BaseModel):
    request_token: str = Field(max_length=2048)
    code: str = Field(min_length=4, max_length=8)


class PhonePasswordResetIn(BaseModel):
    """Forgot password with a WhatsApp code (the request token from /auth/phone-otp/request, purpose=reset)."""
    request_token: str = Field(max_length=2048)
    code: str = Field(min_length=4, max_length=8)
    new_password: str = Field(min_length=8, max_length=128)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: dict


class LoginOut(BaseModel):
    """A token, or for a Super Admin the challenge to complete with a second code.

    method "totp": the code comes from the authenticator app (no email is sent). method "email": a code was
    emailed; totp_setup_required then says the authenticator app is set up right after it."""

    access_token: Optional[str] = None
    token_type: str = "bearer"
    user: Optional[dict] = None
    otp_required: bool = False
    method: Optional[Literal["email", "totp"]] = None
    totp_setup_required: bool = False
    challenge_token: Optional[str] = None
    email_hint: Optional[str] = None
    expires_in_minutes: Optional[int] = None


class LoginChallengeIn(BaseModel):
    challenge_token: str = Field(max_length=1000)


class LoginOtpIn(LoginChallengeIn):
    # A 6-digit code, or a recovery code such as "abcde-fghjk".
    code: str = Field(max_length=24)
    # Sent by clients that can show the authenticator setup screen. Without it (older app versions), a Super Admin
    # who has not set up the authenticator yet still signs in with the emailed code.
    totp_setup: bool = False


class TotpEnrollmentOut(BaseModel):
    enroll_token: str
    otpauth_uri: str
    qr_svg: str
    secret: str
    expires_in_minutes: int


class LoginCompleteOut(BaseModel):
    """A token, or (first sign-in after the emailed code) the authenticator setup to finish first."""

    access_token: Optional[str] = None
    token_type: str = "bearer"
    user: Optional[dict] = None
    totp_enrollment: Optional[TotpEnrollmentOut] = None
    recovery_codes_left: Optional[int] = None


class TotpEnrollIn(BaseModel):
    enroll_token: str = Field(max_length=2000)
    code: str = Field(max_length=12)


class TotpEnrollOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: dict
    recovery_codes: list[str]


class BookingCreateIn(BaseModel):
    idempotency_key: Optional[str] = Field(default=None, max_length=128)
    service_id: UUID
    pujari_id: Optional[UUID] = None
    package_type: Literal["basic", "standard", "premium"]
    mode: Literal["in_person", "temple", "virtual"]
    booking_date: date
    start_time: time
    location_label: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    special_instructions: Optional[str] = None
    terms_accepted: bool
    recurring: Optional[Literal["none", "weekly", "monthly", "selected_dates"]] = "none"
    recurring_count: Optional[int] = Field(default=None, ge=1, le=52)
    selected_dates: Optional[list[date]] = None
    referral_code: Optional[str] = Field(default=None, max_length=40)
    include_samagri: bool = False
    include_alankaram: bool = False
    include_food: bool = False
    customer_timezone: Optional[str] = Field(default=None, max_length=80)
    customer_country: Optional[str] = Field(default=None, max_length=80)
    # "cashfree" = pay online (booking waits for a verified payment); omitted/"wallet" = B-Seva wallet as before.
    payment_method: Optional[Literal["wallet", "cashfree"]] = None


class WalletLoadIn(BaseModel):
    amount_paise: int = Field(gt=0, le=500_000_00)


class WalletAdminCreditIn(BaseModel):
    amount_paise: int = Field(gt=0, le=500_000_00)
    # Offline payment proof (UPI ref / bank UTR / receipt no.) — unique per wallet.
    reference: str = Field(min_length=4, max_length=80)
    note: Optional[str] = Field(default=None, max_length=200)
    challenge_id: UUID
    otp: str = Field(max_length=12)
    mpin: str = Field(max_length=12)


class WalletManualRefundIn(BaseModel):
    """A customer's wallet balance paid back outside the app (customer wallet switched off)."""
    amount_paise: int = Field(gt=0, le=500_000_00)
    method: Literal["upi", "bank_transfer", "other"]
    # UPI reference / bank UTR of the payment made to the customer. Unique per customer.
    reference: str = Field(min_length=4, max_length=80)
    note: Optional[str] = Field(default=None, max_length=200)


class BlockIn(BaseModel):
    blocked: bool
    reason: Optional[str] = None


class VerifyPujariIn(BaseModel):
    verification_status: Literal["approved", "rejected", "under_review", "correction_required", "pending"]
    approved_level: Optional[int] = Field(default=None, ge=1, le=6)
    rejection_reason: Optional[str] = None
    internal_note: Optional[str] = None


class PujariLevelIn(BaseModel):
    approved_level: int = Field(ge=1, le=6)


class PricingIn(BaseModel):
    gst_percent: float
    peak_day_fee_paise: int = 0


class PujariRoleIn(BaseModel):
    title: str = Field(min_length=2, max_length=120)
    summary: Optional[str] = None
    examples: list[str] = Field(default_factory=list)


class PujariRoleUpdateIn(BaseModel):
    title: Optional[str] = Field(default=None, min_length=2, max_length=120)
    summary: Optional[str] = None
    examples: Optional[list[str]] = None


class LegalPointIn(BaseModel):
    title: str = Field(default="", max_length=200)
    body: str = Field(min_length=1, max_length=4000)


class LegalPolicyUpdateIn(BaseModel):
    title: Optional[str] = Field(default=None, min_length=2, max_length=200)
    version: Optional[str] = Field(default=None, min_length=1, max_length=40)
    points: list[LegalPointIn]


class LegalPolicyTranslationIn(BaseModel):
    language_code: Literal["hi", "te", "mr", "ta", "kn"]
    title: str = Field(min_length=2, max_length=200)
    points: list[LegalPointIn]


class ServiceIn(BaseModel):
    name: str
    slug: str
    description: Optional[str] = None
    short_description: Optional[str] = None
    full_description: Optional[str] = None
    benefits: Optional[str] = None
    local_name: Optional[str] = None
    spiritual_meaning: Optional[str] = None
    common_occasions: Optional[str] = None
    deity: Optional[str] = None
    tradition_notes: Optional[str] = None
    location_notes: Optional[str] = None
    whats_included: Optional[str] = None
    admin_notes: Optional[str] = None
    process_steps: Optional[list[dict]] = None
    priests_min: Optional[int] = Field(default=None, ge=1, le=20)
    priests_max: Optional[int] = Field(default=None, ge=1, le=20)
    homa_included: Optional[bool] = False
    prasadam_included: Optional[bool] = True
    sankalpa_required: Optional[bool] = True
    languages: Optional[list[str]] = None
    online_nri_price_paise: Optional[int] = None
    virtual_domestic_price_paise: Optional[int] = None
    virtual_international_price_paise: Optional[int] = None
    category: Optional[str] = "puja"  # legacy coarse tag
    service_type: Optional[ServiceType] = "puja"
    category_slugs: Optional[list[str]] = None  # multi-category assignment
    required_level: int = Field(ge=1, le=6)
    standard_price_paise: Optional[int] = None
    premium_price_paise: Optional[int] = None
    basic_price_paise: Optional[int] = None
    main_puja_price_paise: Optional[int] = None
    samagri_price_paise: Optional[int] = 0
    alankaram_price_paise: Optional[int] = 0
    food_price_paise: Optional[int] = 0
    # included | customer | pujari | reimbursable
    samagri_provider: Optional[Literal["included", "customer", "pujari", "reimbursable"]] = "included"
    alankaram_provider: Optional[Literal["included", "customer", "pujari", "reimbursable"]] = "included"
    food_provider: Optional[Literal["included", "customer", "pujari", "reimbursable"]] = "included"
    dakshina_share_percent: Optional[float] = Field(default=85, ge=0, le=100)
    # Fixed pujari dakshina per booking (paise). When set (> 0) it replaces the percentage.
    dakshina_amount_paise: Optional[int] = Field(default=None, ge=0)
    # Fixed dakshina for Premium bookings (paise). Only used with dakshina_amount_paise; empty = same amount.
    premium_dakshina_amount_paise: Optional[int] = Field(default=None, ge=0)
    # Dakshina % for Premium bookings (percentage mode). Empty = same % as Standard.
    premium_dakshina_share_percent: Optional[float] = Field(default=None, ge=0, le=100)
    muhurta_consultation_enabled: Optional[bool] = False
    muhurta_fee_paise: Optional[int] = None
    requires_muhurta: Optional[bool] = False
    duration_minutes: int = 90
    # Premium bookings; null = same as duration_minutes. Left unchanged when an older admin app does not send it.
    premium_duration_minutes: Optional[int] = Field(default=None, ge=15, le=43200)
    pujaris_required: Optional[int] = Field(default=1, ge=1, le=20)
    basic_pujaris_required: Optional[int] = Field(default=None, ge=1, le=20)
    standard_pujaris_required: Optional[int] = Field(default=None, ge=1, le=20)
    premium_pujaris_required: Optional[int] = Field(default=None, ge=1, le=20)
    virtual_available: bool = False
    # Minimum notice before booking start (hours). Common presets: 2=instant, 24=1 day, 48=2 days.
    booking_lead_hours: int = Field(default=48, ge=1, le=720)
    active: bool = True
    samagri_available: Optional[bool] = True
    # Customers can buy the kit on Standard/virtual bookings. None (older admin apps) keeps the saved value.
    samagri_kit_addon_enabled: Optional[bool] = None
    alankaram_available: Optional[bool] = False
    food_available: Optional[bool] = False
    image_path: Optional[str] = None
    image_url: Optional[str] = None
    search_aliases: Optional[list[str]] = None
    is_popular: Optional[bool] = False
    is_featured_home: Optional[bool] = False
    is_seasonal: Optional[bool] = False
    display_order: Optional[int] = 1000
    homepage_rank: Optional[int] = None
    pricing_status: Optional[Literal["priced", "awaiting_pricing"]] = None
    samagri_review_status: Optional[Literal["UNVERIFIED", "VERIFIED", "NEEDS_REVIEW"]] = None
    # Optional EN translation payload (also stored on services columns for defaults)
    translation_en: Optional[dict] = None


class ServiceCategoryIn(BaseModel):
    slug: str = Field(min_length=2, max_length=80)
    name: str = Field(min_length=2, max_length=120)
    description: Optional[str] = None
    sort_order: int = 0
    active: bool = True


class DocumentMetaIn(BaseModel):
    document_type: Literal["certificate", "identity", "supporting", "driving_licence"]
    storage_path: str


class PujariProfileIn(BaseModel):
    full_name: Optional[str] = None
    first_name: Optional[str] = Field(default=None, max_length=120)
    middle_name: Optional[str] = Field(default=None, max_length=120)
    last_name: Optional[str] = Field(default=None, max_length=120)
    father_name: Optional[str] = None
    gotra: Optional[str] = None
    pravara: Optional[str] = None
    date_of_birth: Optional[date] = None
    gender: Optional[Literal["male", "female", "other"]] = None
    native_place: Optional[str] = None
    permanent_address: Optional[str] = None
    present_address: Optional[str] = None
    mobile_number: Optional[str] = None
    whatsapp_number: Optional[str] = None
    qualifications: Optional[list[str]] = None
    qualification_year: Optional[int] = Field(default=None, ge=1950, le=2100)
    sampradaya: Optional[Literal["smartha", "madhwa", "vaishnava"]] = None
    website_publication_consent: Optional[bool] = None
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    pincode: Optional[str] = None
    country: Optional[str] = None
    location_label: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    languages: Optional[list[str]] = None
    specializations: Optional[list[str]] = None
    experience_years: Optional[int] = Field(default=None, ge=0, le=80)
    available: Optional[bool] = None
    service_radius_km: Optional[float] = Field(default=None, ge=1, le=100)
    bank_account_last4: Optional[str] = Field(default=None, max_length=4)
    bank_account_number: Optional[str] = Field(default=None, max_length=32)
    bank_account_confirm: Optional[str] = Field(default=None, max_length=32)
    bank_ifsc: Optional[str] = Field(default=None, max_length=11)
    bank_holder_name: Optional[str] = Field(default=None, max_length=120)
    bank_name: Optional[str] = Field(default=None, max_length=120)
    upi_id: Optional[str] = Field(default=None, max_length=256)
    # How the pujari wants to receive payouts (their choice); the chosen details must be complete.
    payout_method: Optional[Literal["upi", "bank"]] = None
    onboarding_step: Optional[int] = Field(default=None, ge=1, le=6)
    licence_type: Optional[Literal["driving_licence", "cab_commercial", "other", "none"]] = None
    licence_number: Optional[str] = Field(default=None, max_length=40)


class JoiningFeeWaiveIn(BaseModel):
    reason: Optional[str] = Field(default=None, max_length=500)


class BookingRejectIn(BaseModel):
    reason: Optional[str] = Field(default=None, max_length=500)


class NoShowPenaltyIn(BaseModel):
    waive: bool = False
    reason: Optional[str] = Field(default=None, max_length=500)


class MuhurtaConsultationIn(BaseModel):
    service_id: UUID
    appointment_date: date
    appointment_time: str = Field(min_length=4, max_length=16)  # HH:MM or HH:MM:SS
    preferred_dates: Optional[list[date]] = None
    notes: Optional[str] = Field(default=None, max_length=2000)


class ServiceRecommendationIn(BaseModel):
    service_id: UUID
    title: str = Field(min_length=2, max_length=200)
    description: Optional[str] = None
    audience: Optional[str] = "customer"
    month_number: Optional[int] = Field(default=None, ge=1, le=12)
    recurrence_hint: Optional[str] = None
    active: bool = True
    sort_order: int = 0


class PujariProfileSubmitIn(BaseModel):
    final_submission_consent: bool
    terms_version: Optional[str] = None
    privacy_version: Optional[str] = None


class PujariApplyLevelIn(BaseModel):
    requested_level: int = Field(ge=1, le=6)


class PujariBlockDateIn(BaseModel):
    blocked_date: date
    reason: Optional[str] = Field(default=None, max_length=500)


class AdminUserIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    phone: str = Field(min_length=10, max_length=15)
    password: str = Field(min_length=8, max_length=128)
    role: Literal["customer", "pujari"]
    requested_level: Optional[int] = Field(default=2, ge=1, le=6)
    location: Optional[str] = None
    # When True, mark under_review so admin can finish profile then verify.
    # When False (default), create as pending / profile incomplete ("complete later").
    complete_profile_now: bool = False


class AdminCustomerUpdateIn(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    email: Optional[EmailStr] = None
    phone: Optional[str] = Field(default=None, min_length=10, max_length=15)
    location: Optional[str] = None
    preferred_language: Optional[PreferredLang] = None


class BookingAssignIn(BaseModel):
    pujari_id: str
    force_assign: bool = False


class PujariServiceOffersIn(BaseModel):
    """Bulk apply for catalog services (add-only)."""
    service_ids: list[str] = Field(default_factory=list)


class PujariServiceApplyIn(BaseModel):
    service_id: str


class PujariVerifiedServicesIn(BaseModel):
    """Admin/Head Pujari: official verified service list used for booking matching."""
    service_ids: list[str] = Field(default_factory=list)


class FcmTokenIn(BaseModel):
    token: str = Field(min_length=20, max_length=4096)
    platform: Literal["web", "android", "ios"] = "web"


class FcmTokenRemoveIn(BaseModel):
    token: str = Field(min_length=20, max_length=4096)


class TempleIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    description: Optional[str] = None
    deity: Optional[str] = Field(default=None, max_length=120)
    address: Optional[str] = None
    city: Optional[str] = Field(default=None, max_length=120)
    state: Optional[str] = Field(default=None, max_length=120)
    pincode: Optional[str] = Field(default=None, max_length=12)
    timings: Optional[str] = Field(default=None, max_length=120)
    contact_phone: Optional[str] = Field(default=None, max_length=20)
    contact_email: Optional[str] = Field(default=None, max_length=320)
    pujari_name: Optional[str] = Field(default=None, max_length=120)
    website: Optional[str] = None
    active: bool = True


class TempleBulkIn(BaseModel):
    items: list[dict] = Field(default_factory=list, max_length=2000)


class FamilyMemberSnapshot(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    gotra: Optional[str] = Field(default=None, max_length=80)
    gotra_unknown: bool = False
    relationship: FamilyRelationship = "other"
    date_of_birth: Optional[date] = None


class FamilyMemberIn(FamilyMemberSnapshot):
    notes: Optional[str] = Field(default=None, max_length=500)


class FamilyMemberPatchIn(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    gotra: Optional[str] = Field(default=None, max_length=80)
    gotra_unknown: Optional[bool] = None
    relationship: Optional[FamilyRelationship] = None
    date_of_birth: Optional[date] = None
    notes: Optional[str] = Field(default=None, max_length=500)


class SevaEventRegisterIn(BaseModel):
    idempotency_key: Optional[str] = Field(default=None, max_length=128)
    participation_mode: RegistrationParticipation = "offline"
    package_id: Optional[UUID] = None
    primary_name: Optional[str] = Field(default=None, max_length=120)
    gotra: Optional[str] = Field(default=None, max_length=80)
    gotra_unknown: bool = False
    sankalp_text: Optional[str] = Field(default=None, max_length=2000)
    family_members: Optional[list[FamilyMemberSnapshot]] = None
    prasad_address_id: Optional[UUID] = None


class SevaEventIn(BaseModel):
    service_id: UUID
    assigned_pujari_id: Optional[UUID] = None
    temple_id: Optional[UUID] = None
    title: Optional[str] = Field(default=None, max_length=200)
    description: Optional[str] = Field(default=None, max_length=4000)
    start_at: datetime
    end_at: Optional[datetime] = None
    booking_cutoff_at: Optional[datetime] = None
    capacity: Optional[int] = Field(default=None, ge=1, le=100000)
    status: Optional[Literal["draft", "published", "cancelled", "completed", "live"]] = "draft"
    participation_mode: ParticipationMode = "offline"
    puja_event_kind: Optional[PujaEventKind] = None
    is_free: bool = False
    price_paise: Optional[int] = Field(default=None, ge=0)
    online_enabled: bool = False
    language_code: Optional[str] = Field(default=None, max_length=10)
    tithi: Optional[str] = Field(default=None, max_length=80)
    festival_slug: Optional[str] = Field(default=None, max_length=80)
    series_id: Optional[UUID] = None
    session_number: Optional[int] = Field(default=None, ge=1, le=365)
    published: bool = False


class SevaEventPatchIn(BaseModel):
    assigned_pujari_id: Optional[UUID] = None
    temple_id: Optional[UUID] = None
    title: Optional[str] = Field(default=None, max_length=200)
    description: Optional[str] = Field(default=None, max_length=4000)
    start_at: Optional[datetime] = None
    end_at: Optional[datetime] = None
    booking_cutoff_at: Optional[datetime] = None
    capacity: Optional[int] = Field(default=None, ge=1, le=100000)
    status: Optional[Literal["draft", "published", "cancelled", "completed", "live"]] = None
    participation_mode: Optional[ParticipationMode] = None
    puja_event_kind: Optional[PujaEventKind] = None
    is_free: Optional[bool] = None
    price_paise: Optional[int] = Field(default=None, ge=0)
    online_enabled: Optional[bool] = None
    language_code: Optional[str] = Field(default=None, max_length=10)
    tithi: Optional[str] = Field(default=None, max_length=80)
    festival_slug: Optional[str] = Field(default=None, max_length=80)
    series_id: Optional[UUID] = None
    session_number: Optional[int] = Field(default=None, ge=1, le=365)
    published: Optional[bool] = None
    proof_released: Optional[bool] = None
    cancellation_reason: Optional[str] = Field(default=None, max_length=500)


class ServicePackageIn(BaseModel):
    slug: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=120)
    price_paise: int = Field(ge=0)
    max_members: int = Field(default=1, ge=1, le=50)
    prasad_included: bool = False
    inclusions: Optional[str] = Field(default=None, max_length=2000)
    active: bool = True
    sort_order: int = 0


class ServicePackagePatchIn(BaseModel):
    slug: Optional[str] = Field(default=None, min_length=1, max_length=80)
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    price_paise: Optional[int] = Field(default=None, ge=0)
    max_members: Optional[int] = Field(default=None, ge=1, le=50)
    prasad_included: Optional[bool] = None
    inclusions: Optional[str] = Field(default=None, max_length=2000)
    active: Optional[bool] = None
    sort_order: Optional[int] = None


class SevaDiscoveryLinkIn(BaseModel):
    link_type: Literal["puja", "chadhava", "pravachan", "festival", "tithi", "deity_day"]
    service_id: Optional[UUID] = None
    event_id: Optional[UUID] = None
    festival_slug: Optional[str] = Field(default=None, max_length=80)
    tithi: Optional[str] = Field(default=None, max_length=80)
    month_number: Optional[int] = Field(default=None, ge=1, le=12)
    day_number: Optional[int] = Field(default=None, ge=1, le=31)
    title: Optional[str] = Field(default=None, max_length=200)
    sort_order: int = 0
    active: bool = True

