import * as pdfjs from "./lib/pdf.mjs";
import {DEFAULT_CALIBRATION,DEFAULT_BOOK,makeSpreads,visualOrder,findSpread,keyStep,fitBook} from "./core.mjs";

const $=id=>document.getElementById(id);
const base=new URL("./lib/",import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc=new URL("pdf.worker.mjs",base).href;

const STORAGE="airbook.v1";
function readStorage(){try{return JSON.parse(localStorage.getItem(STORAGE)||"{}")||{};}catch{return {};}}
const saved=readStorage();
const storedBooks=saved.books && typeof saved.books==="object" ? saved.books : {};
const cal={...DEFAULT_CALIBRATION,...saved.cal};
const numericRanges={scale:[30,160],stretchX:[60,140],stretchY:[60,140],offsetX:[-30,30],offsetY:[-25,40]};
for(const [key,[min,max]] of Object.entries(numericRanges)){
  const val=Number(cal[key]); cal[key]=Number.isFinite(val)?Math.min(max,Math.max(min,val)):DEFAULT_CALIBRATION[key];
}
let bookSettings={...DEFAULT_BOOK};
let catalog=[],doc=null,activeId="",activeTitle="",lastCatalogId=saved.lastCatalogId||"";
let spreads=[],spreadIndex=0,loadTicket=0,renderTicket=0,loadingTask=null,renderTasks=[],lastGeometry=null;
let resizeTimer,toastTimer,renderPending=false,reading=false;
function persist(){
  if(activeId && doc) storedBooks[activeId]={...bookSettings};
  try{ localStorage.setItem(STORAGE,JSON.stringify({cal,books:storedBooks,lastCatalogId})); }catch{}
}
function message(text){$("message").textContent=text;$("message").hidden=!text;}
function toast(text){ if(reading)return; $("toast").textContent=text;$("toast").hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").hidden=true,3000);}
function updateDirectionHint(){
  const leftNext=keyStep("ArrowLeft",bookSettings.binding,bookSettings.reverse)===1;
  $("directionHint").textContent=leftNext?"左方向の手の移動：次へ ／ 右方向：前へ":"右方向の手の移動：次へ ／ 左方向：前へ";
  $("cover").disabled=bookSettings.layout!=="spread";
}
function syncControls(){
  for(const key of Object.keys(numericRanges)) {
    $(key).value=cal[key]; $(key+"Out").textContent=(key.startsWith("offset")&&cal[key]>0?"+":"")+cal[key]+"%";
  }
  for(const key of ["flipX","flipY","guide","animate"]) $(key).checked=!!cal[key];
  $("binding").value=bookSettings.binding;$("layout").value=bookSettings.layout;
  $("cover").checked=!!bookSettings.cover;$("reverse").checked=!!bookSettings.reverse;
  updateDirectionHint(); applyPlacement();
}
function controls(){
  if(!doc || !spreads.length) {
    $("prev").disabled=true;$("next").disabled=true;$("jumpBtn").disabled=true;$("pageLabel").textContent="—";
    return;
  }
  const numbers=spreads[spreadIndex].filter(n=>n!==null);
  $("pageLabel").textContent=numbers.join("–")+" / "+doc.numPages;
  $("prev").disabled=spreadIndex===0;$("next").disabled=spreadIndex>=spreads.length-1;
  $("jumpBtn").disabled=false;$("jumpPage").max=doc.numPages;$("jumpPage").value=bookSettings.page;
}
function applyPlacement(){
  const stage=$("stage"), w=stage.clientWidth,h=stage.clientHeight;
  const pos=$("bookPosition");
  pos.style.left=(w/2+w*cal.offsetX/100)+"px";pos.style.bottom=(h*cal.offsetY/100)+"px";
  $("book").style.transform="scale("+(cal.flipX?-1:1)+","+(cal.flipY?-1:1)+")";
  const frame=$("calibrationFrame");
  frame.hidden=reading||!cal.guide||!lastGeometry;
  if(lastGeometry){
    frame.style.width=lastGeometry.width+"px";frame.style.height=lastGeometry.height+"px";
    frame.style.left=(w/2+w*cal.offsetX/100-lastGeometry.width/2)+"px";
    frame.style.bottom=(h*cal.offsetY/100)+"px";
  }
}
function cancelRender(){
  renderTicket++;
  for(const r of renderTasks){try{r.cancel();}catch{}}
  renderTasks=[];
}
function releaseNodes(nodes){for(const n of nodes){if(n instanceof HTMLCanvasElement){n.width=0;n.height=0;}}}
function clearBook(){const b=$("book");releaseNodes([...b.children]);b.replaceChildren();lastGeometry=null;applyPlacement();}
function resizeExisting(){
  if(!lastGeometry?.source)return;
  const size=fitBook($("stage").clientWidth,$("stage").clientHeight,lastGeometry.source,cal);
  [...$("book").children].forEach((n,i)=>{n.style.width=size.pages[i].width+"px";n.style.height=size.pages[i].height+"px";});
  lastGeometry={...size,source:lastGeometry.source};applyPlacement();
}
function scheduleRender(){
  resizeExisting();
  clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>renderSpread(false),220);
}
function setupSpreads(anchor=bookSettings.page){
  if(!doc)return;
  spreads=makeSpreads(doc.numPages,bookSettings.layout,bookSettings.cover);
  const p=Math.max(1,Math.min(doc.numPages,Math.trunc(Number(anchor)||1)));
  spreadIndex=findSpread(spreads,p);bookSettings.page=p;
  controls();
}
async function renderSpread(animate=false){
  if(!doc||!spreads.length)return;
  cancelRender();const token=renderTicket;const pdf=doc;
  const slots=visualOrder(spreads[spreadIndex],bookSettings.binding);
  const pendingNodes=[];
  renderPending=true;
  try{
    const loaded=await Promise.all(slots.map(n=>n===null?null:pdf.getPage(n)));
    if(token!==renderTicket||doc!==pdf)return;
    const first=loaded.find(Boolean);
    const source=loaded.map(p=>{const v=(p||first).getViewport({scale:1});return {width:v.width,height:v.height};});
    const size=fitBook($("stage").clientWidth,$("stage").clientHeight,source,cal);
    const tasks=loaded.map((p,i)=>{
      const css=size.pages[i];let node;
      if(!p){node=document.createElement("div");node.className="blank";node.setAttribute("aria-hidden","true");}
      else{
        node=document.createElement("canvas");node.setAttribute("aria-label","PDFページ "+slots[i]);
        const viewport=p.getViewport({scale:1});
        const dpr=Math.min(window.devicePixelRatio||1,2.5);
        // Render at the larger axis scale; cap the memory cost per page.
        const pixelScale=Math.min(Math.max(css.width/viewport.width,css.height/viewport.height)*dpr,
          4096/Math.max(viewport.width,viewport.height),Math.sqrt(5000000/(viewport.width*viewport.height)));
        const target=p.getViewport({scale:Math.max(.05,pixelScale)});
        node.width=Math.ceil(target.width);node.height=Math.ceil(target.height);
        const task=p.render({canvas:node,canvasContext:node.getContext("2d",{alpha:false}),viewport:target,background:"#ffffff"});
        renderTasks.push(task);
        node._renderTask=task;
      }
      node.style.width=css.width+"px";node.style.height=css.height+"px";pendingNodes.push(node);
      return node._renderTask?.promise || Promise.resolve();
    });
    await Promise.all(tasks);
    if(token!==renderTicket||doc!==pdf){releaseNodes(pendingNodes);return;}
    const book=$("book");const old=[...book.children];book.replaceChildren(...pendingNodes);releaseNodes(old);
    lastGeometry={...size,source};applyPlacement();message("");
    if(animate&&cal.animate&&!window.matchMedia("(prefers-reduced-motion: reduce)").matches){
      book.animate([{opacity:.15},{opacity:1}],{duration:170,easing:"ease-out"});
    }
  }catch(e){
    releaseNodes(pendingNodes);
    if(token===renderTicket && e?.name!=="RenderingCancelledException") {message("PDFページを表示できません。設定から別の書籍を開いてください。");console.error(e);}
  }finally{if(token===renderTicket){renderTasks=[];renderPending=false;}}
}
async function openPdf(source,id,title,defaults={},catalogId=""){
  const ticket=++loadTicket;cancelRender();
  if(loadingTask){try{await loadingTask.destroy();}catch{}}
  if(ticket!==loadTicket)return;
  loadingTask=null;doc=null;spreads=[];clearBook();controls();
  activeTitle=title;activeId=id;$("bookName").textContent=title;message("PDFを読み込んでいます…");
  try{
    const task=pdfjs.getDocument({...source,
      cMapUrl:new URL("cmaps/",base).href,cMapPacked:true,
      standardFontDataUrl:new URL("standard_fonts/",base).href,
      wasmUrl:new URL("wasm/",base).href,iccUrl:new URL("iccs/",base).href,
      isEvalSupported:false
    });
    loadingTask=task;
    task.onPassword=(updatePassword,reason)=>{
      if(ticket!==loadTicket)return;
      const pass=window.prompt(reason===2?"パスワードが違います。もう一度入力してください。":"PDFのパスワードを入力してください。");
      if(pass===null){task.destroy();message("PDFの読み込みを中止しました。");return;}
      updatePassword(pass);
    };
    const pdf=await task.promise;
    if(ticket!==loadTicket){try{await task.destroy();}catch{}return;}
    doc=pdf;
    bookSettings={...DEFAULT_BOOK,...defaults,...storedBooks[id]};
    if(!["ltr","rtl"].includes(bookSettings.binding))bookSettings.binding="ltr";
    if(!["spread","prespread","single"].includes(bookSettings.layout))bookSettings.layout="spread";
    if(catalogId)lastCatalogId=catalogId;
    setupSpreads();syncControls();persist();await renderSpread();
  }catch(e){
    if(ticket!==loadTicket)return;
    message("PDFを開けません。ファイル名、公開パス、PDFの形式を確認してください。");
    console.error(e);
  }
}
function selectCatalog(id){
  const item=catalog.find(b=>b.id===id);if(!item)return;
  $("bookSelect").value=id;$("localFile").value="";
  openPdf({url:new URL(item.file,location.href).href},"catalog:"+id,item.title,item.settings||{},id);
}
function navigate(step){
  if(!doc)return;
  const target=Math.max(0,Math.min(spreads.length-1,spreadIndex+step));
  if(target===spreadIndex)return;
  spreadIndex=target;bookSettings.page=spreads[target].find(n=>n!==null);
  controls();persist();renderSpread(true);
}
function goPage(){
  if(!doc)return;
  const p=Math.min(doc.numPages,Math.max(1,Math.trunc(Number($("jumpPage").value)||1)));
  spreadIndex=findSpread(spreads,p);bookSettings.page=p;controls();persist();renderSpread();
}
function setReading(value){
  reading=value;document.body.classList.toggle("reading",reading);
  if(reading){$("panel").hidden=true;$("settingsBtn").setAttribute("aria-expanded","false");$("toast").hidden=true;$("stage").focus({preventScroll:true});}
  applyPlacement();
}
function setPanel(value){
  if(value)setReading(false);
  $("panel").hidden=!value;$("settingsBtn").setAttribute("aria-expanded",String(value));
  if(!value)$("stage").focus({preventScroll:true});
}
$("settingsBtn").onclick=()=>setPanel($("panel").hidden);
$("closePanel").onclick=()=>setPanel(false);
$("hideBtn").onclick=()=>setReading(true);
$("prev").onclick=()=>navigate(-1);$("next").onclick=()=>navigate(1);
$("jumpBtn").onclick=goPage;
$("jumpPage").addEventListener("keydown",e=>{if(e.key==="Enter")goPage();});
$("bookSelect").onchange=e=>{if(e.target.value)selectCatalog(e.target.value);};
$("localFile").onchange=async e=>{
  const f=e.target.files?.[0];if(!f)return;
  $("bookSelect").value="";
  try{
    const bytes=new Uint8Array(await f.arrayBuffer());
    await openPdf({data:bytes},"local:"+f.name+":"+f.size+":"+f.lastModified,f.name);
  }catch{message("端末内のPDFを読み込めませんでした。");}
};
for(const k of ["binding","layout","cover","reverse"]){
  $(k).addEventListener("change",()=>{
    bookSettings[k]=$(k).type==="checkbox"?$(k).checked:$(k).value;
    updateDirectionHint();setupSpreads();persist();
    if(k!=="reverse")renderSpread();
  });
}
for(const k of Object.keys(numericRanges)){
  $(k).addEventListener("input",()=>{
    cal[k]=Number($(k).value);$(k+"Out").textContent=(k.startsWith("offset")&&cal[k]>0?"+":"")+cal[k]+"%";
    persist();
    if(k==="offsetX"||k==="offsetY")applyPlacement();else scheduleRender();
  });
}
for(const k of ["flipX","flipY","guide","animate"]){
  $(k).addEventListener("change",()=>{cal[k]=$(k).checked;persist();applyPlacement();});
}
$("resetCalibration").onclick=()=>{const animate=cal.animate;Object.assign(cal,DEFAULT_CALIBRATION,{animate});syncControls();persist();scheduleRender();toast("表示設定を初期値に戻しました。");};
$("fullscreenBtn").onclick=async()=>{
  try{
    if(document.fullscreenElement){await document.exitFullscreen();}
    else if(document.documentElement.requestFullscreen){await document.documentElement.requestFullscreen();setReading(true);}
    else{toast("Safariの共有メニューからホーム画面に追加してください。");}
  }catch{toast("全画面表示はこのブラウザでは利用できません。");}
};
window.addEventListener("keydown",e=>{
  if(e.ctrlKey||e.altKey||e.metaKey||e.isComposing)return;
  const interactive=e.target instanceof HTMLElement && (["INPUT","SELECT","TEXTAREA"].includes(e.target.tagName)||e.target.isContentEditable);
  if(!interactive && (e.key==="Escape"||e.key.toLowerCase()==="s")){
    e.preventDefault();if(e.repeat)return;
    if(reading)setReading(false);else if(!$("panel").hidden)setPanel(false);else setReading(true);return;
  }
  if(interactive)return;
  const step=keyStep(e.key,bookSettings.binding,bookSettings.reverse);
  if(step){e.preventDefault();if(!e.repeat)navigate(step);}
});
$("stage").addEventListener("click",e=>{
  if(reading && e.clientY <= Math.max(120,window.innerHeight*.22))setReading(false);
});
window.addEventListener("resize",scheduleRender);
window.visualViewport?.addEventListener("resize",scheduleRender);

async function init(){
  syncControls();controls();
  try{
    const r=await fetch("./books/books.json",{cache:"no-cache"});if(!r.ok)throw Error("catalog");
    const data=await r.json();
    catalog=data.books.filter(b=>typeof b.id==="string"&&typeof b.title==="string"&&typeof b.file==="string");
    for(const b of catalog){const o=document.createElement("option");o.value=b.id;o.textContent=b.title;$("bookSelect").append(o);}
    const query=new URLSearchParams(location.search).get("book");
    const initial=catalog.find(b=>b.id===query)||catalog.find(b=>b.id===lastCatalogId)||catalog[0];
    if(initial)selectCatalog(initial.id);else message("設定・書籍からPDFを開いてください。");
  }catch(e){message("書籍一覧を読み込めません。設定からPDFを直接開けます。");$("catalogNote").textContent="books/books.json を確認してください。端末内PDFも開けます。";}
}
init();
