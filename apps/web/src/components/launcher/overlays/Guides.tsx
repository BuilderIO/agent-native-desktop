import { useGT } from "gt-react";
import { useId, useRef, useState, type PointerEvent } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type Guide, maxGuides, maxPosition } from "./designRecipes";

const labels = Array.from({ length: 40 }, (_, i) => (i + 1) * 100);

type Axis = Guide["axis"];

function Ruler({
  axis,
  onStart,
  onAdd,
  full,
}: {
  axis: Axis;
  onStart: (event: PointerEvent, axis: Axis) => void;
  onAdd: (axis: Axis) => void;
  full: boolean;
}) {
  const gt = useGT();
  const horizontal = axis === "y";
  const label = horizontal ? gt("Add horizontal guide") : gt("Add vertical guide");
  const id = useId();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            disabled={full}
            aria-label={label}
            className={`pointer-events-auto absolute top-0 left-0 touch-none overflow-hidden bg-popover text-muted-foreground hover:text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default ${horizontal ? "h-5 w-full cursor-ns-resize border-b" : "h-full w-5 cursor-ew-resize border-r"}`}
            onPointerDown={(event) => onStart(event, axis)}
            onClick={(event) => {
              if (event.detail === 0) onAdd(axis);
            }}
          >
            <svg aria-hidden="true" className="size-full">
              <defs>
                <pattern
                  id={id}
                  patternUnits="userSpaceOnUse"
                  width={horizontal ? 50 : 20}
                  height={horizontal ? 20 : 50}
                >
                  <path
                    stroke="currentColor"
                    opacity=".6"
                    d={
                      horizontal
                        ? "M.5 12v7m10-4v4m10-4v4m10-4v4m10-4v4"
                        : "M12 .5h7m-4 10h4m-4 10h4m-4 10h4m-4 10h4"
                    }
                  />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#${id})`} />
              <g className="fill-current font-mono text-3xs">
                {labels.map((px) => (
                  <text
                    key={px}
                    x={horizontal ? px : -px}
                    y={10}
                    textAnchor="middle"
                    transform={horizontal ? undefined : "rotate(-90)"}
                  >
                    {px}
                  </text>
                ))}
              </g>
            </svg>
          </button>
        }
      />
      <TooltipPopup>
        {horizontal
          ? gt("Drag down to add a horizontal guide")
          : gt("Drag right to add a vertical guide")}
      </TooltipPopup>
    </Tooltip>
  );
}

export function Guides({
  guides,
  onChange,
}: {
  guides: readonly Guide[];
  onChange: (value: readonly Guide[]) => void;
}) {
  const gt = useGT();
  const area = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ index: number; guide: Guide; pointerId: number } | null>(null);

  function limit(axis: Axis) {
    const bounds = area.current!.getBoundingClientRect();
    return Math.min(maxPosition, Math.floor(axis === "x" ? bounds.width : bounds.height) - 1);
  }

  function position(event: PointerEvent, axis: Axis): Guide {
    const bounds = area.current!.getBoundingClientRect();
    return {
      axis,
      at: Math.round(axis === "x" ? event.clientX - bounds.left : event.clientY - bounds.top),
    };
  }

  function start(event: PointerEvent, axis: Axis, existingIndex?: number) {
    const index = existingIndex ?? guides.length;
    if (drag || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ index, guide: guides[index] ?? position(event, axis), pointerId: event.pointerId });
  }

  function commit(index: number, guide: Guide) {
    const next = guides.slice();
    if (guide.at < 20 || guide.at > limit(guide.axis)) next.splice(index, 1);
    else next[index] = guide;
    onChange(next);
  }

  function add(axis: Axis) {
    commit(guides.length, { axis, at: Math.round(limit(axis) / 2) });
  }

  const visible = guides.slice();
  if (drag) visible[drag.index] = drag.guide;
  return (
    <div
      ref={area}
      className="absolute inset-0 select-none"
      onPointerMove={(event) => {
        if (drag?.pointerId === event.pointerId)
          setDrag({ ...drag, guide: position(event, drag.guide.axis) });
      }}
      onPointerUp={(event) => {
        if (drag?.pointerId !== event.pointerId) return;
        commit(drag.index, position(event, drag.guide.axis));
        setDrag(null);
      }}
      onLostPointerCapture={() => setDrag(null)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag) setDrag(null);
      }}
    >
      <Ruler axis="y" onStart={start} onAdd={add} full={guides.length >= maxGuides} />
      <Ruler axis="x" onStart={start} onAdd={add} full={guides.length >= maxGuides} />
      <div
        className="absolute size-5 border-r border-b bg-popover text-center font-mono text-3xs leading-5 text-muted-foreground"
        aria-hidden="true"
      >
        0
      </div>
      {visible.map(({ axis, at }, index) => {
        const vertical = axis === "x";
        const label = vertical ? gt("Vertical guide") : gt("Horizontal guide");
        const active = drag?.index === index;
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- guide coordinates change on every drag and arrow key. Keep the focused handle mounted.
            key={index}
            className={
              vertical
                ? "absolute top-0 h-full w-px bg-info"
                : "absolute left-0 h-px w-full bg-info"
            }
            style={vertical ? { left: at } : { top: at }}
          >
            <div
              tabIndex={0}
              role="slider"
              aria-label={label}
              aria-orientation={vertical ? "horizontal" : "vertical"}
              aria-valuemin={20}
              aria-valuemax={maxPosition}
              aria-valuenow={at}
              aria-valuetext={gt("{at} px", { at })}
              aria-description={gt("Drag to move. Double-click or press Delete to remove.")}
              className={`peer pointer-events-auto absolute touch-none rounded-sm bg-info focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring ${vertical ? "left-1/2 h-5 w-2 -translate-x-1/2 cursor-ew-resize" : "top-1/2 h-2 w-5 -translate-y-1/2 cursor-ns-resize"}`}
              onPointerDown={(event) => start(event, axis, index)}
              onDoubleClick={() => commit(index, { axis, at: 0 })}
              onKeyDown={(event) => {
                const step = event.shiftKey ? 10 : 1;
                let value = at;
                switch (event.key) {
                  case "Delete":
                  case "Backspace":
                    value = 0;
                    break;
                  case "Home":
                    value = 20;
                    break;
                  case "End":
                    value = limit(axis);
                    break;
                  case "ArrowRight":
                  case "ArrowDown":
                    value = Math.min(limit(axis), at + step);
                    break;
                  case "ArrowUp":
                  case "ArrowLeft":
                    value = Math.max(20, at - step);
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                commit(index, { axis, at: value });
              }}
            />
            <span
              className={`absolute z-10 rounded bg-primary px-1.5 py-0.5 font-mono text-3xs whitespace-nowrap text-primary-foreground ${vertical ? "top-6 left-1" : "top-1 left-6"} ${active ? "" : "hidden peer-hover:block peer-focus-visible:block"}`}
            >
              {active && at < 20 ? gt("Remove") : gt("{at} px", { at })}
            </span>
          </div>
        );
      })}
    </div>
  );
}
