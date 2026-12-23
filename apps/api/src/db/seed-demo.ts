import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReportCategory, ReportType, UserRole } from "@lostloop/shared";
import { logger } from "../config/logger.js";
import { processReportMatching } from "../services/matching/matching.service.js";
import { hashPassword } from "../utils/crypto.js";
import { closePool, getPool } from "./pool.js";

export function demoUuid(key: string): string {
  const hex = crypto.createHash("sha256").update(`lostloop-demo:${key}`).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface SeedCounter {
  created: number;
  skipped: number;
}

export interface DemoSeedSummary {
  users: SeedCounter;
  lostReports: SeedCounter;
  foundReports: SeedCounter;
  matchesGenerated: number;
  claims: SeedCounter;
  handovers: SeedCounter;
  notifications: SeedCounter;
  moderationCases: SeedCounter;
  suspiciousAlerts: SeedCounter;
  auditLogs: SeedCounter;
}

interface DemoUserSpec {
  key: string;
  email: string;
  fullName: string;
  role: UserRole;
}

interface DemoReportSpec {
  key: string;
  ownerKey: string;
  reportType: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  itemBrand: string | null;
  itemColor: string | null;
  itemIdentifiers: string | null;
  locationDescription: string;
  lng: number;
  lat: number;
  daysAgo: number;
  status: "OPEN" | "PENDING_RETURN" | "CLOSED";
  moderationStatus: "APPROVED" | "PENDING_REVIEW";
}

const DEMO_USERS: DemoUserSpec[] = [
  { key: "user_aarav", email: "aarav.user@demo.lostloop.local", fullName: "Aarav Sharma (Demo User)", role: "USER" },
  { key: "mod_meera", email: "meera.mod@demo.lostloop.local", fullName: "Meera Nair (Demo Moderator)", role: "MODERATOR" },
  { key: "admin_vikram", email: "vikram.admin@demo.lostloop.local", fullName: "Vikram Deshmukh (Demo Admin)", role: "ADMIN" },
  { key: "user_ananya", email: "ananya.patel@demo.lostloop.local", fullName: "Ananya Patel (Demo)", role: "USER" },
  { key: "user_rohan", email: "rohan.kulkarni@demo.lostloop.local", fullName: "Rohan Kulkarni (Demo)", role: "USER" },
  { key: "user_priya", email: "priya.iyer@demo.lostloop.local", fullName: "Priya Iyer (Demo)", role: "USER" },
  { key: "user_kabir", email: "kabir.verma@demo.lostloop.local", fullName: "Kabir Verma (Demo)", role: "USER" },
];

const DEMO_REPORTS: DemoReportSpec[] = [
  // 12 LOST reports (pairs 1-10 are realistic matches with FOUND reports; 11-12 are no-match scenarios)
  {
    key: "lost_01_phone",
    ownerKey: "user_aarav",
    reportType: "LOST",
    title: "OnePlus 12R Smartphone in Matte Black Case",
    description: "Lost my OnePlus 12R 5G phone in a matte black Spigen bumper case near MG Road Metro exit B around 6:30 PM. Lockscreen has a mountain wallpaper.",
    category: "ELECTRONICS",
    itemBrand: "OnePlus",
    itemColor: "Black",
    itemIdentifiers: "Demo-IMEI-Last4-4821",
    locationDescription: "MG Road Metro Station Exit B, Bengaluru",
    lng: 77.6066,
    lat: 12.9756,
    daysAgo: 3,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_02_wallet",
    ownerKey: "user_priya",
    reportType: "LOST",
    title: "Tan Leather Bifold Wallet with Metro Card",
    description: "Misplaced a tan genuine leather bifold wallet near Indiranagar 100ft Road coffee shop. Contains a Namma Metro smart card and library pass.",
    category: "WALLET_BAG",
    itemBrand: "HideSign",
    itemColor: "Tan",
    itemIdentifiers: "Metro-Card-Demo-7731",
    locationDescription: "Indiranagar 100ft Road, Bengaluru",
    lng: 77.6408,
    lat: 12.9784,
    daysAgo: 4,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_03_earbuds",
    ownerKey: "user_rohan",
    reportType: "LOST",
    title: "Sony WF-1000XM5 Wireless Earbuds Charging Case",
    description: "Dropped my black Sony WF-1000XM5 wireless earbuds in their compact charging case while jogging near Cubbon Park Queen Victoria Gate.",
    category: "ELECTRONICS",
    itemBrand: "Sony",
    itemColor: "Black",
    itemIdentifiers: "Tiny scratch on lid hinge",
    locationDescription: "Cubbon Park Gate 2, Bengaluru",
    lng: 77.5929,
    lat: 12.9764,
    daysAgo: 2,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_04_idcard",
    ownerKey: "user_kabir",
    reportType: "LOST",
    title: "Synthetic Campus Library ID Card Holder with Lanyard",
    description: "Lost a teal nylon lanyard holding a laminated library access card (Fictional ID: LL-DEMO-4092) near Koramangala 4th Block BDA Complex.",
    category: "DOCUMENTS",
    itemBrand: "LostLoop Campus",
    itemColor: "Teal",
    itemIdentifiers: "LL-DEMO-4092",
    locationDescription: "Koramangala 4th Block BDA Complex, Bengaluru",
    lng: 77.6245,
    lat: 12.9352,
    daysAgo: 5,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_05_keys",
    ownerKey: "user_aarav",
    reportType: "LOST",
    title: "Honda Activa Keychain with Brass Padlock Key",
    description: "Lost a set of two keys on a blue silicone Honda keychain along with a small brass Godrej padlock key near Church Street bookstore.",
    category: "KEYS",
    itemBrand: "Honda",
    itemColor: "Blue",
    itemIdentifiers: "2 keys + brass padlock key",
    locationDescription: "Church Street, Bengaluru",
    lng: 77.6033,
    lat: 12.9749,
    daysAgo: 6,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_06_laptop",
    ownerKey: "user_ananya",
    reportType: "LOST",
    title: "Silver Lenovo ThinkPad 14-inch Laptop Sleeve",
    description: "Left a charcoal grey padded laptop sleeve containing a silver Lenovo ThinkPad and USB-C charger at a Jayanagar 4th Block coworking cafe.",
    category: "ELECTRONICS",
    itemBrand: "Lenovo",
    itemColor: "Silver",
    itemIdentifiers: "Sticker of green leaf on lid",
    locationDescription: "Jayanagar 4th Block Shopping Complex, Bengaluru",
    lng: 77.5838,
    lat: 12.925,
    daysAgo: 7,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_07_watch",
    ownerKey: "user_rohan",
    reportType: "LOST",
    title: "Casio G-Shock Digital Wristwatch Olive Strap",
    description: "Strap clasp came loose and I lost my olive green Casio G-Shock sports wristwatch near Ulsoor Lake walking track.",
    category: "ACCESSORIES",
    itemBrand: "Casio",
    itemColor: "Olive",
    itemIdentifiers: "Model DW-5600 demo unit",
    locationDescription: "Ulsoor Lake Walking Track, Bengaluru",
    lng: 77.6197,
    lat: 12.9817,
    daysAgo: 8,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_08_jacket",
    ownerKey: "user_priya",
    reportType: "LOST",
    title: "Navy Blue Decathlon Quechua Rain Jacket Size M",
    description: "Forgot my folded navy blue Decathlon Quechua waterproof windcheater jacket on a bench at Lalbagh Botanical Garden West Gate.",
    category: "CLOTHING",
    itemBrand: "Decathlon",
    itemColor: "Navy Blue",
    itemIdentifiers: "Size M, reflective strip on cuff",
    locationDescription: "Lalbagh West Gate, Bengaluru",
    lng: 77.5801,
    lat: 12.9507,
    daysAgo: 9,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_09_book",
    ownerKey: "user_kabir",
    reportType: "LOST",
    title: "Designing Data-Intensive Applications Paperback Book",
    description: "Left my annotated copy of Designing Data-Intensive Applications with yellow sticky tabs inside a metro coach between Baiyappanahalli and Halasuru.",
    category: "BOOKS",
    itemBrand: "OReilly",
    itemColor: "White",
    itemIdentifiers: "Yellow sticky tabs on chapter 5",
    locationDescription: "Halasuru Metro Station, Bengaluru",
    lng: 77.6267,
    lat: 12.9766,
    daysAgo: 10,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_10_backpack",
    ownerKey: "user_ananya",
    reportType: "LOST",
    title: "Dark Grey Wildcraft 28L Commuter Backpack",
    description: "Misplaced a dark grey Wildcraft 28L backpack containing a notebook and steel lunchbox near Whitefield ITPL Main Gate bus bay.",
    category: "WALLET_BAG",
    itemBrand: "Wildcraft",
    itemColor: "Grey",
    itemIdentifiers: "Orange zipper pull on front pocket",
    locationDescription: "ITPL Main Gate, Whitefield, Bengaluru",
    lng: 77.7369,
    lat: 12.9855,
    daysAgo: 11,
    status: "PENDING_RETURN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_11_bottle",
    ownerKey: "user_aarav",
    reportType: "LOST",
    title: "Copper Insulated Milton Thermos Water Bottle 750ml",
    description: "Left a copper-finish 750ml Milton insulated stainless steel water bottle at HSR Layout Sector 2 park.",
    category: "OTHER",
    itemBrand: "Milton",
    itemColor: "Copper",
    itemIdentifiers: "Small dent near base",
    locationDescription: "HSR Layout Sector 2 Park, Bengaluru",
    lng: 77.6412,
    lat: 12.9116,
    daysAgo: 14,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "lost_12_glasses",
    ownerKey: "user_rohan",
    reportType: "LOST",
    title: "Tortoiseshell Eyeglasses in Hard Maroon Case",
    description: "Lost prescription tortoiseshell frames inside a hard maroon spectacles case near Malleswaram 8th Cross.",
    category: "ACCESSORIES",
    itemBrand: "Lenskart",
    itemColor: "Brown",
    itemIdentifiers: "Hard maroon magnetic case",
    locationDescription: "Malleswaram 8th Cross, Bengaluru",
    lng: 77.5703,
    lat: 13.0031,
    daysAgo: 16,
    status: "CLOSED",
    moderationStatus: "APPROVED",
  },

  // 12 FOUND reports
  {
    key: "found_01_phone",
    ownerKey: "user_ananya",
    reportType: "FOUND",
    title: "Found Black OnePlus Android Phone near MG Road Metro",
    description: "Found an OnePlus 12R smartphone in a black Spigen bumper case on the steps outside MG Road Metro Exit B. Screen shows mountain wallpaper.",
    category: "ELECTRONICS",
    itemBrand: "OnePlus",
    itemColor: "Black",
    itemIdentifiers: "Black bumper case",
    locationDescription: "MG Road Metro Exit B, Bengaluru",
    lng: 77.607,
    lat: 12.9759,
    daysAgo: 2,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_02_wallet",
    ownerKey: "user_aarav",
    reportType: "FOUND",
    title: "Found Tan Leather Bifold Wallet in Indiranagar",
    description: "Picked up a tan leather wallet outside a cafe on Indiranagar 100ft Road. Has a metro smart card and library pass inside.",
    category: "WALLET_BAG",
    itemBrand: "HideSign",
    itemColor: "Tan",
    itemIdentifiers: "Metro card inside",
    locationDescription: "Indiranagar 100ft Road, Bengaluru",
    lng: 77.6411,
    lat: 12.9781,
    daysAgo: 3,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_03_earbuds",
    ownerKey: "user_kabir",
    reportType: "FOUND",
    title: "Found Black Sony Wireless Earbuds Case at Cubbon Park",
    description: "Found a black Sony WF-1000XM5 wireless earbuds charging case beside a bench near Cubbon Park Gate 2.",
    category: "ELECTRONICS",
    itemBrand: "Sony",
    itemColor: "Black",
    itemIdentifiers: "Scuff mark near hinge",
    locationDescription: "Cubbon Park Gate 2, Bengaluru",
    lng: 77.5934,
    lat: 12.9768,
    daysAgo: 1,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_04_idcard",
    ownerKey: "user_aarav",
    reportType: "FOUND",
    title: "Found Teal Lanyard with Campus Library ID Card",
    description: "Found a teal lanyard holding a synthetic library card (LL-DEMO-4092) near Koramangala 4th Block BDA Complex.",
    category: "DOCUMENTS",
    itemBrand: "LostLoop Campus",
    itemColor: "Teal",
    itemIdentifiers: "LL-DEMO-4092",
    locationDescription: "Koramangala 4th Block, Bengaluru",
    lng: 77.6249,
    lat: 12.9355,
    daysAgo: 4,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_05_keys",
    ownerKey: "user_priya",
    reportType: "FOUND",
    title: "Found Honda Scooter Keychain with Brass Key on Church Street",
    description: "Found two keys on a blue Honda silicone tag with a small brass padlock key near the bookstore steps on Church Street.",
    category: "KEYS",
    itemBrand: "Honda",
    itemColor: "Blue",
    itemIdentifiers: "Blue Honda tag + brass key",
    locationDescription: "Church Street, Bengaluru",
    lng: 77.6038,
    lat: 12.9751,
    daysAgo: 5,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_06_laptop",
    ownerKey: "user_rohan",
    reportType: "FOUND",
    title: "Found Charcoal Laptop Sleeve with Silver ThinkPad",
    description: "Staff handed me a charcoal padded sleeve with a silver Lenovo ThinkPad left at Jayanagar 4th Block coworking cafe.",
    category: "ELECTRONICS",
    itemBrand: "Lenovo",
    itemColor: "Silver",
    itemIdentifiers: "Green leaf decal",
    locationDescription: "Jayanagar 4th Block, Bengaluru",
    lng: 77.5842,
    lat: 12.9254,
    daysAgo: 6,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_07_watch",
    ownerKey: "user_ananya",
    reportType: "FOUND",
    title: "Found Olive Casio G-Shock Watch near Ulsoor Lake",
    description: "Found an olive green strap Casio G-Shock digital sports watch on the Ulsoor Lake jogging path.",
    category: "ACCESSORIES",
    itemBrand: "Casio",
    itemColor: "Olive",
    itemIdentifiers: "Olive strap digital watch",
    locationDescription: "Ulsoor Lake, Bengaluru",
    lng: 77.6202,
    lat: 12.9819,
    daysAgo: 7,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_08_jacket",
    ownerKey: "user_kabir",
    reportType: "FOUND",
    title: "Found Navy Blue Decathlon Windcheater at Lalbagh",
    description: "Found a neatly folded navy blue Decathlon Quechua rain jacket size M on a bench near Lalbagh West Gate.",
    category: "CLOTHING",
    itemBrand: "Decathlon",
    itemColor: "Navy Blue",
    itemIdentifiers: "Size M windcheater",
    locationDescription: "Lalbagh West Gate, Bengaluru",
    lng: 77.5805,
    lat: 12.951,
    daysAgo: 8,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_09_book",
    ownerKey: "user_priya",
    reportType: "FOUND",
    title: "Found OReilly Technical Book at Halasuru Metro",
    description: "Found a paperback copy of Designing Data-Intensive Applications with yellow page markers on a metro seat at Halasuru.",
    category: "BOOKS",
    itemBrand: "OReilly",
    itemColor: "White",
    itemIdentifiers: "Yellow sticky tabs",
    locationDescription: "Halasuru Metro Station, Bengaluru",
    lng: 77.6269,
    lat: 12.9768,
    daysAgo: 9,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_10_backpack",
    ownerKey: "user_aarav",
    reportType: "FOUND",
    title: "Found Grey Wildcraft Backpack at ITPL Gate",
    description: "Safely keeping a dark grey Wildcraft 28L backpack with an orange zipper pull found at Whitefield ITPL Main Gate.",
    category: "WALLET_BAG",
    itemBrand: "Wildcraft",
    itemColor: "Grey",
    itemIdentifiers: "Orange zipper pull",
    locationDescription: "Whitefield ITPL Gate, Bengaluru",
    lng: 77.7372,
    lat: 12.9858,
    daysAgo: 10,
    status: "PENDING_RETURN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_11_umbrella",
    ownerKey: "mod_meera",
    reportType: "FOUND",
    title: "Found Compact Black Folding Umbrella at Majestic",
    description: "Found a compact black three-fold umbrella with a wooden handle near Kempegowda Bus Station platform 4.",
    category: "OTHER",
    itemBrand: "Popy",
    itemColor: "Black",
    itemIdentifiers: "Wooden curved handle",
    locationDescription: "Majestic Bus Stand, Bengaluru",
    lng: 77.5713,
    lat: 12.9778,
    daysAgo: 12,
    status: "OPEN",
    moderationStatus: "APPROVED",
  },
  {
    key: "found_12_passbook",
    ownerKey: "user_rohan",
    reportType: "FOUND",
    title: "Found Unverified Demo Document Folder near Hebbal",
    description: "Found a plastic document folder with synthetic training handouts near Hebbal Flyover bus stop.",
    category: "DOCUMENTS",
    itemBrand: null,
    itemColor: "Clear",
    itemIdentifiers: "Synthetic training packet",
    locationDescription: "Hebbal Flyover, Bengaluru",
    lng: 77.5913,
    lat: 13.0358,
    daysAgo: 1,
    status: "OPEN",
    moderationStatus: "PENDING_REVIEW",
  },
];

export async function seedDemoData(options?: {
  demoPassword?: string;
  skipMatching?: boolean;
}): Promise<DemoSeedSummary> {
  const demoPassword = (options?.demoPassword ?? process.env.DEMO_SEED_PASSWORD ?? "").trim();
  if (demoPassword.length < 8) {
    throw new Error(
      "DEMO_SEED_PASSWORD is required and must be at least 8 characters to run db:seed-demo.",
    );
  }

  const pool = getPool();
  const passwordHash = await hashPassword(demoPassword);

  const summary: DemoSeedSummary = {
    users: { created: 0, skipped: 0 },
    lostReports: { created: 0, skipped: 0 },
    foundReports: { created: 0, skipped: 0 },
    matchesGenerated: 0,
    claims: { created: 0, skipped: 0 },
    handovers: { created: 0, skipped: 0 },
    notifications: { created: 0, skipped: 0 },
    moderationCases: { created: 0, skipped: 0 },
    suspiciousAlerts: { created: 0, skipped: 0 },
    auditLogs: { created: 0, skipped: 0 },
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Seed Users + Notification Preferences
    for (const u of DEMO_USERS) {
      const userId = demoUuid(`user:${u.key}`);
      const res = await client.query<{ id: string }>(
        `INSERT INTO users (id, email, password_hash, full_name, role, email_verified_at, is_active)
         VALUES ($1, $2, $3, $4, $5, NOW(), TRUE)
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [userId, u.email.toLowerCase(), passwordHash, u.fullName, u.role],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.users.created += 1;
      } else {
        summary.users.skipped += 1;
      }

      const actualUser = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [u.email.toLowerCase()],
      );
      const resolvedId = actualUser.rows[0]?.id ?? userId;
      await client.query(
        `INSERT INTO notification_preferences (user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled)
         VALUES ($1, TRUE, TRUE, TRUE, TRUE)
         ON CONFLICT (user_id) DO NOTHING`,
        [resolvedId],
      );
    }

    // Resolve actual user IDs map (in case a user row already existed by email)
    const userIdByKey = new Map<string, string>();
    for (const u of DEMO_USERS) {
      const r = await client.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [
        u.email.toLowerCase(),
      ]);
      userIdByKey.set(u.key, r.rows[0]!.id);
    }

    // 2. Seed 12 LOST + 12 FOUND Reports
    for (const r of DEMO_REPORTS) {
      const reportId = demoUuid(`report:${r.key}`);
      const ownerId = userIdByKey.get(r.ownerKey)!;
      const res = await client.query<{ id: string }>(
        `INSERT INTO item_reports (
           id, user_id, report_type, title, description, category,
           item_brand, item_color, item_identifiers, location_description,
           approximate_location, incident_date, status, moderation_status,
           moderated_by_user_id, moderated_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           ST_SetSRID(ST_MakePoint($11, $12), 4326)::geography,
           (CURRENT_DATE - $13::int), $14, $15,
           CASE WHEN $15 = 'APPROVED' THEN $16::uuid ELSE NULL END,
           CASE WHEN $15 = 'APPROVED' THEN NOW() ELSE NULL END
         )
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          reportId,
          ownerId,
          r.reportType,
          r.title,
          r.description,
          r.category,
          r.itemBrand,
          r.itemColor,
          r.itemIdentifiers,
          r.locationDescription,
          r.lng,
          r.lat,
          r.daysAgo,
          r.status,
          r.moderationStatus,
          userIdByKey.get("mod_meera")!,
        ],
      );
      const bucket = r.reportType === "LOST" ? summary.lostReports : summary.foundReports;
      if (res.rowCount && res.rowCount > 0) {
        bucket.created += 1;
      } else {
        bucket.skipped += 1;
      }
    }

    // 3. Seed 12 Claims (PENDING, APPROVED, REJECTED, WITHDRAWN)
    const claimSpecs: Array<{
      key: string;
      foundKey: string;
      claimantKey: string;
      linkedLostKey: string | null;
      description: string;
      identifyingDetails: string;
      status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
      reviewerKey: string | null;
      reviewerNotes: string | null;
    }> = [
      {
        key: "claim_01_phone_pending",
        foundKey: "found_01_phone",
        claimantKey: "user_aarav",
        linkedLostKey: "lost_01_phone",
        description: "This is my OnePlus 12R dropped outside MG Road Metro Exit B.",
        identifyingDetails: "Mountain wallpaper on lockscreen, Spigen black case, IMEI ends in 4821.",
        status: "PENDING",
        reviewerKey: null,
        reviewerNotes: null,
      },
      {
        key: "claim_02_wallet_pending",
        foundKey: "found_02_wallet",
        claimantKey: "user_priya",
        linkedLostKey: "lost_02_wallet",
        description: "My tan HideSign wallet misplaced near Indiranagar 100ft Road.",
        identifyingDetails: "Contains Namma Metro card ending 7731 and library pass.",
        status: "PENDING",
        reviewerKey: null,
        reviewerNotes: null,
      },
      {
        key: "claim_03_earbuds_pending",
        foundKey: "found_03_earbuds",
        claimantKey: "user_rohan",
        linkedLostKey: "lost_03_earbuds",
        description: "My Sony WF-1000XM5 earbuds lost near Cubbon Park Gate 2.",
        identifyingDetails: "Tiny diagonal scratch on lid hinge, medium foam tips installed.",
        status: "PENDING",
        reviewerKey: null,
        reviewerNotes: null,
      },
      {
        key: "claim_04_idcard_pending",
        foundKey: "found_04_idcard",
        claimantKey: "user_kabir",
        linkedLostKey: "lost_04_idcard",
        description: "My teal campus lanyard with library access card LL-DEMO-4092.",
        identifyingDetails: "Card ID LL-DEMO-4092 with blue sticker on back.",
        status: "PENDING",
        reviewerKey: null,
        reviewerNotes: null,
      },
      {
        key: "claim_05_backpack_approved",
        foundKey: "found_10_backpack",
        claimantKey: "user_ananya",
        linkedLostKey: "lost_10_backpack",
        description: "My dark grey Wildcraft 28L backpack left at ITPL Main Gate.",
        identifyingDetails: "Orange zipper pull on front pocket and maroon spiral notebook inside.",
        status: "APPROVED",
        reviewerKey: "user_aarav",
        reviewerNotes: "Verified zipper pull and notebook description.",
      },
      {
        key: "claim_06_laptop_approved",
        foundKey: "found_06_laptop",
        claimantKey: "user_ananya",
        linkedLostKey: "lost_06_laptop",
        description: "My silver ThinkPad inside charcoal padded sleeve.",
        identifyingDetails: "Green leaf decal on top lid and 65W Lenovo USB-C adapter.",
        status: "APPROVED",
        reviewerKey: "user_rohan",
        reviewerNotes: "Confirmed decal and charger details.",
      },
      {
        key: "claim_07_watch_approved",
        foundKey: "found_07_watch",
        claimantKey: "user_rohan",
        linkedLostKey: "lost_07_watch",
        description: "My olive green Casio G-Shock DW-5600 lost at Ulsoor Lake.",
        identifyingDetails: "Minor abrasion on lower bezel guard.",
        status: "APPROVED",
        reviewerKey: "user_ananya",
        reviewerNotes: "Matched watch model and bezel mark.",
      },
      {
        key: "claim_08_book_approved",
        foundKey: "found_09_book",
        claimantKey: "user_kabir",
        linkedLostKey: "lost_09_book",
        description: "My copy of Designing Data-Intensive Applications.",
        identifyingDetails: "Yellow sticky tabs on chapter 5 and pencil margin notes.",
        status: "APPROVED",
        reviewerKey: "user_priya",
        reviewerNotes: "Handwriting and chapter 5 tabs verified.",
      },
      {
        key: "claim_09_keys_rejected",
        foundKey: "found_05_keys",
        claimantKey: "user_kabir",
        linkedLostKey: null,
        description: "Thought these might be my scooter keys from Church Street.",
        identifyingDetails: "Red Suzuki keychain.",
        status: "REJECTED",
        reviewerKey: "user_priya",
        reviewerNotes: "Keychain is blue Honda, not red Suzuki.",
      },
      {
        key: "claim_10_jacket_rejected",
        foundKey: "found_08_jacket",
        claimantKey: "user_aarav",
        linkedLostKey: null,
        description: "Checking if this black size L rain jacket is mine.",
        identifyingDetails: "Black size L without hood.",
        status: "REJECTED",
        reviewerKey: "user_kabir",
        reviewerNotes: "Found jacket is navy blue size M.",
      },
      {
        key: "claim_11_umbrella_withdrawn",
        foundKey: "found_11_umbrella",
        claimantKey: "user_priya",
        linkedLostKey: null,
        description: "Lost a black umbrella near Majestic platform 4.",
        identifyingDetails: "Plastic straight handle.",
        status: "WITHDRAWN",
        reviewerKey: null,
        reviewerNotes: null,
      },
      {
        key: "claim_12_jacket_withdrawn",
        foundKey: "found_08_jacket",
        claimantKey: "user_rohan",
        linkedLostKey: null,
        description: "Possibly my Decathlon windcheater from Lalbagh.",
        identifyingDetails: "Found mine at home, withdrawing claim.",
        status: "WITHDRAWN",
        reviewerKey: null,
        reviewerNotes: null,
      },
    ];

    for (const c of claimSpecs) {
      const claimId = demoUuid(`claim:${c.key}`);
      const res = await client.query<{ id: string }>(
        `INSERT INTO claims (
           id, report_id, claimant_user_id, linked_lost_report_id,
           description, identifying_details, status, reviewer_user_id, reviewer_notes,
           reviewed_at
         )
         VALUES (
           $1, $2, $3, $4,
           $5, $6, $7, $8, $9,
           CASE WHEN $7 IN ('APPROVED', 'REJECTED') THEN NOW() ELSE NULL END
         )
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          claimId,
          demoUuid(`report:${c.foundKey}`),
          userIdByKey.get(c.claimantKey)!,
          c.linkedLostKey ? demoUuid(`report:${c.linkedLostKey}`) : null,
          c.description,
          c.identifyingDetails,
          c.status,
          c.reviewerKey ? userIdByKey.get(c.reviewerKey)! : null,
          c.reviewerNotes,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.claims.created += 1;
      } else {
        summary.claims.skipped += 1;
      }
    }

    // 4. Seed 10 Handovers across PENDING_HANDOVER, CONFIRMED, DISPUTED, RESOLVED, CANCELLED
    const handoverSpecs: Array<{
      key: string;
      claimKey: string;
      foundKey: string;
      finderKey: string;
      claimantKey: string;
      status: "PENDING_HANDOVER" | "CONFIRMED" | "DISPUTED" | "RESOLVED" | "CANCELLED";
      notes: string;
      disputeReason: string | null;
      disputedByKey: string | null;
      resolvedByKey: string | null;
      resolutionNotes: string | null;
      resolutionOutcome: "COMPLETED" | "CANCELLED" | null;
    }> = [
      {
        key: "handover_01_pending",
        claimKey: "claim_05_backpack_approved",
        foundKey: "found_10_backpack",
        finderKey: "user_aarav",
        claimantKey: "user_ananya",
        status: "PENDING_HANDOVER",
        notes: "Meet at ITPL Main Gate security desk at 5:30 PM.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_02_confirmed",
        claimKey: "claim_06_laptop_approved",
        foundKey: "found_06_laptop",
        finderKey: "user_rohan",
        claimantKey: "user_ananya",
        status: "CONFIRMED",
        notes: "Handed over at Jayanagar 4th Block cafe reception.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_03_disputed",
        claimKey: "claim_07_watch_approved",
        foundKey: "found_07_watch",
        finderKey: "user_ananya",
        claimantKey: "user_rohan",
        status: "DISPUTED",
        notes: "Scheduled pickup near Ulsoor Lake entrance.",
        disputeReason: "Claimant could not make the scheduled pickup window; requesting moderator check.",
        disputedByKey: "user_ananya",
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_04_resolved",
        claimKey: "claim_08_book_approved",
        foundKey: "found_09_book",
        finderKey: "user_priya",
        claimantKey: "user_kabir",
        status: "RESOLVED",
        notes: "Returned at Halasuru Metro customer care counter.",
        disputeReason: "Minor delay at counter resolved by moderator.",
        disputedByKey: "user_kabir",
        resolvedByKey: "mod_meera",
        resolutionNotes: "Both parties confirmed successful book return.",
        resolutionOutcome: "COMPLETED",
      },
      {
        key: "handover_05_pending",
        claimKey: "claim_01_phone_pending",
        foundKey: "found_01_phone",
        finderKey: "user_ananya",
        claimantKey: "user_aarav",
        status: "PENDING_HANDOVER",
        notes: "Pending final pickup confirmation at MG Road Metro.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_06_pending",
        claimKey: "claim_02_wallet_pending",
        foundKey: "found_02_wallet",
        finderKey: "user_aarav",
        claimantKey: "user_priya",
        status: "PENDING_HANDOVER",
        notes: "Coordinating Indiranagar pickup slot.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_07_confirmed",
        claimKey: "claim_04_idcard_pending",
        foundKey: "found_04_idcard",
        finderKey: "user_aarav",
        claimantKey: "user_kabir",
        status: "CONFIRMED",
        notes: "ID lanyard handed back at Koramangala BDA complex.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_08_disputed",
        claimKey: "claim_03_earbuds_pending",
        foundKey: "found_03_earbuds",
        finderKey: "user_kabir",
        claimantKey: "user_rohan",
        status: "DISPUTED",
        notes: "Cubbon Park Gate 2 meetup.",
        disputeReason: "Finder asked for serial verification in person before release.",
        disputedByKey: "user_kabir",
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
      {
        key: "handover_09_resolved",
        claimKey: "claim_09_keys_rejected",
        foundKey: "found_05_keys",
        finderKey: "user_priya",
        claimantKey: "user_aarav",
        status: "RESOLVED",
        notes: "Keys returned at Church Street cafe.",
        disputeReason: "Wrong meetup gate initially.",
        disputedByKey: "user_aarav",
        resolvedByKey: "admin_vikram",
        resolutionNotes: "Verified return completed.",
        resolutionOutcome: "COMPLETED",
      },
      {
        key: "handover_10_cancelled",
        claimKey: "claim_11_umbrella_withdrawn",
        foundKey: "found_11_umbrella",
        finderKey: "mod_meera",
        claimantKey: "user_priya",
        status: "CANCELLED",
        notes: "Claimant found original umbrella at home.",
        disputeReason: null,
        disputedByKey: null,
        resolvedByKey: null,
        resolutionNotes: null,
        resolutionOutcome: null,
      },
    ];

    for (const h of handoverSpecs) {
      const handoverId = demoUuid(`handover:${h.key}`);
      const isConfirmed = h.status === "CONFIRMED" || h.status === "RESOLVED";
      const res = await client.query<{ id: string }>(
        `INSERT INTO item_handovers (
           id, claim_id, report_id, finder_user_id, claimant_user_id, status,
           finder_confirmed_at, claimant_confirmed_at, handover_notes,
           dispute_reason, disputed_by_user_id, disputed_at,
           resolved_by_user_id, resolution_notes, resolution_outcome, resolved_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6::varchar(30),
           CASE WHEN $7::boolean THEN NOW() ELSE NULL END,
           CASE WHEN $7::boolean THEN NOW() ELSE NULL END,
           $8, $9::text, $10,
           CASE WHEN $9::text IS NOT NULL THEN NOW() ELSE NULL END,
           $11, $12, $13,
           CASE WHEN $6::text IN ('CONFIRMED', 'RESOLVED', 'CANCELLED') THEN NOW() ELSE NULL END
         )
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          handoverId,
          demoUuid(`claim:${h.claimKey}`),
          demoUuid(`report:${h.foundKey}`),
          userIdByKey.get(h.finderKey)!,
          userIdByKey.get(h.claimantKey)!,
          h.status,
          isConfirmed,
          h.notes,
          h.disputeReason,
          h.disputedByKey ? userIdByKey.get(h.disputedByKey)! : null,
          h.resolvedByKey ? userIdByKey.get(h.resolvedByKey)! : null,
          h.resolutionNotes,
          h.resolutionOutcome,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.handovers.created += 1;
      } else {
        summary.handovers.skipped += 1;
      }
    }

    // 5. Seed 14 Notifications + Notification Outbox (preserved as PENDING for deferred email)
    const notificationSpecs: Array<{
      key: string;
      recipientKey: string;
      type:
        | "NEW_POTENTIAL_MATCH"
        | "NEW_CLAIM"
        | "CLAIM_APPROVED"
        | "CLAIM_REJECTED"
        | "HANDOVER_CONFIRMED"
        | "HANDOVER_DISPUTED"
        | "HANDOVER_RESOLVED";
      title: string;
      message: string;
      reportKey: string | null;
      claimKey: string | null;
      isRead: boolean;
    }> = [
      {
        key: "notif_01_aarav_match",
        recipientKey: "user_aarav",
        type: "NEW_POTENTIAL_MATCH",
        title: "Potential match for OnePlus 12R Smartphone",
        message: "A found OnePlus Android phone near MG Road Metro matches your lost report.",
        reportKey: "lost_01_phone",
        claimKey: null,
        isRead: false,
      },
      {
        key: "notif_02_aarav_claim_rec",
        recipientKey: "user_aarav",
        type: "NEW_CLAIM",
        title: "New claim on your Found Tan Leather Wallet",
        message: "Priya Iyer submitted an ownership claim with Metro card details.",
        reportKey: "found_02_wallet",
        claimKey: "claim_02_wallet_pending",
        isRead: false,
      },
      {
        key: "notif_03_aarav_id_claim",
        recipientKey: "user_aarav",
        type: "NEW_CLAIM",
        title: "New claim on Teal Lanyard ID Card",
        message: "Kabir Verma submitted a claim referencing ID LL-DEMO-4092.",
        reportKey: "found_04_idcard",
        claimKey: "claim_04_idcard_pending",
        isRead: false,
      },
      {
        key: "notif_04_ananya_approved",
        recipientKey: "user_ananya",
        type: "CLAIM_APPROVED",
        title: "Claim approved for Wildcraft 28L Backpack",
        message: "Your claim was approved. Coordinate handover at ITPL Main Gate.",
        reportKey: "found_10_backpack",
        claimKey: "claim_05_backpack_approved",
        isRead: false,
      },
      {
        key: "notif_05_ananya_laptop",
        recipientKey: "user_ananya",
        type: "HANDOVER_CONFIRMED",
        title: "Handover confirmed for Silver Lenovo ThinkPad",
        message: "Both parties confirmed the return at Jayanagar 4th Block.",
        reportKey: "found_06_laptop",
        claimKey: "claim_06_laptop_approved",
        isRead: true,
      },
      {
        key: "notif_06_rohan_disputed",
        recipientKey: "user_rohan",
        type: "HANDOVER_DISPUTED",
        title: "Handover marked disputed for Casio G-Shock",
        message: "A moderator will review the Ulsoor Lake pickup reschedule request.",
        reportKey: "found_07_watch",
        claimKey: "claim_07_watch_approved",
        isRead: false,
      },
      {
        key: "notif_07_priya_match",
        recipientKey: "user_priya",
        type: "NEW_POTENTIAL_MATCH",
        title: "Potential match for Tan Leather Bifold Wallet",
        message: "A found wallet report in Indiranagar closely matches your lost wallet.",
        reportKey: "lost_02_wallet",
        claimKey: null,
        isRead: false,
      },
      {
        key: "notif_08_kabir_rejected",
        recipientKey: "user_kabir",
        type: "CLAIM_REJECTED",
        title: "Claim declined for Honda Scooter Keychain",
        message: "The finder noted the tag color did not match your description.",
        reportKey: "found_05_keys",
        claimKey: "claim_09_keys_rejected",
        isRead: true,
      },
      {
        key: "notif_09_kabir_resolved",
        recipientKey: "user_kabir",
        type: "HANDOVER_RESOLVED",
        title: "Handover resolved for OReilly Book",
        message: "Moderator Meera Nair marked the Halasuru Metro handover completed.",
        reportKey: "found_09_book",
        claimKey: "claim_08_book_approved",
        isRead: true,
      },
      {
        key: "notif_10_rohan_match",
        recipientKey: "user_rohan",
        type: "NEW_POTENTIAL_MATCH",
        title: "Potential match for Sony WF-1000XM5 Earbuds",
        message: "A found earbuds case at Cubbon Park Gate 2 matches your report.",
        reportKey: "lost_03_earbuds",
        claimKey: null,
        isRead: false,
      },
      {
        key: "notif_11_ananya_match",
        recipientKey: "user_ananya",
        type: "NEW_POTENTIAL_MATCH",
        title: "Potential match for Lenovo ThinkPad Sleeve",
        message: "A found laptop sleeve in Jayanagar 4th Block matches your lost report.",
        reportKey: "lost_06_laptop",
        claimKey: null,
        isRead: true,
      },
      {
        key: "notif_12_priya_match",
        recipientKey: "user_priya",
        type: "NEW_POTENTIAL_MATCH",
        title: "Potential match for Decathlon Rain Jacket",
        message: "A found navy blue windcheater at Lalbagh West Gate matches your report.",
        reportKey: "lost_08_jacket",
        claimKey: null,
        isRead: false,
      },
      {
        key: "notif_13_meera_dispute",
        recipientKey: "mod_meera",
        type: "HANDOVER_DISPUTED",
        title: "Disputed handover awaiting moderator review",
        message: "Handover for Casio G-Shock Watch has an open dispute.",
        reportKey: "found_07_watch",
        claimKey: "claim_07_watch_approved",
        isRead: false,
      },
      {
        key: "notif_14_admin_handover",
        recipientKey: "admin_vikram",
        type: "HANDOVER_RESOLVED",
        title: "Handover resolution logged",
        message: "Church Street keys handover was closed and archived.",
        reportKey: "found_05_keys",
        claimKey: "claim_09_keys_rejected",
        isRead: true,
      },
    ];

    for (const n of notificationSpecs) {
      const notifId = demoUuid(`notif:${n.key}`);
      const recipientId = userIdByKey.get(n.recipientKey)!;
      const res = await client.query<{ id: string }>(
        `INSERT INTO notifications (
           id, recipient_user_id, type, title, message,
           related_report_id, related_claim_id, read_at
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7,
           CASE WHEN $8::boolean THEN NOW() ELSE NULL END
         )
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          notifId,
          recipientId,
          n.type,
          n.title,
          n.message,
          n.reportKey ? demoUuid(`report:${n.reportKey}`) : null,
          n.claimKey ? demoUuid(`claim:${n.claimKey}`) : null,
          n.isRead,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.notifications.created += 1;
      } else {
        summary.notifications.skipped += 1;
      }

      await client.query(
        `INSERT INTO notification_outbox (
           id, notification_id, recipient_user_id, event_type, dedupe_key, payload, status, last_error
         )
         VALUES (
           $1, $2, $3, $4, $5, $6::jsonb, 'PENDING', 'EMAIL_DEFERRED: email delivery is deferred'
         )
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          demoUuid(`outbox:${n.key}`),
          notifId,
          recipientId,
          n.type,
          `demo-outbox:${n.key}`,
          JSON.stringify({ subject: n.title, title: n.title, message: n.message, actionPath: "/matches" }),
        ],
      );
    }

    // 6. Seed 10 Moderation Cases
    const modCaseSpecs: Array<{
      key: string;
      sourceType: "NEW_REPORT" | "USER_FLAG" | "AUTO_FLAG" | "SUSPICIOUS_ACTIVITY";
      status: "OPEN" | "IN_REVIEW" | "RESOLVED" | "DISMISSED";
      priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      reportKey: string;
      targetUserKey: string;
      reporterKey: string | null;
      reason: string;
    }> = [
      { key: "mc_01", sourceType: "NEW_REPORT", status: "OPEN", priority: "MEDIUM", reportKey: "found_12_passbook", targetUserKey: "user_rohan", reporterKey: null, reason: "Pending review of newly submitted document folder report." },
      { key: "mc_02", sourceType: "USER_FLAG", status: "OPEN", priority: "HIGH", reportKey: "found_01_phone", targetUserKey: "user_ananya", reporterKey: "user_kabir", reason: "Flagged to double-check lockscreen privacy details." },
      { key: "mc_03", sourceType: "AUTO_FLAG", status: "IN_REVIEW", priority: "MEDIUM", reportKey: "lost_04_idcard", targetUserKey: "user_kabir", reporterKey: null, reason: "Auto-check for synthetic ID number pattern." },
      { key: "mc_04", sourceType: "NEW_REPORT", status: "RESOLVED", priority: "LOW", reportKey: "found_02_wallet", targetUserKey: "user_aarav", reporterKey: null, reason: "Verified wallet report complies with privacy rules." },
      { key: "mc_05", sourceType: "USER_FLAG", status: "DISMISSED", priority: "LOW", reportKey: "lost_05_keys", targetUserKey: "user_aarav", reporterKey: "user_priya", reason: "Duplicate check dismissed; unique key set." },
      { key: "mc_06", sourceType: "SUSPICIOUS_ACTIVITY", status: "IN_REVIEW", priority: "HIGH", reportKey: "found_08_jacket", targetUserKey: "user_kabir", reporterKey: null, reason: "Multiple rapid claims submitted across categories." },
      { key: "mc_07", sourceType: "NEW_REPORT", status: "RESOLVED", priority: "LOW", reportKey: "found_06_laptop", targetUserKey: "user_rohan", reporterKey: null, reason: "Laptop report approved without serial exposure." },
      { key: "mc_08", sourceType: "AUTO_FLAG", status: "RESOLVED", priority: "MEDIUM", reportKey: "lost_06_laptop", targetUserKey: "user_ananya", reporterKey: null, reason: "Cleared automated electronics keyword check." },
      { key: "mc_09", sourceType: "USER_FLAG", status: "OPEN", priority: "MEDIUM", reportKey: "found_11_umbrella", targetUserKey: "mod_meera", reporterKey: "user_rohan", reason: "Clarify exact Majestic platform number." },
      { key: "mc_10", sourceType: "NEW_REPORT", status: "DISMISSED", priority: "LOW", reportKey: "lost_11_bottle", targetUserKey: "user_aarav", reporterKey: null, reason: "Routine review closed." },
    ];

    for (const mc of modCaseSpecs) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO moderation_cases (
           id, source_type, status, priority, target_report_id, target_user_id,
           reported_by_user_id, reason, assigned_to_user_id, resolved_by_user_id, resolved_at
         )
         VALUES (
           $1, $2, $3::text, $4, $5, $6,
           $7, $8, $9::uuid,
           CASE WHEN $3::text IN ('RESOLVED', 'DISMISSED') THEN $9::uuid ELSE NULL END,
           CASE WHEN $3::text IN ('RESOLVED', 'DISMISSED') THEN NOW() ELSE NULL END
         )
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          demoUuid(`modcase:${mc.key}`),
          mc.sourceType,
          mc.status,
          mc.priority,
          demoUuid(`report:${mc.reportKey}`),
          userIdByKey.get(mc.targetUserKey)!,
          mc.reporterKey ? userIdByKey.get(mc.reporterKey)! : null,
          mc.reason,
          userIdByKey.get("mod_meera")!,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.moderationCases.created += 1;
      } else {
        summary.moderationCases.skipped += 1;
      }
    }

    // 7. Seed 10 Suspicious Activity Alerts
    const alertSpecs: Array<{
      key: string;
      ruleCode: string;
      severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      status: "OPEN" | "UNDER_REVIEW" | "RESOLVED" | "DISMISSED";
      targetUserKey: string;
      reportKey: string;
      title: string;
      explanation: string;
    }> = [
      { key: "sa_01", ruleCode: "RAPID_CLAIMS", severity: "HIGH", status: "OPEN", targetUserKey: "user_kabir", reportKey: "found_05_keys", title: "Rapid claim submissions detected", explanation: "Demo user submitted 2 claims in short succession across different categories." },
      { key: "sa_02", ruleCode: "REJECTED_CLAIM_STREAK", severity: "MEDIUM", status: "UNDER_REVIEW", targetUserKey: "user_kabir", reportKey: "found_08_jacket", title: "Repeated rejected ownership claims", explanation: "Reviewing claim accuracy after rejected keychain claim." },
      { key: "sa_03", ruleCode: "HIGH_VALUE_ELECTRONICS", severity: "MEDIUM", status: "OPEN", targetUserKey: "user_rohan", reportKey: "found_06_laptop", title: "High-value electronics handover check", explanation: "Ensure serial verification is recorded before handover confirmation." },
      { key: "sa_04", ruleCode: "GEO_MISMATCH_CLAIM", severity: "LOW", status: "DISMISSED", targetUserKey: "user_aarav", reportKey: "found_08_jacket", title: "Distance variance on withdrawn claim", explanation: "Dismissed after claimant withdrew request." },
      { key: "sa_05", ruleCode: "NEW_ACCOUNT_CLAIM", severity: "LOW", status: "RESOLVED", targetUserKey: "user_priya", reportKey: "found_02_wallet", title: "New demo account claim check", explanation: "Verified wallet details match linked lost report." },
      { key: "sa_06", ruleCode: "DUPLICATE_KEYWORD", severity: "LOW", status: "RESOLVED", targetUserKey: "user_ananya", reportKey: "found_01_phone", title: "Similar phone title detected", explanation: "Expected match pair between lost and found reports." },
      { key: "sa_07", ruleCode: "HANDOVER_DISPUTE", severity: "HIGH", status: "OPEN", targetUserKey: "user_rohan", reportKey: "found_07_watch", title: "Handover dispute raised", explanation: "Pickup schedule dispute requires moderator follow-up." },
      { key: "sa_08", ruleCode: "HANDOVER_DISPUTE", severity: "MEDIUM", status: "UNDER_REVIEW", targetUserKey: "user_kabir", reportKey: "found_03_earbuds", title: "Serial verification requested at pickup", explanation: "Moderator verifying earbuds serial check." },
      { key: "sa_09", ruleCode: "PENDING_MODERATION_AGE", severity: "LOW", status: "OPEN", targetUserKey: "user_rohan", reportKey: "found_12_passbook", title: "Report awaiting initial review", explanation: "Document folder report queued for moderation." },
      { key: "sa_10", ruleCode: "AUDIT_BASELINE", severity: "LOW", status: "DISMISSED", targetUserKey: "user_aarav", reportKey: "lost_01_phone", title: "Baseline demo telemetry check", explanation: "Routine synthetic audit check dismissed." },
    ];

    for (const sa of alertSpecs) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO suspicious_activity_alerts (
           id, rule_code, severity, status, dedupe_key,
           target_user_id, target_report_id, title, explanation,
           reviewed_by_user_id, reviewed_at
         )
         VALUES (
           $1, $2, $3, $4::text, $5,
           $6, $7, $8, $9,
           CASE WHEN $4::text IN ('RESOLVED', 'DISMISSED') THEN $10::uuid ELSE NULL END,
           CASE WHEN $4::text IN ('RESOLVED', 'DISMISSED') THEN NOW() ELSE NULL END
         )
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          demoUuid(`alert:${sa.key}`),
          sa.ruleCode,
          sa.severity,
          sa.status,
          `demo-alert:${sa.key}`,
          userIdByKey.get(sa.targetUserKey)!,
          demoUuid(`report:${sa.reportKey}`),
          sa.title,
          sa.explanation,
          userIdByKey.get("mod_meera")!,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.suspiciousAlerts.created += 1;
      } else {
        summary.suspiciousAlerts.skipped += 1;
      }
    }

    // 8. Seed 12 Admin Audit Logs (activity history)
    const auditSpecs: Array<{
      key: string;
      actorKey: "mod_meera" | "admin_vikram";
      actorRole: "MODERATOR" | "ADMIN";
      action: string;
      targetType: "REPORT" | "USER" | "MODERATION_CASE" | "SUSPICIOUS_ALERT";
      targetId: string;
      reason: string;
    }> = [
      { key: "audit_01", actorKey: "mod_meera", actorRole: "MODERATOR", action: "REPORT_APPROVED", targetType: "REPORT", targetId: demoUuid("report:found_01_phone"), reason: "Approved OnePlus 12R found report after privacy check." },
      { key: "audit_02", actorKey: "mod_meera", actorRole: "MODERATOR", action: "REPORT_APPROVED", targetType: "REPORT", targetId: demoUuid("report:found_02_wallet"), reason: "Approved Indiranagar wallet report." },
      { key: "audit_03", actorKey: "mod_meera", actorRole: "MODERATOR", action: "CASE_RESOLVED", targetType: "MODERATION_CASE", targetId: demoUuid("modcase:mc_04"), reason: "Confirmed no personal card numbers exposed." },
      { key: "audit_04", actorKey: "mod_meera", actorRole: "MODERATOR", action: "CASE_DISMISSED", targetType: "MODERATION_CASE", targetId: demoUuid("modcase:mc_05"), reason: "Keys report is distinct and valid." },
      { key: "audit_05", actorKey: "mod_meera", actorRole: "MODERATOR", action: "ALERT_RESOLVED", targetType: "SUSPICIOUS_ALERT", targetId: demoUuid("alert:sa_05"), reason: "Claim details matched lost wallet." },
      { key: "audit_06", actorKey: "mod_meera", actorRole: "MODERATOR", action: "ALERT_DISMISSED", targetType: "SUSPICIOUS_ALERT", targetId: demoUuid("alert:sa_04"), reason: "Claimant withdrew claim voluntarily." },
      { key: "audit_07", actorKey: "admin_vikram", actorRole: "ADMIN", action: "REPORT_APPROVED", targetType: "REPORT", targetId: demoUuid("report:found_06_laptop"), reason: "Verified ThinkPad sleeve listing." },
      { key: "audit_08", actorKey: "admin_vikram", actorRole: "ADMIN", action: "CASE_RESOLVED", targetType: "MODERATION_CASE", targetId: demoUuid("modcase:mc_07"), reason: "Electronics moderation case resolved." },
      { key: "audit_09", actorKey: "admin_vikram", actorRole: "ADMIN", action: "ALERT_RESOLVED", targetType: "SUSPICIOUS_ALERT", targetId: demoUuid("alert:sa_06"), reason: "Expected semantic match pair confirmed." },
      { key: "audit_10", actorKey: "admin_vikram", actorRole: "ADMIN", action: "ALERT_DISMISSED", targetType: "SUSPICIOUS_ALERT", targetId: demoUuid("alert:sa_10"), reason: "Baseline telemetry check passed." },
      { key: "audit_11", actorKey: "admin_vikram", actorRole: "ADMIN", action: "USER_VERIFIED_REVIEW", targetType: "USER", targetId: userIdByKey.get("user_rohan")!, reason: "Reviewed demo user account standing." },
      { key: "audit_12", actorKey: "mod_meera", actorRole: "MODERATOR", action: "CASE_IN_REVIEW", targetType: "MODERATION_CASE", targetId: demoUuid("modcase:mc_03"), reason: "Assigned synthetic ID pattern review." },
    ];

    for (const a of auditSpecs) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO admin_audit_logs (id, actor_user_id, actor_role, action, target_type, target_id, reason, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, '{"source":"demo-seed"}'::jsonb)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          demoUuid(`audit:${a.key}`),
          userIdByKey.get(a.actorKey)!,
          a.actorRole,
          a.action,
          a.targetType,
          a.targetId,
          a.reason,
        ],
      );
      if (res.rowCount && res.rowCount > 0) {
        summary.auditLogs.created += 1;
      } else {
        summary.auditLogs.skipped += 1;
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // 9. Run real AI embedding + matching engine for eligible OPEN + APPROVED demo reports
  if (!options?.skipMatching) {
    for (const r of DEMO_REPORTS) {
      if (r.status === "OPEN" && r.moderationStatus === "APPROVED") {
        const res = await processReportMatching(demoUuid(`report:${r.key}`), {
          force: false,
          skipNotifications: true,
        });
        if (res.processed) {
          summary.matchesGenerated += res.matchesUpserted;
        }
      }
    }

    // Set varied match statuses across a subset of generated demo matches for richer workflow demos
    const demoReportIds = DEMO_REPORTS.map((r) => demoUuid(`report:${r.key}`));
    await pool.query(
      `UPDATE report_matches
       SET status = 'CLAIM_SUBMITTED'
       WHERE lost_report_id = $1 AND found_report_id = $2 AND status = 'SUGGESTED'`,
      [demoUuid("report:lost_01_phone"), demoUuid("report:found_01_phone")],
    );
    await pool.query(
      `UPDATE report_matches
       SET status = 'VIEWED'
       WHERE lost_report_id = $1 AND found_report_id = $2 AND status = 'SUGGESTED'`,
      [demoUuid("report:lost_02_wallet"), demoUuid("report:found_02_wallet")],
    );
    await pool.query(
      `UPDATE report_matches
       SET status = 'RESOLVED'
       WHERE lost_report_id = $1 AND found_report_id = $2 AND status = 'SUGGESTED'`,
      [demoUuid("report:lost_06_laptop"), demoUuid("report:found_06_laptop")],
    );
    const totalMatchesRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM report_matches
       WHERE lost_report_id = ANY($1::uuid[]) AND found_report_id = ANY($1::uuid[])`,
      [demoReportIds],
    );
    summary.matchesGenerated = Number(totalMatchesRes.rows[0]?.count ?? 0);
  }

  return summary;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  seedDemoData()
    .then(async (summary) => {
      logger.info({ summary }, "LostLoop demo seed completed");
      await closePool();
    })
    .catch(async (err) => {
      logger.error({ err }, "LostLoop demo seed failed");
      await closePool();
      process.exit(1);
    });
}
