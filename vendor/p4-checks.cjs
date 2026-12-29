// Additional checks use the same two readers. Only retain evidence for the current page.
module.exports=function checks(enabled,automatic){
 const stats=window.p3stats;
 Object.assign(stats,{fieldChecks:0,fieldFlags:0,wordChecks:0,englishChanges:0,hanChecks:0,hanChanges:0});
 const han=/[\u3400-\u9fff]/,digits=/[0-9０-９]/;
 function lex(s){
  if(s.length<4)return false;
  const term=s.toLowerCase();
  let lo=1,hi=english.length;
  while(lo<hi){
   const mid=(lo+hi)>>1,begin=english.lastIndexOf('\n',mid-1)+1;
   const end=english.indexOf('\n',mid),word=english.slice(begin,end);
   if(word===term)return true;
   if(word<term)lo=end+1;
   else hi=begin;
  }
  return false;
 }
 const memo=new WeakMap();
 // Replace only an evidenced span. Keep offsets for the proof strip and undo.
 function change(line,at,old,next,reason){
  if(!next||old===next||!line.text.startsWith(old,at))return false;
  const end=at+old.length,d=next.length-old.length;
  const cuts=line.stops;
  if(cuts&&cuts.length!==line.text.length-1)return false;
  const left=cuts?.[at-1]??(at?10000*at/line.text.length:0);
  const right=cuts?.[end-1]??(end===line.text.length?10000:10000*end/line.text.length);
  const position=(left+right)/20000;
  const overlap=p=>p.at<end&&p.at+(p.char?.length||1)>at;
  if(!automatic){
   if(!line.hints.some(overlap))line.hints.push({at,char:old,choices:[next],likely:[],position,score:.59,reason});
   return false;
  }
  if(line.hints.some(p=>p.reason==='初读'&&overlap(p)))return false;
  if(d&&cuts){
   const edges=Array.from({length:next.length-1},(_,i)=>Math.round(left+(right-left)*(i+1)/next.length));
   cuts.splice(at,old.length-1,...edges);
  }
  for(const k of ['pool','hints','extra','suggestions']){
   if(!line[k])continue;
   line[k]=line[k].filter(p=>!overlap(p));
   for(const p of line[k])if(p.at>=end)p.at+=d;
  }
  line.text=line.text.slice(0,at)+next+line.text.slice(end);
  line.hints.push({at,char:next,choices:[old],likely:[],reason:'初读',position,score:.7,check:true});
  line.hints.sort((a,b)=>a.at-b.at);
  return true;
 }
 const amounts=/[¥￥$€£%％]|人民币|金额|合计|总计|单价|[0-9０-９][.．,，0-9０-９]*\s*[元块角分]/;
 const dates=/日期|[0-9０-９]\s*[年月日]|[0-9]{1,4}[-./][0-9]{1,2}[-./][0-9]{1,4}/;
 const fields=s=>(s.normalize('NFKC').match(/\d+(?:[.,:/-]\d+)*%?/g)||[]).join('|');
 function flag(line,pattern,reason){
  const m=pattern.exec(line.text);
  if(!m)return;
  const at=m.index,char=m[0];
  const pos=((line.stops?.[at-1]??10000*at/line.text.length)+(line.stops?.[at+char.length-1]??10000*(at+char.length)/line.text.length))/20000;
  line.hints.push({at,char,position:pos,score:.45,choices:[],likely:[],protect:true,reason});
  stats.fieldFlags++;
 }
 async function numeric(line,region,votes){
  const weakDigit=s=>/\d[^\s,，。!?！？]/.test(s);
  const t=line.text,field=fields(t),amount=amounts.test(t),date=dates.test(t);
  let a=votes.small,b=votes.ink;
  const num=/[¥￥$€£]?[0-9０-９]+(?:[.,:/，．-][0-9０-９]+)*[%％]?/;
  const reason=amount?'核对金额':date?'核对日期':'核对数字';
  if(!a&&stats.fieldChecks<4&&(weakDigit(t)||amount||date)){
   stats.fieldChecks++;
   a=await recognize(region);
  }
  const conflict=a&&b&&fields(a.text)!==fields(b.text);
  const weak=line.hints.some(p=>digits.test(p.char)||p.check)||/[0-9][OoIl][0-9]/.test(t);
  if(!amount&&!date&&b&&a&&line===a&&b.mean>.91&&hanCount(b.text)>=10&&
      hanCount(b.text)>=hanCount(t)&&wordScore(b.text)>wordScore(t)&&
      !/[a-zA-Z]/.test(b.text)&&!b.text.match(protectedText)){
   // Don't discard the entire handwritten sentence because of a leading
   // line number. Confirm the first characters independently before trimming.
   if(!field&&/^\d{1,3}[\u3400-\u9fff]/.test(b.text)&&!/\d/.test(b.text.slice(3))){
    const start=b.text.search(han);
    if(t.startsWith(b.text.slice(start,start+2))&&b.stops?.length===b.text.length-1&&stats.fieldChecks<8){
     stats.fieldChecks++;
     const vote=await recognize(region,recognizer,1.16,true);
     if(!fields(vote.text)&&vote.text.includes(t[1])&&automatic){
      change(b,0,b.text.slice(0,start+1),t[0],reason);
      return b;
     }
    }
   }
   if(!conflict&&field&&!amount&&!date&&b.mean>a.mean+.035&&b.text.replace(/\D/g,'')===t.replace(/\D/g,''))return b;
  }
  if((conflict&&field&&hanCount(t)>2||weak&&(date||amount)||field&&line.mean<.7)&&stats.fieldChecks<4){
   stats.fieldChecks++;
   const vote=await recognize(region,recognizer,1.19,true);
   // A borderline detection would be discarded. Keep a corroborated
   // stronger reading with the same Han label and two matching values.
   if(line.mean<.68&&vote.mean>.69&&field.split('|').length>=2&&fields(vote.text).split('|').slice(0,2).join('|')===field.split('|').slice(0,2).join('|')&&
      [...t].filter(ch=>han.test(ch)&&vote.text.includes(ch)).length>=2){
    flag(vote,num,reason);return vote;
   }
   const peer=line===b?a:b;
   if(conflict&&peer?.mean>=.75&&field&&!field.includes('|')&&!amount&&!date&&
      !peer.text.match(protectedText)&&peer.stops?.length===peer.text.length-1){
    const x=t.match(num),y=peer.text.match(num);
    if(x&&y&&y[0].length>x[0].length&&y[0].endsWith(x[0])&&
       !fields(peer.text).includes('|')&&x.index&&y.index&&
       t[x.index-1]===peer.text[y.index-1]&&han.test(t[x.index-1])){
     const start=Math.max(0,y.index-3),end=y.index+y[0].length+3;
     const left=Math.floor((peer.stops[start-1]||0)*region.img.width/10000);
     const right=Math.ceil((peer.stops[end-1]||10000)*region.img.width/10000);
     const strip=lineCrop(region.img,left,right);
     const proof=await readHand({img:strip},Infinity);
     const unit=peer.text[y.index+y[0].length],tail=t.slice(x.index+x[0].length);
     if(proof.mean>.73&&fields(proof.text)===fields(peer.text)){
      const suffix=/^[个次件张本条项人份支台]$/.test(unit)&&tail&&peer.text[y.index+y[0].length+1]===tail[0]&&proof.text.includes(y[0]+unit)?unit:'';
      change(line,x.index,x[0],y[0]+suffix,reason);
     }
    }
   }
   if(fields(vote.text)!==field||conflict||weak)flag(line,num,reason);
  }else if(conflict||weak||amount||date)flag(line,num,reason);
  return line;
 }
 function oneEdit(x,y){
  if(Math.abs(x.length-y.length)>1)return false;
  let i=0;
  while(i<x.length&&x[i]===y[i])i++;
  return x.slice(i+Number(x.length>=y.length))===y.slice(i+Number(y.length>=x.length));
 }
 async function latin(line,region,votes){
  // Never spell-correct a name, code, or ordinary English sentence.
  const m=/^([a-z]{4,22})(?=[^a-z]|$)/.exec(line.text);
  if(!m||lex(m[1]))return;
  const first=m[1],rest=line.text.slice(first.length);
  const tag=/^([a-z]{4,})(adj|adv|vi|vt|prep|conj|pron|[nva])$/.exec(first);
  if(tag&&lex(tag[1])&&/^[.．。]?\s*[\u3400-\u9fff]/.test(rest)){
   if(change(line,0,first,tag[1]+' '+tag[2],'核对分词'))stats.englishChanges++;
   return;
  }
  const bilingual=han.test(rest)&&(/^\s*(?:[a-z]{1,4}\b|[.．。])/i.test(rest)||rest.search(han)<5);
  if(!bilingual&&!(rest===''&&first.length>=6&&line.hints.length))return;
  const candidates=new Set(),add=s=>{if(s&&s!==first&&lex(s)&&oneEdit(first,s))candidates.add(s)};
  const a=votes.small;
  add(votes.ink?.text.match(/^[a-z]+/i)?.[0].toLowerCase());
  for(const p of a?.runners||[]){
   if(p.at<0||p.at>=first.length||p.p<.05||a.text.slice(0,first.length)!==first)continue;
   add(first.slice(0,p.at)+p.alt.toLowerCase()+first.slice(p.at+1));
  }
  if(candidates.size!==1&&stats.wordChecks<3&&first.length>=5&&first.length<15){
   stats.wordChecks++;
   const r=region.img,end=line.stops?.[first.length-1],w=end?Math.min(r.width,Math.round(end*r.width/10000+r.height*.09)):r.width;
   if(w>r.height*1.2){
    const vote=await recognize({img:w===r.width?r:lineCrop(r,0,w)},recognizer,1.23,true);
    if(vote.mean>.66)add(vote.text.match(/^[a-zA-Z]+/)?.[0].toLowerCase());
   }
  }
  if(candidates.size===1&&change(line,0,first,[...candidates][0],'核对英文'))stats.englishChanges++;
 }
 async function chinese(line,region,votes){
  const t=line.text,n=t.length;
  if(n<2||line.stops?.length!==n-1||line.mean<.68||t.match(protectedText))return;
  const gap=wideGap({...line,suggestions:line.suggestions||[]});
  if(gap!=null)line.checkGap=true;
  let peer=line===votes.ink?votes.small:votes.ink;
  if(!peer&&line===votes.ink&&stats.hanChecks<2&&
     (gap!=null||line.pool.some(p=>p.score<.47&&p.choices.some(([ch,v])=>v>.08&&known(t[p.at-1]+ch))))){
   stats.hanChecks++;
   peer=await recognize(region);
   if(peer.mean>=.76&&hanCount(peer.text)>=3&&!digits.test(peer.text)&&!/[a-z]{2}/i.test(peer.text)){
    keepPeer(line,peer);
    line.suggestions=compareReadings(line,peer);
   }
  }
  if(peer?.mean>.72&&!digits.test(peer.text)&&!peer.text.match(protectedText))memo.set(line,{peer,initial:t});
  const heading=/^第[一二三四五六七八九十百]+([\u3400-\u9fff])[.。]?$/.exec(t);
  if(heading&&peer&&t===peer.text){
   const i=t.lastIndexOf(heading[1]),one=line.pool.find(q=>q.at===i),two=peer.pool.find(q=>q.at===i);
   const hit=one?.choices.filter(([c,p])=>/[章回节课页篇部卷题]/.test(c)&&p>=.04&&two?.choices.some(([k,v])=>c===k&&v>=.04));
   if(hit?.length===1&&one.score<.8&&two.score<.8&&change(line,i,t[i],hit[0][0],'核对标题'))stats.hanChanges++;
  }
 }
 async function read(line,region){
  const votes=rawVotes.get(region.box)||{};
  rawVotes.delete(region.box);
  if(!enabled||!line.text||region.img.width<region.img.height)return line;
  try{
   const ink=votes.ink;
   if(line===votes.small&&ink&&ink.mean>.9&&ink.mean>line.mean+.04&&hanCount(ink.text)>10&&
      /[“「《][\u3400-\u9fff]{1,6}[”」》]/.test(ink.text)&&!line.text.match(protectedText)&&
      !/[0-9A-Za-z¥￥]/.test(ink.text+line.text)&&wordScore(ink.text)>wordScore(line.text))return ink;
   if(digits.test(line.text)||amounts.test(line.text)||dates.test(line.text)||votes.ink?.mean>.9&&hanCount(line.text)>=10&&digits.test(votes.ink.text))return await numeric(line,region,votes);
   if(/^[a-z]{4}/.test(line.text)&&!line.text.match(protectedText))await latin(line,region,votes);
   else if(!/[a-zA-Z]/.test(line.text))await chinese(line,region,votes);
  }catch{stats.errors++}
  return line;
 }
 function finish(rows){
  if(!enabled)return;
  const page=rows.flat().map(l=>l.text).join('\n');
  let previous;
  for(const line of rows.flat()){
   const before=previous;previous=line.text;
   const t=line.text,{peer,initial}=memo.get(line)||{};
   if(t.length<2||t.length!==line.stops?.length+1||/[A-Za-z¥￥%]/.test(t)||t.match(protectedText))continue;
   // One missing glyph needs matching anchors in both reads, a wide slot
   // in the first and either a complete common term or recurrence on this page.
   if(peer&&t===initial&&peer.text.length===t.length+1&&peer.mean>=.86){
    const u=peer.text;
    let j=0;while(j<t.length&&u[j]===t[j])j++;
    const word=u.slice(j-1,j+2);
    if(j>=2&&j<=t.length-2&&t.slice(j)===u.slice(j+1)&&/^[\u3400-\u9fff]{3}$/.test(word)&&
       (known(word)||page.includes(word)||known(word.slice(0,2))&&known(word.slice(1)))&&
       !known(t.slice(j-1,j+1))&&!words.nameAt(t,j)&&!peer.hints.some(h=>h.at===j)&&
       (line.stops[j]-line.stops[j-2])*t.length>23500&&
       !/[不未无否非没]/.test(word[1])&&change(line,j,t[j],u.slice(j,j+2),'疑似漏字')){
     stats.hanChanges++;continue;
    }
   }
   // Keep proposals tied to the visual top-k, including similar characters in
   // a repeated word even if the rest of the paragraph differs.
   for(const p of [...line.pool].reverse()){
    const i=p.at;
    if(p.score>=.95||/[0-9０-９]/.test(t.slice(Math.max(0,i-1),i+2))||!t[i]||t[i]!==line.text[i]||words.nameAt(t,i)||/[不未无否非没]/.test(t[i]))continue;
    const left=t[i-1]||(t.length>6&&before?.length>6?before.at(-1):''),right=t[i+1]||'';
    const options=p.choices.filter(([c,v])=>{
     if(v<.014||/[不未无否非没]/.test(c))return false;
     const context=[left+c,c+right].filter(x=>x.length===2&&known(x));
     if(v>.1&&p.score<.8){
      for(let j=Math.max(i-3,0);j<=i&&j+4<=t.length;j++){
       const raw=t.slice(j,j+4),term=t.slice(j,i)+c+t.slice(i+1,j+4);
       if(!known(raw)&&known(term)&&/^[\u3400-\u9fff]{4}$/.test(term))return true;
      }
     }
     if(!context.length)return false;
     const repeated=context.some(x=>page.includes(x));
     const agreed=peer&&t===initial&&peer.text.includes(left+c+right);
     const existing=[left+t[i],t[i]+right].some(x=>x.length===2&&known(x));
     if(existing)return repeated&&((agreed&&v>.12)||(v>.08&&p.score<.75&&context.some(x=>page.split(x).length>=3)));
     return (repeated&&(v>.055||agreed||context.some(x=>page.split(x).length>=3)))||
            (agreed&&v>.07&&p.score<.7);
    });
    if(options.length===1&&change(line,i,t[i],options[0][0],'核对字形'))stats.hanChanges++;
   }
  }
 }
 return {read,finish};
};
