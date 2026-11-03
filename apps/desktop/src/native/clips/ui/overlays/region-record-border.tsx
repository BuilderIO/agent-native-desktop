export interface BorderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function RegionRecordBorder({ rect }: { rect: BorderRect | null }) {
  if (!rect) return null;

  return (
    <div className="region-record-border-layer" aria-hidden>
      <div
        className="region-record-border-frame"
        style={{
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.width * 100}%`,
          height: `${rect.height * 100}%`,
        }}
      />
    </div>
  );
}
