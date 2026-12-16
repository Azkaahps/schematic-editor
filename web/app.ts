/**
 * app — renderer three.js + importer + export (langkah 9).
 * Verifikasi: DOM (stats #stats, pesan #status), bukan vision.
 * Alur: buka .schem/.schematic/.litematic/.mcstructure → import → Grid.bulkSet
 * → mesher chunked → scene. Tombol export → .schem v3 (download).
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Grid, packKey } from "../src/executor/grid";
import { createRegistry, type BlockRegistry } from "../src/executor/registry";
import { importSchematic } from "../src/importer/index";
import { exportSchematicV3 } from "../src/importer/export";
import { mesherFaces, blockColor, type Face } from "./mesher";
import REGISTRY_BUNDLE from "../src/executor/registry.json";

const registry: BlockRegistry = createRegistry(REGISTRY_BUNDLE as any);
const grid = new Grid();
let meshes: THREE.Mesh[] = [];

const statsEl = document.getElementById("stats") as HTMLElement;
const statusEl = document.getElementById("status") as HTMLElement;
const setStatus = (s: string): void => {
  statusEl.textContent = s;
};

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x10141c);
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 2000);
camera.position.set(30, 35, 45);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.getElementById("view")!.appendChild(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(8, 64, 8);
controls.update();

scene.add(new THREE.HemisphereLight(0xffffff, 0x20242c, 1.2));
scene.add(new THREE.DirectionalLight(0xffffff, 0.8));
// kotak tanah tipis untuk orientasi
const ground = new THREE.Mesh(new THREE.BoxGeometry(40, 0.5, 40), new THREE.MeshStandardMaterial({ color: 0x2a2e35 }));
ground.position.set(8, 62.5, 8);
scene.add(ground);

const FACE_GEOS: Record<Face["face"], THREE.BoxGeometry> = {
  px: new THREE.BoxGeometry(1.002, 1.002, 1.002),
  nx: new THREE.BoxGeometry(1.002, 1.002, 1.002),
  py: new THREE.BoxGeometry(1.002, 1.002, 1.002),
  ny: new THREE.BoxGeometry(1.002, 1.002, 1.002),
  pz: new THREE.BoxGeometry(1.002, 1.002, 1.002),
  nz: new THREE.BoxGeometry(1.002, 1.002, 1.002),
};

function renderGrid(): void {
  for (const m of meshes) scene.remove(m);
  meshes = [];
  const bounds = grid.bounds;
  if (!bounds) {
    setStatus("Grid kosong");
    return;
  }
  const cells = grid.entries();
  const t0 = performance.now();
  const faces = mesherFaces({
    cells,
    isSolid: (c) => (grid.get(c) ?? 0) !== 0,
    nameOf: (rt) => registry.idOf(rt),
  });
  // material per warna unik (hemat draw call)
  const mats = new Map<string, THREE.MeshStandardMaterial>();
  const matOf = (c: [number, number, number]): THREE.MeshStandardMaterial => {
    const k = c.join(",");
    let m = mats.get(k);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: new THREE.Color(c[0], c[1], c[2]), roughness: 0.85 });
      mats.set(k, m);
    }
    return m;
  };
  for (const f of faces) {
    const m = new THREE.Mesh(FACE_GEOS[f.face], matOf(f.color));
    m.position.set(f.x + 0.5, f.y + 0.5, f.z + 0.5);
    meshes.push(m);
    scene.add(m);
  }
  const dt = performance.now() - t0;
  statsEl.textContent = `blok: ${cells.length} | wajah: ${faces.length} | chunk: ${Math.max(1, Math.ceil(Math.sqrt(meshes.length)))} | mesh: ${meshes.length} | render: ${dt.toFixed(0)} ms`;
  controls.target.set((bounds.from.x + bounds.to.x) / 2, (bounds.from.y + bounds.to.y) / 2, (bounds.from.z + bounds.to.z) / 2);
}

/** Demo awal: menara kecil agar halaman tidak kosong tanpa file. */
function buildDemo(): void {
  const cells: Array<{ coord: { x: number; y: number; z: number }; runtimeId: number }> = [];
  const rt = (name: string): number => registry.get(name)?.runtimeId ?? 0;
  const stone = rt("minecraft:stone_bricks"), plank = rt("minecraft:oak_planks"), glass = rt("minecraft:glass");
  for (let x = 1; x <= 5; x++)
    for (let z = 1; z <= 5; z++) {
      cells.push({ coord: { x, y: 64, z }, runtimeId: plank });
      for (let y = 65; y <= 73; y++) {
        if (x === 1 || x === 5 || z === 1 || z === 5) cells.push({ coord: { x, y, z }, runtimeId: stone });
      }
    }
  // pintu + jendela
  for (let y = 65; y <= 66; y++) cells.push({ coord: { x: 3, y, z: 1 }, runtimeId: 0 });
  for (const [x, z] of [[2, 1], [4, 1], [1, 3], [5, 3]] as Array<[number, number]>) cells.push({ coord: { x, y: 69, z }, runtimeId: glass });
  grid.bulkSet(cells);
  setStatus("Demo menara dimuat. Buka berkas .schem/.schematic/.litematic/.mcstructure untuk mengganti.");
  renderGrid();
}

const fileInput = document.getElementById("file") as HTMLInputElement;
fileInput.addEventListener("change", async () => {
  const f = fileInput.files?.[0];
  if (!f) return;
  setStatus(`Membaca ${f.name} (${f.size.toLocaleString("id-ID")} byte)...`);
  try {
    const buf = new Uint8Array(await f.arrayBuffer());
    const r = await importSchematic(buf, registry);
    grid.bulkSet(r.placements);
    setStatus(`${f.name} — format ${r.format}, ${r.placements.length.toLocaleString("id-ID")} blok, ${r.unknown.length ? r.unknown.length + " blok asing → structure_void" : "semua dikenali"}.`);
    renderGrid();
  } catch (e) {
    setStatus(`GAGAL: ${(e as Error).message}`);
  }
});

const exportBtn = document.getElementById("export") as HTMLButtonElement;
exportBtn.addEventListener("click", async () => {
  if (!grid.bounds || grid.size === 0) {
    setStatus("Tidak ada blok untuk diekspor");
    return;
  }
  const buf = await exportSchematicV3(grid.entries(), registry);
  const blob = new Blob([buf as any], { type: "application/octet-stream" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "struktur.schem";
  a.click();
  URL.revokeObjectURL(a.href);
  setStatus(`Diekspor: ${grid.size.toLocaleString("id-ID")} blok → struktur.schem`);
});

function animate(): void {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();
window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

buildDemo();
