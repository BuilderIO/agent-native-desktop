import { useEffect, useRef } from "react";

// Reuse the recorder's live stream analyser rather than requesting a second microphone stream.
export function useMicMeter({ active }: { active: boolean; deviceId: string }) {
  const pathRef = useRef<SVGPathElement | null>(null);
  useEffect(() => {
    const path = pathRef.current;
    const draw = () => {
      const level = active
        ? Number.parseFloat(document.getElementById("level")?.style.width || "0") / 100
        : 0;
      const points = Array.from({ length: 10 }, (_, i) => ({
        x: (i / 9) * 100,
        y: 12 + (i % 2 === 0 ? -1 : 1) * Math.min(1, level) * 11,
      }));
      let d = `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`;
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        d += ` Q ${a.x.toFixed(2)} ${a.y.toFixed(2)} ${((a.x + b.x) / 2).toFixed(2)} ${((a.y + b.y) / 2).toFixed(2)}`;
      }
      d += ` L ${points[9]!.x.toFixed(2)} ${points[9]!.y.toFixed(2)}`;
      path?.setAttribute("d", level ? d : "M 0 12 L 100 12");
    };
    draw();
    if (!active) return;
    const meter = document.getElementById("level");
    const observer = new MutationObserver(draw);
    if (meter) observer.observe(meter, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, [active]);
  return pathRef;
}
