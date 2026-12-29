/* global el, area, canvas, updateStatus, modify, draw, message, writing, reveal, focusText, strip, setScanRows, scanRows, differences, figures, addScannedFigure, photosForArt, artStatus */
// Local photos stay inside the browser. The invitation page supplies mobile controls.
(() => {
  const trial=window.scanTrial;
  if (!trial && matchMedia('(max-width:840px)').matches) return;
  const choose = document.createElement('input');
  choose.type = 'file';
  choose.multiple = true;
  choose.accept = 'image/jpeg,image/png,image/webp';
  choose.hidden = true;
  const button = document.createElement('button');
  button.className = 'link';
  button.textContent = '识别图片';
  button.title = '本机识别 JPG、PNG、WebP，多张图片按页追加';
  el('open').before(button,choose);
  const scan = document.createElement('button');
  scan.className = 'link';
  scan.textContent = '扫描调整';
  scan.title = '选择一张照片，裁边、旋转、调节笔迹。也可拖入图片';
  const photo = choose.cloneNode();
  photo.multiple = false;
  button.before(scan,photo);
  const offline = el('offlineOcr');
  const empty = document.createElement('div');
  empty.className='empty';
  empty.style.cssText='inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:14px;min-height:320px';
  empty.innerHTML=`
    <svg aria-hidden="true" viewBox="0 0 156 136" style="width:142px;margin-bottom:20px">
      <rect x="45" y="10" width="83" height="108" rx="9" fill="#a8c5ff" transform="rotate(10 86 64)"/>
      <path d="M47 12h49l23 23v80q0 9-9 9H47q-9 0-9-9V21q0-9 9-9" fill="#fff" stroke="#cbd9f6"/>
      <path d="M96 12v16q0 7 7 7h16" fill="#d1e4ff"/>
      <rect x="53" y="36" width="34" height="7" rx="3.5" fill="#1954ed"/>
      <path d="M55 56h47M55 67h47M55 78h47M55 89h47M55 100h27" fill="none" stroke="#aec2e8" stroke-width="4" stroke-linecap="round"/>
      <path d="M23 48V37q0-6 6-6h10m79 0h10q6 0 6 6v11M23 86v10q0 6 6 6h10m79 0h10q6 0 6-6V86" fill="none" stroke="#326eff" stroke-linecap="round" stroke-width="4"/>
      <path d="M17 67h122" stroke="#20bfe9" stroke-width="4" stroke-linecap="round"/>
    </svg>
    <strong style="color:var(--ink);font-size:22px">拖入照片，生成可编辑文稿</strong>
    <p style="font-size:14px;margin:6px 0 22px">单张可先裁边、去阴影，多张按顺序识别并分页</p>
    <div class="bar"><button class="primary" style="padding:0 22px">选择照片</button><button class="link">试用样张</button></div>
    <small style="margin-top:18px;font-size:12px">在本机处理　·　JPG、PNG、WebP</small>`;
  const [selectPhotos,sample]=empty.querySelectorAll('button');
  const headline=empty.querySelector('strong'),caption=empty.querySelector('p');
  const icon=empty.querySelector('svg'),detail=empty.querySelector('small');
  const startText=headline.textContent,help=caption.textContent,formats=detail.textContent;
  const preview=document.createElement('div');
  preview.hidden=true;
  preview.style.cssText='position:relative;flex:none;background:white;margin-bottom:20px;box-shadow:0 4px 20px #172f5420';
  preview.innerHTML='<img alt="当前识别页" style="width:100%;display:block"><i style="position:absolute;border:2px solid #1954ed;background:#1954ed1a;border-radius:3px"></i>';
  const [sheet,marker]=preview.children;
  empty.prepend(preview);
  function showProgress({preview:thumb,region,snippet,checking,context}){
    if (!empty.isConnected) return;
    if (thumb) {
      sheet.src=thumb.uri;
      const ratio=Math.min(8,thumb.ratio);
      preview.style.width='min(84%,620px,calc(max(60px,100dvh - 386px) * '+ratio+'))';
      icon.style.display='none';
      preview.hidden=false;
      detail.textContent='正在本机处理';
    }
    if(preview.hidden)return;
    headline.textContent=context?'正在结合上下文':checking?'正在复核笔画':'正在提取文字';
    if(region){
      const [left,top,right,bottom]=region;
      Object.assign(marker.style,{left:left*100+'%',top:top*100+'%',width:(right-left)*100+'%',height:(bottom-top)*100+'%'});
    }
    marker.hidden=!region;
    if(snippet){
      detail.style.cssText='margin-top:18px;font-size:15px;max-width:88%;white-space:nowrap;text-overflow:ellipsis;overflow:hidden';
      detail.textContent=snippet;
    }
  }
  const pick=choose.cloneNode();
  selectPhotos.onclick=()=>frame?button.click():pick.click();
  pick.onchange=()=>{importPhotos(Array.from(pick.files));pick.value=''};
  sample.hidden=!offline;
  sample.onclick=()=>adjust(new File([jpegBytes(el('samplePhoto').textContent)],'扫描喵测试页.jpg',{type:'image/jpeg'}));
  canvas.emptyView=empty;
  canvas.querySelector('.empty')?.replaceWith(empty);
  const proof = document.createElement('div');
  proof.id = 'proof';
  proof.hidden = true;
  proof.innerHTML = '<div style="display:flex;align-items:center"><span class="muted"></span><span class="spacer"></span><button class="link">下一处</button><button aria-label="关闭原文对照">×</button></div><div style="overflow:auto;margin-bottom:12px;background:white"><img height="60" alt="扫描原行" style="display:block"></div>';
  area.before(proof);
  const choices = document.createElement('div');
  choices.className = 'bar';
  const controls = document.createElement('div');
  controls.className='bar';
  controls.style.marginBottom = '8px';
  const list = document.createElement('button');
  list.className='link';
  list.style.marginLeft='auto';
  list.textContent='词语校对';
  list.onclick=()=>reviewWords();
  const original=document.createElement('button');
  original.className='link';
  original.hidden=true;
  original.onclick=()=>reviewWords(null,false,true);
  const mode=document.createElement('label');
  mode.className='label';
  mode.title='取消勾选后，新识别的文字保留初读，校对时只给建议';
  const automatic=document.createElement('input');
  automatic.type='checkbox';
  automatic.checked=true;
  mode.append(automatic,'AI 自动改字');
  el('numbers').parentElement.after(mode);
  el('jump').before(original);
  const pair = document.createElement('button');
  pair.className='link';
  pair.textContent='汉字对照';
  controls.style.flexWrap='wrap';
  controls.append(choices,list,pair);
  proof.append(controls);
  let frame, timer, index, files, added, omitted, flagged, comparing, originalScan;
  const photos=new Map();
  const regions=[],inspect=el('areas');
  // A signature may be marked after OCR, without touching an existing
  // text row. Never offer its overlapping scan as editable text.
  function protectedFragment(hit){
    return hit.proof?.boxes?.some(([l,t,r,b])=>figures.some(f=>
      f.page===hit.proof.page&&f.kind==='signature'&&f.box&&
      f.box[0]<r&&f.box[2]>l&&f.box[1]<b&&f.box[3]>t));
  }
  // Only look between the original anchors. Repeated text on another
  // page must never mark this area as restored.
  function restored(hit,lines){
    if(!hit.added||!hit.key)return -1;
    const saved=hit.proof&&scanRows?.indexOf(hit.proof);
    if(hit.proof&&saved>=0)return saved;
    const row=scanRows?.indexOf(hit.key),step=hit.after?1:-1;
    if(row>=0)for(let i=row+step;i>=0&&i<lines.length;i+=step){
      if(scanRows[i]?.sourceRow>=0||/^--- (扫描页|分页) ---$/.test(lines[i]))break;
      if(!scanRows[i]&&lines[i]===hit.added)return i;
    }
    return -1;
  }
  function updateAreas(lines){
    inspect.hidden=!regions.length;
    const pending=regions.filter(hit=>!hit.kept&&!protectedFragment(hit)&&restored(hit,lines)<0);
    inspect.textContent=pending.length?'待查 '+pending.length+' ›':'已核对 '+regions.length+' ›';
    return pending[0];
  }
  inspect.onclick=()=>{
    const lines=area.value.split('\n');
    const dialog=document.createElement('dialog');
    dialog.id='areaReview';
    dialog.setAttribute('aria-label','待查区域');
    dialog.innerHTML=`<style>
      #areaReview{background:var(--paper);color:var(--ink);padding:18px 24px;width:min(860px,93vw);border:0;border-radius:22px}
      #areaReview::backdrop{background:#05163266}
      #areaReview .detail{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:center;gap:28px;margin-block:14px}
      #areaReview .map{position:relative;justify-self:center}
      #areaReview img{display:block;max-height:65vh;max-width:100%;background:white;box-shadow:0 4px 18px #0b23421c}
      #areaReview .box{position:absolute;border:2px solid #de6f08;background:#f7972529;border-radius:4px;pointer-events:none}
      #areaReview .dot{position:absolute;width:6px;height:6px;border-radius:50%;background:#e07c19;border:1px solid white;transform:translate(-50%,-50%);pointer-events:none}
      #areaReview canvas{display:block;width:100%;height:auto;margin:12px 0;border-radius:10px;background:white}
      #areaReview p{font-size:15px;line-height:1.65;margin:10px 0 22px}
      #areaReview .fragment{background:var(--soft);padding:14px 16px;border-radius:16px;margin:12px 0}
      #areaReview .fragment label{font-weight:600;font-size:14px;color:var(--blue)}
      #areaReview .fragment input{width:100%;padding:11px;border-radius:10px;background:var(--paper);margin-top:8px;color:var(--ink);font-size:17px;font-weight:400}
      #areaReview .fragment p{font-size:14px;margin-bottom:12px;white-space:pre-line;overflow-wrap:anywhere;max-height:132px;overflow:auto}
      #areaReview .fragment .bar{justify-content:flex-end}
      #areaReview .fragment button:not(.primary){color:var(--blue)}
    </style>
    <div class="bar"><strong>待查区域</strong><span class="muted" aria-live="polite"></span><span class="spacer"></span><button class="link">关闭</button></div>
    <div class="detail"><div class="map"><img alt="扫描图位置"><div class="box"></div></div>
      <div><b></b><canvas width="860" height="232" aria-label="区域细节"></canvas>
      <p>橙框内的内容未加入正文。若是文字，可在附近补录。符号或阴影可以忽略。</p>
      <div class="fragment" hidden>
        <label><span>疑似重复 · 初读可修改</span><input type="text" autocomplete="off"></label>
        <p></p>
        <div class="bar"><button>保留原文</button><button class="primary">补回一行</button></div>
      </div>
      <div class="bar"><button>上一处</button><button class="primary">定位正文</button><button>下一处</button></div>
      </div></div>`;
    const [close,keep,add,prev,go,next]=dialog.querySelectorAll('button');
    const panel=dialog.querySelector('.fragment'),draft=panel.querySelector('input');
    const context=panel.querySelector('p'),hint=dialog.querySelector('p');
    const ordinary=hint.textContent;
    const photo=dialog.querySelector('img'),box=dialog.querySelector('.box');
    const detail=dialog.querySelector('canvas').getContext('2d');
    let at=0,url,file,nearby=[];
    photo.onclick=e=>{
      const rect=photo.getBoundingClientRect();
      let best=Infinity,chosen=at;
      for(const hit of nearby){
        const d=Math.hypot(hit.x*rect.width+rect.left-e.clientX,hit.y*rect.height+rect.top-e.clientY);
        if(d<best){best=d;chosen=hit.i}
      }
      show(chosen);
    };
    function drawRegion(){
      const {box:[l,t,r,b],turn=0}=regions[at];
      const w=photo.naturalWidth,h=photo.naturalHeight;
      const scale=Math.min((turn%2?160:720)/((r-l)*w),(turn%2?720:160)/((b-t)*h),4);
      const x=-(l+r)*w*scale/2,y=-(t+b)*h*scale/2;
      detail.clearRect(0,0,860,232);
      detail.save();
      detail.translate(430,116);
      detail.rotate(turn*Math.PI/2);
      detail.drawImage(photo,x,y,w*scale,h*scale);
      detail.strokeStyle='#de6f08';detail.lineWidth=4;
      detail.strokeRect(x+l*w*scale-6,y+t*h*scale-6,(r-l)*w*scale+12,(b-t)*h*scale+12);
      detail.restore();
      Object.assign(box.style,{left:'calc('+l*100+'% - 3px)',top:'calc('+t*100+'% - 3px)',
        width:'calc('+(r-l)*100+'% + 6px)',height:'calc('+(b-t)*100+'% + 6px)'});
    }
    let insertAt;
    function checkFragment(){
      const hit=regions[at],row=hit.key?scanRows?.indexOf(hit.key):-1;
      const text=draft.value.trim();
      const saved=restored(hit,lines);
      panel.querySelector('span').textContent=saved>=0?'已补回 · 当前正文':'疑似重复 · 初读可修改';
      draft.readOnly=saved>=0;
      add.hidden=keep.hidden=saved>=0;
      keep.disabled=!!hit.kept;
      keep.textContent=hit.kept?'已保留原文':'保留原文';
      add.disabled=true;
      if(saved>=0){
        draft.value=lines[saved];
        context.textContent='已补回第 '+(saved+1)+' 行，可在正文中修改或撤销。';
        return;
      }
      if(!lines[row]?.trim()){
        context.textContent='找不到附近的正文。请复制初读，对照原图手动补录。';
        return;
      }
      if(!text||/^--- (扫描页|分页) ---$/.test(text)){
        context.textContent='请填写一行正文。';
        return;
      }
      insertAt=row+(hit.after?1:0);
      // Several boxes can point to the same row. Keep their scan order
      // even when the user reviews them in reverse.
      regions.forEach((other,i)=>{
        if(other.key!==hit.key||other.after!==hit.after)return;
        const added=restored(other,lines);
        if(added<0)return;
        if(i<at&&hit.after)insertAt=Math.max(insertAt,added+1);
        if(i>at&&!hit.after)insertAt=Math.min(insertAt,added);
      });
      // Inserting identical neighbours makes line alignment ambiguous.
      if(text===lines[insertAt]?.trim()||text===lines[insertAt-1]?.trim()){
        context.textContent='附近已有相同文字，请核对后保留原文。';
        return;
      }
      const before=scanRows[insertAt-1]?.page===hit.key.page?lines[insertAt-1]:'';
      const after=scanRows[insertAt]?.page===hit.key.page?lines[insertAt]:'';
      context.textContent=[before,'— 补在第 '+(insertAt+1)+' 行 —',after].filter(Boolean).join('\n');
      add.disabled=false;
    }
    draft.oninput=()=>{regions[at].draft=draft.value;checkFragment()};
    keep.onclick=()=>{
      regions[at].kept=true;
      const pending=updateAreas(lines);
      if(pending)show(regions.indexOf(pending));
      else dialog.close();
    };
    add.onclick=()=>{
      const hit=regions[at],text=draft.value.trim();
      if(!scanRows?.includes(hit.key)||add.disabled||protectedFragment(hit))return;
      const pos=lines.slice(0,insertAt).join('\n').length;
      dialog.close();
      hit.added=text;
      hit.kept=false;
      replace(pos,pos,insertAt?'\n'+text:text+'\n');
      if(hit.proof&&!scanRows[insertAt]&&area.value.split('\n')[insertAt]===text){
        scanRows[insertAt]=hit.proof;
        window.locateArea(hit.proof,true);
      }
      message('已补回一行 · 可撤销');
    };
    function show(i){
      at=i;
      const hit=regions[i];
      dialog.querySelector('span').textContent=(i+1)+' / '+regions.length;
      if(file!==hit.file){
        nearby=[];
        dialog.querySelectorAll('.dot').forEach(n=>n.remove());
        regions.forEach((item,i)=>{
          if(item.index!==hit.index)return;
          const [l,t,r,b]=item.box,x=(l+r)/2,y=(t+b)/2;
          const dot=document.createElement('span');
          dot.className='dot';
          Object.assign(dot.style,{left:x*100+'%',top:y*100+'%'});
          box.before(dot);nearby.push({x,y,i,dot});
        });
        photo.style.cursor=nearby.length>1?'crosshair':'default';
        dialog.querySelector('b').textContent='第 '+(hit.index+1)+' 张 · 局部放大'+(nearby.length>1?'　点图切换':'');
      }
      for(const point of nearby)point.dot.hidden=point.i===i;
      prev.hidden=next.hidden=regions.length===1;
      prev.disabled=i===0;
      next.textContent=i+1===regions.length?'完成':'下一处';
      go.textContent=hit.key&&scanRows?.includes(hit.key)?'定位正文':'返回';
      const protectedInk=protectedFragment(hit);
      panel.hidden=protectedInk||typeof hit.fragment!=='string'||!hit.fragment.trim();
      hint.textContent=protectedInk?'这处内容与原迹区域重叠，不提供文字补录。':ordinary;
      hint.hidden=!panel.hidden;
      go.className=panel.hidden?'primary':'link';
      if(!panel.hidden){
        draft.value=hit.draft??hit.fragment;
        checkFragment();
      }
      if(file===hit.file){
        if(photo.complete&&photo.naturalWidth)drawRegion();
        return;
      }
      file=hit.file;
      if(url)URL.revokeObjectURL(url);
      photo.src=url=URL.createObjectURL(file);
    }
    prev.onclick=()=>show(at-1);
    next.onclick=()=>at+1===regions.length?dialog.close():show(at+1);
    close.onclick=()=>dialog.close();
    go.onclick=()=>{
      const {key,after,proof}=regions[at];
      dialog.close();
      if(proof&&scanRows?.includes(proof))window.locateArea(proof,true);
      else if(key&&scanRows?.includes(key))window.locateArea(key,after);
    };
    photo.onload=drawRegion;
    photo.onerror=()=>{dialog.close();message('无法打开扫描图，请重新导入')};
    dialog.onclose=()=>{URL.revokeObjectURL(url);dialog.remove()};
    document.body.append(dialog);dialog.showModal();show(regions.indexOf(updateAreas(lines)||regions[0]));
  };
  function run() {
    inspect.disabled=true;
    scan.disabled = true;
    sample.hidden=true;
    selectPhotos.textContent='取消识别';
    headline.textContent='正在提取文字';
    el('open').disabled = true;
    automatic.disabled=list.disabled=pair.disabled=original.disabled=true;
    button.textContent = '取消识别';
    report('正在加载本机识别包…');
    frame = document.createElement('iframe');
    frame.hidden = true;
    frame.title = '本机图片识别';
    if (trial) trial.start(frame,stop,report);
    else if (offline) frame.srcdoc = JSON.parse(offline.textContent);
    else frame.src = '/assets/vendor/ocr.html?platform=ios';
    document.body.append(frame);
  }
  function stop(note) {
    clearTimeout(timer);
    frame?.remove();
    frame = null;
    files = null;
    originalScan = null;
    comparing = null;
    inspect.disabled=false;
    updateAreas(area.value.split('\n'));
    automatic.disabled=list.disabled=pair.disabled=original.disabled=false;
    showOriginals();
    el('open').disabled = false;
    scan.disabled = false;
    preview.hidden=true;
    sheet.removeAttribute('src');
    icon.style.display='';
    detail.style.cssText='margin-top:18px;font-size:12px';
    detail.textContent=formats;
    headline.textContent=startText;
    caption.textContent=help;
    selectPhotos.textContent='选择照片';
    sample.hidden=!offline;
    button.textContent = '识别图片';
    updateStatus();
    message(note);
    trial?.finish(note);
  }
  function report(note) {
    caption.textContent=note;
    el('state').textContent = note;
    clearTimeout(timer);
    if(trial && !frame)return; // The page handles its own download timeouts.
    trial?.progress(note);
    timer = setTimeout(() => stop('本次识别超时，已加入的文字会保留'),90000);
  }
  async function next() {
    const active = frame;
    report(comparing?(comparing.crop?'正在按裁边范围复核…':'正在用主模型复核…'):'正在识别第 ' + (index+1) + ' / ' + files.length + ' 张');
    const url = URL.createObjectURL(comparing?comparing.file:files[index]);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (active !== frame) return;
      await active.contentWindow.readPage(image,!comparing||!!comparing.crop,false,empty.isConnected,automatic.checked,
        (comparing||originalScan)?.protectedBoxes);
    } catch {
      if (active === frame) stop('图片无法读取，请选择 JPG、PNG 或 WebP');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function hideProof(keepAreas) {
    if (comparing) stop('已取消对照，正文已保留');
    photos.clear();
    if(keepAreas!==true){
      regions.length=0;
      inspect.hidden=true;
    }
    pair.onclick=null;
    pair.hidden=true;
    proof.hidden = true;
    choices.replaceChildren();
    proof.querySelector('img').removeAttribute('src');
    flagged = [];
  }
  proof.querySelectorAll('button')[1].onclick = ()=>hideProof(true);
  window.addEventListener('protectedInk',()=>{hideProof();showOriginals()});
  el('artSheet').addEventListener('close',()=>{if(regions.length)updateAreas(area.value.split('\n'))});
  function characterLabel(value) {
    if (/^\d$/.test(value)) return '数字 ' + value;
    if (/^[A-Za-z]$/.test(value)) return '字母 ' + value;
    return value === '*' ? '星号 *' : value;
  }
  function locatePoint(hit,line) {
    if (line===undefined) return null;
    let point = hit.focus;
    if (point && line.length !== hit.line.length) {
      // Locate the original field after a confirmed insertion. An unrelated edit
      // invalidates the hint. Browser undo automatically restores the old offset.
      const before = hit.line.slice(0,point.at), after = hit.line.slice(point.at);
      if (hit.term && point.choices[0].length>point.char.length &&
          line.includes(point.choices[0]+after.slice(point.char.length))) return null;
      const left=line.startsWith(before+point.char),right=line.endsWith(after);
      // A repeated character can match both positions after an insertion.
      if (left===right) return null;
      if (right) point={...point,at:line.length-after.length};
    }
    return point && line.startsWith(point.char,point.at) ? point : null;
  }
  function replace(start,end,text) {
    // Native undo needs a visible editing host, including in a narrow preview.
    if (!area.clientHeight) writing(true);
    area.focus();
    area.setSelectionRange(start,end);
    if (!document.execCommand('insertText',false,text)) {
      area.setRangeText(text,start,end,'end');
      area.dispatchEvent(new Event('input',{bubbles:true}));
    }
    reveal();
  }
  function comparePhoto(photo) {
    const {page,original,result}=photo;
    const rows=area.value.split('\n');
    const refs=scanRows?.map(ref=>ref?.page===page&&ref.sourceRow>=0?ref:null);
    if (!refs || !result.data) return message('无法对照这一页，正文已保留');
    const changes=differences(rows,refs,original,result).map(({i,p,photo,position})=>({
      row:i,focus:p,uri:refs[i].uri,other:photo.uri,otherX:position,
      position:'第 '+(refs[i].sourceRow+1)+' 行',term:true,line:rows[i]
    }));
    if (!changes.length) return message('未改过且能对齐的行中，没有发现汉字差异');
    reviewWords(changes,photo.crop);
  }
  function reviewWords(changes,crop,initial=false) {
    const lines=area.value.split('\n'),entries=[];
    const dialog=document.createElement('dialog');
    dialog.id='reviewWords';
    dialog.setAttribute('aria-labelledby','reviewTitle');
    dialog.innerHTML=`<style>
        #reviewWords{width:min(940px,94vw);padding:0;color:var(--ink);background:var(--paper);border:0;border-radius:22px;box-shadow:0 20px 60px #0b23422b}
        #reviewWords::backdrop{background:#05163266}
        #reviewWords .bar{padding:14px 24px}
        #reviewWords section{overflow:auto;max-height:60vh;border-block:1px solid var(--line)}
        #reviewWords label{display:grid;grid-template-columns:20px 260px minmax(0,1fr);gap:16px;align-items:center;padding:14px 24px;border-bottom:1px solid var(--line)}
        #reviewWords label:has(:checked){background:var(--soft)}
        #reviewWords label:hover{box-shadow:inset 3px 0 var(--blue)}
        #reviewWords b{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:17px;color:var(--ink);margin-bottom:6px}
        #reviewWords small{margin-left:auto;color:var(--dim);font-size:12px;font-weight:400}
        #reviewWords b input{height:36px;padding:0;text-align:center;font:inherit;color:var(--blue);border:1px solid var(--line);border-radius:7px;background:var(--paper)}
        #reviewWords b input[aria-invalid=true]{border-color:#ca4536}
        #reviewWords label:has(:checked) strong{color:var(--blue)}
        #reviewWords figure{position:relative;overflow:hidden;background:white;border-radius:6px;height:56px}
        #reviewWords img{position:absolute;height:56px;max-width:none}
        #reviewWords i{position:absolute;inset-block:0;width:50px;border:1px solid #228fea;border-radius:7px;background:#299cf01c}
        #reviewWords figcaption{position:absolute;left:1px;bottom:1px;padding:1px 5px;font-size:11px;color:#123955;background:#e3f4ffeb;border-radius:5px}
        @media(max-width:800px){
          #reviewWords .bar{padding:10px 14px;flex-wrap:wrap;gap:6px}
          #reviewWords .bar:first-of-type .muted{order:4;width:100%;font-size:13px}
          #reviewWords label{grid-template-columns:22px minmax(0,1fr) minmax(0,1fr)!important;gap:9px;padding:13px}
          #reviewWords label span{grid-column:2/4;color:var(--dim);font-size:14px}
          #reviewWords figure:first-of-type{grid-column:2}
          #reviewWords figure:only-of-type{grid-column:2/4}
          #reviewWords .bar button{padding-inline:8px}
          #reviewWords section{max-height:calc(96dvh - 186px)}
          #reviewWords b input{font-size:17px}
          #reviewWords .bar:last-child .muted{font-size:12px}
        }
        </style>
      <div class="bar"><strong id="reviewTitle">词语校对</strong><span class="spacer"></span><button class="link">全选</button></div>
      <section></section>
      <div class="bar"><span class="muted spacer" role="status"></span><button>取消</button><button class="primary">应用所选</button></div>`;
    const [all,cancel,apply]=dialog.querySelectorAll('button');
    const status=dialog.querySelector('[role=status]');
    const body=dialog.querySelector('section');
    if (changes||initial) {
      dialog.querySelector('strong').textContent=initial?'初读对照':'汉字对照';
      const note=document.createElement('span');
      note.className='muted';
      note.textContent=initial?'左侧是复核后的正文，右侧是初读。勾选想还原的地方。':
        (crop?'左图为整图，右图为裁边后的原色。':'左侧为首次识别，右侧仅用主模型复核。')+'两版都可能有误，请核对后勾选或手改。';
      if(initial)apply.textContent='还原所选';
      all.before(note);
    }
    for(const hit of initial ? originals : changes||flagged){
      if (!initial && !hit.term) continue;
      const row=lines[hit.row],p=locatePoint(hit,row);
      if (!p) continue;
      const label=document.createElement('label');
      label.innerHTML='<input type="checkbox"><span><b></b></span><figure><img alt="扫描原行"><i></i></figure>';
      const check=label.querySelector('input'),image=label.querySelector('img');
      label.querySelector('b').textContent=p.char+' → ';
      const edit=document.createElement('input');
      edit.value=p.choices[0];
      const size=edit.value.length;
      const inserted=initial&&p.char.length>size;
      edit.style.width=(24+18*size)+'px';
      edit.setAttribute('aria-label',(initial?'初读':'手改')+hit.position+'的'+p.char);
      edit.title=initial?'初次识别的字':'输入 '+size+' 个汉字';
      const position=document.createElement('small');
      const describe=()=>{
        const reason=edit.value!==p.choices[0]?'手改':inserted?'自动补字':p.reason;
        position.textContent=[reason,hit.position].filter(Boolean).join(' · ');
        check.setAttribute('aria-label',hit.position+'，'+p.char+'改为'+edit.value);
      };
      describe();
      edit.onfocus=()=>edit.select();
      edit.oninput=()=>{
        const valid=edit.value.length===size && /^[\u3400-\u9fff]+$/.test(edit.value);
        edit.setAttribute('aria-invalid',!valid);
        edit.setCustomValidity(valid?'':edit.title);
        check.disabled=edit.value===p.char;
        check.checked=!check.disabled;
        describe();
        count();
      };
      if (initial) {
        const value=document.createElement('span');
        value.textContent=edit.value;
        value.style.color='var(--blue)';
        label.querySelector('b').append(value,position);
      } else label.querySelector('b').append(edit,position);
      const context=document.createElement('strong');
      const end=p.at+p.char.length;
      label.querySelector('span').append(row.slice(Math.max(0,p.at-6),p.at),context,row.slice(end,end+6));
      function show(img,uri,position) {
        img.onload=()=>{
          const x=img.width*position,left=Math.max(0,Math.min(img.width-img.parentElement.clientWidth,x-img.parentElement.clientWidth/2));
          img.style.left=-left+'px';
          const width=changes||inserted||sample?26:50;
          img.nextElementSibling.style.left=Math.max(0,x-width/2-left)+'px';
          img.nextElementSibling.style.width=width+'px';
        };
        img.src=uri;
      }
      // Compare a word with unedited handwriting on this page only.
      const source=!initial&&!changes&&size>1&&photos.get(hit.key?.page)?.original;
      const sample=source&&scanRows.find((r,j)=>j!==hit.row&&r?.uri&&r.page===hit.key.page&&
        r.sourceRow>=0&&r.boxes?.length===1&&lines[j]===source[r.sourceRow]&&
        lines[j]?.includes(edit.value)&&r.stops?.[0]?.length+1===Array.from(lines[j]).length);
      if (changes||sample) {
        label.style.gridTemplateColumns='20px 246px 1fr 1fr';
        const second=image.parentElement.cloneNode(true);
        label.append(second);
        if (sample) {
          const text=source[sample.sourceRow],edges=sample.stops[0];
          const offset=size===p.char.length?[...p.char].findIndex((c,i)=>c!==edit.value[i]):0;
          const at=Array.from(text.slice(0,text.indexOf(edit.value))).length+Math.max(0,offset);
          const x=((edges[at-1]??0)+(edges[at]??10000))/20000;
          const caption=document.createElement('figcaption');
          caption.textContent='参照第 '+(sample.sourceRow+1)+' 行';
          second.append(caption);
          second.firstChild.alt=caption.textContent+'的「'+edit.value+'」';
          show(second.firstChild,sample.uri,x);
          edit.addEventListener('input',()=>{second.hidden=edit.value!==p.choices[0]});
        } else {
          second.firstChild.alt=crop?'裁边后的原色':'主模型复核';
          show(second.firstChild,hit.other,hit.otherX);
        }
      }
      show(image,hit.uri,p.x);
      // Display insertions first without reordering the edits applied to text.
      if (inserted) body.insertBefore(label,body.querySelector('label:not([data-inserted])'));
      else body.append(label);
      if (inserted) label.dataset.inserted='';
      entries.push({check,row:hit.row,p,edit,context,label});
    }
    if (!entries.length) return message(initial?'没有可以还原的初读':'已经没有可应用的词语建议');
    const selected=()=>entries.filter(t=>t.check.checked);
    const full=()=>entries.every(t=>t.check.checked||t.check.disabled);
    let onlyChecked=false;
    const filter=document.createElement('button');
    filter.className='link';
    cancel.before(filter);
    filter.onclick=()=>{
      onlyChecked=!onlyChecked;
      count();
      body.scrollTop=0;
    };
    const supported=changes||initial?[]:entries.filter(t=>t.p.supported);
    const pending=()=>supported.filter(t=>!t.check.checked && t.edit.value===t.p.choices[0]);
    const pick=document.createElement('button');
    if (!changes&&!initial) {
      const note=document.createElement('span');
      note.className='muted';
      note.textContent=supported.length?'只批量勾选同页或复读一致的建议。其余请逐个核对。':'以下是推测，请逐个核对。点蓝字可手改。';
      pick.hidden=!supported.length;
      pick.className='link';
      pick.onclick=()=>{
        pending().forEach(t=>t.check.checked=true);
        count();
      };
      all.before(note,pick);
    }
    function count(){
      const preview=lines.slice();
      for(const item of entries){
        const {check,p,edit,row}=item;
        const line=preview[row],at=p.at+line.length-lines[row].length;
        const word=check.checked&&edit.validity.valid?edit.value:p.char;
        item.at=at;item.word=word;
        preview[row]=line.slice(0,at)+word+line.slice(at+p.char.length);
      }
      for(const {context,row,at,word} of entries){
        if(context.textContent!==word)context.textContent=word;
        context.previousSibling.data=preview[row].slice(Math.max(0,at-6),at);
        context.nextSibling.data=preview[row].slice(at+word.length,at+word.length+6);
      }
      const n=selected().length;
      if(!n)onlyChecked=false;
      filter.hidden=!n||(!onlyChecked&&n===entries.length);
      filter.textContent=onlyChecked?'显示全部':'只看已选';
      filter.setAttribute('aria-pressed',String(onlyChecked));
      for(const t of entries)t.label.hidden=onlyChecked&&!t.check.checked;
      const left=pending().length;
      pick.disabled=!left||onlyChecked;
      pick.textContent=left?'勾选 '+left+' 处':'已勾选';
      all.textContent=!initial||full()||onlyChecked?'清空':'全选';
      all.disabled=!initial&&!n;
      const invalid=selected().find(t=>!t.edit.validity.valid);
      apply.disabled=!n||!!invalid;
      status.textContent=invalid?'请'+invalid.edit.title:'已选 '+n+' / '+entries.length+' 处';
    }
    // Text fields already update on input. Replacing a button's label again on
    // blur can cancel the click that moved focus to it in WebKit.
    body.onchange=e=>{if(e.target.type==='checkbox')count()};
    all.onclick=()=>{
      const clear=!initial||full()||onlyChecked;
      entries.forEach(t=>t.check.checked=!clear&&!t.check.disabled);
      count();
    };
    cancel.onclick=()=>dialog.close();
    apply.onclick=()=>{
      const edits=selected();
      const first=edits[0].row,last=edits.at(-1).row;
      const start=lines.slice(0,first).reduce((n,s)=>n+s.length+1,0);
      const end=start+lines.slice(first,last+1).join('\n').length;
      for(const {row,p,edit} of edits.reverse()){
        const s=lines[row];
        lines[row]=s.slice(0,p.at)+edit.value+s.slice(p.at+p.char.length);
      }
      dialog.close();
      replace(start,end,lines.slice(first,last+1).join('\n'));
      proof.querySelector('span').textContent='已修改 '+edits.length+' 处 · 可撤销';
    };
    const observer=new ResizeObserver(()=>{
      for(const img of body.querySelectorAll('img')) if(img.naturalWidth)img.onload();
    });
    observer.observe(body);
    dialog.onclose=()=>{observer.disconnect();dialog.remove()};
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if ((e.ctrlKey||e.metaKey)&&/^[sp]$/i.test(e.key)) {
        e.preventDefault();
        status.textContent='请先应用或取消校对';
      }
    };
    document.body.append(dialog);
    count();
    dialog.showModal();
  }
  // Keep undoable readings with their scan rows, outside the unresolved queue.
  const readings=new WeakMap();
  let originals=[];
  function showOriginals() {
    const lines=area.value.split('\n');
    originals=[];
    scanRows?.forEach((ref,row)=>{
      for(const hit of readings.get(ref)||[])if(locatePoint(hit,lines[row]))originals.push({...hit,row});
    });
    original.hidden=!originals.length;
    original.textContent='初读对照 '+originals.length;
  }
  let reviewing=0;
  function review(i,select=true) {
    reviewing=i;
    const hit = flagged[i];
    function targetPhoto(){
      const row=area.value.slice(0,area.selectionStart).split('\n').length-1;
      return photos.get(scanRows?.[row]?.page)||photos.values().next().value;
    }
    const photo=hit?photos.get(scanRows?.[hit.row]?.page):targetPhoto();
    if(hit)controls.append(pair);
    else original.after(pair);
    pair.hidden=!photo;
    pair.title=photo?.crop?'对照整图和裁边后的汉字':'在本机仅用主模型复核汉字';
    pair.onclick=()=>{
      const selected=hit?photo:targetPhoto();
      if (frame || !selected) return;
      if (selected.result) return comparePhoto(selected);
      comparing=selected;
      run();
    };
    if(!hit)return;
    proof.hidden = false;
    list.hidden=!flagged.some(entry=>entry.term);
    const lines = area.value.split('\n');
    const target = Math.min(hit.row,lines.length-1);
    const point=locatePoint(hit,lines[target]);
    const instruction=point?.reason==='核对编号'?'核对编号中的 0/O、1/I/l':point?.reason;
    proof.querySelector('span').textContent = (hit.fragment ? '疑似邻行残字，请核对' : point ?
      (instruction?.startsWith('核对')?instruction:'核对')+'「'+point.char+'」' : '需核对') + '　' + (i+1) + ' / ' + flagged.length;
    const image = proof.querySelector('img');
    image.onload = () => {
      image.parentElement.scrollLeft = point ? image.width*point.x-image.parentElement.clientWidth/2 : 0;
    };
    image.src = hit.uri;
    const jump = proof.querySelector('button');
    jump.onclick = () => review((i+1)%flagged.length);
    const offset = lines.slice(0,target).reduce((n,s)=>n+s.length+1,point?.at||0);
    choices.replaceChildren();
    if (point?.choices?.length) {
      const show = document.createElement('button');
      show.className = 'link';
      show.textContent = '查看「' + characterLabel(point.char) + '」的候选字';
      show.onclick = () => {
        choices.textContent = point.reason || '改为';
        for (const ch of point.choices) {
          const pick = document.createElement('button');
          pick.className = 'link';
          pick.style.cssText = 'background:var(--soft);font-size:18px;min-width:44px';
          pick.textContent = characterLabel(ch);
          pick.setAttribute('aria-label','将'+characterLabel(point.char)+'改为'+characterLabel(ch));
          pick.onclick = () => {
            if (!area.value.startsWith(point.char,offset)) return;
            replace(offset,offset+point.char.length,ch);
            proof.querySelector('span').textContent = '已改为「'+characterLabel(ch)+'」 · 可撤销';
          };
          choices.append(pick);
        }
      };
      if(hit.term)show.onclick();
      else choices.append(show);
    }
    if(select){focusText(offset,offset+(hit.fragment?lines[target].length:point?.char.length||0));reveal()}
  }
  area.addEventListener('click',()=>{
    if (proof.hidden || !strip.hidden) return;
    const before = area.value.slice(0,area.selectionStart);
    const row = before.split('\n').length-1,at = before.length-1-before.lastIndexOf('\n');
    const line=area.value.split('\n')[row];
    const index = flagged.findIndex(f => f.row===row && !f.term && locatePoint(f,line)?.at===at);
    if (index>=0) review(index,false);
  });
  let lineCount = 0;
  area.addEventListener('input',e=>{
    choices.replaceChildren();
    const lines=area.value.split('\n');
    if(lineCount!==lines.length){
      lineCount=lines.length;
      if(regions.length&&!frame){
        if(e.inputType==='historyRedo')for(const hit of regions)if(hit.added&&hit.proof){
          const row=restored(hit,lines);
          if(row>=0&&!scanRows[row])scanRows[row]=hit.proof;
        }
        updateAreas(lines);
      }
      if(!proof.hidden){
        // Inserting a reviewed line shifts other suggestions. Reuse only
        // the original row objects that survived the edit or native undo.
        const rows=new Map(scanRows?.map((key,i)=>[key,i]));
        if(flagged.every(hit=>rows.has(hit.key))){
          for(const hit of flagged)hit.row=rows.get(hit.key);
          review(reviewing,false);
        }else hideProof(true);
      }
    }
    showOriginals();
  });
  el('picker').addEventListener('change',()=>{
    hideProof();
    original.hidden=true;
    originals=[];
  });
  window.addEventListener('message',e => {
    if (!frame || e.source !== frame.contentWindow || (!offline && e.origin !== location.origin)) return;
    const m = e.data;
    if (m.type === 'ready') return next();
    if (m.type === 'error') return stop(m.data);
    if (m.type === 'progress') {
      showProgress(m);
      const page=comparing?(comparing.crop?'裁边复核':'主模型复核'):'图片 ' + (index+1) + ' / ' + files.length;
      return report(page + (m.context?'　结合上下文 ':m.checking?'　复核笔画 ':'　文字区域 ') + m.data.join(' / '));
    }
    if (m.type !== 'text') return;
    if (comparing) {
      const photo=comparing;
      if (m.data) photo.result=m;
      stop(m.data?'已完成对照':'未读到可靠文字，已保留正文');
      if (m.data) comparePhoto(photo);
      return;
    }
    const start=regions.length;
    for(const region of m.areas||[])regions.push({...region,index,file:files[index],turn:region.proof?.turn??m.refs[0]?.turn});
    if (m.data || m.standalone?.length) {
      const separator = !area.value.trim()&&!figures.length ? '' : scanRows?.some(Boolean) ? '\n--- 扫描页 ---\n' : '\n--- 分页 ---\n';
      const row = (area.value + separator).split('\n').length - 1;
      const lines = m.data.split('\n');
      if (m.omitted) omitted = true;
      const end = area.value.length;
      area.focus();
      area.setSelectionRange(end,end);
      if (!document.execCommand('insertText',false,separator+m.data)) area.setRangeText(separator+m.data,end,end,'end');
      const rows=Array.from({length:row},(_,i)=>scanRows?.[i]??null);
      const page=rows.reduce((n,r)=>r?Math.max(n,r.page+1):n,photosForArt.size);
      photosForArt.set(page,{file:files[index],turn:m.refs[0]?.turn});
      for(const f of m.standalone||[])figures.push({...f,row,page,keep:true});
      if (typeof differences==='function' && m.refs.some((r,i)=>r.boxes?.length===1&&r.stops?.[0]&&/[\u3400-\u9fff]{4}/.test(lines[i]))) {
        photos.set(page,{...originalScan,file:originalScan?.file||files[index],original:lines,page});
      }
      const pending=[];
      m.refs.forEach((ref,i)=>{
        for(const f of ref.figures||[])addScannedFigure({...f,row:row+i,page});
        const {uri,boxes,stops,terms=[]}=ref;
        const position=(files.length>1?'图 '+(index+1)+' · ':'')+'第 '+(i+1)+' 行';
        const key={uri,boxes,stops,terms,page,sourceRow:i,layout:ref.layout,ink:ref.ink,aspect:ref.aspect,vertical:ref.vertical};
        const hit={row:row+i,uri,line:lines[i],position,key};
        rows.push(key);
        const points=ref.points?.length?ref.points:[ref.focus];
        const initials=points.filter(p=>p?.reason==='初读').map(focus=>({...hit,focus}));
        if(initials.length)readings.set(key,initials);
        for(const focus of terms)flagged.push({...hit,focus,term:true});
        if(!ref.uncertain)return;
        if(ref.fragment)return pending.push({...hit,fragment:true});
        const unresolved=points.filter(p=>p?.reason!=='初读');
        if(!unresolved.length&&ref.focus&&ref.focus.reason!=='初读')unresolved.push(ref.focus);
        for(const focus of unresolved){
          if(terms.some(t=>!focus||t.at<=focus.at&&focus.at<t.at+t.char.length))continue;
          pending.push({...hit,focus});
        }
      });
      flagged.push(...pending);
      regions.slice(start).forEach((region,i)=>{
        if(region.row>=0&&region.row<m.refs.length)region.key=rows[row+region.row];
        if(region.proof?.uri)region.proof={sourceRow:-1-i,...region.proof,page,terms:[]};
      });
      setScanRows(rows);
      modify();draw();writing(false);
      if (!added && !separator) canvas.scrollTop = 0;
      added++;
    } else {
      photosForArt.set(photosForArt.size,{file:files[index],turn:m.standalone?.[0]?.turn});
      artStatus();
    }
    if (++index < files.length) return next();
    const total = files.length;
    stop(added ? '已加入 ' + added + ' / ' + total + ' 张图片的内容' + (omitted ? '，可点「待查」核对原图' : '') : '未读出文字。可点「框选保留」添加原图。');
    lineCount = area.value.split('\n').length;
    review(0);
  });
  button.onclick = () => frame ? stop('已取消，已加入的文字会保留') : choose.click();
  function recognize(images,original) {
    files = images;
    hideProof();
    originalScan=original;
    added = index = 0;
    omitted = false;
    run();
  }
  choose.onchange = () => {
    if (choose.files?.length) recognize(Array.from(choose.files));
    choose.value = '';
  };
  scan.onclick = () => photo.click();
  photo.onchange = () => {
    if (photo.files?.length) adjust(photo.files[0]);
    photo.value = '';
  };
  window.addEventListener('dragover',e=>{
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop',e=>{
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (frame || document.querySelector('dialog[open]')) return;
    importPhotos(Array.from(e.dataTransfer.files));
  });
  function importPhotos(items){
    if (!items.length || items.some(file=>!choose.accept.split(',').includes(file.type))) {
      return message('请拖入 JPG、PNG 或 WebP 图片');
    }
    if (items.length===1) adjust(items[0]);
    else recognize(items);
  }
  function jpegBytes(data){
    return Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  }
  async function adjust(file) {
    const dialog=document.createElement('dialog');
    dialog.style.cssText='padding:0;border:none;border-radius:20px;background:#0b1221;color:white;width:min(880px,96vw);height:min(980px,96vh);max-width:none;max-height:none;overflow:hidden;box-shadow:0 12px 60px #00113655';
    dialog.setAttribute('aria-label','扫描调整');
    dialog.innerHTML='<div style="display:flex;align-items:center;height:54px;padding:0 14px;gap:14px"><button style="color:#a9c8ff">返回</button><b style="font-size:16px">扫描调整</b><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#bdcce3;font-size:13px"></span></div><iframe title="校正扫描页" style="border:0;display:block;width:100%;height:calc(100% - 54px)"></iframe>';
    const view=dialog.querySelector('iframe');
    dialog.querySelector('span').textContent=file.name;
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if ((e.ctrlKey||e.metaKey)&&/^[sp]$/i.test(e.key)) e.preventDefault();
    };
    const loading=document.createElement('p');
    loading.textContent='正在加载扫描工具…';
    loading.style.cssText='position:absolute;inset:44% 0 auto;text-align:center;color:#dbedff;pointer-events:none';
    dialog.append(loading);
    let timeout;
    const ready=new Promise((resolve,reject)=>{
      view.onload=resolve;
      view.onerror=reject;
      dialog.onclose=()=>{dialog.remove();resolve()};
      if (trial) timeout=setTimeout(reject,60000);
    });
    if (offline) view.srcdoc=JSON.parse(el('offlineScan').textContent);
    else view.src=trial?'scan.html':'/scan.html';
    document.body.append(dialog);
    dialog.showModal();
    const url=URL.createObjectURL(file);
    function failed(){
      if (!dialog.open) return;
      dialog.close();
      const note='图片未能打开，请检查网络或换一张 JPG、PNG 或 WebP';
      if (trial) trial.error(note);
      else message(note);
    }
    try {
      const img=new Image();
      img.src=url;
      await Promise.all([img.decode(),ready]);
      if (!dialog.open) return;
      const surface=document.createElement('canvas'),ctx=surface.getContext('2d');
      const scale=Math.min(1,2400/Math.max(img.width,img.height));
      surface.width=Math.max(1,Math.round(img.width*scale));
      surface.height=Math.max(1,Math.round(img.height*scale));
      ctx.fillStyle='#fff';
      ctx.fillRect(0,0,surface.width,surface.height);
      ctx.drawImage(img,0,0,surface.width,surface.height);
      const app=view.contentWindow;
      const download=app.document.getElementById('next');
      download.textContent='下载图片';
      download.setAttribute('aria-label','下载图片');
      app.ReactNativeWebView={postMessage(payload){
        if (!dialog.open) return;
        const {type,data,another,adjustments}=JSON.parse(payload);
        if (type==='failed') return failed();
        if (type!=='page') return;
        if (another) {
          const result=new File([jpegBytes(data)],file.name.replace(/\.[^.]+$/,'')+'-扫描.jpg',{type:'image/jpeg'});
          const link=document.createElement('a');
          link.download=result.name;link.href=URL.createObjectURL(result);link.click();
          setTimeout(()=>URL.revokeObjectURL(link.href),30000);
          download.disabled=app.document.getElementById('save').disabled=false;
          return;
        }
        const {protectedBoxes,rotation,fullFrame,autoCrop}=adjustments;
        const whole=!rotation&&!protectedBoxes?.length;
        if(whole&&fullFrame){dialog.close();recognize([file]);return}
        function start(original){
          if (!dialog.open) return;
          if(!original)return failed();
          dialog.close();
          if(whole&&autoCrop)recognize([file],{file:original,crop:true});
          else recognize([original],{protectedBoxes});
        }
        // Geometry only. The download above is the sole filtered output.
        app.render(true);
        app.document.getElementById('preview').toBlob(start,'image/jpeg',.93);
      }};
      await app.loadPhoto(surface.toDataURL('image/jpeg',.96).split(',')[1],'提取文字',null,true);
    } catch {failed()}
    finally {clearTimeout(timeout);loading.remove();URL.revokeObjectURL(url)}
  }
  trial?.init({adjust,button,scan,mode});
})();
