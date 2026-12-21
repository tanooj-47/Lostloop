export function SkeletonBlock({ height = 18, width = "100%" }: { height?: number; width?: string | number }) {
  return (
    <div
      className="ll-skeleton"
      style={{ height, width }}
      aria-hidden="true"
    />
  );
}

export function SkeletonCardGrid({ count = 3 }: { count?: number }) {
  return (
    <div className="ll-report-grid" role="status" aria-label="Loading items">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="ll-report-card" style={{ padding: 16, gap: 12 }}>
          <SkeletonBlock height={176} />
          <SkeletonBlock height={20} width="65%" />
          <SkeletonBlock height={14} width="90%" />
          <SkeletonBlock height={14} width="45%" />
        </div>
      ))}
    </div>
  );
}
