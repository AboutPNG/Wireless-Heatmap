// Use a disposable server. Pass the .wlanplan produced by stress_tower.py.
import { chromium } from "playwright";
import fs from "node:fs";
import assert from "node:assert/strict";
const [file, output] = process.argv.slice(2);
const url = process.env.ARKTIC_URL || "http://127.0.0.1:8012";
assert.ok(file && output && /^http:\/\/127\.0\.0\.1:\d+$/.test(url));
fs.mkdirSync(output, {recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:["--enable-unsafe-swiftshader","--use-angle=swiftshader"]});
const page = await browser.newPage({viewport:{width:1920,height:1152}});
const errors = [], times = {};
const click = name => page.getByRole("button",{name,exact:true}).click();
const ready = async () => {
  await page.locator(".coverage-score").waitFor({timeout:90000});
  await page.waitForFunction(() => document.querySelector(".compute:not(.on)")?.textContent.includes("ms"),null,{timeout:90000});
};
const scene = async () => {
  await page.waitForSelector(".level-tag");
  await page.waitForFunction(()=>document.querySelector(".scene-info")?.textContent.includes("Drag to orbit"),null,{timeout:240000});
  assert.equal(await page.locator('[role="alert"]').count(),0);
};
const shot = async name => {
  await page.mouse.move(0,0);
  await page.waitForTimeout(300);
  await page.screenshot({path:output+"/"+name+".png"});
};
async function timed(key,fn){
  const t=performance.now(); await fn(); times[key]=Math.round(performance.now()-t); console.log(key,times[key],"ms");
}
try {
  page.on("pageerror",e=>{errors.push(e.message);console.error(e.message);});
  page.on("response",r=>{if(r.status()>=400)errors.push(r.url())});
  const res=await page.request.post(url+"/api/projects/import",{multipart:{file:fs.createReadStream(file)}});
  assert.ok(res.ok(),res.statusText());
  const project=await res.json();
  const floors=project.floors.length, aps=project.floors.flatMap(f=>f.aps);
  const radios=aps.flatMap(a=>a.radios).filter(r=>r.enabled).length;
  const devices=project.floors.flatMap(f=>f.rooms).reduce((a,r)=>a+r.people*r.devices_per_person,0);
  const level=n=>"Level "+String(n).padStart(2,"0");
  const pick=n=>page.locator(".floor-item").filter({hasText:level(n)}).click();
  const mid=Math.ceil(floors/2);
  await timed("open",async()=>{await page.goto(url+"/?project="+project.id);await ready()});
  await timed("rapid_switch",async()=>{
    for(const n of [2, floors, 4, mid+1, 1, mid]) await pick(n);
    await ready();
  });
  assert.ok((await page.locator(".floor-item.active").innerText()).includes(level(mid)));
  await page.getByText("APs ±1 floor",{exact:true}).click();
  await click("6 GHz");
  await shot("tower-2d");
  const coverage=await page.locator(".coverage-score").innerText();
  await page.locator(".tb-mid select").first().selectOption("mlo_phy");
  await shot("tower-mlo");
  await page.locator(".tb-mid select").first().selectOption("rssi");
  await page.setViewportSize({width:1540,height:1800});
  await timed("stack_6ghz",async()=>{await click("3D"); await scene()});
  assert.equal(await page.locator(".level-tag").count(),floors);
  await shot("tower-3d");
  await timed("stack_5ghz",async()=>{await click("5 GHz"); await scene()});
  await timed("isolate",async()=>{await click(level(mid));await scene()});
  await page.setViewportSize({width:1920,height:1152});
  await shot("tower-level");
  await timed("dashboard",async()=>{await click("Dashboard");await page.waitForSelector(".kpis",{timeout:300000})});
  const kpis=await page.locator(".kpis").innerText();
  assert.ok(kpis.includes(String(aps.length)));
  await shot("tower-dashboard");
  await timed("return_to_editor",async()=>{await click("Design");await ready()});
  const proposals = [];
  for(const model of ["U7-Pro", "EAP773"]) {
    await click("Auto-place");
    const modal = page.getByRole("dialog");
    await modal.locator("select").first().selectOption("coverage");
    await modal.locator("select").nth(1).selectOption(model);
    const response = page.waitForResponse(r => r.url().endsWith("/api/optimize/placement"), {timeout:125000});
    await timed("place_"+model, async()=>{
      await click("Run optimiser");
      const result=await response;
      assert.ok(result.ok());
      const {elapsed_s,ap_count,predicted_coverage_pct}=await result.json();
      proposals.push({model,elapsed_s,ap_count,predicted_coverage_pct});
      await modal.locator("button.primary:enabled").waitFor();
    });
    if (model === "U7-Pro") await shot("tower-placement");
    await modal.locator("button.primary").click();
    await ready();
    await page.waitForFunction(n=>!document.querySelector(".compute.on") && document.querySelector(".floor-item.active")?.textContent.includes(n+" APs"), proposals.at(-1).ap_count);
    await page.keyboard.press("Control+z");
    await ready();
    await page.waitForFunction(n=>document.querySelector(".floor-item.active")?.textContent.includes(n+" APs") && !document.querySelector(".compute.on"),project.floors[mid-1].aps.length);
  }
  await page.getByText("Saved",{exact:true}).waitFor();
  await timed("reload",async()=>{await page.reload();await ready()});
  assert.deepEqual(errors,[]);
  fs.writeFileSync(output+"/stress.json",JSON.stringify({browser:browser.version(),floors,aps:aps.length,radios,devices,coverage,kpis,proposals,times_ms:times,errors},null,2)+"\n");
  console.log("Passed",floors,"floors",aps.length,"APs",radios,"active radios",devices,"devices");
} catch(e) {await shot("failure"); throw e;} finally {await browser.close();}
