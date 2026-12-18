import { z } from "zod";

export const reportTypeSchema = z.enum(["LOST", "FOUND"]);
export const reportStatusSchema = z.enum(["OPEN", "PENDING_RETURN", "CLOSED"]);
export const reportCategorySchema = z.enum([
  "ELECTRONICS",
  "DOCUMENTS",
  "KEYS",
  "WALLET_BAG",
  "CLOTHING",
  "ACCESSORIES",
  "BOOKS",
  "OTHER",
]);

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const incidentDateSchema = z
  .string()
  .trim()
  .regex(isoDateRegex, "Incident date must be in YYYY-MM-DD format")
  .refine((val) => {
    const parsed = new Date(`${val}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) return false;
    // Allow up to tomorrow UTC to account for client timezones ahead of UTC
    const maxDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return parsed.getTime() <= maxDate.getTime();
  }, "Incident date cannot be in the future");

export const createReportSchema = z
  .object({
    reportType: reportTypeSchema,
    title: z.string().trim().min(3, "Title must be at least 3 characters").max(140),
    description: z.string().trim().min(10, "Description must be at least 10 characters").max(2000),
    category: reportCategorySchema,
    itemBrand: z.string().trim().max(80).nullable().optional(),
    itemColor: z.string().trim().max(50).nullable().optional(),
    itemIdentifiers: z.string().trim().max(500).nullable().optional(),
    locationDescription: z
      .string()
      .trim()
      .min(3, "Approximate location description is required")
      .max(200),
    approximateLat: z.number().min(-90).max(90).nullable().optional(),
    approximateLng: z.number().min(-180).max(180).nullable().optional(),
    incidentDate: incidentDateSchema,
  })
  .strict()
  .refine(
    (data) =>
      (data.approximateLat === undefined || data.approximateLat === null) ===
      (data.approximateLng === undefined || data.approximateLng === null),
    { message: "Both approximateLat and approximateLng must be provided together" },
  );

export const updateReportSchema = z
  .object({
    reportType: reportTypeSchema.optional(),
    title: z.string().trim().min(3).max(140).optional(),
    description: z.string().trim().min(10).max(2000).optional(),
    category: reportCategorySchema.optional(),
    itemBrand: z.string().trim().max(80).nullable().optional(),
    itemColor: z.string().trim().max(50).nullable().optional(),
    itemIdentifiers: z.string().trim().max(500).nullable().optional(),
    locationDescription: z.string().trim().min(3).max(200).optional(),
    approximateLat: z.number().min(-90).max(90).nullable().optional(),
    approximateLng: z.number().min(-180).max(180).nullable().optional(),
    incidentDate: incidentDateSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one updatable field must be provided",
  });

export const updateReportStatusSchema = z
  .object({
    status: reportStatusSchema,
  })
  .strict();

export const listReportsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  reportType: reportTypeSchema.optional(),
  category: reportCategorySchema.optional(),
  status: reportStatusSchema.optional(),
  dateFrom: z.string().trim().regex(isoDateRegex, "Invalid dateFrom format").optional(),
  dateTo: z.string().trim().regex(isoDateRegex, "Invalid dateTo format").optional(),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

export const listMyReportsQuerySchema = z.object({
  status: reportStatusSchema.optional(),
});

export const uuidParamSchema = z.string().uuid("Invalid identifier format");
