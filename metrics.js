// Timings only. Never store page identifiers, images or recognized content.
const samples=[];
export function recordTime(entry) {
  samples.unshift(entry);
  if (samples.length>30) samples.pop();
}
export function timings() {
  return samples.slice(0,5).map((t,i)=>'第 '+(i+1)+' 条　'+(t.cache?'复用结果':t.retry?'重试':'本机识别')+
    '　'+t.total+' ms\n加载 '+t.load+'　准备 '+(t.prepare||0)+'　检测 '+(t.detect||0)+
    '　识别 '+(t.recognize||0)+'　复核 '+(t.context||0)+'　版面 '+(t.layout||0)+'　呈现 '+t.render).join('\n\n') || '本次启动还没有识别记录。';
}