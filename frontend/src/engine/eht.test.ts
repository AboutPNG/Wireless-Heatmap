import { describe, expect, it } from "vitest";
import { newAp, newProject } from "../lib/factory";
import { bondedBlock, validPrimaries } from "./channels";
import { LIBRARY, ResolvedLibrary } from "./library";
import { selectMcs } from "./phy";
import { PropagationEngine, Scene, sceneSignature } from "./propagation";
import { inspectPoint } from "./simulation";

function example() {
  const p = newProject(), f = p.floors[0];
  const ap = newAp(new ResolvedLibrary(), "U7-Pro", 5, 5, "AP");
  ap.radios[1].width = 160;
  ap.radios[2].width = 320;
  ap.radios[2].tx_power_dbm = 21;
  f.aps.push(ap);
  return { p, f, ap };
}

describe("Wi-Fi 7 and calibration", () => {
  it("keeps HE rates and adds both EHT modulation steps", () => {
    expect(selectMcs(38, 320, 1, "be")).toEqual([12,2594.1]);
    expect(selectMcs(41, 320, 2, "be")).toEqual([13,5764.8]);
    expect(selectMcs(43, 320, 2, "ax")).toEqual([11,2402]);
  });
  it("allows both 320 MHz channel families in their domain", () => {
    const centers = (domain: string) => [...new Set(validPrimaries(domain,"6",320).map(c=>bondedBlock("6",c,320)[1]))];
    expect(centers("US")).toEqual([31,63,95,127,159,191]);
    expect(centers("ETSI")).toEqual([31,63]);
    expect(validPrimaries("US","5",320)).toEqual([]);
  });
  it("reproduces the Python hemisphere lookup and applies a band correction", () => {
    const {p,f} = example();
    const predict = () => {
      const engine = new PropagationEngine(new Scene(p));
      const src = engine.relevantSources(f.id, "6")[0];
      return engine.pointRssi(src,f.id,15,10);
    };
    const before = predict(), sig = sceneSignature(p);
    expect(before).toBeCloseTo(-45.804515, 4);
    p.settings.calibration = {"6": {floor_id:f.id,count:9,offset_db:-4,slope_db:-3,before_db:4,validation_db:0}};
    expect(sceneSignature(p)).not.toEqual(sig);
    expect(predict()).toBeCloseTo(before-4-3*Math.log10(Math.sqrt(129)/10), 5);
  });
  it("honours imported polar cuts and legacy APs", () => {
    const {p,f,ap} = example();
    p.ap_overrides[ap.model_id] = {patterns:{"6":{h:Array(360).fill(0),v:Array(181).fill(0),synthetic:false}}};
    expect(new ResolvedLibrary(p).model(ap.model_id).patterns["6"].hemisphere).toBeUndefined();
    const lib = new ResolvedLibrary(p);
    const inspect = (client:string) => inspectPoint(new PropagationEngine(new Scene(p)), p, f.id, 5,5,
      lib.client(client),lib.requirements(p),LIBRARY.mcs_modulation).find(b=>b.band==="6");
    expect(inspect("wifi7_str")?.phy_mbps).toBe(5764.8);
    expect(inspect("laptop_ax211")?.mcs).toBe(11);
    ap.model_id="AP-635"; ap.radios[2].width=160;
    expect(inspect("wifi7_str")?.mcs).toBe(11);
  });
});
