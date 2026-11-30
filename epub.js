const MiB = 1024 * 1024;
const utf8 = new TextDecoder();
const invalidZip = () => new Error("Le fichier EPUB est incomplet ou son format ZIP est incompatible.");

class Zip {
  constructor(buffer) {
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.entries = new Map();
    const { view } = this;
    let end = buffer.byteLength - 22;
    const earliest = Math.max(0, end - 65535);
    for (; end >= earliest; end--) {
      if (view.getUint32(end, true) === 0x06054b50 &&
          end + 22 + view.getUint16(end + 20, true) === buffer.byteLength) break;
    }
    if (end < earliest || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) {
      throw invalidZip();
    }
    const count = view.getUint16(end + 10, true);
    let cursor = view.getUint32(end + 16, true);
    const directoryEnd = cursor + view.getUint32(end + 12, true);
    if (directoryEnd > end || count === 65535) throw invalidZip();

    for (let i = 0; i < count; i++) {
      if (cursor + 46 > directoryEnd || view.getUint32(cursor, true) !== 0x02014b50) {
        throw invalidZip();
      }
      const nameSize = view.getUint16(cursor + 28, true);
      const next = cursor + 46 + nameSize + view.getUint16(cursor + 30, true) +
        view.getUint16(cursor + 32, true);
      if (next > directoryEnd) throw invalidZip();
      const name = utf8.decode(new Uint8Array(buffer, cursor + 46, nameSize));
      this.entries.set(name, {
        flags: view.getUint16(cursor + 8, true),
        method: view.getUint16(cursor + 10, true),
        compressed: view.getUint32(cursor + 20, true),
        size: view.getUint32(cursor + 24, true),
        offset: view.getUint32(cursor + 42, true),
      });
      cursor = next;
    }
  }

  async read(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error("Un fichier nécessaire manque dans cet EPUB.");
    if (entry.flags & 1) throw new Error("Cet EPUB contient des fichiers protégés.");
    if (entry.size > 12 * MiB) throw new Error("Un fichier interne de cet EPUB dépasse 12 Mo.");
    const { view } = this;
    const offset = entry.offset;
    if (offset + 30 > view.byteLength || view.getUint32(offset, true) !== 0x04034b50) {
      throw invalidZip();
    }
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + entry.compressed > view.byteLength) throw invalidZip();
    const bytes = new Uint8Array(this.buffer, start, entry.compressed);
    if (entry.method === 0 && bytes.length === entry.size) return bytes;
    if (entry.method !== 8) throw invalidZip();

    let decompressor;
    try {
      decompressor = new DecompressionStream("deflate-raw");
    } catch {
      throw new Error("L’import d’EPUB compressés nécessite iOS 16.4 ou une version plus récente.");
    }
    const reader = new Blob([bytes]).stream().pipeThrough(decompressor).getReader();
    const result = new Uint8Array(entry.size);
    let written = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (written + value.length > result.length) {
        await reader.cancel();
        throw invalidZip();
      }
      result.set(value, written);
      written += value.length;
    }
    if (written !== result.length) throw invalidZip();
    return result;
  }
}

function parseXml(bytes) {
  let source = utf8.decode(bytes);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    source = new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  }
  // EPUB 2 can use XHTML entities such as &nbsp; without declaring them inline.
  // Remove the doctype and resolve named entities in an inert HTML template.
  source = source.replace(/<!DOCTYPE(?:[^>\[]|\[[\s\S]*?\])*?>/i, "");
  const entityDecoder = document.createElement("template");
  const entities = new Map();
  source = source.replace(/&([a-z][a-z\d]+);/gi, (entity, name) => {
    if (["amp", "lt", "gt", "quot", "apos"].includes(name)) return entity;
    if (!entities.has(entity)) {
      entityDecoder.innerHTML = entity;
      const value = entityDecoder.content.textContent;
      entities.set(entity, value === entity ? "&amp;" + name + ";" :
        Array.from(value, char => "&#" + char.codePointAt(0) + ";").join(""));
    }
    return entities.get(entity);
  });
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagNameNS("*", "parsererror").length) {
    throw new Error("Le texte de cet EPUB contient du XML invalide.");
  }
  return doc;
}

const elements = (root, name) => Array.from(root.getElementsByTagNameNS("*", name));
const first = (root, name) => elements(root, name)[0];

function archivePath(base, href) {
  const directory = base.split("/").slice(0, -1).map(encodeURIComponent).join("/");
  const url = new URL(href, "https://epub.invalid/" + (directory ? directory + "/" : ""));
  if (url.origin !== "https://epub.invalid") throw new Error("Cet EPUB référence un chapitre externe.");
  return decodeURIComponent(url.pathname.slice(1));
}

function paragraphs(body) {
  const output = [];
  let line = "";
  const blocks = /^(article|aside|blockquote|br|dd|div|dl|dt|figcaption|h[1-6]|hr|li|ol|p|pre|section|table|td|th|tr|ul)$/;
  function flush() {
    const clean = line.replace(/\s+/g, " ").trim();
    if (clean) output.push(clean);
    line = "";
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      line += node.nodeValue;
      return;
    }
    const tag = node.localName;
    if (!tag || /^(script|style|svg|noscript|iframe|audio|video|rt|rp)$/.test(tag) ||
        node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return;
    if (blocks.test(tag)) flush();
    for (const child of node.childNodes) visit(child);
    if (blocks.test(tag)) flush();
  }
  visit(body);
  flush();
  return output;
}

export function splitSentences(text, segmenter) {
  const sentences = segmenter ? Array.from(segmenter.segment(text), part => part.segment)
    : text.match(/[^.!?…]+[.!?…]*|[.!?…]+/g) || [text];
  // Keep utterances short, even when an EPUB contains very long sentences.
  return sentences.flatMap(sentence => sentence.match(/.{1,260}(?:\s|$)|.{1,260}/gu) || [])
    .map(part => part.trim()).filter(Boolean);
}

export async function readEpub(file) {
  if (file.size > 100 * MiB) throw new Error("Choisis un EPUB de 100 Mo maximum.");
  const zip = new Zip(await file.arrayBuffer());
  const container = parseXml(await zip.read("META-INF/container.xml"));
  const packagePath = first(container, "rootfile")?.getAttribute("full-path");
  if (!packagePath) throw new Error("Ce fichier ne contient pas de livre EPUB.");
  const pkg = parseXml(await zip.read(packagePath));
  const metadata = first(pkg, "metadata");
  const spine = first(pkg, "spine");
  const manifest = first(pkg, "manifest");
  if (!metadata || !spine || !manifest) throw new Error("La structure de cet EPUB est incomplète.");
  const items = new Map(elements(manifest, "item").map(item => [item.getAttribute("id"), item]));
  const language = first(metadata, "language")?.textContent.trim() || "fr";
  let segmenter;
  if (typeof Intl.Segmenter === "function") {
    try { segmenter = new Intl.Segmenter(language, { granularity: "sentence" }); }
    catch { segmenter = new Intl.Segmenter("fr", { granularity: "sentence" }); }
  }
  const chapters = [];
  let textSize = 0;
  for (const ref of elements(spine, "itemref")) {
    const item = items.get(ref.getAttribute("idref"));
    if (ref.getAttribute("linear") === "no" || !item ||
        /(?:^|\s)nav(?:\s|$)/.test(item.getAttribute("properties") || "") ||
        !["application/xhtml+xml", "text/html"].includes(item.getAttribute("media-type"))) continue;
    const href = item.getAttribute("href");
    if (!href) continue;
    const doc = parseXml(await zip.read(archivePath(packagePath, href)));
    const body = first(doc, "body");
    if (!body) continue;
    const rows = paragraphs(body);
    textSize += rows.reduce((size, row) => size + row.length, 0);
    if (textSize > 12 * MiB) throw new Error("Le texte de cet EPUB dépasse la taille prise en charge.");
    const groups = rows.map(row => splitSentences(row, segmenter)).filter(row => row.length);
    if (!groups.length) continue;
    const heading = body.querySelector("h1, h2, h3, h4, h5, h6");
    const title = heading?.textContent.trim() || first(doc, "title")?.textContent.trim();
    chapters.push({ title: title || "Chapitre " + (chapters.length + 1), groups });
  }
  if (!chapters.length) throw new Error("Cet EPUB ne contient aucun chapitre avec du texte lisible.");
  return {
    title: first(metadata, "title")?.textContent.trim() || file.name.replace(/\.epub$/i, ""),
    author: first(metadata, "creator")?.textContent.trim() || "",
    chapters,
  };
}
