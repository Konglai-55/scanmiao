import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { usePalette } from './UI';

export default function ScanBar({ capture, mine, navigate }) {
  const c = usePalette();
  const { width } = useWindowDimensions();
  const { bottom, left, right } = useSafeAreaInsets();
  const x = (width-left-right)/2;
  const arc = `M0 41 H${x-77} C${x-40} 41 ${x-42} 1 ${x} 1 S${x+40} 41 ${x+77} 41 H${2*x}`;
  const bar = c.dark ? '#1B3040' : '#F1F9FF';
  const shot = '拍照扫描';

  function tab(label, target, icon, android, selected) {
    const color = selected ? c.blue : c.dim;
    return <Pressable pointerEvents="box-only" accessibilityRole="tab" accessibilityLabel={label}
      aria-selected={selected} onPress={()=>navigate(target)}
      style={({pressed})=>[s.side,pressed && s.pressed]}>
      <SymbolView name={{ios:selected ? icon+'.fill' : icon,android,web:android}}
        size={25} weight="medium" tintColor={color}/>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.35}
        style={[s.caption,{color,fontWeight:selected?'700':'500'}]}>{label}</Text>
    </Pressable>;
  }

  return <View style={{paddingBottom:Math.max(bottom,9)}}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill,{top:42,backgroundColor:bar}]} />
    <View pointerEvents="none" style={s.wave}>
      <Svg width={2*x} height={45}>
        <Path d={arc+' V45 H0 Z'} fill={bar}/>
        <Path d={arc} stroke={c.line} strokeWidth={1} fill="none"/>
      </Svg>
    </View>
    <View style={s.row}>
      {tab('首页','home','house','home',!mine)}
      <Pressable pointerEvents="box-only" accessibilityRole="button" accessibilityLabel={shot} onPress={()=>capture(true)}
        accessibilityHint="打开相机，新建扫描件"
        style={({pressed})=>[s.shot,pressed && s.pressed]}>
        <View style={s.lens}>
          <Svg width={66} height={66}>
            <Defs>
              <LinearGradient id="sky" x1="0%" x2="20%" y1="0%" y2="100%">
                <Stop offset="0%" stopColor="#BEE7FF" />
                <Stop offset="100%" stopColor="#78C4FC" />
              </LinearGradient>
            </Defs>
            <Circle cx={33} cy={33} r={33} fill="url(#sky)" />
            <Circle cx={33} cy={33} r={31.5} fill="none" stroke="#FFFFFF" strokeOpacity={.55}/>
            <Path fill={c.onPrimary} d="M21 24H24Q25 24 26 22L27 20Q28 19 30 19H36Q38 19 39 20L40 22Q41 24 42 24H45Q50 24 50 29V41Q50 46 45 46H21Q16 46 16 41V29Q16 24 21 24Z"/>
            <Circle cx={33} cy={34} r={7} stroke="#C9ECFF" strokeWidth={2.5} fill="none"/>
            <Circle cx={45} cy={29} r={1.4} fill="#C9ECFF"/>
          </Svg>
        </View>
        <Text maxFontSizeMultiplier={1.35} numberOfLines={1} style={[s.caption,{color:c.blue,fontWeight:'700'}]}>{shot}</Text>
      </Pressable>
      {tab('我的','mine','person','person',mine)}
    </View>
  </View>;
}

const s = StyleSheet.create({
  wave:{position:'absolute',left:0,right:0,top:0},
  row:{flexDirection:'row',alignItems:'flex-end',width:'100%',maxWidth:560,alignSelf:'center',paddingHorizontal:6},
  side:{flex:1,minHeight:64,alignItems:'center',justifyContent:'flex-end',paddingBottom:5,gap:6},
  shot:{width:96,alignItems:'center',paddingTop:9,paddingBottom:5,gap:7},
  lens:{alignItems:'center',justifyContent:'center',width:66,height:66,borderRadius:33,backgroundColor:'#97D5FF',
    boxShadow:'0px 4px 10px #3285BF38'},
  caption:{fontSize:13,lineHeight:18,fontWeight:'500'},
  pressed:{opacity:.65,transform:[{scale:.96}]},
});
