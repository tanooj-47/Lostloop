export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    requestId?: string;
  };
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  requestId?: string;
}

export type DependencyStatus = "up" | "down" | "unknown";

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs?: number;
  details?: string;
}

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  version: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  checks: {
    database: DependencyCheck & {
      extensions?: {
        vector: boolean;
        postgis: boolean;
      };
    };
    redis: DependencyCheck;
    storage?: DependencyCheck;
    ai?: DependencyCheck & {
      modelsLoaded?: boolean;
    };
    email?: DependencyCheck & {
      configured?: boolean;
      mode?: string;
    };
  };
}

export type UserRole = "USER" | "MODERATOR" | "ADMIN";

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  role: UserRole;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionData {
  accessToken: string;
  expiresInSeconds: number;
  user: UserProfile;
}

export interface MessageResponse {
  message: string;
}

export type ReportType = "LOST" | "FOUND";
export type ReportStatus = "OPEN" | "PENDING_RETURN" | "CLOSED";
export type ReportCategory =
  | "ELECTRONICS"
  | "DOCUMENTS"
  | "KEYS"
  | "WALLET_BAG"
  | "CLOTHING"
  | "ACCESSORIES"
  | "BOOKS"
  | "OTHER";

export const REPORT_CATEGORIES: ReadonlyArray<{ value: ReportCategory; label: string }> = [
  { value: "ELECTRONICS", label: "Electronics" },
  { value: "DOCUMENTS", label: "Documents & IDs" },
  { value: "KEYS", label: "Keys & Access Cards" },
  { value: "WALLET_BAG", label: "Wallets & Bags" },
  { value: "CLOTHING", label: "Clothing" },
  { value: "ACCESSORIES", label: "Accessories" },
  { value: "BOOKS", label: "Books & Notes" },
  { value: "OTHER", label: "Other" },
];

export interface ReportImageInfo {
  id: string;
  reportId: string;
  mimeType: string;
  fileSize: number;
  displayOrder: number;
  url: string;
  createdAt: string;
}

export interface PublicItemReport {
  id: string;
  reportType: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  itemBrand: string | null;
  itemColor: string | null;
  locationDescription: string;
  incidentDate: string;
  status: ReportStatus;
  images: ReportImageInfo[];
  isOwner?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerItemReport extends PublicItemReport {
  itemIdentifiers: string | null;
  isOwner: true;
}

export interface PaginatedReports {
  items: PublicItemReport[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export type ClaimStatus = "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";

export interface ClaimEvidenceAttachment {
  id: string;
  claimId: string;
  mimeType: string;
  fileSize: number;
  url: string;
  createdAt: string;
}

export interface ClaimSummary {
  id: string;
  reportId: string;
  reportTitle: string;
  reportStatus: ReportStatus;
  reportLocation: string;
  linkedLostReportId: string | null;
  linkedLostReportTitle: string | null;
  claimantName: string;
  status: ClaimStatus;
  reviewerNotes: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  updatedAt: string;
  handoverId?: string | null;
  handoverStatus?: HandoverStatus | null;
}

export interface ClaimDetail extends ClaimSummary {
  description: string;
  identifyingDetails: string;
  attachments: ClaimEvidenceAttachment[];
  isClaimant: boolean;
  canReview: boolean;
}

export interface ClaimEvidencePayload {
  claimId: string;
  description: string;
  identifyingDetails: string;
  attachments: ClaimEvidenceAttachment[];
}

export type MatchStatus = "SUGGESTED" | "VIEWED" | "DISMISSED" | "CLAIM_SUBMITTED" | "RESOLVED";

export interface MatchExplanation {
  signal: "text" | "image" | "category" | "attribute" | "geo" | "temporal";
  reason: string;
  contribution: number;
}

export interface MatchComponentScores {
  textScore: number;
  imageScore: number | null;
  categoryScore: number;
  attributeScore: number | null;
  geoScore: number | null;
  temporalScore: number;
}

export interface MatchItem {
  id: string;
  lostReport: PublicItemReport;
  foundReport: PublicItemReport;
  perspective: "LOST_OWNER" | "FOUND_OWNER" | "STAFF";
  scores: MatchComponentScores;
  relevanceScore: number;
  algorithmVersion: string;
  explanations: MatchExplanation[];
  missingSignals: string[];
  status: MatchStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedMatches {
  items: MatchItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export type NotificationType =
  | "NEW_POTENTIAL_MATCH"
  | "NEW_CLAIM"
  | "CLAIM_APPROVED"
  | "CLAIM_REJECTED"
  | "CLAIM_WITHDRAWN"
  | "MATCH_RESOLVED"
  | "HANDOVER_REQUIRED"
  | "HANDOVER_CONFIRMED"
  | "HANDOVER_COMPLETED"
  | "HANDOVER_DISPUTED"
  | "HANDOVER_RESOLVED"
  | "HANDOVER_CANCELLED";

export interface NotificationItem {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedReportId: string | null;
  relatedClaimId: string | null;
  relatedMatchId: string | null;
  relatedHandoverId?: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface PaginatedNotifications {
  items: NotificationItem[];
  unreadCount: number;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface NotificationPreferences {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  matchEmailEnabled: boolean;
  claimEmailEnabled: boolean;
  updatedAt: string;
}

export type HandoverStatus =
  | "PENDING_HANDOVER"
  | "CONFIRMED"
  | "DISPUTED"
  | "CANCELLED"
  | "RESOLVED";

export type HandoverResolutionOutcome = "COMPLETED" | "CANCELLED";

export interface HandoverItem {
  id: string;
  claimId: string;
  reportId: string;
  reportTitle: string;
  reportCategory: ReportCategory;
  reportStatus: ReportStatus;
  reportLocationDescription: string;
  reportIncidentDate: string;
  reportImageUrl: string | null;
  finderUserId: string;
  finderName: string;
  claimantUserId: string;
  claimantName: string;
  viewerRole: "FINDER" | "CLAIMANT" | "MODERATOR";
  status: HandoverStatus;
  finderConfirmedAt: string | null;
  claimantConfirmedAt: string | null;
  proposedHandoverAt: string | null;
  handoverNotes: string | null;
  disputeReason: string | null;
  disputedByUserId: string | null;
  disputedAt: string | null;
  resolvedByUserId: string | null;
  resolutionOutcome: HandoverResolutionOutcome | null;
  resolutionNotes?: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ModerationStatus =
  | "PENDING_REVIEW"
  | "APPROVED"
  | "HIDDEN"
  | "REJECTED"
  | "REMOVED";

export type ModerationCaseSource =
  | "NEW_REPORT"
  | "USER_FLAG"
  | "AUTO_FLAG"
  | "SUSPICIOUS_ACTIVITY";

export type ModerationCaseStatus = "OPEN" | "IN_REVIEW" | "RESOLVED" | "DISMISSED";

export type AlertSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type SuspiciousAlertStatus =
  | "OPEN"
  | "UNDER_REVIEW"
  | "RESOLVED"
  | "DISMISSED";

export interface AdminModerationReportItem {
  id: string;
  userId: string;
  ownerName: string;
  ownerEmail: string;
  reportType: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  itemBrand: string | null;
  itemColor: string | null;
  locationDescription: string;
  incidentDate: string;
  status: ReportStatus;
  moderationStatus: ModerationStatus;
  moderationReason: string | null;
  moderatedByUserId: string | null;
  moderatedAt: string | null;
  deletedAt: string | null;
  images: ReportImageInfo[];
  openFlagsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ModerationCaseItem {
  id: string;
  sourceType: ModerationCaseSource;
  status: ModerationCaseStatus;
  priority: AlertSeverity;
  targetReportId: string | null;
  targetReportTitle: string | null;
  targetUserId: string | null;
  targetUserEmail: string | null;
  reportedByUserId: string | null;
  reason: string;
  details: Record<string, unknown>;
  resolutionNotes: string | null;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  isSuspended?: boolean;
  isCurrentlySuspended?: boolean;
  isCurrentlyEligible?: boolean;
  emailVerifiedAt: string | null;
  suspendedUntil: string | null;
  suspensionReason: string | null;
  policyViolationCount: number;
  reportCount: number;
  claimCount: number;
  openAlertsCount: number;
  lastLoginAt: string | null;
  lastActivityAt?: string | null;
  createdAt: string;
}

export interface SuspiciousActivityAlertItem {
  id: string;
  ruleCode: string;
  severity: AlertSeverity;
  status: SuspiciousAlertStatus;
  targetUserId: string | null;
  targetUserEmail: string | null;
  targetReportId: string | null;
  targetReportTitle: string | null;
  title: string;
  explanation: string;
  evidence: Record<string, unknown>;
  investigationNotes: string | null;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DetectionWorkerStatus {
  workerRunning: boolean;
  pendingJobs: number;
  processingJobs: number;
  completedJobs: number;
  failedJobs: number;
  totalRetries: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastScheduledRunAt: string | null;
  avgProcessingMs: number | null;
}

export interface AdminAuditLogItem {
  id: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: UserRole;
  action: string;
  targetType: "REPORT" | "USER" | "MODERATION_CASE" | "SUSPICIOUS_ALERT";
  targetId: string;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminAnalyticsOverview {
  timezone?: "UTC";
  dateRange: {
    from: string | null;
    to: string | null;
    intervalSemantics?: "HALF_OPEN_UTC";
  };
  users: {
    totalRegistered: number;
    activeLast7d: number;
    activeLast30d: number;
    suspendedCount: number;
    currentlyEligibleCount?: number;
  };
  reports: {
    totalLost: number;
    totalFound: number;
    openCount: number;
    pendingReturnCount: number;
    closedCount: number;
    rejectedCount?: number;
    moderatedHiddenOrRemovedCount: number;
    flaggedCount: number;
  };
  claims: {
    totalSubmitted: number;
    pendingCount: number;
    approvedCount: number;
    rejectedCount: number;
    withdrawnCount: number;
  };
  reunifications: {
    resolvedHandoversCount: number;
    disputedHandoversCount: number;
  };
  moderation: {
    openCasesCount: number;
    inReviewCasesCount: number;
    resolvedCasesCount: number;
    dismissedCasesCount?: number;
    avgResolutionHours: number | null;
  };
  alerts: {
    openAlertsCount: number;
    underReviewAlertsCount?: number;
    createdInRangeCount?: number;
    resolvedInRangeCount?: number;
    dismissedInRangeCount?: number;
    avgResolutionHours?: number | null;
    bySeverity: Record<AlertSeverity, number>;
  };
  distributions: {
    byCategory: Array<{ category: ReportCategory; count: number }>;
    byStatus: Array<{ status: ReportStatus; count: number }>;
    dailyReportTrends: Array<{ date: string; lost: number; found: number }>;
  };
  conversion: {
    reportsWithMatchesCount: number;
    matchesWithClaimsCount: number;
  };
}
