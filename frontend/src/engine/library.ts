// Resolved RF library (built-ins + project overrides). Mirrors backend/app/rf/library.py.
import rawLibrary from "@shared/rf-library.json";
import type { ApModel, ClientProfile, Library } from "../types/library";
import type { Material, Project, Requirements } from "../types/project";

export const LIBRARY = rawLibrary as unknown as Library;

function deepMerge<T>(base: T, override: any): T {
  const out: any = structuredClone(base);
  for (const [k, v] of Object.entries(override ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && !("h" in v && "v" in v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else out[k] = structuredClone(v);
  }
  return out;
}

export class ResolvedLibrary {
  raw: Library;
  materials = new Map<string, Material>();
  models = new Map<string, ApModel>();
  clients = new Map<string, ClientProfile>();
  private patternCache = new Map<string, [Float64Array, Float64Array]>();

  constructor(project?: Pick<Project, "materials" | "ap_overrides" | "client_overrides"> | null, lib: Library = LIBRARY,
              extraModels: ApModel[] = []) {
    this.raw = lib;
    for (const m of lib.materials) this.materials.set(m.id, m);
    for (const m of lib.ap_models) this.models.set(m.id, m);
    for (const c of lib.clients) this.clients.set(c.id, c);
    for (const m of extraModels) this.models.set(m.id, m);
    if (project) {
      for (const m of project.materials ?? []) this.materials.set(m.id, m);
      for (const [id, ov] of Object.entries(project.ap_overrides ?? {})) {
        const base = this.models.get(id);
        if (base) this.models.set(id, deepMerge(base, ov));
        else if (ov && (ov as any).radios) this.models.set(id, ov as ApModel);
      }
      for (const [id, ov] of Object.entries(project.client_overrides ?? {})) {
        const base = this.clients.get(id) ?? this.clients.get("custom")!;
        this.clients.set(id, { ...deepMerge(base, ov), id });
      }
    }
  }

  material(id: string): Material {
    return this.materials.get(id) ?? this.materials.get("drywall")!;
  }
  materialLoss(id: string, band: string): number {
    return this.material(id).loss_db[band] ?? 0;
  }
  model(id: string): ApModel {
    const m = this.models.get(id);
    if (!m) throw new Error(`unknown AP model ${id}`);
    return m;
  }
  hasModel(id: string) {
    return this.models.has(id);
  }
  client(id: string): ClientProfile {
    return this.clients.get(id) ?? this.clients.get("custom")!;
  }
  pattern(modelId: string, band: string): [Float64Array, Float64Array] {
    const key = `${modelId}|${band}`;
    let p = this.patternCache.get(key);
    if (!p) {
      const pats = this.model(modelId).patterns ?? {};
      const pat = pats[band] ?? Object.values(pats)[0] ?? { h: new Array(360).fill(0), v: new Array(181).fill(0) };
      p = [Float64Array.from(pat.h), Float64Array.from(pat.v)];
      this.patternCache.set(key, p);
    }
    return p;
  }
  gainDbi(modelId: string, band: string): number {
    return this.model(modelId).gain_dbi[band] ?? 0;
  }
  radioSS(modelId: string, slot: number, band: string): number {
    const r = this.model(modelId).radios.find((x) => x.slot === slot);
    return r ? r.spatial_streams[band] ?? 2 : 2;
  }
  maxTx(modelId: string, band: string): number {
    return this.model(modelId).max_tx_dbm[band] ?? 20;
  }
  env(id: string) {
    return this.raw.environments[id] ?? this.raw.environments.office;
  }
  requirements(project: Project): Requirements & { name: string } {
    const base = { ...(this.raw.design_profiles[project.design_profile] ?? this.raw.design_profiles.data) };
    if (project.requirements_override) Object.assign(base, project.requirements_override);
    return base;
  }
}
