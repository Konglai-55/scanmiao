import { Pressable, StyleSheet, Text, Image, View, useWindowDimensions, useColorScheme } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';

const day = {
  dark:false, paper:'#F4F9FD', surface:'#FFFFFF', ink:'#152D40', dim:'#566E80', line:'#DBE8F1',
  blue:'#156292', tint:'#E1F2FF', primary:'#9AD6FF', onPrimary:'#103C5C', danger:'#BB3444', warning:'#90511C',
};
const night = {
  dark:true, paper:'#0D1822', surface:'#172835', ink:'#F1F8FD', dim:'#A8BECE', line:'#304555',
  blue:'#9AD6FF', tint:'#203E53', primary:'#90D1FF', onPrimary:'#103C5C', danger:'#FF9BA8', warning:'#FFCE94',
};
const glass = isGlassEffectAPIAvailable() && isLiquidGlassAvailable();
export const usePalette = () => useColorScheme() === 'dark' ? night : day;

export function Action({ icon, label, title, onPress, primary, danger, filled, material, style, disabled }) {
  const c = usePalette();
  const color = primary ? c.onPrimary : danger ? c.danger : material ? c.ink : c.blue;
  return <Pressable pointerEvents="box-only" accessibilityRole="button" accessibilityLabel={label || title} onPress={onPress}
    accessibilityState={{ disabled: !!disabled }} disabled={disabled}
    style={({ pressed }) => [s.action, filled && { backgroundColor: c.tint },
      material && !glass && { backgroundColor: c.tint }, primary && { backgroundColor: c.primary },
      style, disabled && { opacity: .38 }, pressed && { opacity: .7, transform: [{ scale: .975 }] }]}>
    {material && glass && <GlassView pointerEvents="none" colorScheme={c.dark ? 'dark' : 'light'}
      style={[StyleSheet.absoluteFill, { borderRadius: 24 }]} />}
    {icon && <SymbolView name={icon} tintColor={color} size={primary ? 22 : 20} weight="medium" />}
    {title && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8}
      style={{ fontWeight: '600', fontSize: primary ? 17 : 16, flexShrink: 1, color }}>{title}</Text>}
  </Pressable>;
}

export function ScanCard({ title, image, hint, onPress, compact, label, caption, imageSize }) {
  const c = usePalette();
  const { width, fontScale } = useWindowDimensions();
  const size = Math.min(imageSize ?? (compact ? 72 : 124),Math.floor((width-50)/4));
  const lift = Math.round(size*(caption ? .18 : .24));
  return <Pressable accessibilityRole="button" accessibilityLabel={label || title} accessibilityHint={hint || caption} pointerEvents="box-only"
    onPress={onPress} style={({pressed})=>[s.card,{minHeight:size,paddingTop:lift,
      paddingLeft:width<350 ? 9 : width<390 ? 12 : 15,paddingRight:size},pressed && {opacity:.75,transform:[{scale:.975}]}]}>
    <View style={[StyleSheet.absoluteFill,s.backdrop,{top:lift,backgroundColor:c.tint}]} />
    <Image accessible={false} source={image} style={{position:'absolute',bottom:0,right:1,width:size,height:size}} />
    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.75} maxFontSizeMultiplier={1.12}
      style={{fontSize:width<350 ? 14 : width<375 ? 15 : 16,fontWeight:'700',color:c.ink}}>{title}</Text>
    {!!caption && width>=360 && fontScale<=1.15 && <Text numberOfLines={1} adjustsFontSizeToFit
      style={{fontSize:12,marginTop:3,color:c.blue}}>{caption}</Text>}
  </Pressable>;
}

const s = StyleSheet.create({
  card:{flex:1,justifyContent:'center'},
  backdrop:{borderRadius:18,borderCurve:'continuous'},
  action: { minHeight: 46, minWidth: 46, borderRadius: 28, flexDirection: 'row', gap: 7,
    justifyContent: 'center', alignItems: 'center' },
});
