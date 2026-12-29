// Run via build-ocr.cjs. Only this build step materializes a map of all terms.
const fs = require('node:fs');
const { Buffer } = require('node:buffer');
const path = require('node:path');

module.exports = function lexicon(sources) {
  const tags = new Map();
  function add(file, kind) {
    for (const line of fs.readFileSync(file,'utf8').split(/[\r\n]+/)) {
      const [term, freq, pos] = line.trim().split(/\s+/);
      if (!/^[\u3400-\u9fff]+$/.test(term)) continue;
      // Inverse document frequency, document count and token frequency have
      // different scales. Reserve the original jieba bins for the OCR heuristics.
      const count = Number(freq) || 0;
      const weight = kind==='idf' ? Math.max(1,Math.round(13-count)) :
        Math.max(1,Math.round(Math.log2(count+1)) - (kind==='special' ? 3 : 0));
      const original = kind==='base' && (term.length===2 || (term.length===3 && count>=10))
        ? count<10 ? 16 : count<500 ? 32 : 48 : 0;
      const proper = /^n[rs]/.test(pos || '') || /THUOCL_(diming|lishimingren)\.txt$/.test(file);
      const tag = tags.get(term) || 0;
      tags.set(term,(tag & 112) | original | (proper?64:0) | Math.min(15,Math.max(tag&15,weight)));
    }
  }
  add('jieba-dict.txt','base');
  add(path.join(sources,'dict.txt.big'),'big');
  add(path.join(sources,'idf.txt'),'idf');
  const dir = path.join(sources,'THUOCL');
  for (const file of fs.readdirSync(dir).filter(f=>/^THUOCL_.*\.txt$/.test(f)).sort()) add(path.join(dir,file),'special');

  // Each length is a sorted block of UTF-16 records ending in one metadata field.
  const blocks=[];
  for (const [term,tag] of tags) (blocks[term.length] ||= []).push(term+String.fromCharCode(tag));
  const parts=[];
  for (const block of blocks.filter(Boolean)) {
    const header=Buffer.alloc(6);
    header.writeUInt16LE(block[0].length-1);
    header.writeUInt32LE(block.length,2);
    parts.push(header,Buffer.from(block.sort().join(''),'utf16le'));
  }
  const packed=Buffer.concat(parts);
  console.log(tags.size+' distinct Han entries, '+packed.length+' bytes in memory');
  return packed;
};
