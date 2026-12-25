import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { newFloor } from "./lib/factory";
import { ApiError, api } from "./lib/api";
import { useEditor } from "./store/editor";
import { useSimulationDriver } from "./store/sim";
import { ProjectsHome } from "./components/ProjectsHome";
import { TopBar } from "./components/TopBar";
import { Toolbar, ToolOptionsBar } from "./components/Toolbar";
import { FloorPanel } from "./components/FloorPanel";
import { MapCanvas } from "./components/MapCanvas";
import { RightPanel } from "./components/RightPanel";
import { Legend } from "./components/Legend";
import { Dashboard } from "./components/Dashboard";
import { LibraryView } from "./components/LibraryView";

import { ScaleDialog } from "./components/dialogs/ScaleDialog";
import type { Project } from "./types/project";

const View3D = lazy(() => import("./components/View3D").then(module => ({ default: module.View3D })));

const LOCAL_KEY = (id: string) => `arubaplan.project.${id}`;

function useAutosave() {
  const project = useEditor((s) => s.project);
  const dirty = useEditor((s) => s.dirty);
  const dragging = useEditor((s) => s.transientBase !== null);
  const saving = useRef(false);
  const retryPending = useRef(false);
  const [retryTick, setRetryTick] = useState(0);
  useEffect(() => {
    if (!project || !dirty || dragging) return;
    const t = window.setTimeout(async () => {
      if (saving.current) {
        retryPending.current = true;
        return;
      }
      const st = useEditor.getState();
      const snap = st.project;
      if (!snap) return;
      saving.current = true;
      retryPending.current = false;
      st.set("saveState", "saving");
      try {
        localStorage.setItem(LOCAL_KEY(snap.id), JSON.stringify(snap));
      } catch { /* quota – ignore */ }
      try {
        const r = await api.saveProject(snap, st.savedVersion);
        const now = useEditor.getState();
        if (!now.project || now.project.id !== snap.id) return;
        if (now.project === snap) now.markSaved(r.version);
        else {
          useEditor.setState({ savedVersion: r.version, project: { ...now.project, version: r.version } });
          retryPending.current = true;
        }
      } catch (e) {
        const now = useEditor.getState();
        if (!now.project || now.project.id !== snap.id) return;
        if (e instanceof ApiError && e.status === 409) {
          useEditor.setState({ saveState: "conflict", saveError: "Someone else saved a newer version. Reload to merge, or use “Save as copy”." });
        } else if (e instanceof ApiError && e.status === 404) {
          try {
            const created = await api.createProject(snap);
            const after = useEditor.getState();
            if (!after.project || after.project.id !== snap.id) return;
            if (after.project === snap) after.markSaved(created.version);
            else {
              useEditor.setState({ savedVersion: created.version, project: { ...after.project, version: created.version } });
              retryPending.current = true;
            }
          } catch (e2) {
            useEditor.setState({ saveState: "error", saveError: String(e2) });
          }
        } else {
          useEditor.setState({ saveState: "offline", saveError: "Backend unreachable – changes kept in this browser." });
        }
      } finally {
        saving.current = false;
        if (retryPending.current) {
          retryPending.current = false;
          setRetryTick((x) => x + 1);
        }
      }
    }, 1500);
    return () => window.clearTimeout(t);
  }, [project, dirty, dragging, retryTick]);
}

export default function App() {
  const project = useEditor((s) => s.project);
  const panel = useEditor((s) => s.panel);
  const showFloors = useEditor(s => s.showFloors);
  const showInspector = useEditor(s => s.showInspector);
  const notice = useEditor((s) => s.notice);
  const [initialQuery] = useState(() => new URLSearchParams(location.search));
  const [scaleDist, setScaleDist] = useState<number | null>(null);
  useSimulationDriver();
  useAutosave();

  useEffect(() => {
    const params = initialQuery;
    const id = params.get("project");
    const panel = params.get("panel");
    if (panel && ["design", "dashboard", "library", "3d"].includes(panel)) useEditor.getState().set("panel", panel as any);
    if (id && !project) {
      let cancelled = false;
      api.getProject(id).then((p) => { if (!cancelled && !useEditor.getState().project) useEditor.getState().load(p); }).catch(() => {
        if (cancelled || useEditor.getState().project) return;
        try {
          const local = localStorage.getItem(LOCAL_KEY(id));
          if (local) { useEditor.getState().load(JSON.parse(local) as Project); return; }
        } catch { /* ignore corrupt local cache or storage errors */ }
        useEditor.getState().notify("error", "Could not restore the requested project.");
      });
      return () => { cancelled = true; };
    }
  }, []);

  useEffect(() => {
    const url = new URL(location.href);
    if (project) url.searchParams.set("project", project.id);
    else url.searchParams.delete("project");
    history.replaceState(null, "", url);
    document.title = project ? `${project.name} — Arktic` : "Arktic — Predictive Wi-Fi Design";
  }, [project?.id, project?.name]);

  if (!project) return <ProjectsHome />;
  if (!project.floors.length) return <div className="home"><h2>{project.name}</h2>
    <p>This design has no floors.</p>
    <button className="primary" onClick={() => {
      const floor = newFloor({ building_id: project.buildings[0]?.id ?? "b_main" });
      const editor = useEditor.getState();
      editor.mutate(d => { d.floors.push(floor); });
      editor.set("floorId", floor.id);
    }}>Add first floor</button> <button onClick={useEditor.getState().close}>All projects</button></div>;
  return (
    <div className="app">
      <TopBar />
      <div className="workspace">
        {panel === "design" && <Toolbar />}
        {panel === "design" && showFloors && <FloorPanel />}
        <main className="center">
          {panel === "design" && (
            <>
              <ToolOptionsBar />
              <MapCanvas onScaleMeasured={setScaleDist} />
              <Legend />
            </>
          )}
          {panel === "dashboard" && <Dashboard />}
          {panel === "library" && <LibraryView />}
          {panel === "3d" && <Suspense fallback={<p>Loading 3D view…</p>}><View3D /></Suspense>}
        </main>
        {panel === "design" && showInspector && <RightPanel />}
      </div>
      {scaleDist !== null && <ScaleDialog measuredM={scaleDist} onClose={() => setScaleDist(null)} />}
      {notice && <div className={`toast ${notice.kind}`} role="status">{notice.text}</div>}
    </div>
  );
}
