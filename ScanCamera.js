import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { CameraView } from 'expo-camera';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import { WebView } from 'react-native-webview';
import { SymbolView } from 'expo-symbols';
import html from './detector';

const source = { html };
const waiting = { count: 0, reason: '对准纸张，多张时轻点要扫的纸' };

function Guides({ corners, width, stable, choice }) {
  const height = width / .75;
  const color = stable ? '#5EF0B6' : '#94E7FF';
  if (!corners) return <View pointerEvents="none" style={s.frame}>
    {['Left','Right'].flatMap(x => ['Top','Bottom'].map(y => <View key={x+y} style={[s.bracket, {
      [x.toLowerCase()]:0, [y.toLowerCase()]:0, ['border'+x+'Width']:3,
      ['border'+y+'Width']:3, ['border'+y+x+'Radius']:12,
    }]} />))}
  </View>;
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    {corners.map(([x,y],i) => {
      const [u,v] = corners[(i+1)%4];
      const dx = (u-x)*width, dy = (v-y)*height, length = Math.hypot(dx,dy);
      return <View key={i} style={{ position:'absolute',width:length,height:2,backgroundColor:color,
        left:(x+u)*width/2-length/2, top:(y+v)*height/2-1, transform:[{rotate:Math.atan2(dy,dx)+'rad'}] }} />;
    })}
    {!choice && corners.map(([x,y],i) => <View key={'p'+i} style={[s.point,{
      left:x*width-6,top:y*height-6,backgroundColor:color,
    }]} />)}
  </View>;
}

export async function jpeg(input, size = 2400) {
  const context = ImageManipulator.manipulate(input, { maxWidth: size, maxHeight: size });
  let image;
  try {
    image = await context.renderAsync();
    const copy = await image.saveAsync({
      compress: size <= 600 ? .78 : .94, format: SaveFormat.JPEG, base64: true,
    });
    new File(copy.uri).delete();
    if (!copy.base64) throw Error('Missing JPEG');
    return copy.base64;
  } finally {
    image?.release();
    context.release();
  }
}

function takeoverHint({choices,focus,reason='',count}) {
  if (/后移|四角|不完整/.test(reason)) return '往后移一点，露出四角，或手动拍';
  if (!focus && (choices?.length || /对准纸张|纸边不清|多张/.test(reason) || count===1))
    return '点一下要扫的纸，或手动拍';
  if (count) return '保持稳定，或轻点下方手动拍';
  return reason.replace(/，也可直接按快门|，可按快门拍摄/,'');
}

// Compare the distribution of ink, allowing for a change in exposure.
function similar(a,b,threshold=.86) {
  if (!a || !b || a.length!==b.length) return false;
  let aa=0,bb=0,ab=0;
  for (let i=0;i<a.length;i++) {
    aa+=a[i]*a[i];bb+=b[i]*b[i];ab+=a[i]*b[i];
  }
  return ab>threshold*Math.sqrt(aa*bb);
}

function near(a,b,limit,aspect=1) {
  const sx=Math.min(1,aspect), sy=Math.min(1,1/aspect);
  return a.every(([x,y],i)=>Math.hypot((x-b[i][0])*sx,(y-b[i][1])*sy)<limit);
}

function pageMoved(a,b) {
  const shift=k=>a.reduce((d,p,i)=>d+p[k]-b[i][k],0)/4;
  return Math.hypot(shift(0),shift(1)) >= .012;
}

// Rotation and perspective move the corners in different directions.
// Use actual image distances, since the short side can be much shorter.
function clearTilt(a,b,c,now) {
  if (!a.sharp || !b.sharp || !c.sharp ||
      c.sharp < .87 * Math.max(a.sharp,b.sharp)) return false;
  const x=Math.min(1,c.aspect), y=Math.min(1,1/c.aspect);
  const close=(s,t,d)=>near(s.corners,t.corners,d,c.aspect);
  // Compare motion per 450 ms, capped at twice the nominal frame interval.
  // Use the shorter interval so one delayed sample cannot excuse a sudden jump.
  const scale=Math.min(2,Math.min(b.t-a.t,now-b.t)/450);
  if (!close(a,b,.05*scale) || !close(b,c,.04*scale) || !close(a,c,.055*scale)) return false;
  // If the last pair has already stopped, wait for a third steady frame.
  // An earlier swing alone is not evidence of continued rotation.
  if (close(b,c,.015)) return false;
  // A pan produces nearly equal displacements at all four corners.
  const dx=a.corners.reduce((n,p,i)=>n+p[0]-c.corners[i][0],0)*x/4;
  const dy=a.corners.reduce((n,p,i)=>n+p[1]-c.corners[i][1],0)*y/4;
  const travel=Math.hypot(dx,dy);
  // The two diagonal midpoints must move together. Reject an isolated jump of one corner.
  const residual=i=>[(a.corners[i][0]-c.corners[i][0])*x-dx,(a.corners[i][1]-c.corners[i][1])*y-dy];
  const [u,v]=residual(0),[s,t]=residual(2);
  if (Math.hypot(u+s,v+t)>.018) return false;
  const turn=a.corners.reduce((n,_,i)=>n+Math.hypot(...residual(i)),0)/4;
  if (travel>=.023*scale || turn<=.01*scale || travel>=1.5*turn) return false;
  // Project the change of each diagonal along and across its original direction.
  // Rotation and zoom should agree on both, unlike a drifting paper corner.
  const diag=i=>{
    const u=(a.corners[i][0]-a.corners[i+2][0])*x;
    const v=(a.corners[i][1]-a.corners[i+2][1])*y;
    const [p,q]=residual(i),[r,s]=residual(i+2);
    return [(p-r)*u+(q-s)*v,(q-s)*u-(p-r)*v];
  };
  const [m,n]=diag(0),[g,h]=diag(1);
  return m*g+n*h>0;
}

// A small wobble can break an older streak halfway through three clear frames.
// Recheck just that window, with tighter content and centre-motion limits.
function settled(a,b,c,now) {
  if (!a || !b || now-a.t<900 || now-b.t>=2400 || b.t-a.t>=2400) return false;
  // Close to the border use three clear frames. Individual corners may
  // wobble more than the page centre when the outline is re-fitted.
  if (b.tight || c.tight) {
    const still=(u,v)=>near(u.corners,v.corners,.015,c.aspect) && similar(u.pattern,v.pattern,.94);
    if (!still(a,b) || !still(b,c) || !still(a,c) || pageMoved(a.corners,c.corners)) return false;
    if (a.sharp && b.sharp && c.sharp) return true;
    return !!(a.rim && b.rim && c.rim) && similar(a.pattern,b.pattern,.98) &&
      similar(a.pattern,c.pattern,.98) && similar(b.pattern,c.pattern,.98);
  }
  const still=near(a.corners,b.corners,.029) && near(b.corners,c.corners,.029) &&
    near(a.corners,c.corners,.035) && !pageMoved(a.corners,c.corners);
  return (still||clearTilt(a,b,c,now)) && similar(a.pattern,b.pattern,.92) &&
    similar(a.pattern,c.pattern,.92) && similar(b.pattern,c.pattern,.92);
}

// Compare with the first frame in the streak, so a slow pan cannot accumulate as "still".
export function observe(previous, result, now, lastPage) {
  // One weak background sample can interrupt a stable page. Never
  // count that sample or take a shot until two more clear frames arrive.
  if (result.edgeHold && previous.count===2 && !previous.held && previous.frame?.sharp &&
      now-previous.last<900 && near(previous.frame.corners,result.guide,.015))
    return {...previous, count:1, anchor:previous.frame.corners, pattern:previous.frame.pattern,
      held:true, prior:null, capture:false, corners:result.guide, reason:result.reason};
  if (result.edgeHold && previous.count===1 && !previous.held && !previous.frame?.tight &&
      now-previous.last<900 && near(previous.anchor,result.guide,.029) &&
      !pageMoved(previous.anchor,result.guide))
    return {...previous, held:true, prior:null, capture:false, corners:result.guide, reason:result.reason};
  if (result.choices?.length) return {count:0,choices:result.choices,reason:result.reason};
  if (!result.corners) return { count: 0, corners: result.guide, choices: result.choices, reason: result.reason };
  const {corners,pattern} = result;
  if(result.small && previous.retry && near(previous.retry.corners,corners,.015) &&
     similar(previous.retry.pattern,pattern,.9))return previous;
  if (similar(pattern,lastPage)) return {count:0,corners,reason:'与上一页相似，换页或按快门'};
  // When paper almost fills the frame, drifting a few pixels can clip a corner.
  const tight = result.tight || previous.frame?.tight;
  const stable = previous.anchor && now - previous.last < 2400 &&
    (!pattern || similar(pattern,previous.pattern,.90)) &&
    near(previous.anchor,corners,tight ? .006 : .029,tight ? result.aspect : 1) &&
    !pageMoved(previous.anchor,corners);
  const count = stable ? previous.count + 1 : 1;
  const since = stable ? previous.since : now;
  // Keep the hint timer across small movements of the same page, never across a page change.
  const visibleSince = previous.frame && now - previous.last < 2400 &&
    similar(pattern, previous.frame.pattern) ? previous.visibleSince : now;
  return {
    count, since, visibleSince, last: now, corners, small:result.small, anchor: stable ? previous.anchor : corners,
    pattern: stable ? previous.pattern : pattern,
    reason: count > 1 ? '保持稳定，即将拍摄' :
      now - visibleSince >= 3000 ? '纸张仍在移动，可按快门拍摄' : '已找到纸张，请保持稳定',
    prior: previous.frame, frame: {corners,pattern,t:now,sharp:result.sharp,tight:result.tight,rim:result.rim},
    capture: (count >= 3 && now - since >= 900) || settled(previous.prior,previous.frame,result,now),
  };
}

export default function ScanCamera({ finish, close, systemCamera, startAuto = true, startBatch = false,
  replace = false, pageCount = 0, previousPattern }) {
  const camera = useRef(null);
  const detector = useRef(null);
  const pending = useRef(null);
  const sequence = useRef(0);
  const lastPage = useRef(previousPattern);
  const onShot = useRef(finish);
  useEffect(() => { onShot.current=finish; },[finish]);
  const running = useRef(false);
  const [ready, setReady] = useState(false);
  const [detection, setDetection] = useState('loading');
  const [auto, setAuto] = useState(startAuto);
  const [batch,setBatch] = useState(startBatch);
  const [initialCount] = useState(pageCount);
  const [manual, setManual] = useState(null);
  const [captured, setCaptured] = useState(false);
  const [takeOver, setTakeOver] = useState(false);
  const [torch, setTorch] = useState(false);
  const [failed, setFailed] = useState(false);
  const [state, update] = useState(previousPattern ? {...waiting,reason:'已保存，请换下一页'} : waiting);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const previewWidth = Math.max(0,Math.min(width-insets.left-insets.right, (height - insets.top - insets.bottom - 206) * .75));
  const loaded = detection === 'ready';
  const retry = detection === 'failed';
  // A late detector startup must not restart an in-flight manual exposure.
  const inspectShot = manual ? manual === 'inspect' : auto && loaded;
  const resetTracking = () => update(state.focus
    ? {count:0,focus:state.focus,reason:'正在定位所选纸张…'} : waiting);

  useEffect(() => {
    const listener = AppState.addEventListener('change', value => {
      if (value !== 'active') close();
    });
    return () => listener.remove();
  }, [close]);

  useEffect(() => {
    if (loaded || !auto || manual || failed) return;
    const id = setTimeout(() => { setDetection('failed'); setAuto(false); }, 8000);
    return () => clearTimeout(id);
  }, [auto, loaded, manual, failed]);

  useEffect(() => {
    if (!ready || failed || (!manual && !inspectShot)) return;
    let cancelled = false;
    let timer;
    async function inspect(jpeg,corners,sourceSide) {
      const id=++sequence.current;
      try {
        return await new Promise(resolve=>{
          pending.current=resolve;
          timer=setTimeout(()=>resolve({error:true}),corners?15000:4500);
          const command=corners?'scanPage':'inspectFrame';
          detector.current.injectJavaScript('window.'+command+'(...'+JSON.stringify([jpeg,id,corners,state.focus,sourceSide])+');true;');
        });
      } catch {
        return { error:true };
      } finally {
        clearTimeout(timer);
        pending.current=null;
      }
    }
    async function take() {
      if (cancelled || running.saving || (!manual && running.manual) || AppState.currentState !== 'active') return;
      if (running.current) {
        timer = setTimeout(take, 80);
        return;
      }
      running.current = true;
      let picture;
      const sampledAt = Date.now();
      try {
        picture = await camera.current.takePictureAsync({ pictureRef: true, quality: .96, shutterSound: !!manual });
        if (cancelled) return;
        if (!picture) throw Error('No photo');
        let result;
        if (inspectShot) {
          const small = await jpeg(picture, 600);
          if (cancelled) return;
          result=await inspect(small,null,Math.max(picture.width,picture.height));
          if (cancelled) return;
        }
        if (!manual) {
          if (running.manual) return;
          if (result.error) { setDetection('failed'); setAuto(false); update(waiting); return; }
          const next = observe(state, result, sampledAt,lastPage.current);
          if (!next.capture) { update({...next,focus:state.focus,sampledAt}); return; }
        }
        setCaptured(true);
        const photo = await jpeg(picture);
        if (cancelled) return;
        // Verify the same exposure. A small preview alone cannot authorize a save.
        const check=!manual && result?.small;
        const scan=check
          ? await inspect(photo,{small:true,corners:result.corners,pattern:result.pattern,edit:!batch})
          : batch && result?.corners && !result.small ? await inspect(photo,result.corners) : null;
        if (cancelled) return;
        if(check && (!scan?.small || !scan.adjustments?.corners)){
          setCaptured(false);
          update({count:0,corners:result.corners,focus:state.focus,sampledAt,retry:result,
            reason:scan?.reason || '未能确认纸边，请靠近或按快门'});
          return;
        }
        if (cancelled || (!manual && running.manual) || AppState.currentState!=='active') return;
        running.saving=true;
        const added=await onShot.current(photo,auto,result?.pattern,batch,scan,state.focus);
        if (added && !cancelled) {
          lastPage.current=result?.pattern;
          setCaptured(false);
          setManual(null);
          // Switching to the full scene here can make the same sheet look like a new page.
          update({count:0,focus:state.focus,reason:state.focus?'已保存，换页或点选下一张':'已保存，请换下一页'});
        }
      } catch {
        if (!cancelled && (manual || !running.manual)) {
          if (manual) setFailed(true);
          else setDetection('failed');
          setCaptured(false);
          setAuto(false);
          update(waiting);
          setManual(null);
        }
      } finally {
        running.saving=false;
        if (manual) running.manual=false;
        picture?.release();
        running.current = false;
      }
    }
    // Count capture and detection time towards the sampling interval.
    // Leave a short pause on slower phones and never queue catch-up shots.
    const elapsed = state.sampledAt == null ? 0 : Math.max(0,Date.now()-state.sampledAt);
    timer = setTimeout(take, manual ? 0 : Math.max(80,450-elapsed));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      pending.current?.({ error: true });
    };
  }, [auto, inspectShot, manual, ready, state, failed, batch]);

  // Independent of individual detections, including an engine stuck starting up.
  useEffect(() => {
    if (!ready || failed || !auto || manual || captured) return;
    const id=setTimeout(()=>setTakeOver(true),3000);
    return ()=>{clearTimeout(id);setTakeOver(false)};
  }, [ready, failed, auto, manual, captured, state.focus, pageCount]);

  function pressShutter() {
    if (running.saving || running.manual || !ready || manual || captured) return;
    // Invalidate the detector synchronously, before React renders the manual job.
    running.manual=true;
    sequence.current++;
    pending.current?.({error:true});
    setManual(loaded && (batch || auto) ? 'inspect' : 'direct');
  }

  function detectorFailed() {
    if (pending.current) pending.current({error:true});
    else if (!captured && !manual) { setDetection('failed'); setAuto(false); update(waiting); }
  }
  const shooting = !failed && (!!manual || captured);
  const done = !replace && pageCount > 0 && (batch || pageCount > initialCount);
  const message = !ready ? '正在打开相机…' : captured && state.small ? '正在核对原图…' : captured && batch ? '正在校正并保存…' : shooting ? '正在拍摄…' :
    retry ? '自动拍摄暂停，仍可按快门拍摄' :
    !auto ? (batch ? '按快门连扫，自动校正后加入草稿' : '轻点快门拍摄，拍完可调整') : !loaded ? (takeOver ? '自动拍摄准备中，可先手动拍' : '正在准备自动拍摄…') :
    takeOver ? takeoverHint(state) :
    state.small ? '保持稳定，正在核对小纸张' : batch && state.count > 1 ? '保持稳定，自动校正并加入草稿' : state.reason;
  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="light" />
      <View style={s.bar}>
        <Pressable accessibilityRole="button" disabled={shooting} onPress={close}
          accessibilityLabel={done?'完成，已存 '+pageCount+' 页':'取消'} style={[s.exit,shooting&&s.dim]}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={s.link}>{done?'完成':'取消'}</Text>
          {done && <Text style={s.count} maxFontSizeMultiplier={1.2} accessibilityLiveRegion="polite">{pageCount}</Text>}
        </Pressable>
        {replace ? <Text style={s.title}>重拍本页</Text> : <View style={s.segment}>
          {['单页','连扫'].map((label,i)=><Pressable key={label} accessibilityRole="button"
            accessibilityState={{selected:batch===!!i}} disabled={shooting || failed}
            accessibilityHint={i?'自动校正，连续加入草稿':'拍完后调整本页'}
            onPress={()=>{if(batch!==!!i){setBatch(!!i);resetTracking()}}} style={[s.tab,batch===!!i&&s.selected]}>
            <Text maxFontSizeMultiplier={1.5} style={[s.label,batch===!!i&&s.activeLabel]}>{label}</Text>
          </Pressable>)}
        </View>}
        <Pressable accessibilityRole="button" disabled={failed || shooting} onPress={() => { setTorch(!torch); resetTracking(); }}
          style={[s.torch,(shooting||failed)&&s.dim]} accessibilityLabel={torch ? '关闭补光' : '打开补光'}>
          <View style={[s.lamp,torch&&{backgroundColor:'#FFE6A2'}]}>
            <SymbolView name={torch ? 'flashlight.on.fill' : 'flashlight.off.fill'}
              size={21} tintColor={torch ? '#573510' : 'white'} />
          </View>
        </Pressable>
      </View>
      {failed ? <View style={s.center}>
        <Text style={s.title}>相机预览暂不可用</Text>
        <Pressable accessibilityRole="button" style={[s.mode,s.selected]} onPress={()=>{
          setReady(false); setTorch(false); setManual(null); setCaptured(false);
          setDetection('loading'); update(waiting); setFailed(false);
        }}><Text style={[s.label,s.activeLabel]}>重新打开相机</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={systemCamera} style={s.mode}><Text style={s.link}>使用系统相机</Text></Pressable>
      </View> : <>
        <View style={s.center}>
          <View style={{ width: previewWidth, height: previewWidth / .75, borderRadius:18, overflow:'hidden' }}>
            <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" enableTorch={torch}
              animateShutter={false} onCameraReady={() => setReady(true)} onMountError={() => setFailed(true)} />
            {auto && state.choices?.length
              ? state.choices.map((corners,i) => <Guides key={i} width={previewWidth} corners={corners} choice />)
              : <Guides width={previewWidth} corners={auto && state.corners} stable={state.count>1} />}
            {ready && loaded && auto && !shooting && previewWidth>0 && <>
              <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="点选要扫描的纸张"
                onPress={({nativeEvent:e})=>update({count:0,reason:'正在定位所选纸张…',
                  focus:[e.locationX/previewWidth,e.locationY*.75/previewWidth]})} />
              {state.focus && <>
                <View pointerEvents="none" style={[s.target,{left:state.focus[0]*previewWidth-11,
                  top:state.focus[1]*previewWidth/.75-11}]} />
                <Pressable style={s.clearTarget} accessibilityRole="button" onPress={()=>update(waiting)}>
                  <Text style={s.label}>取消点选</Text>
                </Pressable>
              </>}
            </>}
          </View>
        </View>
        {!retry && <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.engine}>
          <WebView ref={detector} incognito source={source} originWhitelist={['*']}
            onMessage={({ nativeEvent }) => {
              const result = JSON.parse(nativeEvent.data);
              if (result.ready) setDetection('ready');
              else if (result.id===undefined || result.id===sequence.current) pending.current?.(result);
            }}
            onError={detectorFailed} onContentProcessDidTerminate={detectorFailed} />
        </View>}
        <View style={s.hintBar}>
          {auto && loaded && ready && !manual && <View accessible={false} style={s.steps}>
            {[0,1,2].map(i=><View key={i} style={[s.dot, (captured || state.count>i) && s.lit]} />)}
          </View>}
          <Text style={[s.hint,(retry||takeOver)&&{color:'#FFE6A2'}]} numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite">{message}</Text>
        </View>
        <View style={s.controls}>
          <Pressable disabled={shooting} accessibilityLabel={retry?'重试自动拍摄':'自动拍摄'} style={[s.mode,s.auto]}
            onPress={() => { if(retry)setDetection('loading'); update(waiting); setAuto(!auto); }}
            accessibilityRole={retry?'button':'switch'} aria-checked={retry?undefined:auto}>
            <Text numberOfLines={1} adjustsFontSizeToFit style={s.label}>{retry?'恢复自动':'自动'}</Text>
            {!retry && <View style={[s.track,auto&&s.trackOn]}><View style={s.knob}/></View>}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="手动拍摄"
            onPress={pressShutter}
            disabled={!ready || shooting} style={({pressed})=>[s.shutter,auto&&state.count>0&&{borderColor:'#5EF0B6'},(!ready||shooting||pressed)&&s.dim]}>
            <View style={[s.inner,{alignItems:'center',justifyContent:'center'}]}>
              {takeOver && <Text adjustsFontSizeToFit numberOfLines={1} style={{fontWeight:'700',fontSize:15,color:'#124982'}}>手动拍</Text>}
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={shooting} style={s.mode} onPress={systemCamera}>
            <Text numberOfLines={1} adjustsFontSizeToFit style={s.label}>系统相机</Text>
          </Pressable>
        </View>
      </>}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b1221' },
  bar: { height: 52, flexDirection: 'row', paddingHorizontal: 16, justifyContent: 'space-between', alignItems: 'center' },
  exit: { flex:1, minHeight:44, flexDirection:'row', gap:5, alignItems:'center' },
  torch: { flex:1, minHeight:44, alignItems:'flex-end', justifyContent:'center' },
  lamp: { width:42,height:42,borderRadius:21,alignItems:'center',justifyContent:'center',backgroundColor:'#1A2B40' },
  link: { color: '#B9E5FF', fontSize: 16, flexShrink:1 },
  title: { color: 'white', fontSize: 17, fontWeight: '600' },
  segment: {flexDirection:'row',backgroundColor:'#1a283d',borderRadius:25,padding:3},
  tab: {justifyContent:'center',alignItems:'center',minWidth:62,minHeight:44,borderRadius:22},
  selected: {backgroundColor:'#C3E8FF'},
  activeLabel: {color:'#0E3A59',fontWeight:'700'},
  dim: { opacity:.5 },
  count: {minWidth:21,paddingHorizontal:5,lineHeight:21,borderRadius:11,overflow:'hidden',
    color:'#bcffe6',backgroundColor:'#134336',fontSize:13,fontWeight:'600',textAlign:'center'},
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  frame: { position: 'absolute', inset: '5%' },
  target: { position:'absolute', width:22, height:22, borderWidth:2, borderRadius:11,
    borderColor:'#fff', backgroundColor:'#3695F29C' },
  clearTarget: { position:'absolute', bottom:10, alignSelf:'center', minHeight:44, justifyContent:'center',
    paddingHorizontal:17, borderRadius:22, backgroundColor:'#0B192CE6' },
  bracket: { position:'absolute', width:29,height:29, borderColor:'#FFFFFF' },
  point: { position: 'absolute', width:12, height:12, borderRadius:6, borderColor:'white', borderWidth:2 },
  engine: { position: 'absolute', height: 2, width: 2, bottom: 0, overflow: 'hidden' },
  hintBar: { minHeight:46, paddingHorizontal:14, flexDirection:'row', gap:10, alignItems:'center', justifyContent:'center' },
  hint: { color: 'white', fontSize:15, flexShrink:1 },
  steps: { flexDirection:'row',gap:3 },
  dot: { width:8,height:5,borderRadius:3,backgroundColor:'#445472' },
  lit: { backgroundColor:'#5EF0B6' },
  controls: { height: 100, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
  mode: { minWidth: 88, flexShrink:1, minHeight:46, backgroundColor:'#1A2B40', paddingHorizontal:12, alignItems:'center', justifyContent:'center', borderRadius:24 },
  auto: {flexDirection:'row',gap:6},
  track: {backgroundColor:'#53637A',width:30,height:18,borderRadius:9,padding:2},
  trackOn: {backgroundColor:'#368CCA',alignItems:'flex-end'},
  knob: {width:14,height:14,borderRadius:7,backgroundColor:'white'},
  label: { color: '#DAECFF', fontSize: 14, fontWeight: '600' },
  shutter: { padding: 5, borderWidth: 3, borderColor: 'white', borderRadius: 44 },
  inner: { width: 58, height: 58, backgroundColor: 'white', borderRadius: 29 },
});
