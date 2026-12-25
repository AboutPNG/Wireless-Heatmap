import { useMemo } from "react";
import { ResolvedLibrary } from "../engine/library";
import { useEditor, type Tool } from "../store/editor";
import { Select } from "./ui";

import { MousePointer2, Hand, Scaling, Ruler, BrickWall, Spline, Box, Square, Pentagon, Scan, Radio, Smartphone, Route, Crosshair, MapPin, type LucideIcon } from "lucide-react";

const TOOLS: { id: Tool; label: string; icon: LucideIcon; key?: string }[] = [
  { id: "select", label: "Select", icon: MousePointer2, key: "V" },
  { id: "pan", label: "Pan", icon: Hand, key: "H" },
  { id: "ap", label: "Place AP", icon: Radio, key: "A" },
  { id: "inspect", label: "Inspect", icon: Crosshair, key: "I" },
  { id: "survey", label: "Survey", icon: MapPin },
  { id: "wall", label: "Wall", icon: BrickWall, key: "W" },
  { id: "room", label: "Room", icon: Square, key: "O" },
  { id: "arc", label: "Curve", icon: Spline },
  { id: "obstacle", label: "Obstacle", icon: Box },
  { id: "zone", label: "Zone", icon: Pentagon },
  { id: "opening", label: "Opening", icon: Scan },
  { id: "scale", label: "Set scale", icon: Scaling },
  { id: "measure", label: "Measure", icon: Ruler, key: "M" },
  { id: "client", label: "Client", icon: Smartphone },
  { id: "path", label: "Path", icon: Route },
];

export function Toolbar() {
  const st = useEditor();
  const t = st.tool;
  return (
    <aside className="toolbar">
      <div className="tool-grid">
        {TOOLS.map((x) => (
          <button key={x.id} className={`tool ${t === x.id ? "active" : ""}`} title={`${x.label}${x.key ? ` (${x.key})` : ""}`}
            aria-pressed={t === x.id} aria-label={x.label} onClick={() => x.id === "survey" ? useEditor.setState({ tool: "survey", showInspector: true, selection: null }) : st.set("tool", x.id)}>
            <x.icon size={18}/><span>{x.label}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

export function ToolOptionsBar() {
  const st = useEditor();
  const project = st.project!;
  const t = st.tool;
  const o = st.toolOpts;
  const lib = useMemo(() => new ResolvedLibrary(project), [project.materials, project.ap_overrides, project.client_overrides]);
  const uniqMats = [...lib.materials.values()];
  const availMats = uniqMats.filter((m) => m.kind !== "floor" && (t === "obstacle" || !m.per_meter));
  const activeMatId = availMats.some((m) => m.id === o.materialId) ? o.materialId : (availMats.find((m) => m.id === "drywall")?.id ?? availMats[0]?.id ?? "drywall");
  return (
      <div className="tool-opts">
        <div className="tool-name">{TOOLS.find((x) => x.id === t)?.label}</div>
        {t === "select" && <span className="muted small">Drag to move · Space to pan · F to fit · Z for focus</span>}
        {(t === "wall" || t === "arc" || t === "obstacle") && (
          <>
            <label>Material</label>
            <Select value={activeMatId} onChange={(v) => st.setToolOpts({ materialId: v })}
              options={availMats.map((m) => ({ value: m.id, label: `${m.name} (${m.loss_db["5"]}${m.per_meter ? " dB/m" : " dB"})` }))} />
            <div className="swatch" style={{ background: uniqMats.find((m) => m.id === activeMatId)?.color }} />
          </>
        )}
        {t === "obstacle" && (
          <>
            <label>Mode</label>
            <Select value={o.obstacleMode} onChange={(v) => st.setToolOpts({ obstacleMode: v })}
              options={[{ value: "edges", label: "Solid (edges attenuate)" }, { value: "volume", label: "Volume (dB per metre)" }]} />
          </>
        )}
        {t === "zone" && (
          <>
            <label>Zone type</label>
            <Select value={o.zoneKind} onChange={(v) => st.setToolOpts({ zoneKind: v })}
              options={[{ value: "coverage", label: "Include – coverage required" }, { value: "exclusion", label: "Exclude – no coverage, no APs" }, { value: "no_ap", label: "No-AP – no APs mounted here" }]} />
          </>
        )}
        {(t === "room" || t === "zone" || t === "obstacle" || t === "opening") && (
          <>
            <label>Shape</label>
            <Select value={o.shape} onChange={(v) => st.setToolOpts({ shape: v })} options={[{ value: "rect", label: "Rectangle (drag)" }, { value: "polygon", label: "Polygon (click)" }]} />
          </>
        )}
        {t === "ap" && (
          <>
            <label>AP model</label>
            <Select value={o.apModelId} onChange={(v) => st.setToolOpts({ apModelId: v })}
              options={[...lib.models.values()].map((m) => ({ value: m.id, label: `${m.vendor ?? ""} ${m.id} · ${m.wifi.split(" ")[0]} ${m.wifi.split(" ")[1] ?? ""}${m.verified ? "" : " (unverified)"}` }))} />
          </>
        )}
        {t === "client" && (
          <>
            <label>Client type</label>
            <Select value={o.clientTypeId} onChange={(v) => st.setToolOpts({ clientTypeId: v })} options={[...lib.clients.values()].map((c) => ({ value: c.id, label: c.name }))} />
          </>
        )}
        {["select", "wall", "arc", "path", "obstacle", "room", "zone", "opening", "measure", "scale"].includes(t) && (
          <label className="toggle" title="Snap to corners, edges, midpoints, intersections and alignment with nearby corners. Hold Alt to bypass.">
            <input type="checkbox" checked={o.snap} onChange={(e) => st.setToolOpts({ snap: e.target.checked })} /> Snap</label>
        )}
        {["wall", "arc", "path", "obstacle", "room", "zone", "opening", "measure", "scale"].includes(t) && (
          <label className="toggle" title="Constrain to 0/45/90° from the previous point. Hold Shift to toggle.">
            <input type="checkbox" checked={o.orthoSnap} onChange={(e) => st.setToolOpts({ orthoSnap: e.target.checked })} /> 45° angles</label>
        )}
      </div>
  );
}
