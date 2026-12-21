import { useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  REPORT_CATEGORIES,
  type OwnerItemReport,
  type ReportCategory,
  type ReportImageInfo,
  type ReportType,
} from "@lostloop/shared";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, apiUpload } from "../lib/api-client.js";

interface SelectedImage {
  file: File;
  previewUrl: string;
}

export function CreateReportPage() {
  const { accessToken } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [reportType, setReportType] = useState<ReportType>(() =>
    searchParams.get("type") === "FOUND" ? "FOUND" : "LOST",
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<ReportCategory>("ELECTRONICS");
  const [itemBrand, setItemBrand] = useState("");
  const [itemColor, setItemColor] = useState("");
  const [itemIdentifiers, setItemIdentifiers] = useState("");
  const [locationDescription, setLocationDescription] = useState("");
  const [incidentDate, setIncidentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [images, setImages] = useState<SelectedImage[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    if (fileList.length === 0) return;

    const combined = [...images];
    for (const file of fileList) {
      if (combined.length >= 5) break;
      combined.push({ file, previewUrl: URL.createObjectURL(file) });
    }
    setImages(combined);
    e.target.value = "";
  };

  const removeImage = (index: number) => {
    setImages((prev) => {
      const target = prev[index];
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((_, idx) => idx !== index);
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (title.trim().length < 3) {
      setError("Title must be at least 3 characters.");
      return;
    }
    if (description.trim().length < 10) {
      setError("Description must be at least 10 characters.");
      return;
    }
    if (locationDescription.trim().length < 3) {
      setError("Approximate location description is required.");
      return;
    }
    if (!incidentDate) {
      setError("Incident date is required.");
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<OwnerItemReport>("/reports", {
        method: "POST",
        accessToken,
        body: {
          reportType,
          title: title.trim(),
          description: description.trim(),
          category,
          itemBrand: itemBrand.trim() || null,
          itemColor: itemColor.trim() || null,
          itemIdentifiers: itemIdentifiers.trim() || null,
          locationDescription: locationDescription.trim(),
          incidentDate,
        },
      });

      if (images.length > 0) {
        const formData = new FormData();
        for (const item of images) {
          formData.append("images", item.file);
        }
        await apiUpload<ReportImageInfo[]>(
          `/reports/${created.id}/images`,
          formData,
          accessToken,
        );
      }

      navigate(`/reports/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to submit report.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 820, margin: "0 auto" }}>
      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <span
              className={`ll-badge ${reportType === "LOST" ? "ll-badge--lost" : "ll-badge--found"}`}
              style={{ marginBottom: 8 }}
            >
              {reportType === "LOST" ? "● Lost Item Report" : "◆ Found Item Report"}
            </span>
            <CardTitle>Submit a Lost or Found Report</CardTitle>
            <CardDescription>
              Provide clear public details and optional private identifiers for ownership
              verification.
            </CardDescription>
          </div>
        </CardHeader>

        {error ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {error}
          </div>
        ) : null}

        <form className="ll-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="ll-form-section">
            <h2 className="ll-form-section-title">1. Report Type</h2>
            <div className="ll-type-toggle">
              <button
                type="button"
                className={`ll-type-option ${reportType === "LOST" ? "ll-type-option--lost" : ""}`.trim()}
                aria-pressed={reportType === "LOST"}
                onClick={() => setReportType("LOST")}
              >
                <span style={{ fontWeight: 800, fontSize: 15 }}>I Lost an Item</span>
                <span style={{ fontSize: 12.5, color: "var(--ll-ink-secondary)" }}>
                  Post details so finders and AI matching can help locate it.
                </span>
              </button>
              <button
                type="button"
                className={`ll-type-option ${reportType === "FOUND" ? "ll-type-option--found" : ""}`.trim()}
                aria-pressed={reportType === "FOUND"}
                onClick={() => setReportType("FOUND")}
              >
                <span style={{ fontWeight: 800, fontSize: 15 }}>I Found an Item</span>
                <span style={{ fontSize: 12.5, color: "var(--ll-ink-secondary)" }}>
                  Share photos and location so the rightful owner can claim it.
                </span>
              </button>
            </div>
          </div>

          <div className="ll-form-section">
            <h2 className="ll-form-section-title">2. Item Details</h2>
            <Input
              label="Item Title"
              name="title"
              placeholder="e.g., Space Gray MacBook Pro 14-inch"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />

            <div className="ll-field">
              <label htmlFor="report-category" className="ll-field-label">
                Category
              </label>
              <select
                id="report-category"
                className="ll-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as ReportCategory)}
              >
                {REPORT_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="ll-field">
              <label htmlFor="report-description" className="ll-field-label">
                Public Description
              </label>
              <textarea
                id="report-description"
                className="ll-textarea"
                placeholder="Describe the item appearance, case, or distinguishing visible features..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                required
              />
            </div>

            <div className="ll-grid">
              <div className="ll-col-7">
                <Input
                  label="Brand (optional)"
                  name="itemBrand"
                  placeholder="Apple, Sony, Nike..."
                  value={itemBrand}
                  onChange={(e) => setItemBrand(e.target.value)}
                />
              </div>
              <div className="ll-col-5">
                <Input
                  label="Color (optional)"
                  name="itemColor"
                  placeholder="Black, Navy, Silver..."
                  value={itemColor}
                  onChange={(e) => setItemColor(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="ll-form-section">
            <h2 className="ll-form-section-title">3. Where, When &amp; Private Verification</h2>
            <div className="ll-grid">
              <div className="ll-col-7">
                <Input
                  label="Approximate Location"
                  name="locationDescription"
                  placeholder="e.g., Science Library 2nd Floor"
                  hint="Avoid sharing exact home addresses."
                  value={locationDescription}
                  onChange={(e) => setLocationDescription(e.target.value)}
                  required
                />
              </div>
              <div className="ll-col-5">
                <Input
                  label="Incident Date"
                  type="date"
                  name="incidentDate"
                  value={incidentDate}
                  onChange={(e) => setIncidentDate(e.target.value)}
                  required
                />
              </div>
            </div>

            <Input
              label="Private Identifying Details (optional, hidden from public)"
              name="itemIdentifiers"
              placeholder="Serial number, engraving, or hidden sticker inside..."
              hint="Only visible to you and moderators. Never shown on public listings."
              value={itemIdentifiers}
              onChange={(e) => setItemIdentifiers(e.target.value)}
            />
          </div>

          <div className="ll-form-section">
            <h2 className="ll-form-section-title">4. Photographs</h2>
            <div className="ll-upload-zone">
              <label htmlFor="report-images" className="ll-field-label">
                Item Photographs (up to 5 · JPEG, PNG, WebP · max 5MB each)
              </label>
              <input
                id="report-images"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={handleFileChange}
              />
            </div>

            {images.length > 0 ? (
              <div className="ll-preview-grid">
                {images.map((item, idx) => (
                  <div key={item.previewUrl} className="ll-preview-item">
                    <img src={item.previewUrl} alt={`Preview ${idx + 1}`} />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeImage(idx)}
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Button type="submit" variant="primary" size="lg" disabled={submitting}>
              {submitting ? "Submitting Report..." : "Submit Report"}
            </Button>
            <Button type="button" variant="secondary" size="lg" onClick={() => navigate("/reports")}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
