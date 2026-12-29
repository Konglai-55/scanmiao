const { PDFDocument, PDFName, PDFHexString, PDFString, PageSizes, degrees, decodeFromBase64, encodeToBase64 } = require('pdf-lib');

// OCR boxes are upright and normalized to the photo. Map the four page edges
// to the unit square in that orientation, including extrapolated paper edges.
function cropProjection({corners,sourceSize:[w,h]},turn=0) {
  const keys=['topLeft','topRight','bottomRight','bottomLeft'];
  const [a,b,c,d]=keys.map((_,i)=>{
    const {x,y,extension:[dx,dy]=[0,0]}=corners[keys[(i+4-turn)%4]];
    const u=(x+dx)/(w-1),v=(y+dy)/(h-1);
    return turn===1 ? [1-v,u] : turn===-1 ? [v,1-u] : [u,v];
  });
  // Signed areas give a projective coordinate that vanishes on each edge.
  const edge=([x,y],[u,v])=>([s,t])=>(u-x)*(t-y)-(v-y)*(s-x);
  const top=edge(a,b),right=edge(b,c),bottom=edge(c,d);
  const k=right(a)/bottom(a),j=right(d)/top(d);
  function project(p,check=false) {
    const t=j*top(p),q=k*bottom(p)+t;
    const x=1-right(p)/q,y=t/q;
    if (!(q>0) || (check && !(x>=-1e-6 && y>=-1e-6 && x<=1.000001 && y<=1.000001)))
      throw Error('Missing text position');
    return [Math.max(0,Math.min(1,x)),Math.max(0,Math.min(1,y))];
  }
  return ([l,t,r,b],stops)=>{
    // OCR pads boxes. Only tolerate clipped margins when both end glyphs
    // still lie on the scan. Reject hidden text before writing PaperIndex.
    const left=l+(r-l)*(stops?.[0]??0)/30000;
    const right=r-(r-l)*(10000-(stops?.at(-1)??10000))/30000;
    const y=(t+b)/2;
    project([left,y],true);
    project([right,y],true);
    const points=[[l,t],[r,t],[r,b],[l,b]].map(p=>project(p,!stops?.length));
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const box=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
    const marks=stops?.map(stop=>{
      const [x]=project([l+(r-l)*stop/10000,y],true);
      return 10000*(x-box[0])/(box[2]-box[0]);
    });
    return {box,marks};
  };
}

// Edits are taken from the current text, never from the recognizer's old guesses.
// Keep distant table cells separate unless the user rewrote the delimiters.
function textLayers(files,text,refs,projections) {
  const pages=files.map(()=>[]);
  for (const [i,row] of text.split('\n').entries()) {
    if (!row.trim()) continue;
    const ref=refs[i];
    if (!ref?.boxes?.length) {
      if (files.length>1 && (/^第 \d+ 页$/.test(row) || row==='未识别到文字')) continue;
      throw Error('Missing text position');
    }
    const {page}=ref;
    let {boxes,stops}=ref;
    if (projections[page]) {
      const fields=boxes.map((box,j)=>projections[page](box,stops?.[j]));
      boxes=fields.map(field=>field.box);
      stops=fields.map(field=>field.marks);
    }
    if (ref.vertical) {
      const glyphs=Array.from(row);
      if (glyphs.length!==boxes.length) throw Error('Missing text position');
      boxes.forEach((box,j)=>pages[page].push({text:glyphs[j],box,line:{
        center:(box[1]+box[3])/2,height:(box[3]-box[1])*.87,
      }}));
      continue;
    }
    // Share a baseline across columns of one table row. Keep adjacent lines
    // from colliding when a scan box also catches ink above or below it.
    const line={
      center:boxes.reduce((sum,b)=>sum+(b[1]+b[3])/2,0)/boxes.length,
      height:boxes.reduce((sum,b)=>sum+b[3]-b[1],0)/boxes.length*.87,
    };
    const previous=pages[page].at(-1)?.line;
    if(previous && line.center>previous.center) {
      const gap=(line.center-previous.center)*.92;
      line.height=Math.min(line.height,gap);
      previous.height=Math.min(previous.height,gap);
    }
    const parts=row.split('  ');
    if (parts.length===boxes.length) {
      parts.forEach((part,j)=>{
        if (part.trim()) pages[page].push({text:part.trim(),box:boxes[j],line,stops:stops?.[j]});
      });
    } else {
      const box=boxes.reduce((a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),
        Math.max(a[2],b[2]),Math.max(a[3],b[3])]);
      pages[page].push({text:row.trim(),box,line});
    }
  }
  if (!pages.some(page=>page.length)) throw Error('Missing text position');
  return pages;
}

// Use the same widths for the embedded blank glyph and text selection.
// The ToUnicode table maps one code per character, including non-BMP characters.
function textFont(ctx, layers) {
  const codes = new Map();
  const hex = n => n.toString(16).padStart(4,'0');
  codes.set(' ',hex(1));
  for (const page of layers) for (const { text } of page) {
    for (const ch of text) if (!codes.has(ch)) codes.set(ch,hex(codes.size+1));
  }
  if (codes.size>65535) throw Error('Invalid glyph count');
  const lookup = new Uint8Array(2*(codes.size+1));
  const rows = [];
  let i = 0;
  for (const [ch,id] of codes) {
    lookup[2*(++i)+1] = 1;
    rows.push('<'+id+'> <'+PDFHexString.fromText(ch).asString().slice(4)+'>');
  }
  let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /PaperUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  for (let n=0;n<rows.length;n+=100) {
    const group=rows.slice(n,n+100);
    cmap+=group.length+' beginbfchar\n'+group.join('\n')+'\nendbfchar\n';
  }
  cmap+='endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  const stream = (bytes,options) => ctx.register(ctx.flateStream(bytes,options));
  const bytes = decodeFromBase64(require('./vendor/paper-blank.json').data);
  const descriptor = ctx.register(ctx.obj({
    Type:'FontDescriptor',FontName:'PaperBlank',Flags:5,FontBBox:[0,-150,1000,850],ItalicAngle:0,
    Ascent:850,Descent:-150,CapHeight:850,StemV:80,FontFile2:stream(bytes,{Length1:bytes.length}),
  }));
  const descendant = ctx.register(ctx.obj({
    Type:'Font',Subtype:'CIDFontType2',BaseFont:'PaperBlank',FontDescriptor:descriptor,
    CIDSystemInfo:{Registry:PDFString.of('Adobe'),Ordering:PDFString.of('Identity'),Supplement:0},
    CIDToGIDMap:stream(lookup),DW:1000,
  }));
  const ref = ctx.register(ctx.obj({
    Type:'Font',Subtype:'Type0',BaseFont:'PaperBlank',Encoding:'Identity-H',
    DescendantFonts:[descendant],ToUnicode:stream(cmap),
  }));
  return {ref,codes};
}

// All coordinates are relative to the scan, before A4 fitting and centering.
function addLayer(ctx,page,font,lines,frame) {
  if (!lines.length) return;
  page.node.setFontDictionary(PDFName.of('Paper'),font.ref);
  const ops=['q','BT','/Paper 1 Tf','3 Tr'];
  let afterHyphen=false;
  for (const {text,box:[left,,right],line,stops} of lines) {
    const chars=Array.from(text);
    const w=(right-left)*frame.width/chars.length;
    const h=line.height*frame.height;
    const x=frame.x+left*frame.width,y=frame.y+(1-line.center)*frame.height-.35*h;
    if (!(w>0 && h>0)) throw Error('Invalid OCR box');
    const draw=(start,width,codes)=>ops.push(width.toFixed(4)+' 0 0 '+h.toFixed(4)+' '+
      start.toFixed(4)+' '+y.toFixed(4)+' Tm <'+codes+'> Tj');
    // Some readers silently remove a trailing hyphen before the next word.
    // Explicitly delimit the next field, leaving the original word in place.
    if (afterHyphen && /^[A-Za-z]/.test(text)) {
      const start=Math.max(0,x-w);
      draw(start,(x-start+w*chars.length)/(chars.length+1),font.codes.get(' ')+chars.map(ch=>font.codes.get(ch)).join(''));
    } else if (chars.length===1) {
      const size=Math.min(w,h);
      draw(x+(w-size)/2,size,font.codes.get(chars[0]));
    } else if (stops?.length && stops.length===chars.length-1) {
      const span=frame.width*(right-left);
      let start=x;
      for (let i=0;i<chars.length;i++) {
        const end=x+span*(stops[i]??10000)/10000;
        draw(start,end-start,font.codes.get(chars[i]));
        start=end;
      }
    } else draw(x,w,chars.map(ch=>font.codes.get(ch)).join(''));
    afterHyphen=/[A-Za-z]-$/.test(text);
  }
  ops.push('ET','Q');
  page.node.addContentStream(ctx.register(ctx.flateStream(ops.join('\n'))));
}

// Keep the original JPEG bytes. Fit each scan on A4 without stretching or cutting it.
module.exports = async function makePdf(files, text, refs, protection = [], crops = []) {
  const pdf = await PDFDocument.create();
  let font,layers;
  const turns=[];
  if (refs) {
    for (const ref of refs) if (ref?.turn===1 || ref?.turn===-1) turns[ref.page]=ref.turn;
    const projections=crops.map((crop,i)=>crop && cropProjection(crop,turns[i]));
    layers=textLayers(files,text,refs,projections);
    // Refuse stale positions before writing either the search index or glyphs.
    for(const [i,rows] of layers.entries())for(const mask of protection[i]||[]){
      const [a,b,c,d]=mask;
      const [l,t,r,u]=turns[i]===1?[1-d,a,1-b,c]:turns[i]===-1?[b,1-c,d,1-a]:mask;
      if(rows.some(({box:[x,y,h,k]})=>x<r && h>l && y<u && k>t))throw Error('Protected overlap');
    }
    // Register before any images. Preserve user spacing and multi-page breaks
    // for fast on-device search and for reopening this PDF in the text editor.
    const index=pdf.context.stream(new TextEncoder().encode(text),{Type:'PaperIndex'});
    pdf.catalog.set(PDFName.of('PaperIndex'),pdf.context.register(index));
    font=textFont(pdf.context,layers);
  }
  for (const [i,file] of files.entries()) {
    const image = await pdf.embedJpg(await file.bytes());
    const [w, h] = PageSizes.A4;
    const turn=turns[i];
    const landscape=turn ? image.height>image.width : image.width>image.height;
    const page = pdf.addPage(landscape ? [h, w] : [w, h]);
    // Keep normalized bounds in the embedded JPEG's orientation, independent of PDF rotation.
    if (protection[i]?.length) page.node.set(PDFName.of('PaperInk'),PDFString.of(JSON.stringify(protection[i])));
    const { width, height } = page.getSize();
    const fit = turn ? image.scaleToFit(height, width) : image.scaleToFit(width, height);
    // OCR coordinates are already upright. Rotate only the JPEG around its lower-left corner.
    if (turn) [fit.width,fit.height]=[fit.height,fit.width];
    const frame={...fit,x:(width-fit.width)/2,y:(height-fit.height)/2};
    if (turn) page.drawImage(image,{
      width:frame.height,height:frame.width,rotate:degrees(-90*turn),
      x:turn===1 ? frame.x : frame.x+frame.width,
      y:turn===1 ? frame.y+frame.height : frame.y,
    });
    else page.drawImage(image,frame);
    if (font) addLayer(pdf.context,page,font,layers[i],frame);
  }
  return pdf.save();
};

// Our own archives contain exactly one unmodified JPEG per page.
module.exports.validate = async function validate(bytes,count) {
  const doc=await PDFDocument.load(bytes,{throwOnInvalidObject:true});
  if(!doc.getPageCount() || (count && doc.getPageCount()!==count))throw Error('Incomplete PDF');
  for(const page of doc.getPages())if(!page.node.Contents())throw Error('Empty page');
};

module.exports.archivedPages = async function archivedPages(file) {
  const pdf = await PDFDocument.load(await file.bytes());
  return pdf.getPages().map(page => {
    const images = page.node.Resources().lookup(PDFName.of('XObject'));
    const image = images.lookup(images.keys()[0]);
    if (String(image.dict.get(PDFName.of('Filter'))) !== '/DCTDecode') throw Error('Not a scan');
    const bytes = image.getContents();
    const ink = page.node.get(PDFName.of('PaperInk'));
    const protectedBoxes = ink ? JSON.parse(ink.decodeText()) : [];
    if (!Array.isArray(protectedBoxes) || !protectedBoxes.every(box =>
      Array.isArray(box) && box.length===4 && box.every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
      box[2]>box[0] && box[3]>box[1])) throw Error('Invalid signature bounds');
    return { bytes: () => bytes, base64: () => encodeToBase64(bytes), protectedBoxes };
  });
};
