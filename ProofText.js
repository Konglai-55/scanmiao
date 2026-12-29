import { useEffect, useRef } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { usePalette } from './UI';

// Offsets refer to the editable UTF-16 string. A word suggestion may differ
// in just one glyph. Keep the whole suggestion for replacement, not for paint.
export function changedRange(p,candidate) {
  let start=p.at, end=p.at+p.char.length;
  if (p.reason==='初读' && p.char.length===3 && candidate===p.char[0]+p.char[2]) {
    return {start:start+1,end:end-1};
  }
  if (candidate && candidate.length===p.char.length && !/[\uD800-\uDFFF]/.test(p.char)) {
    while (start<end && p.char[start-p.at]===candidate[start-p.at]) start++;
    while (start<end && p.char[end-1-p.at]===candidate[end-1-p.at]) end--;
  }
  return {start,end};
}

export function marksFor(row, ref) {
  if (!row || !ref || (ref.fragment && !ref.adjusted)) return [];
  const marks = [];
  for (const p of [...(ref.terms || []), ...(ref.points || []), ref.focus]) {
    if (!p?.char?.trim() || p.reason === '初读' || !Number.isInteger(p.at) || p.at<0 || !row.startsWith(p.char,p.at)) continue;
    const {start,end}=changedRange(p,p.choices?.length===1 && p.choices[0]);
    if (end<=start || marks.some(m=>start<m.end && end>m.start)) continue;
    // A leading list number is rarely an amount or an identifier.
    const counter=(p.at===0 && /^\d[.．、)）](?!\d)/.test(row)) ||
      (p.at===1 && /^\d$/.test(p.char) && /^[（(]\d[）)]\s*[\u3400-\u9fff]/.test(row));
    const term=ref.terms?.includes(p);
    const heading=ref.sourceRow===0 && row.length<=24 && !ref.vertical && !/[，。！？,!?]/.test(row);
    // A full-line candidate sometimes changes only the sentence-ending stop.
    // Leave it in All, but don't promote it because of a number elsewhere.
    const punctuation=p.choices?.length===1 && end===row.length && start===end-1 &&
      /^[。.]$/.test(row[start]) && /^[。.]$/.test(p.choices[0].at(-1)) && !/\d/.test(row[start-1]);
    const important=!punctuation && ((term && (p.reason==='双字候选' ? heading : p.reason!=='疑似多字')) ||
      (!counter && /[0-9*¥￥%]/.test(p.char)));
    marks.push({start,end,p,important,priority:term || important || ref.focus?.at===p.at});
  }
  return marks.sort((a,b)=>a.start-b.start);
}

export function canLocateInk(ref,row) {
  return !!ref?.uri && ref.ratio>0 && ref.boxes?.length===1 &&
    ref.stops?.[0]?.length+1===Array.from(row).length;
}

// Word review and inline proofing must point to the same trustworthy occurrence.
export function evidencePages(rows, refs, originalRows) {
  const pages=new Map();
  rows.forEach((row,i)=>{
    const ref=refs[i];
    if (!row || (originalRows && originalRows[i]!==row) || ref?.page==null || ref.adjusted ||
      ref.fragment || ref.vertical || ref.sourceRow<0 || !ref.boxes?.length) return;
    const clean=row.split('');
    for (const p of [...(ref.terms||[]),...(ref.points||[]),ref.focus]) {
      // A replacement at a doubtful position cannot become fresh evidence.
      if (p) clean.fill(' ',p.at,p.at+p.char.length);
    }
    if (!pages.has(ref.page)) pages.set(ref.page,[]);
    pages.get(ref.page).push({i,row,clean:clean.join('')});
  });
  return pages;
}

export function wordEvidence(p,i,refs,pages) {
  const word=p.choices?.[0], caption=p.reason==='图内题字';
  if (!word || word.length<2) return;
  for (const source of pages.get(refs[i]?.page)||[]) {
    const ref=refs[source.i];
    if (source.i===i || (caption && (ref.uncertain || ref.sourceRow!==p.captionRow || source.clean!==word))) continue;
    const at=source.clean.indexOf(word);
    if (at>=0 && canLocateInk(ref,source.row))
      return {line:source.i,at,char:word,original:p.char,word,caption};
  }
}

// Locate a complete term inside one detected cell. Stops are relative to
// that cell, while the blue outline is relative to the whole proof strip.
export function termBounds(ref,row,at,count) {
  if (!ref?.uri || ref.adjusted || !Number.isFinite(ref.ratio) || ref.ratio<1 || !ref.boxes?.length || at<0 || !count ||
    at+count>row.length || row.length!==Array.from(row).length) return;
  let col=0,offset=0,length=row.length,left=0,right=10000;
  if (ref.boxes.length!==1) {
    if (ref.inkCells?.length!==ref.boxes.length) return;
    col=ref.inkCells.findIndex(cell=>cell && at>=cell[0] && at+count<=cell[0]+cell[1]);
    if (col<0) return;
    [offset,length,left,right]=ref.inkCells[col];
    if (left<0 || right>10000 || !(right>left)) return;
  }
  const edges=ref.stops?.[col];
  if (edges?.length!==length-1 || edges.some((v,n)=>!Number.isFinite(v) || v<=(edges[n-1]??0) || v>=10000)) return;
  const x=n=>(left+(right-left)*n/10000)/10000;
  return [x(edges[at-offset-1]??0),x(edges[at-offset+count-1]??10000)];
}

// A target word belongs to this open manuscript only. No global replacements.
export function draftTerm(word) {
  return typeof word==='string' && /^[\u3400-\u9fff]{2,8}$/.test(word) &&
    !/[不未无非莫别勿否禁拒免缺钱元年月日亿萬万零壹贰叁肆伍陆柒捌玖拾佰仟]/.test(word);
}

function sensitiveLine(row) {
  return /姓名|姓氏|签名|签章|签字|签收|落款|作者|署名|申请人|联系人|经办|负责人|甲方|乙方|收款|付款|金额|合计|总计|单价|开户|账号|银行账户|身份证|编号|证件|证号|日期|电话|地址|发票|订单|审核人|见证人|法定代表人|[¥￥$€%]/.test(row);
}

export function learnedTerms(rows,refs,edits) {
  return edits.filter(({i,p,to})=>draftTerm(to) && draftTerm(p.char) && p.char.length===to.length &&
    p.char!==to && rows[i]?.startsWith(p.char,p.at) && !sensitiveLine(rows[i]) &&
    !refs[i]?.figures?.some(f=>f.kind) && refs[i]?.terms?.includes(p)).map(e=>e.to);
}

// Compare normalized ink density, never treat the score as a probability.
function inkSimilarity(a,b) {
  if (a?.length!==64 || b?.length!==64) return 0;
  let aa=0,bb=0,ab=0;
  for (let n=0;n<64;n++) {
    const u=a.charCodeAt(n)-65, v=b.charCodeAt(n)-65;
    aa+=u*u;bb+=v*v;ab+=u*v;
  }
  return aa && bb ? ab/Math.sqrt(aa*bb) : 0;
}

// A keyword from a rejected region gets an independent proof strip. Never
// replace the nearby line, or offer the same region twice after saving.
function regionOpen(area,refs,figures) {
  const {box:[l,t,r,b],proof,page}=area;
  if (!proof?.uri || !(proof.sourceRow<0) || !(proof.ratio>0) || !(l<r&&t<b) ||
      refs.some(ref=>ref?.page===page && ref.sourceRow===proof.sourceRow)) return false;
  return !figures.some(f=>{
    if (f.page!==page || !f.box) return false;
    const [x,y,u,v]=f.box;
    return f.kind ? l<u && r>x && t<v && b>y : l>=x && r<=u && t>=y && b<=v;
  });
}

// Only a local candidate, an established spelling or matching ink can
// support a second reading. A saved term itself isn't handwriting evidence.
export function repeatGroup(rows, refs, seed, originalRows) {
  const {p,i,word}=seed, to=word || p?.choices?.[0];
  if (!draftTerm(to)) return;
  const formula=!word && p?.reason==='原图复读';
  if (!word && (p?.choices?.length!==1 || !refs[i]?.terms?.includes(p) ||
      (!formula && (!draftTerm(p.char) || p.char.length!==to.length)))) return;
  const lines=[],examples=[],items=[];
  const sources=[...evidencePages(rows,refs,originalRows).values()].flat();
  let anchor;
  for (const line of sources) {
    const {row,clean,i:j}=line, r=refs[j];
    if (!r.uri || r.ratio<1 || r.figures?.some(f=>f.kind)) continue;
    // A verified Han prefix can be offered alongside an equation. It
    // cannot authorize a general replacement in a numeric field.
    if ((word || (formula && refs[i].page===r.page)) && !sensitiveLine(row.replaceAll('%',''))) {
      for (const t of r.terms||[]) {
        if (t.reason!=='原图复读' || t.choices?.[0]!==to || !row.startsWith(t.char,t.at) ||
            !/^[\u3400-\u9fff]{1,2}$/.test(t.char) || !termBounds(r,row,t.at,t.char.length) ||
            !/^[\u3400-\u9fff]+[×÷=+]/.test(row.slice(t.at+t.char.length))) continue;
        const here=t===p && i===j;
        const entry={i:j,p:t,ref:r,row,own:true,linked:!here};
        if (here) anchor=entry;
        items.push(entry);
      }
    }
    if (formula || sensitiveLine(row)) continue;
    lines.push(line);
    for (let at=clean.indexOf(to);at>=0;at=clean.indexOf(to,at+to.length))
      if (termBounds(r,row,at,to.length)) examples.push({line:j,at,char:to,word:to});
  }
  const size=to.length;
  for (const {i:j,row} of lines) {
    const r=refs[j];
    const prepend=word && r.terms?.find(t=>t.reason==='疑似漏字' && t.choices?.[0]===word && t.at===0 &&
      row.startsWith(t.char) && termBounds(r,row,0,t.char.length));
    if (prepend) items.push({i:j,p:prepend,row,ref:r,own:true,linked:true});
    for (let at=0;at<=row.length-size;at++) {
      if (row[at]!==to[0] && row[at+1]!==to[1]) continue;
      const from=row.slice(at,at+size);
      if (from===to || !draftTerm(from)) continue;
      const {start:k,end}=changedRange({char:from,at},to);
      if (end!==k+1) continue;
      const delta=k-at,raw=row.slice(Math.max(0,at-2),at+size+2);
      if (/[不未无非勿否禁拒]/.test(raw) || /[\d〇零一二三四五六七八九十百千万亿]$/.test(row.slice(0,at)) ||
          /^[\d年月日元角分]/.test(row.slice(at+size))) continue;
      const bounds=termBounds(r,row,at,size);
      if (!bounds) continue;
      const exact=r.terms?.find(t=>t.at===at && t.char===from);
      const here=!word && j===i && at===p.at && exact===p;
      // Do not split an intact longer term or infer a correction solely
      // because the end of one word meets the beginning of the next.
      const locked=r.wordSpans?.some(([l,h])=>l<=k && k<h && (l<at || h>at+size));
      if (locked) continue;
      const alternate=!!word && examples.length>0 &&
        r.inkAlternates?.some(([pos,chars])=>pos===k && chars.includes(to[delta]));
      const agrees=exact && exact.choices?.length===1 && exact.choices[0]===to;
      // Explicitly typing a word can displace an unverified two-glyph
      // guess, never a verified reading or a conflicting one-glyph choice.
      const weakPair=exact && !exact.supported && (!exact.reason || exact.reason==='双字候选') &&
        size===2 && exact.choices?.length===1 && exact.choices[0].length===size &&
        from[0]!==exact.choices[0][0] && from[1]!==exact.choices[0][1];
      if (exact && !agrees && !(alternate && weakPair)) continue;
      if (r.terms?.some(t=>{
        if (t===exact || t.at>=at+size || t.at+t.char.length<=at) return false;
        const range=changedRange(t,t.choices?.length===1 && t.choices[0]);
        return range.start<at+size && range.end>at;
      })) continue;
      const point=r.points?.find(q=>q.at===k);
      if (r.points?.some(q=>q.reason==='初读' && q.at<at+size && q.at+q.char.length>at) ||
          (point?.choices?.length && !point.choices.includes(to[delta]) && !alternate)) continue;
      const own=!!(agrees || alternate || point?.choices?.includes(to[delta]));
      const local=examples.find(e=>e.line!==j && refs[e.line].page===r.page);
      let match,score=0;
      for (const e of examples) {
        if (e.line===j && Math.abs(at-e.at)<size) continue;
        const s=inkSimilarity(r.inkKeys?.[k],refs[e.line].inkKeys?.[e.at+delta]);
        if (s>score) {score=s;match=e}
      }
      const same=!word && p.char===from && refs[i].page===r.page && local;
      // A second occurrence of the user's exact correction plus an
      // independent same-page spelling can reopen a high-score glyph.
      const complete=r.wordSpans?.some(([l,h])=>l===at && h===at+size);
      if (r.inkLocks?.includes(k) && (!same || complete || here)) continue;
      // Shared prefixes/suffixes are common. Require the same ink support
      // regardless of word length and respect competing complete spellings.
      const shape=score>=.76;
      // A multi-column strip can veto a suspect spelling even when its
      // characters cannot be reliably cropped for a positive comparison.
      if (!own && !same && (!shape || sources.some(l=>l.i!==j && l.clean.includes(from)))) continue;
      if (!own && complete) continue;
      const x=(bounds[0]+bounds[1])/2;
      const entry={i:j,p:agrees?exact:{at,char:from,x,choices:[to],reason:own?'本行候选':shape?'字形相近':'同页参照'},
        row,ref:r,linked:!here,own,match:shape?match:local || (alternate?examples[0]:undefined),shape,variant:!!p && p.char!==from};
      if (here) anchor=entry;
      items.push(entry);
    }
  }
  if (!word && !anchor) return;
  // An overlapping suggestion must never overwrite the selected seed.
  const kept=[];
  items.sort((a,b)=>a.i-b.i||a.p.at-b.p.at);
  for (const item of items) {
    if (item!==anchor && anchor?.i===item.i && Math.abs(item.p.at-anchor.p.at)<size) continue;
    const prev=kept.at(-1);
    if (!prev || prev.i!==item.i || item.p.at>=prev.p.at+size) kept.push(item);
  }
  if (word && seed.areas?.length) {
    const gaps=[];
    for (const area of seed.areas) {
      const hit=area.rescue?.find(v=>v[0]===word);
      if (!hit || !regionOpen(area,refs,seed.figures||[])) continue;
      const [,l,r,weak]=hit;
      if (!(l>=0 && r<=10000 && l<r)) continue;
      const j=refs.findIndex(ref=>ref?.page===area.page && ref.sourceRow===area.row);
      const ref=refs[j];
      if (!ref || ref.adjusted || ref.vertical || ref.turn || !rows[j]?.trim() || sensitiveLine(rows[j])) continue;
      const point={at:0,char:'',choices:[word],reason:'漏读待核',x:(l+r)/20000,area,range:[l/10000,r/10000]};
      gaps.push({i:j,p:point,row:rows[j],ref,weak,linked:true});
    }
    for (const gap of gaps) {
      if (!gap.weak || examples.length || gaps.some(g=>!g.weak && g.ref.page!==gap.ref.page)) kept.push(gap);
    }
    kept.sort((a,b)=>a.i-b.i);
  }
  if (kept.length>(word?0:1)) return {anchor,items:kept,word:to};
}

export function repeatSelection(group, checked, rows, refs, areas=[], figures=[]) {
  const selected=[];
  for (const {i,p,ref,row,linked} of group.items) {
    if (!checked.has(p)) continue;
    if (checked.get(p)!==p.choices[0] || refs[i]!==ref || rows[i]!==row || !row.startsWith(p.char,p.at)) return;
    if (p.area && (!areas.includes(p.area) || !regionOpen(p.area,refs,figures))) return;
    selected.push({i,p,to:p.choices[0],linked});
  }
  if (selected.length===checked.size && selected.length && (!group.anchor || checked.has(group.anchor.p))) return selected.sort((a,b)=>a.i-b.i||a.p.at-b.p.at);
}

// Promote an existing choice only when another line on this page backs it.
export function pageMarks(rows, refs) {
  const marks=rows.map((row,i)=>marksFor(row,refs[i]));
  const pages=evidencePages(rows,refs);
  // Compare the title with its actual drawing, even after a different word
  // on the target line was edited. Never use edited text as the source.
  for (const [i,list] of marks.entries()) for (const m of list) {
    const {p}=m;
    if (p.reason==='图内题字' || p.reason==='同页用词') m.pageMatch=wordEvidence(p,i,refs,pages);
  }
  if (!marks.some(list=>list.some(m=>m.important))) return marks;
  for (const page of pages.values()) for (const {i,row,clean} of page) {
    for (const m of marks[i]) {
      const {p,start}=m;
      if (m.important || p.reason || !p.choices?.length || !/^[\u3400-\u9fff]$/.test(p.char)) continue;
      // Keep the exact occurrence that supported the choice. The same character
      // may appear several times on the comparison line, including in doubtful text.
      function findPair(ch,raw=false) {
        if (!/^[\u3400-\u9fff]$/.test(ch)) return;
        let fallback;
        for (const k of [start-1,start+1]) {
          const c=raw ? row[k] : clean[k];
          if (!c || !/^[\u3400-\u9fff]$/.test(c)) continue;
          const pair=k<start ? c+ch : ch+c;
          for (const other of page) {
            if (other.i===i) continue;
            const at=(raw?other.row:other.clean).indexOf(pair);
            if (at<0) continue;
            if (raw) return true;
            const left=Math.min(start,k);
            const prefix=clean[left-1];
            const extend=prefix && /[\u3400-\u9fff]/.test(prefix) && prefix===other.clean[at-1] ? 1 : 0;
            const match={line:other.i,at:at+start-left,char:ch,
              original:row.slice(left-extend,left+2),word:other.row.slice(at-extend,at+2)};
            if (canLocateInk(refs[other.i],other.row)) return match;
            fallback ||= match;
          }
        }
        return fallback;
      }
      if (findPair(p.char,true)) continue;
      const hits=p.choices.map(ch=>findPair(ch)).filter(Boolean);
      if (hits.length===1 && p.choices.indexOf(hits[0].char)<2) {
        m.pageMatch=hits[0];
        m.pageChoices=[hits[0].char,...p.choices.filter(ch=>ch!==hits[0].char)];
      }
    }
  }
  return marks;
}

// A real native control around each uncertain glyph keeps its outline and
// touch target independent of TextInput selection and keyboard composition.
export default function ProofText({ rows, marks, line, active, choose, edit }) {
  const c=usePalette();
  const list=useRef(null);
  const retry=useRef(null);
  const attempts=useRef(0);
  useEffect(()=>{
    attempts.current=0;
    if (line>=0 && line<rows.length) list.current?.scrollToIndex({index:line,viewPosition:.5,animated:false});
    return ()=>clearTimeout(retry.current);
  },[line,rows.length]);

  function renderRow({item:row,index}) {
    const hints=marks[index];
    const color={color:c.ink};
    if (!hints.length) return <Text style={[s.text,color]} onPress={()=>edit(index,0)}>{row || ' '}</Text>;
    const pieces=[];
    let pos=0;
    function plain(to) {
      // Wrap Chinese at character boundaries and keep Latin words together.
      const chunk=row.slice(pos,to);
      for (const match of chunk.matchAll(/[\w'’-]+|.[，。！？；：、）”》]*/gu)) {
        const at=pos+match.index;
        pieces.push(<Text key={at} style={[s.text,color]} onPress={()=>edit(index,at)}>{match[0]}</Text>);
      }
    }
    for (const {start,end,p} of hints) {
      plain(start);
      const selected=index===line && p===active;
      const glyph=row.slice(start,end);
      pieces.push(<Pressable key={start} accessibilityRole="button" accessibilityLabel={'核对「'+glyph+'」，第 '+(index+1)+' 行'}
        accessibilityState={{selected}} hitSlop={3} onPress={()=>choose(index,p)}
        style={({pressed})=>[s.mark,{backgroundColor:pressed||selected?'#176BCD':c.dark?'#1D456A':'#E8F4FF',
          borderColor:selected?'#176BCD':c.dark?'#85C7FF':'#5CA8F4'}]}>
        <Text style={{fontSize:17,lineHeight:23,fontWeight:'600',color:selected?'white':c.dark?'#D4EAFF':'#154D7D'}}>{glyph}</Text>
      </Pressable>);
      pos=end;
    }
    plain(row.length);
    return <View style={s.row}>{pieces}</View>;
  }

  return <FlatList ref={list} data={rows} keyExtractor={(_,i)=>String(i)} renderItem={renderRow}
    style={[s.paper,{backgroundColor:c.surface}]} contentContainerStyle={s.inner} accessibilityLabel="识别结果，点蓝框核对，点正文编辑"
    initialNumToRender={12} windowSize={5} onScrollToIndexFailed={({index,averageItemLength})=>{
      list.current?.scrollToOffset({offset:index*averageItemLength,animated:false});
      if (++attempts.current>3) return;
      clearTimeout(retry.current);
      retry.current=setTimeout(()=>list.current?.scrollToIndex({index,viewPosition:.5,animated:false}),130);
    }}/>;
}

const s=StyleSheet.create({
  paper:{flex:1,borderRadius:18,overflow:'hidden'},
  inner:{paddingHorizontal:14,paddingVertical:10},
  row:{flexDirection:'row',alignItems:'center',flexWrap:'wrap'},
  text:{fontSize:17,lineHeight:32},
  mark:{minWidth:25,maxWidth:'100%',minHeight:25,paddingHorizontal:2.5,alignItems:'center',justifyContent:'center',
    marginHorizontal:1,borderRadius:6,borderWidth:1.25},
});
