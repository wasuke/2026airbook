// View and navigation helpers. Independent of browser APIs.
export const DEFAULT_CALIBRATION = Object.freeze({
  scale:100, stretchX:100, stretchY:100, offsetX:0, offsetY:0,
  flipX:false, flipY:false, guide:false, animate:false
});
export const DEFAULT_BOOK = Object.freeze({
  binding:"ltr", layout:"spread", cover:true, reverse:false, page:1
});
export function makeSpreads(numPages, layout, cover) {
  const result = [];
  if (layout !== "spread") {
    for (let p=1;p<=numPages;p++) result.push([p]);
  } else {
    let p=1;
    if (cover && numPages) { result.push([null,1]); p=2; }
    for (;p<=numPages;p+=2) result.push([p,p+1<=numPages?p+1:null]);
  }
  return result;
}
export function visualOrder(spread,binding) {
  return binding === "rtl" && spread.length === 2 ? [...spread].reverse() : [...spread];
}
export function findSpread(spreads,page) {
  const i=spreads.findIndex(s=>s.includes(page)); return i < 0 ? 0 : i;
}
export function keyStep(key, binding, reverse) {
  if (key!=="ArrowLeft" && key!=="ArrowRight") return 0;
  // ESP32 emits the arrow matching physical hand direction.
  const next= binding==="rtl" ? key==="ArrowRight" : key==="ArrowLeft";
  return (next !== reverse) ? 1 : -1;
}
export function fitBook(width,height,pages,settings) {
  const w=pages.reduce((sum,p)=>sum+p.width,0);
  const h=Math.max(...pages.map(p=>p.height));
  const factor=Math.min(width*.75/w,height*.88/h)*settings.scale/100;
  return {
    width:w*factor*settings.stretchX/100,
    height:h*factor*settings.stretchY/100,
    pages:pages.map(p=>({
      width:p.width*factor*settings.stretchX/100,
      height:p.height*factor*settings.stretchY/100
    }))
  };
}
