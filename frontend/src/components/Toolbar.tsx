import { useMemo } from "react";
import { ResolvedLibrary } from "../engine/library";
import { useEditor, type Tool } from "../store/editor";
import { Select } from "./ui";

const TOOLS: { id: Tool; label: string; icon: string; key?: string }[] = [
  { id: "select", label: "Select / move", icon: "⬚", key: "V" },
  { id: "pan", label: "Pan", icon: "✋", key: "H" },
  { id: "scale", label: "Set scale", icon: "📏" },
  { id: "measure", label: "Measure", icon: "↔", key: "M" },
  { id: "wall", label: "Wall", icon: "▬", key: "W" },
  { id: "arc", label: "Curved wall", icon: "◠" },
  { id: "obstacle", label: "Obstacle / attenuation zone", icon: "▩" },
  { id: "room", label: "Room (capacity)", icon: "▢", key: "O" },
  { id: "zone", label: "Coverage / exclusion zone", icon: "⬡" },
  { id: "opening", label: "Atrium / stairwell", icon: "◌" },
  { id: "ap", label: "Place AP", icon: "◉", key: "A" },
  { id: "client", label: "Virtual client", icon: "•" },
  { id: "path", label: "Roaming walk path", icon: "⤳" },
  { id: "inspect", label: "Point analysis", icon: "⌖", key: "I" },
];

export function Toolbar() {
  const st = useEditor();
  const project = st.project!;
  const t = st.tool;
  const o = st.toolOpts;
  const lib = useMemo(() => new ResolvedLibrary(project), [project.materials, project.ap_overrides, project.client_overrides]);
  const uniqMats = [...lib.materials.values()];
  const availMats = uniqMats.filter((m) => m.kind !== "floor" && (t === "obstacle" || !m.per_meter));
  const activeMatId = availMats.some((m) => m.id === o.materialId) ? o.materialId : (availMats.find((m) => m.id === "drywall")?.id ?? availMats[0]?.id ?? "drywall");
  return (
    <aside className="toolbar">
      <div className="tool-grid">
        {TOOLS.map((x) => (
          <button key={x.id} className={`tool ${t === x.id ? "active" : ""}`} title={`${x.label}${x.key ? ` (${x.key})` : ""}`}
            aria-label={x.label} onClick={() => st.set("tool", x.id)}>
            <span>{x.icon}</span>
          </button>
        ))}
      </div>
      <div className="tool-opts">
        <div className="tool-name">{TOOLS.find((x) => x.id === t)?.label}</div>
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
              options={[...lib.models.values()].map((m) => ({ value: m.id, label: `${m.id} · ${m.wifi.split(" ")[0]} ${m.wifi.split(" ")[1] ?? ""}${m.verified ? "" : " (unverified)"}` }))} />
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
    </aside>
  );
}
