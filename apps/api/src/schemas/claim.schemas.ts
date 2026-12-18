import { z } from "zod";

export const claimStatusSchema = z.enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"]);

export const createClaimSchema = z
  .object({
    reportId: z.string().uuid("Valid FOUND report ID is required"),
    description: z
      .string()
      .trim()
      .min(10, "Ownership explanation must be at least 10 characters")
      .max(2000),
    identifyingDetails: z
      .string()
      .trim()
      .min(5, "Private identifying details must be at least 5 characters")
      .max(1000),
    linkedLostReportId: z.string().uuid("Invalid linked LOST report ID").nullable().optional(),
  })
  .strict();

export const claimDecisionSchema = z
  .object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    reviewerNotes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export const listClaimsQuerySchema = z.object({
  status: claimStatusSchema.optional(),
});
