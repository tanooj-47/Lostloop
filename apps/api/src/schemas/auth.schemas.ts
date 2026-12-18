import { z } from "zod";

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password must be at most 128 characters long")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number");

export const registerSchema = z
  .object({
    email: z.string().trim().email("Please enter a valid email address").max(255),
    password: passwordSchema,
    fullName: z.string().trim().min(2, "Full name must be at least 2 characters").max(100),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().email("Please enter a valid email address"),
    password: z.string().min(1, "Password is required"),
  })
  .strict();

export const verifyEmailSchema = z
  .object({
    token: z.string().trim().min(10, "Verification token is required"),
  })
  .strict();

export const emailOnlySchema = z
  .object({
    email: z.string().trim().email("Please enter a valid email address"),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(10, "Reset token is required"),
    newPassword: passwordSchema,
  })
  .strict();

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2, "Full name must be at least 2 characters").max(100).optional(),
    avatarUrl: z
      .string()
      .trim()
      .url("Avatar URL must be a valid HTTP/HTTPS URL")
      .refine((url) => url.startsWith("http://") || url.startsWith("https://"), {
        message: "Avatar URL must use http:// or https://",
      })
      .nullable()
      .optional(),
  })
  .strict()
  .refine((data) => data.fullName !== undefined || data.avatarUrl !== undefined, {
    message: "At least one profile field must be provided",
  });
