// Editor state: the project document, selection, tools, view options and undo/redo.
import { create } from "zustand";
import type { Band, Floor, Project, Pt } from "../types/project";

export type Tool =
  | "select" | "pan" | "scale" | "measure" | "wall" | "arc" | "obstacle" | "opening" | "zone" | "room" | "ap"
  | "client" | "path" | "inspect" | "align";

export type EntityKind = "ap" | "wall" | "room" | "zone" | "obstacle" | "opening" | "client" | "path";
export interface Selection { kind: EntityKind; id: string }

export interface ViewOptions {
  showHeat: boolean; heatOpacity: number; planOpacity: number; grayscalePlan: boolean; smooth: boolean; contours: boolean;
  showWalls: boolean; showRooms: boolean; showZones: boolean; showAps: boolean; showLabels: boolean; showClients: boolean;
  showGrid: boolean; showRulers: boolean; showPaths: boolean; outsideAlpha: number; showOtherFloorAps: boolean;
}

export interface ToolOptions {
  materialId: string; apModelId: string; clientTypeId: string; zoneKind: "coverage" | "exclusion" | "no_ap";
  shape: "polygon" | "rect"; orthoSnap: boolean; snap: boolean; obstacleMode: "edges" | "volume";
}

export type Panel = "design" | "dashboard" | "library" | "3d";

interface EditorState {
  project: Project | null;
  savedVersion: number;
  dirty: boolean;
  saveState: "idle" | "saving" | "saved" | "error" | "conflict" | "offline";
  saveError: string | null;
  floorId: string | null;
  band: Band;
  metric: string;
  tool: Tool;
  toolOpts: ToolOptions;
  selection: Selection | null;
  view: ViewOptions;
  panel: Panel;
  inspect: Pt | null;
  history: Project[];
  future: Project[];
  transientBase: Project | null;
  computing: boolean;
  lastCompute: { ms: number; radios: number } | null;
  notice: { kind: "info" | "error" | "success"; text: string } | null;
  roamResult: any | null;

  load(p: Project, savedVersion?: number): void;
  close(): void;
  mutate(fn: (draft: Project) => void, opts?: { transient?: boolean }): void;
  beginTransient(): void;
  endTransient(): void;
  mutateFloor(fn: (f: Floor, draft: Project) => void, opts?: { transient?: boolean }): void;
  undo(): void;
  redo(): void;
  set<K extends keyof EditorState>(k: K, v: EditorState[K]): void;
  setView(patch: Partial<ViewOptions>): void;
  setToolOpts(patch: Partial<ToolOptions>): void;
  select(s: Selection | null): void;
  notify(kind: "info" | "error" | "success", text: string): void;
  markSaved(version: number): void;
}

const HISTORY_LIMIT = 120;

export const useEditor = create<EditorState>((set, get) => ({
  project: null,
  savedVersion: 0,
  dirty: false,
  saveState: "idle",
  saveError: null,
  floorId: null,
  band: "5",
  metric: "rssi",
  tool: "select",
  toolOpts: { materialId: "drywall", apModelId: "AP-635", clientTypeId: "laptop_ax211", zoneKind: "coverage", shape: "rect",
    orthoSnap: true, snap: true, obstacleMode: "edges" },
  selection: null,
  view: { showHeat: true, heatOpacity: 0.62, planOpacity: 1, grayscalePlan: false, smooth: true, contours: true, showWalls: true,
    showRooms: true, showZones: true, showAps: true, showLabels: true, showClients: true, showGrid: false, showRulers: true,
    showPaths: true, outsideAlpha: 0.25, showOtherFloorAps: true },
  panel: "design",
  inspect: null,
  history: [],
  future: [],
  transientBase: null,
  computing: false,
  lastCompute: null,
  notice: null,
  roamResult: null,

  load(p, savedVersion) {
    set({ project: p, savedVersion: savedVersion ?? p.version, dirty: false, history: [], future: [], selection: null,
      floorId: [...p.floors].sort((a, b) => a.elevation_m - b.elevation_m)[0]?.id ?? null, inspect: null, saveState: "idle",
      saveError: null, transientBase: null, computing: false, lastCompute: null, roamResult: null });
  },
  close() {
    set({ project: null, floorId: null, selection: null, history: [], future: [], transientBase: null,
      dirty: false, saveState: "idle", saveError: null, roamResult: null, inspect: null, computing: false,
      lastCompute: null, notice: null });
  },
  mutate(fn, opts) {
    const cur = get().project;
    if (!cur) return;
    const next = structuredClone(cur);
    fn(next);
    // Roaming results describe the design they were computed for; drop them once it changes.
    const roamResult = null;
    if (opts?.transient || get().transientBase) {
      set({ project: next, dirty: true, roamResult });
      return;
    }
    set({ project: next, dirty: true, history: [...get().history.slice(-(HISTORY_LIMIT - 1)), cur], future: [], roamResult });
  },
  beginTransient() {
    if (!get().transientBase) set({ transientBase: get().project });
  },
  endTransient() {
    const base = get().transientBase;
    if (!base) return;
    set({ transientBase: null });
    if (base !== get().project) set({ history: [...get().history.slice(-(HISTORY_LIMIT - 1)), base], future: [] });
  },
  mutateFloor(fn, opts) {
    const fid = get().floorId;
    get().mutate((d) => {
      const f = d.floors.find((x) => x.id === fid);
      if (f) fn(f, d);
    }, opts);
  },
  undo() {
    const { history, project, future, floorId } = get();
    if (!history.length || !project) return;
    const next = history[history.length - 1];
    const nextFloorId = next.floors.some((f) => f.id === floorId) ? floorId : next.floors[0]?.id ?? null;
    set({ project: next, floorId: nextFloorId, history: history.slice(0, -1), future: [project, ...future],
      dirty: true, selection: null, roamResult: null, inspect: null });
  },
  redo() {
    const { history, project, future, floorId } = get();
    if (!future.length || !project) return;
    const next = future[0];
    const nextFloorId = next.floors.some((f) => f.id === floorId) ? floorId : next.floors[0]?.id ?? null;
    set({ project: next, floorId: nextFloorId, future: future.slice(1),
      history: [...history.slice(-(HISTORY_LIMIT - 1)), project], dirty: true, selection: null,
      roamResult: null, inspect: null });
  },
  set(k, v) {
    set({ [k]: v } as any);
  },
  setView(patch) {
    set({ view: { ...get().view, ...patch } });
  },
  setToolOpts(patch) {
    set({ toolOpts: { ...get().toolOpts, ...patch } });
  },
  select(s) {
    set({ selection: s });
  },
  notify(kind, text) {
    set({ notice: { kind, text } });
    setTimeout(() => { if (get().notice?.text === text) set({ notice: null }); }, kind === "error" ? 8000 : 4000);
  },
  markSaved(version) {
    const p = get().project;
    if (p) set({ project: { ...p, version }, savedVersion: version, dirty: false, saveState: "saved" });
  },
}));

export const currentFloor = (s: { project: Project | null; floorId: string | null }) =>
  s.project?.floors.find((f) => f.id === s.floorId) ?? null;
