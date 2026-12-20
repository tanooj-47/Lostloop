"""Versioned synthetic evaluation dataset (dev calibration + held-out test split) for LostLoop Phase 8."""

from __future__ import annotations

import io
from dataclasses import dataclass, field
from PIL import Image, ImageDraw


@dataclass(frozen=True)
class EvalReport:
    report_id: str
    report_type: str  # LOST or FOUND
    title: str
    description: str
    category: str
    brand: str | None = None
    color: str | None = None
    days_offset: int | None = 0
    distance_km: float | None = 0.2
    image_specs: tuple[str, ...] = ()
    tags: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class EvalQuery:
    query: EvalReport
    relevant_ids: tuple[str, ...]
    case_type: str


def render_synthetic_item_image(spec: str) -> bytes:
    """Render deterministic synthetic item images for reproducible CLIP evaluation without binary bloat."""
    img = Image.new("RGB", (224, 224), (240, 242, 245))
    draw = ImageDraw.Draw(img)

    if spec == "black_wallet_front":
        draw.rectangle([42, 64, 182, 160], fill=(24, 24, 28), outline=(70, 70, 78), width=3)
        draw.ellipse([142, 98, 162, 118], fill=(210, 214, 220))
    elif spec == "black_wallet_open":
        draw.rectangle([30, 56, 194, 168], fill=(30, 30, 35), outline=(85, 85, 92), width=3)
        draw.line([112, 56, 112, 168], fill=(90, 90, 96), width=3)
        draw.ellipse([155, 102, 173, 120], fill=(205, 210, 218))
    elif spec == "red_wallet":
        draw.rectangle([42, 64, 182, 160], fill=(175, 32, 38), outline=(120, 18, 22), width=3)
        draw.ellipse([142, 98, 162, 118], fill=(220, 190, 90))
    elif spec == "silver_laptop":
        draw.rectangle([36, 48, 188, 152], fill=(205, 210, 216), outline=(130, 136, 145), width=3)
        draw.rectangle([44, 56, 180, 144], fill=(40, 48, 60))
        draw.polygon([(24, 152), (200, 152), (212, 176), (12, 176)], fill=(195, 200, 208))
    elif spec == "silver_tablet":
        draw.rectangle([62, 36, 162, 184], fill=(202, 208, 214), outline=(120, 125, 132), width=3)
        draw.rectangle([70, 46, 154, 174], fill=(30, 36, 46))
    elif spec == "blue_bottle":
        draw.rectangle([82, 46, 142, 186], fill=(34, 98, 188), outline=(22, 68, 132), width=3)
        draw.rectangle([94, 28, 130, 46], fill=(45, 50, 58))
    elif spec == "black_powerbank":
        draw.rectangle([68, 44, 156, 176], fill=(26, 28, 32), outline=(65, 68, 74), width=3)
        draw.rectangle([92, 54, 132, 62], fill=(95, 180, 255))
    elif spec == "white_earbuds":
        draw.rounded_rectangle([64, 58, 160, 166], radius=24, fill=(250, 250, 252), outline=(185, 190, 198), width=3)
        draw.ellipse([106, 114, 118, 126], fill=(40, 190, 95))
    elif spec == "key_fob":
        draw.ellipse([48, 84, 98, 134], outline=(165, 172, 180), width=6)
        draw.rounded_rectangle([94, 72, 174, 146], radius=14, fill=(35, 38, 44), outline=(80, 84, 92), width=2)
    elif spec == "green_backpack":
        draw.rounded_rectangle([54, 42, 170, 186], radius=20, fill=(38, 108, 68), outline=(24, 74, 45), width=3)
        draw.rectangle([72, 114, 152, 168], fill=(30, 88, 54))

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


DEV_CANDIDATES: tuple[EvalReport, ...] = (
    EvalReport(
        report_id="dev_f_wallet",
        report_type="FOUND",
        title="Black leather bifold wallet with silver crest",
        description="Found a black leather wallet with a small silver emblem near the library entrance.",
        category="WALLET_BAG",
        brand="Fossil",
        color="Black",
        days_offset=0,
        distance_km=0.15,
        image_specs=("black_wallet_front", "black_wallet_open"),
    ),
    EvalReport(
        report_id="dev_f_red_wallet",
        report_type="FOUND",
        title="Red leather wallet with gold clasp",
        description="Found a red leather wallet with a gold emblem near the library.",
        category="WALLET_BAG",
        brand="Coach",
        color="Red",
        days_offset=1,
        distance_km=0.2,
        image_specs=("red_wallet",),
    ),
    EvalReport(
        report_id="dev_f_powerbank",
        report_type="FOUND",
        title="Black portable battery charger",
        description="Found a black rectangular Anker powerbank in the library reading room.",
        category="ELECTRONICS",
        brand="Anker",
        color="Black",
        days_offset=0,
        distance_km=0.1,
        image_specs=("black_powerbank",),
    ),
    EvalReport(
        report_id="dev_f_laptop",
        report_type="FOUND",
        title="Silver 14-inch MacBook Pro",
        description="Found a silver aluminum laptop in Engineering Building room 204.",
        category="ELECTRONICS",
        brand="Apple",
        color="Silver",
        days_offset=1,
        distance_km=0.4,
        image_specs=("silver_laptop",),
    ),
)

DEV_QUERIES: tuple[EvalQuery, ...] = (
    EvalQuery(
        query=EvalReport(
            report_id="dev_q_wallet",
            report_type="LOST",
            title="Dark leather billfold",
            description="Lost my black leather billfold with a silver logo outside the central library.",
            category="WALLET_BAG",
            brand="Fossil",
            color="Black",
            days_offset=0,
            distance_km=0.0,
            image_specs=("black_wallet_front",),
        ),
        relevant_ids=("dev_f_wallet",),
        case_type="strong_multimodal_synonym",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="dev_q_laptop",
            report_type="LOST",
            title="Silver Apple notebook computer",
            description="Left my silver MacBook laptop in an engineering lecture hall.",
            category="ELECTRONICS",
            brand="Apple",
            color="Silver",
            days_offset=0,
            distance_km=0.0,
            image_specs=("silver_laptop",),
        ),
        relevant_ids=("dev_f_laptop",),
        case_type="strong_electronics",
    ),
)


HELD_OUT_CANDIDATES: tuple[EvalReport, ...] = (
    EvalReport(
        report_id="test_f_wallet_match",
        report_type="FOUND",
        title="Black leather cardholder wallet",
        description="Found a black leather wallet with a metallic silver badge on the library steps.",
        category="WALLET_BAG",
        brand="Fossil",
        color="Black",
        days_offset=1,
        distance_km=0.25,
        image_specs=("black_wallet_front", "black_wallet_open"),
    ),
    EvalReport(
        report_id="test_f_wallet_hard_neg",
        report_type="FOUND",
        title="Burgundy leather wallet",
        description="Found a red leather wallet with a brass snap near the library.",
        category="WALLET_BAG",
        brand="Coach",
        color="Red",
        days_offset=1,
        distance_km=0.2,
        image_specs=("red_wallet",),
    ),
    EvalReport(
        report_id="test_f_powerbank_visual_neg",
        report_type="FOUND",
        title="Matte black USB battery pack",
        description="Found a small black rectangular charger with blue LED near the library.",
        category="ELECTRONICS",
        brand="Anker",
        color="Black",
        days_offset=0,
        distance_km=0.15,
        image_specs=("black_powerbank",),
    ),
    EvalReport(
        report_id="test_f_earbuds_match",
        report_type="FOUND",
        title="White wireless earbuds charging case",
        description="Found white AirPods wireless earphone case in student union cafe.",
        category="ELECTRONICS",
        brand="Apple",
        color="White",
        days_offset=2,
        distance_km=0.3,
        image_specs=("white_earbuds",),
    ),
    EvalReport(
        report_id="test_f_bottle_no_img",
        report_type="FOUND",
        title="Blue insulated steel water bottle",
        description="Found a blue Hydro Flask bottle on the gymnasium bleachers.",
        category="OTHER",
        brand="Hydro Flask",
        color="Blue",
        days_offset=0,
        distance_km=0.1,
        image_specs=(),
    ),
    EvalReport(
        report_id="test_f_tablet_hard_neg",
        report_type="FOUND",
        title="Silver 11-inch iPad tablet",
        description="Found a silver tablet computer in science hall.",
        category="ELECTRONICS",
        brand="Apple",
        color="Silver",
        days_offset=1,
        distance_km=0.5,
        image_specs=("silver_tablet",),
    ),
    EvalReport(
        report_id="test_f_laptop_match",
        report_type="FOUND",
        title="Silver laptop computer 14 inch",
        description="Found a silver MacBook Pro in science hall lab.",
        category="ELECTRONICS",
        brand="Apple",
        color="Silver",
        days_offset=0,
        distance_km=0.3,
        image_specs=("silver_laptop",),
    ),
    EvalReport(
        report_id="test_f_keyfob_match",
        report_type="FOUND",
        title="Car key fob on silver keyring",
        description="Found a black remote car key fob attached to a metal keyring in parking lot B.",
        category="KEYS",
        brand="Honda",
        color="Black",
        days_offset=1,
        distance_km=0.4,
        image_specs=("key_fob",),
    ),
    EvalReport(
        report_id="test_f_backpack_match",
        report_type="FOUND",
        title="Forest green canvas daypack",
        description="Found a green rucksack backpack with front zip pocket.",
        category="WALLET_BAG",
        brand="Fjallraven",
        color="Green",
        days_offset=None,
        distance_km=None,
        image_specs=("green_backpack",),
    ),
)

HELD_OUT_QUERIES: tuple[EvalQuery, ...] = (
    EvalQuery(
        query=EvalReport(
            report_id="test_q_wallet",
            report_type="LOST",
            title="Lost item dark leather billfold",
            description="Lost my black leather billfold with a small silver emblem near the library.",
            category="WALLET_BAG",
            brand="Fossil",
            color="Black",
            days_offset=0,
            distance_km=0.0,
            image_specs=("black_wallet_front",),
        ),
        relevant_ids=("test_f_wallet_match",),
        case_type="strong_multimodal_plus_hard_neg",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="test_q_earbuds",
            report_type="LOST",
            title="AirPods wireless earphones in white case",
            description="Missing my white wireless earbuds charging case from the student union.",
            category="ELECTRONICS",
            brand="Apple",
            color="White",
            days_offset=0,
            distance_km=0.0,
            image_specs=("white_earbuds",),
        ),
        relevant_ids=("test_f_earbuds_match",),
        case_type="synonym_paraphrase",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="test_q_bottle_missing_img",
            report_type="LOST",
            title="Blue Hydro Flask bottle",
            description="Left my blue insulated stainless steel water bottle at the gym.",
            category="OTHER",
            brand="Hydro Flask",
            color="Blue",
            days_offset=0,
            distance_km=0.0,
            image_specs=(),
        ),
        relevant_ids=("test_f_bottle_no_img",),
        case_type="missing_images",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="test_q_laptop_ambiguous",
            report_type="LOST",
            title="Silver Apple computer",
            description="Lost silver laptop notebook in science building.",
            category="ELECTRONICS",
            brand="Apple",
            color="Silver",
            days_offset=0,
            distance_km=0.0,
            image_specs=("silver_laptop",),
        ),
        relevant_ids=("test_f_laptop_match",),
        case_type="same_category_tablet_hard_negative",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="test_q_keyfob_short",
            report_type="LOST",
            title="Honda key fob",
            description="",
            category="KEYS",
            brand="Honda",
            color="Black",
            days_offset=0,
            distance_km=0.0,
            image_specs=("key_fob",),
        ),
        relevant_ids=("test_f_keyfob_match",),
        case_type="incomplete_empty_description",
    ),
    EvalQuery(
        query=EvalReport(
            report_id="test_q_backpack_missing_meta",
            report_type="LOST",
            title="Green canvas backpack",
            description="Lost green rucksack with front pocket.",
            category="WALLET_BAG",
            brand="Fjallraven",
            color="Green",
            days_offset=None,
            distance_km=None,
            image_specs=("green_backpack",),
        ),
        relevant_ids=("test_f_backpack_match",),
        case_type="missing_location_and_time",
    ),
)
