import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type {
  ClaimDetail,
  ClaimEvidenceAttachment,
  OwnerItemReport,
  PublicItemReport,
} from "@lostloop/shared";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, apiUpload } from "../lib/api-client.js";

interface SelectedEvidence {
  file: File;
  previewUrl: string;
}

export function SubmitClaimPage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken } = useAuth();
  const navigate = useNavigate();

  const [report, setReport] = useState<PublicItemReport | null>(null);
  const [lostReports, setLostReports] = useState<OwnerItemReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [description, setDescription] = useState("");
  const [identifyingDetails, setIdentifyingDetails] = useState("");
  const [linkedLostReportId, setLinkedLostReportId] = useState("");
  const [attachments, setAttachments] = useState<SelectedEvidence[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    void (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const [reportData, myReports] = await Promise.all([
          apiRequest<PublicItemReport>(`/reports/${id}`, { accessToken }),
          apiRequest<OwnerItemReport[]>("/reports/mine", { accessToken }),
        ]);
        if (!active) return;
        setReport(reportData);
        setLostReports(myReports.filter((r) => r.reportType === "LOST"));
      } catch (err) {
        if (active) {
          setLoadError(err instanceof ApiClientError ? err.message : "Failed to load report.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, accessToken]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    const next = [...attachments];
    for (const file of files) {
      if (next.length >= 3) break;
      next.push({ file, previewUrl: URL.createObjectURL(file) });
    }
    setAttachments(next);
    e.target.value = "";
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, idx) => idx !== index);
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!report) return;
    setSubmitError(null);

    if (description.trim().length < 10) {
      setSubmitError("Ownership explanation must be at least 10 characters.");
      return;
    }
    if (identifyingDetails.trim().length < 5) {
      setSubmitError("Private identifying details must be at least 5 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const claim = await apiRequest<ClaimDetail>("/claims", {
        method: "POST",
        accessToken,
        body: {
          reportId: report.id,
          description: description.trim(),
          identifyingDetails: identifyingDetails.trim(),
          linkedLostReportId: linkedLostReportId || null,
        },
      });

      if (attachments.length > 0) {
        const formData = new FormData();
        for (const item of attachments) {
          formData.append("attachments", item.file);
        }
        await apiUpload<ClaimEvidenceAttachment[]>(
          `/claims/${claim.id}/evidence`,
          formData,
          accessToken,
        );
      }

      navigate(`/claims/${claim.id}`);
    } catch (err) {
      setSubmitError(err instanceof ApiClientError ? err.message : "Failed to submit claim.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="ll-card-description" role="status">
          Loading claim form...
        </p>
      </Card>
    );
  }

  if (loadError || !report) {
    return (
      <Card>
        <div className="ll-alert ll-alert--error" role="alert">
          {loadError ?? "Report not found."}
        </div>
        <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
          Back to Reports
        </Link>
      </Card>
    );
  }

  if (report.reportType !== "FOUND" || report.status !== "OPEN" || report.isOwner) {
    return (
      <Card>
        <div className="ll-alert ll-alert--error" role="alert">
          {report.isOwner
            ? "You cannot submit an ownership claim against your own FOUND report."
            : "Claims can only be submitted against OPEN FOUND reports."}
        </div>
        <Link to={`/reports/${report.id}`} className="ll-btn ll-btn--secondary ll-btn--sm">
          Back to Report
        </Link>
      </Card>
    );
  }

  return (
    <div style={{ maxWidth: 780, margin: "0 auto" }}>
      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--found" style={{ marginBottom: 8 }}>
              Ownership Verification
            </span>
            <CardTitle>Claim Ownership: {report.title}</CardTitle>
            <CardDescription>
              Found near {report.locationDescription} on {report.incidentDate}.
            </CardDescription>
          </div>
        </CardHeader>

        <div className="ll-alert ll-alert--ok">
          <strong>Privacy Notice:</strong> Your ownership evidence is private and visible only to
          you, the FOUND report owner, and platform moderators. Never share passwords, government ID
          numbers, or banking details.
        </div>

        {submitError ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {submitError}
          </div>
        ) : null}

        <form className="ll-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="ll-form-section">
            <h2 className="ll-form-section-title">1. Ownership Story &amp; Private Proof</h2>
            <div className="ll-field">
              <label htmlFor="claim-description" className="ll-field-label">
                Ownership Explanation
              </label>
              <textarea
                id="claim-description"
                className="ll-textarea"
                placeholder="Explain where and when you lost this item and why you believe this is yours..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                required
              />
            </div>

            <div className="ll-field">
              <label htmlFor="claim-identifiers" className="ll-field-label">
                Private Identifying Details
              </label>
              <textarea
                id="claim-identifiers"
                className="ll-textarea"
                placeholder="Unique scratches, stickers, lockscreen wallpaper, contents inside, or purchase proof..."
                value={identifyingDetails}
                onChange={(e) => setIdentifyingDetails(e.target.value)}
                required
              />
            </div>

            <div className="ll-field">
              <label htmlFor="linked-lost" className="ll-field-label">
                Link Existing LOST Report (optional)
              </label>
              <select
                id="linked-lost"
                className="ll-select"
                value={linkedLostReportId}
                onChange={(e) => setLinkedLostReportId(e.target.value)}
              >
                <option value="">None — I have not filed a LOST report</option>
                {lostReports.map((lost) => (
                  <option key={lost.id} value={lost.id}>
                    {lost.title} ({lost.incidentDate})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="ll-form-section">
            <h2 className="ll-form-section-title">2. Supporting Evidence (Optional)</h2>
            <div className="ll-upload-zone">
              <label htmlFor="claim-evidence-files" className="ll-field-label">
                Private Evidence Photographs (optional, up to 3 · JPEG, PNG, WebP)
              </label>
              <input
                id="claim-evidence-files"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={handleFileChange}
              />
            </div>
          </div>

          {attachments.length > 0 ? (
            <div className="ll-preview-grid">
              {attachments.map((item, idx) => (
                <div key={item.previewUrl} className="ll-preview-item">
                  <img src={item.previewUrl} alt={`Evidence ${idx + 1}`} />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeAttachment(idx)}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          <div style={{ display: "flex", gap: 10 }}>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Submitting Claim..." : "Submit Ownership Claim"}
            </Button>
            <Link to={`/reports/${report.id}`} className="ll-btn ll-btn--secondary ll-btn--md">
              Cancel
            </Link>
          </div>
        </form>
      </Card>
    </div>
  );
}
