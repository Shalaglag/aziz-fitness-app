// node tools/exercise-3d/bake_masks.mjs  (run after import_recipes.py; it calls this for you)
// Pre-computes the recipe engine's muscle masks (engine.js muscleMasks: one 0..1 weight per body vertex for each of
// its 22 muscle groups) and writes app/3d/rx/masks.bin, so the app no longer spends ~0.5 s working them out on the
// phone each time the 3D view starts. Weights are stored as bytes (steps of 1/255, below what the colour blend shows).
// File: 'MZMK', u32 vertex count, u32 header length, header JSON {names}, then one byte per vertex per name.
import fs from 'node:fs';
const R = new URL('../../', import.meta.url).pathname, RX = R + 'app/3d/rx/';
export async function computeMasks() {
  const { GLTFLoader } = await import(R + 'app/vendor/three-r160/GLTFLoader.js');
  const E = await import(RX + 'engine.js');
  const buf = fs.readFileSync(RX + 'body.glb'), meta = JSON.parse(fs.readFileSync(RX + 'body_meta.json', 'utf8'));
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), '');
  const rig = new E.Rig(gltf, meta);
  return { masks: E.muscleMasks(rig), verts: rig.mesh.geometry.attributes.position.count };
}
export function encode(masks, verts) {
  const names = Object.keys(masks), head = Buffer.from(JSON.stringify({ names }));
  const out = Buffer.alloc(12 + head.length + names.length * verts);
  out.write('MZMK', 0, 'latin1'); out.writeUInt32LE(verts, 4); out.writeUInt32LE(head.length, 8); head.copy(out, 12);
  let o = 12 + head.length;
  for (const k of names) { const m = masks[k]; for (let i = 0; i < verts; i++) out[o + i] = Math.round(Math.min(1, Math.max(0, m[i])) * 255); o += verts; }
  return out;
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const { masks, verts } = await computeMasks();
  const b = encode(masks, verts); fs.writeFileSync(RX + 'masks.bin', b);
  console.log(`masks.bin: ${Object.keys(masks).length} muscle groups x ${verts} vertices, ${(b.length / 1e6).toFixed(2)} MB`);
}
