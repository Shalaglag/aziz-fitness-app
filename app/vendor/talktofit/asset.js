var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
class Asset {
  constructor(header, bytes, start = 0) {
    this.header = header;
    this.bytes = bytes;
    this.start = start;
  }
  has(key) {
    return key in this.header.layout;
  }
  array(key, Type) {
    const span = this.header.layout[key];
    if (!span) throw new Error(`Missing section "${key}"`);
    const [offset, size] = span;
    const from = this.start + offset;
    if (offset < 0 || from + size > this.bytes.byteLength || size % Type.BYTES_PER_ELEMENT) {
      throw new Error(`Damaged section "${key}"`);
    }
    return new Type(this.bytes, from, size / Type.BYTES_PER_ELEMENT);
  }
  floats(key) {
    return this.array(key, Float32Array);
  }
}
function readClip(bytes) {
  const view = new DataView(bytes);
  if (bytes.byteLength < 16 || view.getUint32(0) !== 1414809137) throw new Error("Not a TTF1 clip");
  const start = view.getUint32(4, true);
  if (start < 16 || start % 16 || start >= bytes.byteLength) throw new Error("Damaged TTF1 clip");
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, start - 8)));
  return new Asset(header, bytes, start);
}
async function get(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return response;
}
class Library {
  constructor(base) {
    this.base = base;
    __publicField(this, "shared", /* @__PURE__ */ new Map());
  }
  async clip(id, sex, signal) {
    return readClip(await (await get(`${this.base}/clips/${id}-${sex}.bin`, signal)).arrayBuffer());
  }
  rig(name) {
    return this.pair("rigs", name);
  }
  equipment(name) {
    return this.pair("equipment", name);
  }
  skin(sex) {
    return `${this.base}/skins/${sex}.jpg`;
  }
  pair(folder, name) {
    const path = `${this.base}/${folder}/${name}`;
    let asset = this.shared.get(path);
    if (!asset) {
      asset = Promise.all([
        get(`${path}.json`).then((r) => r.json()),
        get(`${path}.bin`).then((r) => r.arrayBuffer())
      ]).then(([header, bytes]) => new Asset(header, bytes));
      asset.catch(() => this.shared.delete(path));
      this.shared.set(path, asset);
    }
    return asset;
  }
}
export {
  Asset,
  Library,
  readClip
};
