import { useEffect, useRef, useState } from "react";
import { ArrowRight, Building2, FileUp, Plus } from "lucide-react";
import { api } from "../lib/api";
import { DEMO_NAME, demoProject, newProject } from "../lib/factory";
import { useEditor } from "../store/editor";
import type { Project } from "../types/project";
import { LIBRARY } from "../engine/library";
import { CentralImportDialog } from "./dialogs/CentralImportDialog";

export function ProjectsHome() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [name, setName] = useState("");
  const [openingTower, setOpeningTower] = useState(false);
  const openTower = async () => {
    setOpeningTower(true);
    try {
      const r = await fetch("/northstar.wlanplan");
      if (!r.ok) throw new Error("Example file unavailable");
      const project = await api.upload<Project>("/api/projects/import", await r.blob(), "northstar.wlanplan");
      load(project);
    } catch(e) { useEditor.getState().notify("error", "Could not open the example tower. " + e); }
    finally { setOpeningTower(false); }
  };
  const [central, setCentral] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useEditor((s) => s.load);

  const refresh = () => api.listProjects().then((r) => { setRows(r); setOffline(false); }).catch(() => { setOffline(true); setRows([]); });
  useEffect(() => { refresh(); }, []);

  const open = async (id: string) => {
    try { load(await api.getProject(id)); }
    catch (e) { useEditor.getState().notify("error", `Could not open project: ${e}`); }
  };
  const create = async (p: Project) => {
    try {
      load(await api.createProject(p));
    } catch {
      load(p); // offline mode
      useEditor.getState().notify("info", "Backend unavailable – working locally in this browser.");
    }
  };
  const importFile = async (f: File) => {
    try {
      load(await api.upload<Project>("/api/projects/import", f, f.name));
    } catch (e) {
      useEditor.getState().notify("error", `Import failed: ${e}`);
    }
  };

  return (
    <div className="home">
      <div className="home-hero">
        <div className="brand-lg"><img src="/arktic.svg" width={39} height={39} alt="" /> Arktic</div>
        <p>Plan coverage, compare access points and test capacity across every floor.</p>
      </div>
      <div className="home-grid">
        <section className="card">
          <h2>New design</h2>
          <input aria-label="Project name" placeholder="Project name" onKeyDown={e => { if (e.key === "Enter") create(newProject(name || "Untitled design")); }} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="row">
            <button className="primary" onClick={() => create(newProject(name || "Untitled design"))}><Plus size={16}/> Create project</button>

            <button onClick={() => fileRef.current?.click()}><FileUp size={15}/> Import .wlanplan…</button>
            <button onClick={() => setCentral(true)}>Import Aruba Central export…</button>
            <input ref={fileRef} type="file" accept=".wlanplan,.zip" hidden onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) importFile(f); }} />
          </div>
          <p className="muted small">{LIBRARY.ap_models.length} AP models · Aruba, Cisco, TP-Link and Ubiquiti</p>
        </section>
        <section className="demo-card">
          <div>
            <h2>{DEMO_NAME}</h2>
            <p>2 floors · 16 access points</p>
            <button onClick={() => create(demoProject())}>Open demo <ArrowRight size={15}/></button>
          </div>
          <img src="/demo.png" alt={`${DEMO_NAME} 5 GHz heatmap`} />
        </section>
        <button className="tower-demo" disabled={openingTower} onClick={openTower}>
          <Building2 size={25}/><strong>Northstar Tower</strong>
          <span>12 floors · 288 APs · Wi-Fi 7</span>
          <b>{openingTower ? "Opening…" : "Open demo tower"}</b><ArrowRight size={16}/>
        </button>
        <section className="card project-list">
          <h2>Projects</h2>
          {offline && <p className="warn">Backend not reachable – start it with <code>uvicorn app.main:app</code>. You can still work locally.</p>}
          {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="muted">No saved projects yet.</p> : (
            <table className="grid-table">
              <thead><tr><th>Name</th><th>Customer</th><th>Floors</th><th>APs</th><th>Profile</th><th>Updated</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><button className="link" onClick={() => open(r.id)}>{r.name}</button></td>
                    <td>{r.customer?.name || "—"}</td>
                    <td>{r.floor_count}</td>
                    <td>{r.ap_count}</td>
                    <td>{r.design_profile}</td>
                    <td>{r.updated_at ? new Date(r.updated_at).toLocaleString() : ""}</td>
                    <td className="row-actions">
                      <button className="small" onClick={async () => {
                        try { await api.exportProject(r.id, `${r.name}.wlanplan`); }
                        catch (e) { useEditor.getState().notify("error", `Export failed: ${e}`); }
                      }}>Export</button>
                      <button className="small" onClick={async () => {
                        try { await api.post(`/api/projects/${encodeURIComponent(r.id)}/duplicate`); refresh(); }
                        catch (e) { useEditor.getState().notify("error", `Duplicate failed: ${e}`); }
                      }}>Duplicate</button>
                      <button className="small danger" onClick={async () => {
                        if (confirm(`Delete “${r.name}”? It is soft-deleted and can be recovered from the database.`)) {
                          try { await api.deleteProject(r.id); refresh(); }
                          catch (e) { useEditor.getState().notify("error", `Delete failed: ${e}`); }
                        }
                      }}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      <HomeNotice />
      {central && <CentralImportDialog onClose={() => setCentral(false)} />}
    </div>
  );
}

function HomeNotice() {
  const notice = useEditor(s => s.notice);
  return notice && <div className={`toast ${notice.kind}`} role="status">{notice.text}</div>;
}
