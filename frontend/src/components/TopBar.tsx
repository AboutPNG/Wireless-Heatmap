import { Undo2, Redo2, FileUp, WandSparkles, SlidersHorizontal, Settings, FileDown, PanelLeft, PanelRight } from "lucide-react";
import { useState } from "react";
import { LIBRARY } from "../engine/library";
import { useEditor } from "../store/editor";
import { METRICS } from "../render/colormap";
import type { Band } from "../types/project";
import { Pill, Select, Text } from "./ui";
import { AutoPlaceDialog } from "./dialogs/AutoPlaceDialog";
import { ChannelDialog } from "./dialogs/ChannelDialog";
import { ReportDialog } from "./dialogs/ReportDialog";
import { SettingsDialog } from "./dialogs/SettingsDialog";
import { ImportDialog } from "./dialogs/ImportDialog";

type DialogId = "import" | "autoplace" | "channels" | "report" | "settings" | null;

export function TopBar() {
  const st = useEditor();
  const p = st.project!;
  const [dialog, setDialog] = useState<DialogId>(null);
  const saveTone = { idle: "muted", saving: "info", saved: "good", error: "bad", conflict: "bad", offline: "warn" }[st.saveState] as any;
  const saveText = st.dirty && (st.saveState === "idle" || st.saveState === "saved")
    ? "Unsaved"
    : { idle: "Saved", saving: "Saving…", saved: "Saved", error: "Save failed", conflict: "Conflict", offline: "Offline" }[st.saveState];
  return (
    <>
    <header className="topbar">
      <div className="tb-left">
        <button className="brand" title="All projects" onClick={() => { if (!st.dirty || confirm("Leave before saving? Recent changes may be lost.")) st.close(); }}>
          <img src="/arktic.svg" width={27} height={27} alt="" /> Arktic
        </button>
        <div className="project-name"><Text value={p.name} onChange={(v) => st.mutate((d) => { d.name = v; })} /></div>
        <span title={st.saveError ?? ""}><Pill tone={saveTone}>{saveText}</Pill></span>
      </div>
      <nav className="tb-tabs">
        {([["design", "Design"], ["dashboard", "Dashboard"], ["3d", "3D"], ["library", "AP Library"]] as const).map(([id, label]) => (
          <button key={id} className={st.panel === id ? "active" : ""} onClick={() => st.set("panel", id)}>{label}</button>
        ))}
      </nav>
      <div className="tb-export">
        <button onClick={() => setDialog("settings")}><Settings size={15}/> Settings</button>
        <button className="primary" onClick={() => setDialog("report")}><FileDown size={15}/> Report</button>
      </div>
      </header>
      {st.panel !== "library" && st.panel !== "3d" && <div className="commandbar">
      <div className="tb-mid">
        {st.panel === "design" && <button aria-label="Floors and layers" aria-pressed={st.showFloors} title="Floors and layers" onClick={() => st.set("showFloors", !st.showFloors)}><PanelLeft size={16}/></button>}
        <div className="seg" role="radiogroup" aria-label="Band">
          {(["2.4", "5", "6"] as Band[]).map((b) => (
            <button key={b} className={st.band === b ? "active" : ""} onClick={() => st.set("band", b)}>{b} GHz</button>
          ))}
        </div>
        {st.panel === "design" && <Select value={st.metric} onChange={(v) => st.set("metric", v)} options={METRICS.map((m) => ({ value: m.id, label: m.label }))} />}
        <Select value={p.design_profile} onChange={(v) => st.mutate((d) => { d.design_profile = v; d.requirements_override = null; })}
          options={Object.entries(LIBRARY.design_profiles).map(([id, d]) => ({ value: id, label: `${d.name} (${d.min_rssi} dBm)` }))} />
      </div>
      {st.panel === "design" && <div className="tb-right">
        <button title="Undo (Ctrl+Z)" disabled={!st.history.length} onClick={st.undo}><Undo2 size={15}/></button>
        <button title="Redo (Ctrl+Y)" disabled={!st.future.length} onClick={st.redo}><Redo2 size={15}/></button>
        <button onClick={() => setDialog("import")}><FileUp size={15}/> Import plan</button>
        <button className="primary" disabled={!st.floorId} onClick={() => setDialog("autoplace")}><WandSparkles size={15}/> Auto-place</button>
        <button onClick={() => setDialog("channels")}><SlidersHorizontal size={15}/> RF plan</button>
        <span className={`compute ${st.computing ? "on" : ""}`} title={st.lastCompute ? `${st.lastCompute.radios} radio grids in ${st.lastCompute.ms} ms` : ""}>
          {st.computing ? "Simulating…" : st.lastCompute ? `${st.lastCompute.ms} ms` : ""}
        </span>
        <button aria-label="Inspector and analysis" title="Inspector and analysis" aria-pressed={st.showInspector} onClick={() => st.set("showInspector", !st.showInspector)}><PanelRight size={16}/></button>
      </div>}
      </div>}
      {dialog === "import" && <ImportDialog onClose={() => setDialog(null)} />}
      {dialog === "autoplace" && <AutoPlaceDialog onClose={() => setDialog(null)} />}
      {dialog === "channels" && <ChannelDialog onClose={() => setDialog(null)} />}
      {dialog === "report" && <ReportDialog onClose={() => setDialog(null)} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog(null)} />}
    </>
  );
}
