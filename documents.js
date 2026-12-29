import { Directory, File, FileMode, Paths } from 'expo-file-system';
import makePdf from './pdf';

const drafts = new Directory(Paths.document, 'paper-draft');
const archive = new Directory(Paths.document, 'paper-pdf');
const bin = new Directory(Paths.document, 'paper-bin');
const recovery = new Directory(Paths.document, 'paper-recovery');
const oldRecovery = new Directory(Paths.cache, 'paper-recovery');
const manifest = new File(drafts, 'pages.json');
const backup = new File(drafts, 'pages.previous');

export function defaultTitle(now = new Date()) {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString();
  return '扫描件 ' + local.slice(0, 16).replace('T', ' ').replace(':', '.');
}

export const isText = file => file.name.endsWith('.txt');
export const isManuscript = file => file.name.endsWith('.html');
export const isRecovery = file => /(?:^|\/)paper-recovery\//.test(file.uri);
export const formatOf = file => isText(file) ? 'TXT' : isManuscript(file) ? '文稿' : 'PDF';

const dataTag = '<script id="paper" type="application/json">';
export function editable(template, doc) {
  const data = JSON.stringify(doc).replace(/</g, '\\u003c');
  return template.replace(dataTag + '{}', () => dataTag + data);
}

// Reopen only the saved data. Always run the editor bundled with this app.
export async function readManuscript(file) {
  const html = await file.text();
  const start = html.indexOf(dataTag);
  if (start === -1) throw Error('No document');
  const doc = JSON.parse(html.slice(start + dataTag.length, html.indexOf('</script>', start)));
  if (doc.version !== 1 || typeof doc.text !== 'string') throw Error('Invalid document');
  const originals = doc.originals;
  const hasRows = Array.isArray(originals) && originals.length===doc.text.split('\n').length &&
    originals.every(r=>r===null || (/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(r?.uri) &&
      Number.isInteger(r.page) && Number.isInteger(r.sourceRow) && Array.isArray(r.boxes) && r.boxes.every(Array.isArray) &&
      Array.isArray(r.terms) && r.terms.every(t=>Number.isInteger(t?.at) && typeof t.char==='string')));
  return { text:doc.text, title:typeof doc.title==='string' ? doc.title : '', mode:doc.mode, layoutMode:doc.layoutMode, geometry:doc.geometry,
    size:doc.size, numbers:doc.numbers !== false, figures:doc.figures, missingArt:doc.missingArt, ...(hasRows ? {originals} : {}) };
}

export function titleOf(file) {
  return file.name.replace(/\.(pdf|txt|html)$/i, '').replace(
    /^Scan_(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)$/, '扫描件 $1 $2:$3:$4'
  );
}

export function cleanTitle(value) {
  const title = value.normalize('NFC').replace(/[\\/:*?"<>|%#]/g, ' ').replace(/\s+/g, ' ')
    .trim().replace(/\.(pdf|txt|html)$/i, '').replace(/^\.+|[. ]+$/g, '').trim();
  return Array.from(title).filter(ch => ch.charCodeAt(0) >= 32).slice(0,60).join('');
}

function files(dir, suffix) {
  if (!dir.exists) return [];
  return dir.list().filter(f => suffix.test(f.name) && f.size);
}

// A process exit skips write()'s catch. A complete staged link record is
// written only after the staged text has been read back successfully.
function finishRecovery(dir) {
  for(const meta of files(dir,/\.(txt|html)\.links\.tmp$/)){
    try {
      const name=meta.name.slice(0,-'.links.tmp'.length);
      const file=new File(dir,name),tmp=new File(dir,name+'.tmp');
      const record=JSON.parse(meta.textSync());
      if(tmp.exists){
        // Both old files still exist if publication has not started.
        if(file.exists || tmp.size!==record.bytes || tmp.modificationTime!==record.time)continue;
        tmp.moveSync(file);
      }
      if(!file.exists || file.size!==record.bytes || file.modificationTime!==record.time)continue;
      meta.moveSync(linkFile(file),{overwrite:true});
    } catch { /* A partial write must never replace a usable recovery. */ }
  }
}

export function documents() {
  finishRecovery(recovery);
  finishRecovery(oldRecovery);
  const pending = [recovery,oldRecovery].flatMap(dir=>files(dir,/\.(txt|html)$/));
  return [...pending, ...files(archive, /\.(pdf|txt|html)$/)].sort((a,b) =>
    Number(isRecovery(b)) - Number(isRecovery(a)) ||
    (b.modificationTime || 0) - (a.modificationTime || 0) || b.name.localeCompare(a.name));
}

// Only entries with a surviving source, and no unfinished proofreading link, are rebuildable.
export function localStorageInfo() {
  const all=dir=>files(dir,/.+/);
  const draft=all(drafts);
  const keep=new Set();
  let uncertain=false;
  const temp=[...all(recovery),...all(oldRecovery)];
  for(const f of temp.filter(f=>/\.(txt|html)$/.test(f.name))){
    try {
      const link=linkFile(f);
      if(!link.exists){uncertain=true;break}
      const meta=JSON.parse(link.textSync());
      for(const name of meta.pages||[])keep.add(name);
    }catch{uncertain=true;break}
  }
  const sources=new Set(draft.filter(f=>f.name.endsWith('.jpg')).map(f=>f.name));
  const cache=files(Paths.cache,/^paper-[\d-]+\.jpg(?:\.color)?\.ocr$/);
  const removable=cache.filter(f=>{
    const name=f.name.slice(6).replace(/(?:\.color)?\.ocr$/,'');
    return !uncertain && sources.has(name) && !keep.has(name);
  });
  const sum=items=>items.reduce((n,f)=>n+(f.size||0),0);
  return {draft:sum(draft),saved:sum(all(archive)),trash:sum(all(bin)),temporary:sum(temp),
    cache:sum(cache),clearable:sum(removable),removable};
}

export function clearRecognition(confirmed) {
  const allowed=new Set(confirmed.map(f=>f.uri));
  for(const f of localStorageInfo().removable)if(allowed.has(f.uri))f.delete();
}

export function deletedFiles() {
  return files(bin, /\.(pdf|txt|html)$/).sort((a,b) => (b.modificationTime || 0) - (a.modificationTime || 0));
}

// Keep the extension and resolve name conflicts on both delete and restore.
export async function moveDocument(file, restore) {
  const folder = restore ? archive : bin;
  folder.create({ idempotent:true });
  const next = destination(titleOf(file), file.name.slice(file.name.lastIndexOf('.')), folder);
  await file.move(next);
  return next;
}

const linkFile = file => new File(file.parentDirectory,file.name+'.links');
function removeLinks(file) {
  try {
    if (file?.exists) file.delete();
  } catch { /* Only the temporary index can be discarded. */ }
}

function clearStaging(file){
  if(!isRecovery(file))return null;
  // An abandoned edit must not reappear after an explicit removal or rename.
  for(const suffix of ['.links.tmp','.tmp']){
    const staged=new File(file.parentDirectory,file.name+suffix);
    if(staged.exists)staged.delete();
  }
  return linkFile(file);
}

export function deleteDocument(file) {
  const links=clearStaging(file);
  file.delete();
  removeLinks(links);
}

// Keep placed figures in the temporary sidecar even when the scan cache
// disappears. Proof strips still come from the cache, never the TXT.
export async function resumeScan(file, draftPages, text) {
  let position;
  try {
    const links=linkFile(file);
    if (!links.exists) return;
    const m=JSON.parse(await links.text());
    const lines=text.split('\n');
    if (m.bytes!==file.size || m.time!==file.modificationTime) return;
    const {start,end}=m.range || {};
    if (Number.isInteger(start) && Number.isInteger(end) && start>=0 && start<=end && end<=text.length) {
      position={range:{start,end},view:m.view};
    }
    if (m.figures?.length) position={...position,figures:m.figures};
    if (m.rows?.length!==lines.length) return position;
    const pages=m.pages.map(name=>draftPages.find(page=>page.name===name));
    if(isText(file)){
      try { checkPages(pages); }
      catch(error){return {...position,sourceWarning:error.message}}
    }
    const cached=await Promise.all(pages.map(async page=>{
      const result=page&&await readRecognition(page,m.color,true);
      if(m.automatic!=null && result?.automatic!==m.automatic)return;
      if(m.ocrVersion && m.ocrVersion!==result?.version)return;
      return result;
    }));
    // Keep PDF positions when iOS evicts thumbnails. Never attach a strip
    // from a different OCR pass or invent coordinates for legacy drafts.
    const cacheLost=cached.some(r=>!r);
    if(isText(file) && cacheLost && !m.ocrVersion)return position;
    const original=cached.map(result=>result?.data.split('\n'));
    const references=m.rows.map((row,i)=>{
      if (!row) return null;
      const [page,sourceRow,adjusted,geometry]=row;
      if (!cached[page]) return geometry ? {...geometry,page,sourceRow,adjusted:!!adjusted} : null;
      // Supplementary strips use the negative index of their original
      // review area, so adding one never renumbers an existing source line.
      if (sourceRow<0) {
        const proof=cached[page].areas?.[-1-sourceRow]?.proof;
        return proof ? {...proof,...adjusted,page,sourceRow} : null;
      }
      const ref=cached[page].refs[sourceRow];
      if (!ref) throw Error('Unknown row');
      const shifted=lines[i].length!==original[page][sourceRow].length;
      const hints=adjusted || (shifted ? {points:[],terms:[],focus:null} : {});
      return {...ref,...hints,page,sourceRow,initial:original[page][sourceRow]};
    });
    const areas=cached.flatMap((result,page)=>(result?.areas||[])
      .filter(area=>!area.proof || !references.some(r=>r?.page===page && !r.pending && r.sourceRow===area.proof.sourceRow))
      .map(area=>({...area,page})));
    return {...position,pages,references,automatic:m.automatic,cacheLost,compare:!!m.compare,skipped:!!areas.length||cached.some(r=>r?.omitted&&!r.areas?.length),color:m.color ?? false,areas,
      baseline:pages.length===1 ? original[0] : undefined};
  } catch { return position; }
}

// A temporary copy is always separate from the user's saved documents.
// Leave it on disk if the app exits before a successful save or explicit discard.
export function editBackup(name, ext, restored, color, automatic) {
  let file = restored;
  function clear() {
    try {
      if (file?.exists) deleteDocument(file);
      file = null;
    } catch { /* Keep the document even if the cache is inaccessible. */ }
  }
  function write(content, pages, refs, position) {
    let tmp,meta;
    try {
      recovery.create({idempotent:true});
      file ||= destination(name || '扫描喵文稿', ext, recovery);
      tmp = new File(file.parentDirectory, file.name+'.tmp');
      tmp.writeSync(content);
      if (tmp.textSync() !== content) throw Error('Incomplete recovery');
      // Stage the figure map before replacing either half of a recovery.
      const links=linkFile(file);
      const names=pages?.map(p=>p?.name);
      const rows=names && refs?.map(r=>{
        if(!r || !names[r.page])return null;
        const {page,sourceRow,focus,points,terms,stops,boxes,turn,vertical,aspect,layout,ink}=r;
        const adjusted=r.adjusted && {adjusted:true,focus,points,terms,stops,boxes,pending:r.pending};
        const geometry=ext==='.txt' && boxes?.length ? {boxes,stops,turn,vertical,aspect,layout,ink} : null;
        return [page,sourceRow,adjusted,geometry];
      });
      const scan=rows?.some(Boolean) ? {pages:names,rows,color,automatic,ocrVersion} : {};
      const json=JSON.stringify({bytes:tmp.size,time:tmp.modificationTime,...scan,...position});
      meta=new File(links.parentDirectory,links.name+'.tmp');
      meta.writeSync(json);
      if(meta.textSync()!==json)throw Error('Incomplete links');
      // An iOS overwrite can unlink its target first. Roll both files back together.
      const previous=file.exists ? file.textSync() : null;
      const oldLinks=links.exists ? links.textSync() : null;
      const oldTime=file.exists ? file.modificationTime : null;
      try {
        const stamp=tmp.modificationTime;
        tmp.moveSync(file,{overwrite:true});
        if(stamp!==file.modificationTime)meta.writeSync(JSON.stringify({...JSON.parse(meta.textSync()),time:file.modificationTime}));
        meta.moveSync(links,{overwrite:true});
      } catch (error) {
        if(previous!==null){
          if(!file.exists || file.textSync()!==previous)file.writeSync(previous);
          if(oldLinks){
            const prior=JSON.parse(oldLinks);
            if(prior.time===oldTime)links.writeSync(JSON.stringify({...prior,time:file.modificationTime}));
          }
        } else if(file.exists)file.delete();
        throw error;
      }
      return true;
    } catch {
      for(const piece of [tmp,meta]){
        try { if (piece?.name.endsWith('.tmp') && piece.exists) piece.delete(); } catch { /* Best effort. */ }
      }
      return false;
    }
  }
  return {write, clear};
}

// Only our own searchable exports have this first stream. Never decode the JPEGs
// or load an entire archive just to search the library.
export async function readPdfText(file) {
  const handle=file.open(FileMode.ReadOnly);
  try {
    const header=String.fromCharCode(...await handle.readBytes(128));
    const start=/^%PDF-[\d.]+\n%[^\n]+\n\n\d+ 0 obj\n<<\n\/Type \/PaperIndex\n\/Length (\d+)\n>>\nstream\n/.exec(header);
    if (!start) return '';
    const length=Number(start[1]);
    if (length<1 || length>file.size-start[0].length) return '';
    handle.offset=start[0].length;
    return new TextDecoder().decode(await handle.readBytes(length));
  } finally { handle.close(); }
}

// A protected page must not silently become an unmarked one when its
// adjustment file is damaged. Keep a second copy of the geometry with the order.
const protectionRecord=new WeakMap();
function rememberGeometry(page,settings){
  if(settings?.protectedBoxes?.length)protectionRecord.set(page,settings);
  return page;
}
function writeSettings(page,settings){
  const json=JSON.stringify(settings),file=adjustments(page);
  file.writeSync(json);
  if(file.textSync()!==json)throw Error('Incomplete adjustment');
  rememberGeometry(page,JSON.parse(json));
  protectedBoxes(page);
}

export function loadDraft() {
  const all = files(drafts, /\.jpg$/).sort((a,b) => a.name.localeCompare(b.name));
  for (const list of [manifest, backup]) {
    if (!list.exists) continue;
    try {
      const data = JSON.parse(list.textSync());
      const lookup = new Map(all.map(file => [file.name, file]));
      // Old installations have a single top-level draft and no others array.
      const groups = [data, ...(data.others || [])].map(group => ({
        title:group.title || '', pages:group.pages.map(name => {
          const page=lookup.get(name) || new File(drafts,name);
          const copy=group.protection?.[name];
          if(copy)return rememberGeometry(page,copy);
          // Migrate old drafts on their next successful commit.
          if(!group.protection && adjustments(page).exists){
            try {rememberGeometry(page,JSON.parse(adjustments(page).textSync()));}catch { /* Checked before use. */ }
          }
          return page;
        }),
      })).filter(group => group.pages.length);
      return { pages:[], title:'', ...groups[0], others:groups.slice(1) };
    } catch { /* Try the last intact list before reconstructing from JPEGs. */ }
  }
  return { pages: all, title: all.length ? defaultTitle() : '', others:[] };
}

export function draftList({ pages, title, others=[] }) {
  return pages.length ? [{ pages, title }, ...others] : others;
}

// Only persist the new group after its first page has been written.
export function newDraft(draft, title=defaultTitle()) {
  const others = draftList(draft);
  let name = title;
  for (let n=2; others.some(group => group.title === name); n++) name = title + ' (' + n + ')';
  return { pages:[], title:name, others };
}

// The ordered list is committed last. Opening the app never reads a partially written scan.
export function commit(pages, title, others=[],checkpoint) {
  if (!pages.length && others.length) {
    ({pages, title} = others[0]);
    others = others.slice(1);
  }
  drafts.create({ idempotent: true });
  const tmp = new File(drafts, 'pages.tmp');
  const name = pages.length ? title || defaultTitle() : '';
  const entry = group => ({
    title:group.title, pages:group.pages.map(p => p.name),
    protection:Object.fromEntries(group.pages.filter(p=>protectionRecord.has(p)).map(p=>[p.name,protectionRecord.get(p)])),
  });
  const contents = JSON.stringify({ ...entry({title:name, pages}), others:others.map(entry) });
  tmp.writeSync(contents);
  if (tmp.textSync() !== contents) throw Error('Incomplete draft');
  // iOS may remove the destination before moving the new file into place.
  if (manifest.exists) {
    const old=manifest.textSync();
    backup.writeSync(old);
    if(backup.textSync()!==old)throw Error('Incomplete page order backup');
  }
  tmp.moveSync(manifest, { overwrite: true });
  // A confirmed protection change must also save the aligned manual edits
  // before the caller discards the previous scan and its OCR cache.
  if(checkpoint){
    try {
      if(!checkpoint())throw Error('Incomplete proof copy');
    }catch(error){
      if(backup.exists)new File(drafts,backup.name).moveSync(manifest,{overwrite:true});
      else manifest.delete();
      throw error;
    }
  }
  if (backup.exists) {
    try { backup.delete(); } catch { /* The new list is already committed. */ }
  }
  return { pages, title: name, others };
}

const original = page => new File(drafts, page.name + '.original');
const adjustments = page => new File(drafts, page.name + '.json');
// Editing a scan creates a new JPEG. Its name stays with it when pages move.
// Single pages keep the existing whole/crop flag. In a mixed document save the
// cropped page names so reopening, comparing and exporting use the same coordinates.
const readWhole = (page,mode) => Array.isArray(mode) ? !mode.includes(page.name) : mode;
const recognition = (page,mode) => new File(Paths.cache,'paper-'+page.name+(readWhole(page,mode)?'.color':'')+'.ocr');
const ocrVersion = 38;
export function checkPages(pages) {
  const missing=[];
  pages.forEach((p,i)=>{
    if(!p || (p.name && (!p.exists || !p.size)))missing.push(i+1);
    else if(p.name){
      try {
        const setting=checkedSettings(p);
        if(setting?.sourceSize && !original(p).size)missing.push(i+1);
      }catch{throw Error('保护框或裁边记录异常，请回到第 '+(i+1)+' 页点「调整」重新核对。')}
    }
  });
  if(missing.length)throw Error('缺少第 '+missing.join('、')+' 页原稿，请重新导入。已提取的文字可以单独保存。');
}
function checkedSettings(page) {
  const file=adjustments(page),record=protectionRecord.get(page);
  const settings=file.exists ? JSON.parse(file.textSync()) : null;
  if(record && JSON.stringify(settings)!==JSON.stringify(record))throw Error('保护框记录不一致');
  const boxes=settings?.protectedBoxes ?? [];
  if(!Array.isArray(boxes)||boxes.some(b=>!Array.isArray(b)||b.length!==4||!b.every(v=>v>=0&&v<=1&&Number.isFinite(v))||b[0]>=b[2]||b[1]>=b[3]))throw Error('保护框无效，请重新调整');
  return settings;
}
export function protectedBoxes(page) {
  return (page.name ? checkedSettings(page) : page)?.protectedBoxes || [];
}
const reviewOnly = new File(Paths.document,'paper-review-only');

export const autoCorrect = () => !reviewOnly.exists;
export function setAutoCorrect(enabled) {
  if (enabled === autoCorrect()) return;
  if (enabled) reviewOnly.delete();
  else reviewOnly.create();
}

export async function readRecognition(page,color,restoring=false,automatic=autoCorrect()) {
  if (!page.name) return; // Images extracted from an archive have no draft file.
  try {
    const file = recognition(page,color);
    if (!file.exists) return;
    const result = JSON.parse(await file.text());
    // Neither a changed mask nor a missing original can reuse older text.
    checkPages([page]);
    if(JSON.stringify(result.masks || [])!==JSON.stringify(protectedBoxes(page)))return;
    // Keep strips aligned to an existing edit even when newer OCR is available.
    const compatible = restoring ? Number.isInteger(result.version) && result.version >= 5 && result.version <= ocrVersion
      : result.version===ocrVersion && result.automatic===automatic;
    if (compatible && result.bytes === page.size && result.data &&
        result.refs.length === result.data.split('\n').length &&
        result.refs.every(r => r.uri?.startsWith('data:image/jpeg;base64,') && r.ratio>0 && r.boxes?.length)) return result;
  } catch { /* A missing or interrupted cache entry is safe to recompute. */ }
}

export async function rememberRecognition(page,{data,refs,omitted,areas,inkReview},color,automatic=autoCorrect(),valid=()=>true) {
  if (inkReview || !page.name || !data || !refs?.length) return;
  try {
    const target=recognition(page,color);
    const staging=new File(Paths.cache,target.name+'.'+Date.now()+'.tmp');
    try {
      await staging.write(JSON.stringify({version:ocrVersion,automatic,bytes:page.size,masks:protectedBoxes(page),data,refs,omitted,areas}));
      if (valid() && page.exists) staging.moveSync(target,{overwrite:true});
      else if(staging.exists) staging.delete();
    } catch { if(staging.exists)staging.delete(); }
  } catch { /* Storage pressure must not prevent editing the recognized text. */ }
}

// Only pay for resampling on a visibly tilted or foreshortened page.
// Old scans without an ink check keep their original reading area.
function usePerspective(settings) {
  if (settings?.cropRisk !== false) return false;
  const [w,h] = settings.sourceSize;
  const {topLeft:a,topRight:b,bottomRight:c,bottomLeft:d} = settings.corners;
  if (!(w>0 && h>0) || [a,b,c,d].some(p=>!(p?.x>w*.01 && p.x<w*.99 && p.y>h*.01 && p.y<h*.99))) return false;
  const top=b.x-a.x, bottom=c.x-d.x, left=d.y-a.y, right=c.y-b.y;
  if (Math.min(top,bottom,left,right)<=0) return false;
  const skew = Math.max(Math.abs(b.y-a.y)/top,Math.abs(c.y-d.y)/bottom,
    Math.abs(d.x-a.x)/left,Math.abs(c.x-b.x)/right);
  return skew>.12 || Math.max(top/bottom,bottom/top,left/right,right/left)>1.18;
}

export function recognitionMode(pages) {
  const cropped=pages.filter(page=>usePerspective(recognitionSource(page,true).projection));
  if (!cropped.length) return true;
  return cropped.length===pages.length ? false : cropped.map(page=>page.name);
}

// Manual crops, rotation and signature masks always define the reading area.
export function recognitionSource(page, whole) {
  if (!page.name) return {file:page,crop:page.crop};
  try {
    const file=original(page);
    if (file.exists && file.size) {
      const settings=JSON.parse(adjustments(page).textSync());
      if (settings.corners) {
        // A curved scan cannot use the straight four-corner PDF projection.
        // Read its unfiltered original through the same crop as the preview.
        if (!settings.rotation && !settings.protectedBoxes?.length &&
            !Object.values(settings.corners).some(point => point.bend)) {
          if (settings.fullFrame) return {file};
          if (readWhole(page,whole) && settings.autoCrop && settings.sourceSize) return {file,projection:settings};
        }
        return {file,crop:settings};
      }
    }
  } catch { /* A scan imported from a PDF may only have the saved page. */ }
  return {file:page};
}

export function proofPage(page,whole) {
  const {file,crop}=recognitionSource(page,whole);
  return crop ? page : file;
}

export async function reopen(page) {
  const raw = original(page);
  const source = raw.exists && raw.size ? raw : page;
  const image = await source.base64();
  let settings,repair=false;
  try { settings=checkedSettings(page); }
  catch {
    settings=protectionRecord.get(page);
    if(!settings)throw Error('保护框或裁边记录损坏，请重新导入本页并核对签字。');
    repair=true;
  }
  if(settings && source===raw)return {image,replace:page,previous:settings,repair};
  return {image,replace:page,repair,
    previous:{filter:0,rotation:0,protectedBoxes:settings?.protectedBoxes || []}};
}

export function discard(page) {
  for (const color of [false,true]) {
    try {
      const cached = recognition(page,color);
      if (cached.exists) cached.delete();
    } catch { /* The system may have purged the entry while closing the draft. */ }
  }
  for (const file of [original(page), adjustments(page), page]) {
    if (file.exists) file.delete();
  }
}

export async function writeBase64(file, data) {
  await file.write(data, { encoding:'base64' });
  const expected = Math.floor((data.length - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)) * .75);
  if (!expected || file.size !== expected) throw Error('Incomplete file');
}

export async function putPage(draft, image, raw, replace, previous, checkpoint) {
  drafts.create({ idempotent: true });
  const file = new File(drafts, Date.now() + '.jpg');
  const group=replace?[draft,...(draft.others||[])].find(g=>g.pages.includes(replace)):draft;
  if(!group)throw Error('Unknown page');
  const next = group.pages.slice();
  if (replace) next[next.indexOf(replace)] = file;
  else next.push(file);
  file.create();
  try {
    await writeBase64(file, image);
    if (image !== raw || previous?.protectedBoxes?.length || previous?.sourceSize) {
      await writeBase64(original(file), raw);
      if (previous) writeSettings(file,previous);
    }
    const save=checkpoint && (()=>checkpoint(file));
    if(group===draft)return commit(next,draft.title,draft.others,save);
    return commit(draft.pages,draft.title,draft.others.map(g=>g===group?{...g,pages:next}:g),save);
  } catch (error) {
    discard(file);
    throw error;
  }
}

// Archived PDFs keep one JPEG per page. Restore those bytes without recompressing.
export async function importPages(draft, pdf) {
  const scans = await makePdf.archivedPages(pdf);
  if (!scans.length) throw Error('No scans');
  drafts.create({ idempotent: true });
  const added = [];
  const prefix = Date.now() + '-';
  try {
    for (const scan of scans) {
      const page = new File(drafts, prefix + String(added.length).padStart(5,'0') + '.jpg');
      page.create();
      added.push(page);
      const bytes = scan.bytes();
      await page.write(bytes);
      if (page.size !== bytes.length) throw Error('Incomplete scan');
      if (scan.protectedBoxes.length) writeSettings(page,{protectedBoxes:scan.protectedBoxes});
    }
    return commit([...draft.pages,...added], draft.title || titleOf(pdf), draft.others);
  } catch (error) {
    for (const page of added) discard(page);
    throw error;
  }
}

function destination(name, ext, folder=archive) {
  const title = cleanTitle(name);
  if (!title) throw Error('Invalid file name');
  let file = new File(folder, title + ext);
  for (let n = 2; file.exists; n++) file = new File(folder, title + ' (' + n + ')' + ext);
  return file;
}

export async function renameDocument(file, title) {
  if (!isRecovery(file) && title === titleOf(file)) return file;
  archive.create({ idempotent:true });
  const next = destination(title, isManuscript(file) ? '.html' : isText(file) ? '.txt' : '.pdf');
  const links=clearStaging(file);
  await file.move(next);
  removeLinks(links);
  return next;
}

export async function exportPdf(draft) {
  checkPages(draft.pages);
  return publish(draft.title, await makePdf(draft.pages,undefined,undefined,draft.pages.map(protectedBoxes)));
}

export async function publish(title, content, extension) {
  const text = typeof content === 'string';
  archive.create({ idempotent: true });
  const output = destination(title, extension || (text ? '.txt' : '.pdf'));
  const tmp = new File(archive, Date.now() + '.part');
  tmp.create();
  try {
    await tmp.write(content);
    if (text ? await tmp.text() !== content : tmp.size !== content.length) throw Error('Incomplete file');
    if(!text)await makePdf.validate(await tmp.bytes());
    await tmp.move(output);
    return output;
  } catch (error) {
    // Moving a File also changes its URI. Never unlink a published document.
    if (tmp.name.endsWith('.part') && tmp.exists) tmp.delete();
    throw error;
  }
}
