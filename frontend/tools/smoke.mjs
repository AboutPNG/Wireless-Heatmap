// Run against the Vite dev server and a disposable local database.
import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => { console.error(e); errors.push(e); });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const ready = () => page.waitForFunction(() => {
    const { useEditor, useSim } = window.__arubaplan;
    const st = useEditor.getState(), s = useSim.getState();
    return !st.computing && s.floorId === st.floorId && s.fidelity === "full" &&
      s.result?.sims["5"].floor === st.project.floors.find(f => f.id === st.floorId);
  }, null, { timeout: 60000 });
  const screenshot = name => process.env.SHOTS && page.screenshot({ path: process.env.SHOTS + "/" + name + ".png" });
  await page.goto("http://127.0.0.1:5173");
  await page.getByRole("heading", { name: "Project demo", exact: true }).waitFor();
  await click("Open demo");
  await page.waitForSelector(".map-wrap");
  await ready();
  assert.equal(await page.title(), "Project demo — Arktic");
  await screenshot("editor");
  // Controlled -4 dB residuals for the first demo AP. Survey validation
  // must recover this correction, invalidate the grid and survive reload.
  const survey = await page.evaluate(async () => {
    const { useEditor, useSim } = window.__arubaplan;
    const p = useEditor.getState().project, f = p.floors[0];
    const { Scene, PropagationEngine } = await import("/src/engine/propagation.ts");
    const engine = new PropagationEngine(new Scene(p));
    const ap = engine.relevantSources(f.id, "5")[0];
    const points = [[3,4],[10,12],[17,3],[20,18],[30,15],[52,12],[46,27],[60,4],[8,25]];
    const rows = points.map(([x,y]) => [ap.apId,ap.slot,x,y,engine.pointRssi(ap,f.id,x,y)-4].join(","));
    return { original:useSim.getState().result.sims["5"].metrics.rssi[0],
      csv:["ap_id,slot,x_m,y_m,rssi_dbm",...rows].join("\n") };
  });
  await click("Survey");
  await page.locator(".map-layer").last().click();
  await page.getByLabel("Measured RSSI").fill("-62");
  await click("Add reading");
  await click("Remove reading 1");
  await page.getByLabel("Survey CSV").setInputFiles({name:"survey.csv",mimeType:"text/csv",buffer:Buffer.from(survey.csv)});
  await click("Preview calibration");
  await page.getByText("Apply to project", {exact:true}).waitFor();
  await screenshot("survey");
  await click("Apply to project");
  await ready();
  const checkCalibration = async () => {
    const corrected = await page.evaluate(() => window.__arubaplan.useSim.getState().result.sims["5"].metrics.rssi[0]);
    assert.ok(Math.abs(survey.original-4-corrected)<0.01);
  };
  await checkCalibration();
  await page.waitForFunction(() => !window.__arubaplan.useEditor.getState().dirty);
  await page.reload();
  await page.waitForSelector(".map-wrap");
  await ready();
  await checkCalibration();
  await click("Survey");
  await click("Reset 5 GHz");
  await ready();
  assert.equal(await page.evaluate(() => window.__arubaplan.useSim.getState().result.sims["5"].metrics.rssi[0]),survey.original);
  await click("Select");
  await click("AP Library");
  await page.getByLabel("Search AP library").fill("U7-Pro");
  await page.locator(".lib-item strong").getByText("U7-Pro", { exact: true }).click();
  await screenshot("library");
  await click("Place U7-Pro on map");
  await page.locator(".map-layer").last().click();
  await ready();
  const lastX = () => page.evaluate(() => {
    const state = window.__arubaplan.useEditor.getState();
    return state.project.floors.find(f => f.id === state.floorId).aps.at(-1).x;
  });
  const x = await lastX();
  await page.keyboard.press("v");
  const box = await page.locator(".map-layer").last().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 44, box.y + box.height / 2 - 36, { steps: 15 });
  await page.mouse.up();
  await ready();
  assert.ok(await lastX() > x);
  await page.keyboard.press("Control+z");
  await ready();
  assert.equal(await lastX(), x);
  await page.locator(".map-layer").last().click();
  await click("Duplicate");
  await ready();
  await page.keyboard.press("Control+z");
  await ready();
  await page.keyboard.press("Control+z");
  await ready();
  for (const [mode, model] of [["coverage", "U7-Pro"], ["capacity", "CW9164I"], ["high_density", "EAP650"]]) {
    await click("Auto-place");
    const modal = page.getByRole("dialog");
    await modal.locator("select").first().selectOption(mode);
    await modal.locator("select").nth(1).selectOption(model);
    if (mode === "coverage") {
      // Force an infeasible proposal, then retry in the same dialog.
      const target = modal.getByLabel("Target RSSI");
      const previous = await target.inputValue();
      await target.fill("0");
      await target.blur();
      await click("Run optimiser");
      await modal.getByRole("alert").waitFor();
      assert.equal(await modal.locator("button.primary").isDisabled(), true);
      await target.fill(previous);
      await target.blur();
    }
    const result = page.waitForResponse(r => r.url().endsWith("/api/optimize/placement"), { timeout: 125000 });
    await click("Run optimiser");
    const r = await result;
    const data = await r.json();
    assert.equal(r.status(), 200, JSON.stringify(data));
    console.log(mode, model, data.ap_count, data.predicted_coverage_pct, data.elapsed_s);
    assert.ok(data.new_aps.length);
    await modal.locator("button.primary:enabled").waitFor();
    await screenshot("placement");
    await modal.locator("button.primary").click();
    await ready();
    assert.equal(await page.evaluate(() => window.__arubaplan.useSim.getState().result.sims["5"].sources[0].modelId), model);
    await page.locator(".floor-item").filter({hasText:"Level 2"}).click();
    await page.locator(".floor-item").filter({hasText:"Level 1"}).click();
    await ready();
  }
  await click("6 GHz");
  await click("5 GHz");
  await click("3D");
  const waitScene = () => page.waitForFunction(() => document.querySelector(".scene-info")?.textContent.includes("Drag to orbit"));
  await page.waitForSelector(".level-tag");
  await waitScene();
  await screenshot("building");
  await click("Level 1");
  await waitScene();
  await click("Top");
  await page.locator(".view3d-canvas canvas").hover();
  await page.locator(".scene-info").filter({hasText:"Serving"}).waitFor();
  await page.locator(".view3d-bar select").first().selectOption("floor_bleed");
  await click("Dashboard");
  await page.locator(".kpis").waitFor();
  await click("Design");
  await ready();
  await page.evaluate(() => {
    const gl = document.querySelector(".map-layer").getContext("webgl2");
    if (gl) gl.getExtension("WEBGL_lose_context").loseContext();
  });
  await page.locator(".software-badge").waitFor();
  await ready();
  await page.waitForFunction(() => !window.__arubaplan.useEditor.getState().dirty);
  await page.reload();
  await page.waitForSelector(".map-wrap");
  await ready();
  assert.deepEqual(errors, []);
  console.log("Browser smoke passed");
} finally {
  await browser.close();
}
