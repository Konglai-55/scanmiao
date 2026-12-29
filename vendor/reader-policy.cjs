// Runs inside the offline WebView. The snapshot precedes every context edit.
module.exports = function policy(automatic) {
  const sensitive = value => /[¥￥$€%]|\d{2}|\d[.,:年月日元万亿折号/-]|[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整]{2,}|姓名|姓氏|申请人|经办|收款|复核|签字|签名|地址|甲方|乙方|负责人|金额|开户|账号|编号|证件|日期|电话|联系|身份证|合同号|纳税|发票|订单|付款/.test(value.normalize('NFKC'));
  // A date in one table cell must not veto ordinary words in the next.
  const hasLabel=row=>row.some(l=>/姓名|姓氏|申请人|经办|收款|复核|签字|签名|地址|甲方|乙方|负责人|金额|开户|账号|编号|证件|日期|电话|联系|身份证|合同号|纳税|发票|订单|付款/.test(l.text));
  const locked=new Map();
  function remember(line,group) {
    if (!automatic || group || sensitive(line.text)) locked.set(line,{
      text:line.text, stops:line.stops?.slice(), hints:(line.hints||[]).map(h=>({...h})),
    });
  }
  function guard(row) {
    for(const line of row) {
      const initial=locked.get(line);
      if (!initial || initial.text===line.text) continue;
      const choice=line.text;
      Object.assign(line,initial);
      line.suggestions=[];
      if(choice && initial.text)line.suggestions.push({
        at:0,char:line.text,choices:[choice],reason:'核对原文',position:.5,check:true,
      });
    }
  }
  // A common word elsewhere is not enough to overrule clear strokes.
  // Also suppress unverified guesses replacing both glyphs of a pair.
  function guardTerms(ref,row) {
    const text=row.map(l=>l.text).join('  ');
    ref.terms=ref.terms.filter(t=>{
      const {at,char,choices,reason,supported}=t,word=choices?.[0];
      if(!word||word.length!==char.length)return true;
      if(!supported&&!reason&&char.length===2&&char[0]!==word[0]&&char[1]!==word[1]){
        return [0,1].every(j=>ref.points.some(p=>p.at===at+j&&p.choices?.[0]===word[j]));
      }
      if(reason==='同页用词'&&ref.inkLocks?.some(k=>k>=at&&k<at+char.length&&char[k-at]!==word[k-at])){
        // Definitions can introduce an unfamiliar term. Other conflicts
        // stay available for a single manual check, never batch selection.
        if(/^\s*[:：]/.test(text.slice(at+char.length)))return false;
        t.reason='原迹待核';
        delete t.supported;
      }
      return true;
    });
  }
  // Only a clear, unique label inside a drawing can suggest a title. Never
  // replace text, use a signature as evidence, or infer a name from a list.
  function captions(rows,refs) {
    const labels=new Map();
    refs.forEach((ref,i)=>{
      for (const f of ref.figures||[]) {
        if (f.kind || f.after || !f.embedded?.length) continue;
        const word=f.embedded[0];
        if (word!==rows[i] || !/^[\u3400-\u9fff]{3,10}$/.test(word) || sensitive(word)) continue;
        if (!labels.has(word)) labels.set(word,i);
      }
    });
    if (!labels.size) return;
    rows.forEach((row,i)=>{
      const ref=refs[i];
      if (!row.includes('《') || sensitive(row) || ref.vertical || ref.fragment || ref.boxes?.length!==1) return;
      for (const hit of row.matchAll(/《([\u3400-\u9fff]{3,10})》/g)) {
        const char=hit[1],at=hit.index+1,end=at+char.length;
        if (labels.has(char) || ref.terms.some(t=>t.at<end && t.at+t.char.length>at)) continue;
        const candidates=[];
        for (const [word,j] of labels) {
          if (j===i || Math.abs(word.length-char.length)>1) continue;
          // Require two or more shared characters and a single disputed
          // glyph (possibly a merged pair). Competing titles cancel out.
          let a=0,b=0;
          while (a<char.length && char[a]===word[a]) a++;
          while (b<Math.min(word.length,char.length)-a && char.at(-1-b)===word.at(-1-b)) b++;
          if (a+b>=2 && Math.max(word.length,char.length)-a-b<=2 && Math.min(word.length,char.length)-a-b<=1)
            candidates.push({word,j,a,b});
        }
        if (candidates.length!==1) continue;
        const [{word,j,a,b}]=candidates;
        if (refs[j].uncertain || refs[j].points?.length || refs[j].terms?.length) continue;
        const doubtful=ref.points?.some(p=>p.reason!=='初读' && p.at>=at+a-1 && p.at<end-b+1);
        if (!doubtful) continue;
        ref.terms.push({at,char,choices:[word],reason:'图内题字',captionRow:j,x:(at+char.length/2)/row.length});
        ref.terms.sort((l,r)=>l.at-r.at);
        ref.uncertain=true;
      }
    });
  }
  return {sensitive,hasLabel,remember,guard,guardTerms,captions};
};