// Thin typed client for the FastAPI backend.
import type { Project } from "../types/project";

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

function headers(json = true): HeadersInit {
  const h: Record<string, string> = {};
  if (json) h["Content-Type"] = "application/json";
  try {
    const key = localStorage.getItem("arubaplan.apiKey");
    if (key) h["X-API-Key"] = key;
  } catch { /* storage blocked */ }
  return h;
}

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(typeof body?.detail === "string" ? body.detail : Array.isArray(body?.detail) ? body.detail.map((x: any) => x.msg).join(", ") : body?.detail?.message ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function handle<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let body: any = null;
    try { body = await r.json(); } catch { body = { detail: r.statusText }; }
    throw new ApiError(r.status, body);
  }
  if (r.status === 204) return undefined as T;
  return r.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string) => fetch(BASE + path, { headers: headers(false) }).then((r) => handle<T>(r)),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
    fetch(BASE + path, { method: "POST", signal, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => handle<T>(r)),
  put: <T>(path: string, body: unknown) =>
    fetch(BASE + path, { method: "PUT", headers: headers(), body: JSON.stringify(body) }).then((r) => handle<T>(r)),
  del: (path: string) => fetch(BASE + path, { method: "DELETE", headers: headers(false) }).then((r) => handle<void>(r)),
  upload: <T>(path: string, file: Blob, filename: string, fields: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.append("file", file, filename);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    return fetch(BASE + path, { method: "POST", headers: headers(false), body: fd }).then((r) => handle<T>(r));
  },
  blob: async (path: string, body: unknown): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch(BASE + path, { method: "POST", headers: headers(), body: JSON.stringify(body) });
    if (!r.ok) await handle(r);
    const cd = r.headers.get("Content-Disposition") ?? "";
    const m = /filename="([^"]+)"/.exec(cd);
    return { blob: await r.blob(), filename: m ? m[1] : "download" };
  },
  assetUrl: (id: string) => `${BASE}/api/assets/${encodeURIComponent(id)}`,

  listProjects: () => api.get<any[]>("/api/projects"),
  getProject: (id: string) => api.get<Project>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (p?: Partial<Project>) => api.post<Project>("/api/projects", p),
  saveProject: (p: Project, expected: number) =>
    api.put<{ id: string; version: number }>(`/api/projects/${encodeURIComponent(p.id)}?expected_version=${expected}`, p),
  deleteProject: (id: string) => api.del(`/api/projects/${encodeURIComponent(id)}`),
  exportProject: async (id: string, fallbackName = "project.wlanplan") => {
    const r = await fetch(`${BASE}/api/projects/${encodeURIComponent(id)}/export`, { headers: headers(false) });
    if (!r.ok) await handle(r);
    const cd = r.headers.get("Content-Disposition") ?? "";
    const m = /filename="([^"]+)"/.exec(cd);
    downloadBlob(await r.blob(), m ? m[1] : fallbackName);
  },
  health: () => api.get<{ status: string; library_version: string }>("/api/health"),
};

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Image tags cannot attach X-API-Key. Fetch once and decode a local blob.
// Bound the decoded plan cache separately from the RF grid cache.
const plans = new Map<string, Promise<HTMLImageElement>>();
export function loadPlan(id: string) {
  const cached = plans.get(id);
  if (cached) return cached;
  const image = fetch(api.assetUrl(id), { headers: headers(false), signal: AbortSignal.timeout(30000) })
    .then(async r => {
      if (!r.ok) throw new Error(`Floor plan unavailable (HTTP ${r.status})`);
      const url = URL.createObjectURL(await r.blob());
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      } finally { URL.revokeObjectURL(url); }
    }).catch(e => { plans.delete(id); throw e; });
  if (plans.size >= 4) plans.delete(plans.keys().next().value!);
  plans.set(id, image);
  return image;
}
