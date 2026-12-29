// Embedded by build-ocr. Keep the vocabulary in contiguous blocks on the phone.
module.exports = function language(buffer, ort, unpack, options) {
 const data=new Uint16Array(buffer),blocks=[];
 for(let a=0;a<data.length;){
  const n=data[a++],size=data[a++]+65536*data[a++];
  blocks[n]={start:a,size};
  a+=size*(n+1);
 }
 function lookup(term){
  const n=term.length,block=blocks[n];
  if(!block)return 0;
  let lo=0,hi=block.size;
  while(lo<hi){
   const mid=(lo+hi)>>>1,start=block.start+mid*(n+1);
   let delta=0;
   for(let k=0;k<n&&!delta;k++)delta=data[start+k]-term.charCodeAt(k);
   if(!delta)return data[start+n];
   if(delta<0)lo=mid+1;
   else hi=mid;
  }
  return 0;
 }

 // The same visual hypothesis may complete several terms. Prefer the longest
 // well-attested one, preserving names already present in the source.
 function match(text,at,ch){
  let strength=0,proper=false;
  for(let n=2;n<blocks.length&&n<=text.length;n++){
   for(let start=Math.max(0,at-n+1);start<=at&&start+n<=text.length;start++){
    const tag=lookup(text.slice(start,at)+ch+text.slice(at+1,start+n));
    if(!tag)continue;
    if(tag&64)proper=text.slice(start,start+n);
    strength=Math.max(strength,(tag&15)+6*(n-2));
   }
  }
  return {strength,proper};
 }
 let model,vocab,ids;
 async function predict(text,at){
  if(!model){
   // U+2028 is part of two real tokens. Only LF separates entries.
   vocab=new TextDecoder().decode(await unpack('tokens')).split(/\r?\n/);
   if(vocab[704]!=='中'||vocab[4638]!=='的')throw Error('Unexpected character table');
   ids=new Map(vocab.map((c,i)=>[c,i]));
   model=await ort.InferenceSession.create(await unpack('lm'),options);
  }
  const encode=s=>Array.from(s.replace(/\s/g,'').toLowerCase(),c=>ids.get(c)??100);
  const left=encode(text.slice(Math.max(0,at-24),at));
  const seq=[101,...left,103,...encode(text.slice(at+1,at+25)),102];
  const input_ids=new ort.Tensor('int32',Int32Array.from(seq),[1,seq.length]);
  const mask_index=new ort.Tensor('int32',Int32Array.of(left.length+1),[1]);
  let logits;
  try{
   ({logits}=await model.run({input_ids,mask_index}));
   const scores=logits.data;
   let best=0,sum=0;
   for(let i=1;i<scores.length;i++)if(scores[i]>scores[best])best=i;
   for(const score of scores)sum+=Math.exp(score-scores[best]);
   const probability=c=>Math.exp((scores[ids.get(c)]??-Infinity)-scores[best])/sum;
   return {top:vocab[best],probability};
  }finally{
   input_ids.dispose();
   mask_index.dispose();
   logits?.dispose();
  }
 }
 // A conjunction between two complete words seldom forms a dictionary
 // entry with either neighbour. Keep names and existing terms intact.
 function joins(text,at,ch){
  const frequent=w=>(lookup(w)&48)===48;
  return /^[和与及]$/.test(ch)&&/^[\u3400-\u9fff]$/.test(text[at])&&
   !/[和与及或而的并未非不且无有将需是]/.test(text[at])&&
   at>=2&&at+2<text.length&&frequent(text.slice(at-2,at))&&frequent(text.slice(at+1,at+3))&&
   match(text,at,text[at]).strength<=2;
 }
 // Mask a single uncertain position. The model sees both sides of the line.
 // The original competes on equal terms with OCR alternatives and the LM winner.
 async function review(line,a,page){
  const {text,suggestions}=line,{at,choices,position,score}=a,original=text[at];
  const existing=suggestions.find(t=>at>=t.at&&at<t.at+t.char.length);
  // Two adjacent errors can make each other's context meaningless. Score
  // each character with its proposed partner in place, then check both shapes.
  if(existing?.reason==='双字候选'&&!existing.pair&&existing.at===at){
   const pair=existing.choices[0];
   if(pair.length!==2||!at||at+2>=text.length||match(text,at,original).strength||
      match(text,at+1,text[at+1]).strength)return;
   const candidate=text.slice(0,at)+pair+text.slice(at+2);
   for(let k=0;k<2;k++){
    const {probability}=await predict(candidate,at+k);
    if(probability(pair[k])<Math.max(.05,10*probability(text[at+k]))){
     existing.weak=true;
     return;
    }
   }
   existing.pair=true;
   existing.context={at,pair};
   return;
  }
  if(existing&&(existing.pair||existing.char.length!==existing.choices[0].length||
    [...existing.char].filter((c,i)=>c!==existing.choices[0][i]).length!==1||
    existing.choices[0][at-existing.at]===original))return;
  const old=match(text,at,original);
  if(old.proper||old.strength>=16)return;
  const {probability,top}=await predict(text,at);
  const join=a.join||choices[0]?.[0];
  if(!existing&&joins(text,at,join)){
   const visual=choices.find(c=>c[0]===join)?.[1]||0,lm=probability(join);
   const peer=a.join||a.peer===join;
   if((visual>=.28||peer)&&lm>=(peer ? .005 : .01)&&
      lm>=probability(original)*(peer?25:500)&&(!old.strength||peer)){
    suggestions.push({at,char:original,choices:[join],position,reason:'上下文建议',
     context:{at,ch:join,visual,lm,join:true,peer:!!peer,provisional:true}});
    return;
   }
  }
  if(!choices.length)return;
  if(existing&&!existing.supported){
   const proposed=existing.choices[0][at-existing.at];
   existing.weak=probability(proposed)<.002;
  }
  const alternatives=new Map([[original,score],...choices]);
  // A plausible phrase without any matching strokes must not crowd out a
  // plausible runner-up that the recognizer actually saw on this page.
  if(!existing&&!old.strength&&probability(top)>.1&&/^[\u3400-\u9fff]$/.test(top)&&!alternatives.has(top)&&
     !choices.some(([c,v])=>v>=.04&&probability(c)>=.05))alternatives.set(top,0);
  const ranked=[];
  for(const [ch,visual] of alternatives){
   const lm=probability(ch),{strength}=ch===original?old:match(text,at,ch);
   // Only count matches spanning the disputed position, not repeated letters.
   const sameWord=existing?.reason==='同页用词'&&existing.choices[0][at-existing.at]===ch;
   const repeated=ch!==original&&(sameWord||[1,2,3].some(k=>{
    const start=at-k+1;
    if(start<0||start+3>text.length)return false;
    const word=text.slice(start,at)+ch+text.slice(at+1,start+3);
    return /^[\u3400-\u9fff]{3}$/.test(word)&&page.includes(word);
   }));
   // A language-only echo cannot win below. Do not let it displace
   // a candidate that is visible in the handwriting.
   if(ch!==original&&!visual&&!repeated&&(text[at-1]===ch||text[at+1]===ch))continue;
   const peer=a.peer===ch;
   const rank=Math.log(lm+.00005)+.65*Math.log(visual+.01)+
    Math.min(3,strength*.23)+(repeated?2:0)+(peer?2:0);
   ranked.push({ch,lm,visual,strength,rank,repeated,peer});
  }
  const [best,runner]=ranked.sort((x,y)=>y.rank-x.rank);
  if(!runner)return;
  const {ch,lm,visual,strength,repeated,peer}=best;
  if(ch===original){
   // Retire a weak flag only when the sentence and the photograph agree.
   if(strength&&lm>=.08&&score>=.18&&best.rank-runner.rank>2.3){
    line.hints=line.hints.filter(h=>h.at!==at);
    if(existing)suggestions.splice(suggestions.indexOf(existing),1);
   }
   return;
  }
  // Repeated strokes can be a missed glyph boundary. Never create a doubled
  // character from the language model unless the same word occurs elsewhere.
  if(!repeated&&(text[at-1]===ch||text[at+1]===ch))return;
  if(best.rank-runner.rank<1.35||lm<probability(original)*4||
     (old.strength>=8&&lm<.65)||
     (!strength&&!repeated&&!peer&&lm<.35)||
     (lm<.005&&!repeated&&!(strength>=9&&visual>=.08)&&!(peer&&strength)))return;
  if(!visual&&(!strength||lm<.1))return;
  let p=existing;
  if(existing&&existing.choices[0][at-existing.at]!==ch){
   if(existing.supported||!peer||lm<.05)return;
   suggestions.splice(suggestions.indexOf(existing),1);
   p=null;
  }
  p||={at,char:original,position};
  p.choices=[p.char.slice(0,at-p.at)+ch+p.char.slice(at-p.at+1)];
  p.context={at,ch,visual,lm,repeated,peer,provisional:p!==existing&&!(visual>=.04&&lm>=.05&&strength>=9)};
  if(!old.strength&&strength>=10&&visual>=.025&&lm>=.05&&lm>=1000*probability(original))p.context.strong=true;
  // A dictionary suggestion with little ink and a different LM winner needs corroboration.
  if(visual<.025&&ch!==top&&!peer&&!repeated)p.weak=true;
  if(!p.supported)p.reason='上下文建议';
  if(p!==existing)suggestions.push(p);
 }

 // The shortlist may omit a confident mistake. Revisit an unknown fragment
 // only when an OCR alternative completes a strong phrase, or is independently
 // visible in the other recognizer between the same neighbours.
 function phrase(text,{at,choices}){
  return choices.some(([c,v])=>v>=.04&&match(text,at,c).strength>=(v>=.1?16:18))&&!match(text,at,text[at]).strength;
 }
 function retry(text,{at,choices:[[ch,v]]}){
  return v>=.025&&!match(text,at,text[at]).strength&&match(text,at,ch).strength>=10;
 }
 function recover(line,page){
  const {text,suggestions}=line;
  for(const {at,choices,position,near,peer,score} of line.pool){
   if(!at||at+1>=text.length||match(text,at,text[at]).strength)continue;
   const p=suggestions.find(t=>at>=t.at&&at<t.at+t.char.length);
   // A purely linguistic guess must not displace the secondary reading
   // when a word and a visual alternative both support it.
   if(peer&&p?.context?.provisional&&!p.context.visual&&p.char.length===1&&!p.supported){
    const visual=choices.find(q=>q[0]===peer)?.[1];
    if(visual>=.025&&match(text,at,peer).strength>=(visual>=.2?6:9)){
     p.choices=[peer];
     p.context={at,ch:peer,visual,peer:true,recover:true,lm:0,provisional:true};
    }
   }
   // A three-character term can straddle a year or other protected field.
   // Only the middle glyph is eligible, and only after a separate crop check.
   if(p?.reason==='同页用词'&&!p.context&&p.char.length===3&&p.at+1===at&&score<.6){
    const ch=p.choices[0][1],visual=choices.find(([c])=>c===ch)?.[1];
    if(visual>=.1&&match(text,at,ch).strength>=10)
     p.context={at,ch,visual,repeated:true,lm:0};
   }
   if(p&&(p.context||p.pair||p.supported||p.char.length!==p.choices[0].length))continue;
   // A repeated clause is useful side by side, but a single differing
   // character can be intentional. Never include it in batch approval.
   if(!p&&choices[0]?.[1]>=.2&&at>=3&&at+2<text.length&&
      !suggestions.some(q=>q.at<at+3&&at<q.at+q.char.length)){
    const phrase=text.slice(at-3,at+3),candidate=phrase.slice(0,3)+choices[0][0]+phrase.slice(4);
    if(/^[\u3400-\u9fff]{6}$/.test(phrase)&&page.includes(candidate)&&
       page.indexOf(phrase)===page.lastIndexOf(phrase)&&!match(candidate,3,candidate[3]).proper){
     suggestions.push({at,char:phrase.slice(3),choices:[candidate.slice(3)],position,reason:'同页候选'});
     continue;
    }
   }
   if(!near&&!peer){
    const [ch,visual]=choices[0];
    if(at<2||at+2>=text.length)continue;
    const close=score>=.9&&visual>=.025&&visual<.08&&!match(text,at,ch).proper;
    if(visual<.04&&!close)continue;
    // For a disputed rare word, require exact agreement on the entire
    // five-character crop in two independent readers.
    if(visual>=.2&&p?.weak&&!p.reason&&p.char.length===2&&
       p.choices[0]===p.char.slice(0,at-p.at)+ch+p.char.slice(at-p.at+1)&&match(text,at,ch).strength>=6)
     p.context={at,ch,visual,dual:true};
    // Touching strokes: the normal crop must corroborate the runner-up
    // before a single lightly separated re-read can be used.
    if(!p&&visual<.2&&match(text,at,ch).strength>=11&&
       /^[\u3400-\u9fff]{5}$/.test(text.slice(at-2,at+3)))
     suggestions.push({at,char:text[at],choices:[ch],position,context:{at,ch,split:true,visual,close,provisional:true}});
    // A tighter crop may reveal a runner-up missed by the full line.
    // Ask only about a unique term spelled elsewhere on this page.
    else if(!p&&visual>=.04&&score>=.7&&score<.93&&visual<.2&&!suggestions.some(t=>t.at===at+1)&&
       /^[\u3400-\u9fff]{4}$/.test(text.slice(at-1,at+3))){
     const options=new Set(),right=text[at+1];
     for(let i=page.indexOf(right);i>=0;i=page.indexOf(right,i+1))
      if(i&&page[i-1]!==text[at]&&(lookup(page.slice(i-1,i+1))&48))options.add(page[i-1]);
     if(options.size===1){
      const [alt]=options;
      suggestions.push({at,char:text.slice(at,at+2),choices:[alt+right],position,
       reason:'同页候选',context:{at,ch:alt,echo:true,provisional:true}});
     }
    }
    continue;
   }
   const candidates=choices.filter(([ch,v])=>{
    const word=text[at-1]+ch+text[at+1],strength=match(text,at,ch).strength;
    return v>=.025&&strength>=6&&(near===ch||peer===ch&&page.includes(word));
   });
   if(candidates.length!==1)continue;
   const [ch,visual]=candidates[0];
   if(p&&p.choices[0]!==p.char.slice(0,at-p.at)+ch+p.char.slice(at-p.at+1))continue;
   const item=p||{at,char:text[at],position,choices:[ch],reason:'词典建议'};
   item.context={at,ch,visual,peer:true,recover:true,lm:0,provisional:!p};
   if(!p)suggestions.push(item);
  }
 }

 // A candidate inserted between two poorly explained glyphs must improve
 // predictions for BOTH unchanged neighbours. Never split a known term.
 const protectedGap=/[零一二三四五六七八九十百千万亿年月日元未不无非勿禁止否应须没免莫拒毋别需已是仅除可必得有或限]/;
 function ordinary(word){
  return /^[\u3400-\u9fff]+$/.test(word)&&!protectedGap.test(word)&&!(lookup(word)&64);
 }
 // Re-segment two adjacent, joined words only if the context supports
 // each newly read letter and strongly disfavors its original alternative.
 async function joined(text,at,word,min=.05){
  const next=text.slice(0,at)+word+text.slice(at+word.length);
  for(let i=at;i<at+word.length;i++){
   if(text[i]===next[i])continue;
   const {probability}=await predict(next,i);
   if(probability(next[i])<Math.max(min,8*probability(text[i])))return false;
  }
  return true;
 }
 async function suggestGap(text,at,page){
  const {top,probability}=await predict(text.slice(0,at)+'□'+text.slice(at),at);
  if(!/^[\u3400-\u9fff]$/.test(top)||protectedGap.test(top)||probability(top)<.8||
     text.slice(at-1,at+1).includes(top))return;
  const next=text.slice(0,at)+top+text.slice(at),term=match(next,at,top);
  if(term.proper||term.strength<10)return;
  if(!page.includes(next.slice(at-2,at+3))){
   for(const i of [at-1,at]){
    const before=(await predict(text,i)).probability(text[i]);
    const after=(await predict(next,i+(i>=at?1:0))).probability(text[i]);
    if(after<Math.max(.025,5*before))return;
   }
  }
  return top;
 }
 async function missing(text,at,ch){
  if(protectedGap.test(ch))return false;
  if([at-1,at].some(i=>match(text,i,text[i]).strength))return false;
  const next=text.slice(0,at)+ch+text.slice(at),term=match(next,at,ch);
  if(term.proper||term.strength<8)return false;
  const {top,probability}=await predict(next,at);
  if(probability(ch)<Math.max(.001,.02*probability(top)))return false;
  // A plausible local term must also improve the surrounding sentence.
  const outside=(lookup(ch+text[at])&48)?at+1:at-2;
  for(const i of [at-1,at,outside]){
   const before=(await predict(text,i)).probability(text[i]);
   const after=(await predict(next,i+(i>=at?1:0))).probability(text[i]);
   if(after<Math.max(i===outside ? .005 : .01,5*before))return false;
  }
  return true;
 }

 // Verify at the same position on an independent crop. Allow a damaged edge
 // only with intact neighbours and corroborating evidence in the image.
 function verify(line,p,local,start){
  const {at,ch,visual,lm,repeated,pair,peer}=p.context;
  const norm=s=>s.replace(/[，。,.]/g,' ');
  const src=norm(line.text),read=norm(local.text);
  while(start<at&&src[start]===' '&&read[0]!==' ')start++;
  const j=at-start;
  if(read.length<=j)return false;
  const support=(i,c)=>local.pool.find(q=>q.at===i)?.choices.find(([letter])=>letter===c)?.[1]||0;
  if(pair){
   if(!j||read[j-1]!==src[at-1]||read[j+2]!==src[at+2])return false;
   return [...pair].every((c,k)=>read[j+k]===c||support(j+k,c)>=.08);
  }
  const left=src.slice(start,at),right=src.slice(at+1,at+3);
  const before=read.slice(0,j),after=read.slice(j+1,j+1+right.length);
  const aligned=(!left||left.at(-1)===before.at(-1))&&(!right||right[0]===after[0]);
  if(!aligned&&!(left.length>=2&&left===before)&&!(right.length===2&&right===after)&&
     !(lm>=.5&&visual>.08&&left.length&&before===left&&right[1]===after[1]))return false;
  if(read[j]===ch)return visual>=.015||(lm>=.3&&aligned&&left===before&&right===after);
  if(!visual)return false;
  const other=support(j,ch);
  // Both passes put the same runner-up directly behind the same glyph.
  // Require all neighbours to match and strong support from text or ink.
  if(read[j]===src[at]&&left===before&&right===after&&left.length+right.length>=3&&
     ((lm>=.05&&visual>=.1&&other>=.03)||Math.min(visual,other)>=.18)&&
     line.pool.find(q=>q.at===at)?.choices[0]?.[0]===ch&&
     local.pool.find(q=>q.at===j)?.choices[0]?.[0]===ch)return true;
  if(aligned&&lm>=.9&&visual>=.025&&other>=.025&&read[j]===src[at])return true;
  if(lm>=.05&&visual>=.1&&other>=.08&&
     ((before===left&&left.length===2)||(after===right&&right.length===2)))return true;
  // A weak neighbour may change in a short crop. Require the original
  // neighbour in the crop's alternatives and independent support at the target.
  if(lm>=.15&&visual>=.05&&other>=.05&&read[j]===src[at]&&
     (aligned||(before===left&&right&&support(j+1,right[0])>=.15)||
      (after===right&&left&&support(j-1,left.at(-1))>=.15)))return true;
  if(!aligned)return false;
  if(peer&&visual>=.04&&(lm>=.05||other>=.04))return true;
  if(repeated&&visual>=.015&&other>=.03&&(lm>=.05||other>=.08))return true;
  if(visual>=.06&&other>=.06&&(lm>=.025||repeated||p.reason==='笔画复核'))return true;
  return repeated&&visual>=.025&&lm>=.5&&read[j]===src[at];
 }

 // A list or a multi-column row has little sentence context. Only consider
 // glyphs actually returned by the recognizer, never a free dictionary edit.
 function fixedTerms({text,pool,peerText},page){
  const found=[];
  for(const {at,score,choices,position} of pool){
   if(score>.9||protectedGap.test(text[at]))continue;
   const old=match(text,at,text[at]);
   if(old.proper)continue;
   let best,ambiguous=false;
   for(const [ch,visual] of choices){
    if(visual<.008||protectedGap.test(ch))continue;
    for(let n=4;n>=2;n--)for(let start=Math.max(0,at-n+1);start<=at&&start+n<=text.length;start++){
     const raw=text.slice(start,start+n);
     if(!/^[\u3400-\u9fff]+$/.test(raw)||lookup(raw))continue;
     const word=text.slice(start,at)+ch+text.slice(at+1,start+n),tag=lookup(word);
     if((tag&64)||!(tag&15))continue;
     const peer=peerText?.includes(word);
     const strong=old.strength>=9;
     if(strong&&(n<3||old.strength>=6*(n-2)+9||score>.5))continue;
     if(n===2&&(!peer||!page.includes(word)||!(tag&32)||score>.55||visual<.025))continue;
     if(n>2&&visual<.04&&!peer&&((tag&15)<5||start===at||start+n===at+1))continue;
     if((tag&15)+6*(n-2)<=old.strength)continue;
     if(best&&best.ch!==ch)ambiguous=true;
     if(!best||best.word.length<n)best={at,start,word,ch,visual,score,position,peer,strong};
    }
   }
   if(best&&!ambiguous)found.push(best);
  }
  // Only propose a missing middle glyph if both ends and delimiters align.
  for(const m of text.matchAll(/[（(]([\u3400-\u9fff]{2})[)）]/g)){
   const word=m[1],start=m.index+1;
   if(lookup(word)||protectedGap.test(word)||match(text,start,word[0]).proper)continue;
   if([...peerText.normalize('NFKC').matchAll(/\(([\u3400-\u9fff]{3})\)/g)]
    .some(p=>p[1][0]===word[0]&&p[1][2]===word[1]))
    found.push({at:start,start,word,gap:true,visual:0});
  }
  return found;
 }
 async function gapTerm(text,start,word){
  const tag=lookup(word);
  if((tag&64)||(tag&15)<5||protectedGap.test(word[1]))return false;
  const {top,probability}=await predict(text.slice(0,start)+word+text.slice(start+2),start+1);
  return top===word[1]&&probability(top)>=.2;
 }
 async function confirmed(text,{at,word,ch,visual,score,peer,strong},ink){
  const {probability,top}=await predict(text,at);
  const lm=probability(ch),before=probability(text[at]);
  if(before>.05&&before>lm*10)return false;
  // Weak strokes need a decisive masked prediction and a clear local vote.
  if(top===ch&&lm>=.2&&lm>=40*before&&ink>=.72&&visual>=.015)return true;
  if(strong||ink<.78)return false;
  if(word.length===2)return peer&&ink>=.9&&score<.5;
  // For short lists the masked predictor can be diffuse. In that case
  // insist on a second, exact crop reading in verifyFixed as well.
  return peer?visual>=.06:visual>=.25&&visual>=score*.6&&lm>before;
 }

 return {fixedTerms,confirmed,gapTerm,ordinary,joined,has:term=>!!(lookup(term)&48),get(term){
  const kind=lookup(term)&48;
  return !kind?undefined:kind===16?null:kind===48;
 },joins,missing,suggestGap,review,phrase,retry,recover,verify,nameAt:(text,at)=>match(text,at,text[at]).proper};
};
