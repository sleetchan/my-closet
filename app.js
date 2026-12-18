'use strict';
/* My Closet — PERSONAL COLLECTION
   独立型PWA。データは端末内IndexedDBに保存。AIは利用者自身のAPIキーで接続。 */
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,9);
const yen=n=>(n==null||n===''||isNaN(n))?'—':'¥'+Number(n).toLocaleString('ja-JP');
const todayStr=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const fmtDate=s=>s?s.replace(/-/g,'/'):'—';

/* ---------- IndexedDB ---------- */
const STORES=['items','outfits','calendar','rooms','trips','settings','aiUsage','trash','inspiration','fittingProfiles','folders','notifications','conflicts'];
/* クラウド同期対象ストア（settings/notificationsは対象外。設定の同期項目は別レコードで扱う） */
const SYNC_STORES=['items','outfits','calendar','rooms','trips','aiUsage','trash','inspiration','fittingProfiles','folders'];
let db=null;
function openDB(){return new Promise((res,rej)=>{
  const r=indexedDB.open('my-closet',3);
  r.onupgradeneeded=()=>{const d=r.result;STORES.forEach(s=>{if(!d.objectStoreNames.contains(s))d.createObjectStore(s,{keyPath:'id'})})};
  r.onsuccess=()=>{db=r.result;res()}; r.onerror=()=>rej(r.error);
})}
function tx(store,mode){return db.transaction(store,mode).objectStore(store)}
function dbAll(store){return new Promise((res,rej)=>{const q=tx(store,'readonly').getAll();q.onsuccess=()=>res(q.result||[]);q.onerror=()=>rej(q.error)})}
function dbPutRaw(store,obj){return new Promise((res,rej)=>{const q=tx(store,'readwrite').put(obj);q.onsuccess=()=>res(obj);q.onerror=()=>rej(q.error)})}
function dbDelRaw(store,id){return new Promise((res,rej)=>{const q=tx(store,'readwrite').delete(id);q.onsuccess=()=>res();q.onerror=()=>rej(q.error)})}
function dbGet(store,id){return new Promise((res,rej)=>{const q=tx(store,'readonly').get(id);q.onsuccess=()=>res(q.result||null);q.onerror=()=>rej(q.error)})}
/* 同期メタデータ付与：通常の書き込みはすべてここを通る。
   _rev=リビジョン、_dirty=未同期変更、_ownerId=所有アカウント、_deletedAt=削除墓標、
   _baseRev/_baseAt=最後に同期した時点のリビジョン/更新日時（競合判定用） */
async function dbPut(store,obj){
  if(SYNC_STORES.includes(store)&&obj&&obj.id!=null){
    const prev=await dbGet(store,obj.id).catch(()=>null);
    obj._rev=Math.max(obj._rev||0,prev?._rev||0)+1;
    obj._dirty=true;
    if(obj._ownerId===undefined)obj._ownerId=prev?._ownerId??S.settings?.activeOwnerId??null;
    if(prev){obj._baseRev=prev._baseRev||0;obj._baseAt=prev._baseAt||0}
    if(!obj.updatedAt||obj.updatedAt<=(prev?.updatedAt||0))obj.updatedAt=Date.now();
    if(obj._deletedAt&&prev&&!prev._deletedAt&&obj._restored){delete obj._deletedAt;delete obj._restored}
    const r=await dbPutRaw(store,obj);scheduleSync();return r;
  }
  return dbPutRaw(store,obj);
}
/* 同期対象ストアの削除は物理削除せず墓標（tombstone）として残し、削除を他端末へ伝播させる */
async function dbDel(store,id){
  if(SYNC_STORES.includes(store)){
    const prev=await dbGet(store,id).catch(()=>null);
    if(prev){prev._deletedAt=Date.now();prev.updatedAt=Date.now();
      prev._rev=(prev._rev||0)+1;prev._dirty=true;
      await dbPutRaw(store,prev);scheduleSync();return}
    return;
  }
  return dbDelRaw(store,id);
}
async function dbClear(store){
  if(SYNC_STORES.includes(store)){
    for(const o of await dbAll(store))if(!o._deletedAt)await dbDel(store,o.id);
    return;
  }
  return new Promise((res,rej)=>{const q=tx(store,'readwrite').clear();q.onsuccess=()=>res();q.onerror=()=>rej(q.error)});
}

/* ---------- 定数 ---------- */
const CATEGORIES=[
 {key:'OUTER',jp:'アウター',subs:['ダウン','ウールコート','ジャケット','ブルゾン','ケープ','トレンチコート','その他'],dims:['着丈','身幅','肩幅','袖丈']},
 {key:'TOPS',jp:'トップス',subs:['ニット','カーディガン','ブラウス','シャツ','Tシャツ','キャミソール','スウェット','その他'],dims:['着丈','身幅','肩幅','袖丈']},
 {key:'BOTTOMS',jp:'ボトムス',subs:['ミニスカート','ロングスカート','ショートパンツ','デニム','スラックス','その他'],dims:['ウエスト','ヒップ','総丈','股下']},
 {key:'DRESS',jp:'ワンピース',subs:['ミニワンピース','ロングワンピース','セットアップ','その他'],dims:['着丈','身幅','肩幅','袖丈','ウエスト']},
 {key:'SHOES',jp:'シューズ',subs:['ロングブーツ','ショートブーツ','パンプス','スニーカー','サンダル','ローファー','その他'],dims:['サイズ(cm)','ヒール高','ソール高','筒丈']},
 {key:'BAGS',jp:'バッグ',subs:['ハンドバッグ','ショルダーバッグ','トートバッグ','リュック','ミニバッグ','その他'],dims:['幅','高さ','マチ','持ち手']},
 {key:'ACCESSORIES',jp:'アクセサリー',subs:['ネックレス','ピアス','イヤリング','リング','ブレスレット','ヘアアクセサリー','その他'],dims:[]},
 {key:'OTHERS',jp:'その他',subs:['マフラー','帽子','ベルト','タイツ','靴下','インナー','その他'],dims:[]},
];
function allCategories(){const custom=(S.settings?.customCats||[]).map(c=>({key:c.key,jp:c.jp,subs:c.subs||['その他'],dims:c.dims||[]}));
  return [...CATEGORIES.map(c=>{const ex=(S.settings?.customSubs||{})[c.key]||[];
    return ex.length?{...c,subs:[...c.subs.filter(x=>x!=='その他'),...ex,'その他']}:c}),...custom]}
const catOf=k=>allCategories().find(c=>c.key===k)||CATEGORIES[7];
const THEMES=[
 {name:'パウダーピンク',c:['#FFFCFC','#F6EDEF','#E3D3D7','#B58F99','#3F3336']},
 {name:'ピュアホワイト',c:['#FFFFFF','#F7F7F7','#DEDEDE','#777777','#171717']},
 {name:'アイボリー',c:['#FAF8F3','#F0EBE2','#D8CFC1','#A18E77','#302A24']},
 {name:'ホワイトグレージュ',c:['#FAF9F7','#EFEBE6','#D8D3CC','#93877C','#252321']},
 {name:'アイスブルー',c:['#FCFDFE','#EBF0F5','#D3DDE6','#8CA4BC','#27323C']},
 {name:'バタークリーム',c:['#FFFDF5','#F6F0DE','#E5DBC0','#B6A478','#38332A']},
];
const STATUS_JP={owned:'所有中',wishlist:'欲しいもの',saleCandidate:'売却候補',listed:'出品中',sold:'売却済み'};

/* ---------- 状態 ---------- */
let S={items:[],outfits:[],calendar:[],rooms:[],trips:[],aiUsage:[],trash:[],inspiration:[],fittingProfiles:[],folders:[],notifications:[],
 settings:null,view:'home',viewArg:null,backStack:[]};
const defaultSettings=()=>({id:'main',theme:0,cols:3,listMode:'brand',showPrice:false,height:158,measures:{},
 ai:{key:'',endpoint:'https://api.openai.com/v1',model:'gpt-4o-mini',imageModel:'gpt-image-1',budget:500,textCost:3,imageCost:25,proxyUrl:'',imageSize:'1024x1536',priceTable:{}},
 supabase:{url:'',anonKey:''},customCats:[],customSubs:{},pinHash:'',lastBackupAt:null,lastSyncAt:null,recordRemindTime:'21:00',activeOwnerId:null,fetchProxyUrl:'',guideLines:false,
 weatherCity:'東京',weatherLat:35.6762,weatherLon:139.6503,notifications:{budget:true,backup:true,record:false,wishlist:true},
 mannequinPlacements:{},defaultRoomId:null,layout:'magazine'});
S.settings=defaultSettings(); /* 読込前・読込失敗時でも画面が落ちない初期値 */
async function loadAll(){
  const st=await dbAll('settings'); S.settings=Object.assign(defaultSettings(),st[0]||{});
  const owner=S.settings.activeOwnerId??null;
  for(const s of ['items','outfits','calendar','rooms','trips','aiUsage','trash','inspiration','fittingProfiles','folders','notifications']){
    const all=await dbAll(s);
    /* 墓標（削除済み）と、別アカウント所有のレコードは画面に出さない */
    S[s]=SYNC_STORES.includes(s)?all.filter(o=>!o._deletedAt&&(o._ownerId??null)===owner):all;
  }
  S.settings.ai=Object.assign(defaultSettings().ai,S.settings.ai||{});
  S.settings.supabase=Object.assign({url:'',anonKey:''},S.settings.supabase||{});
  if(S.settings.activeOwnerId===undefined)S.settings.activeOwnerId=null;
  S.settings.notifications=Object.assign(defaultSettings().notifications,S.settings.notifications||{});
  if(!S.rooms.length){const r={id:uid(),name:'My Favorite',bg:'ivory',placements:[],isDefault:true,order:0,createdAt:Date.now()};
    await dbPut('rooms',r);S.rooms=[r];S.settings.defaultRoomId=r.id;await saveSettings();}
}
async function saveSettings(){S.settings._settingsDirty=true;await dbPutRaw('settings',S.settings);scheduleSync()}
function applyTheme(){const t=THEMES[S.settings.theme]||THEMES[0];const r=document.documentElement.style;
  r.setProperty('--bg',t.c[0]);r.setProperty('--sub',t.c[1]);r.setProperty('--line',t.c[2]);
  r.setProperty('--accent',t.c[3]);r.setProperty('--ink',t.c[4]);
  const m=document.querySelector('meta[name=theme-color]');if(m)m.content=t.c[0];}
const itemById=id=>S.items.find(i=>i.id===id);
const ownedItems=()=>S.items.filter(i=>['owned','saleCandidate','listed'].includes(i.status));
const wishItems=()=>S.items.filter(i=>i.status==='wishlist');
function mainImg(item,preferCutout=true){if(!item||!item.images||!item.images.length)return null;
  const im=item.images[item.mainImage||0]||item.images[0];
  if(preferCutout&&(im.cutout||im.cutoutPath))return resolveImg({...im,src:''});
  return resolveImg(im)}
function thumbImg(item){if(!item||!item.images||!item.images.length)return null;
  const im=item.images[item.mainImage||0]||item.images[0];
  return im.thumb||resolveImg(im)}
function toast(msg){const t=document.createElement('div');t.className='toast';t.textContent=msg;$('#toastRoot').appendChild(t);
  setTimeout(()=>{t.style.opacity='0';t.style.transition='opacity .3s';setTimeout(()=>t.remove(),320)},2600)}

/* ---------- 画像処理 ---------- */
function fileToDataURL(file,maxSide=1200){return new Promise((res,rej)=>{
  const img=new Image();const url=URL.createObjectURL(file);
  img.onload=()=>{URL.revokeObjectURL(url);
    const scale=Math.min(1,maxSide/Math.max(img.width,img.height));
    const c=document.createElement('canvas');c.width=Math.round(img.width*scale);c.height=Math.round(img.height*scale);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    const isPng=/png/i.test(file.type);
    res(c.toDataURL(isPng?'image/png':'image/jpeg',0.88))};
  img.onerror=rej;img.src=url;})}
function pickFiles(cb){const fp=$('#filePicker');fp.value='';fp.onchange=async()=>{
  const files=[...fp.files];if(!files.length)return;
  const urls=[];for(const f of files)urls.push(await fileToDataURL(f));cb(urls)};fp.click()}
/* 白背景の簡易透過（端から連結した明るい背景を除去） */
function removeWhiteBg(dataURL,tolerance=32){return new Promise(res=>{
  const img=new Image();img.onload=()=>{
    const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    const d=ctx.getImageData(0,0,c.width,c.height),px=d.data,W=c.width,H=c.height;
    const isBg=i=>{const r=px[i],g=px[i+1],b=px[i+2];return r>255-tolerance&&g>255-tolerance&&b>255-tolerance&&Math.max(r,g,b)-Math.min(r,g,b)<28};
    const seen=new Uint8Array(W*H),stack=[];
    for(let x=0;x<W;x++){stack.push(x,(H-1)*W+x)}for(let y=0;y<H;y++){stack.push(y*W,y*W+W-1)}
    while(stack.length){const p=stack.pop();if(p<0||p>=W*H||seen[p])continue;seen[p]=1;
      if(!isBg(p*4))continue;px[p*4+3]=0;
      const x=p%W,y=(p/W)|0;
      if(x>0)stack.push(p-1);if(x<W-1)stack.push(p+1);if(y>0)stack.push(p-W);if(y<H-1)stack.push(p+W);}
    ctx.putImageData(d,0,0);res(c.toDataURL('image/png'))};
  img.src=dataURL;})}


/* 背景透過の手動修正（消しゴム／復元ブラシ・拡大・取り消し） */
function cutoutEditorModal(im,onSave,onBack){
  openModal(`<button class="close-x" id="ceClose">×</button><h2>Cutout</h2><div class="page-sub">背景透過の手動修正</div>
   <p class="muted small">自動透過は白〜淡色背景の除去です。白い洋服の一部が消えた場合は「復元ブラシ」で戻し、残った背景は「消しゴム」で消してください。複雑な背景やモデル着用画像からの洋服だけの抽出は、自動処理では難しい場合があります。</p>
   <div class="toolbar">
     <button class="chip active" id="ceErase">消しゴム</button>
     <button class="chip" id="ceRestore">復元ブラシ</button>
     <button class="chip" id="ceToggle">元画像／透過 切替</button>
     <button class="chip" id="ceUndo">取り消し</button>
     <button class="chip" id="ceRedo">やり直し</button>
   </div>
   <label>ブラシサイズ</label><input type="range" id="ceBrush" min="6" max="90" value="34">
   <label>拡大表示</label><input type="range" id="ceZoom" min="100" max="260" value="100">
   <div class="cutout-stage" id="ceStage"><canvas id="ceCanvas"></canvas></div>
   <div class="row" style="margin-top:16px"><button class="btn ghost" id="ceCancel" style="flex:1">キャンセル</button>
   <button class="btn" id="ceSave" style="flex:2">透過画像として保存</button></div>`);
  const canvas=$('#ceCanvas'),ctx=canvas.getContext('2d');
  const orig=new Image(),work=new Image();let mode='erase',showOrig=false;
  let undoStack=[],redoStack=[];
  const snapshot=()=>canvas.toDataURL('image/png');
  const restoreFrom=url=>{const i=new Image();i.onload=()=>{ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(i,0,0,canvas.width,canvas.height)};i.src=url};
  orig.onload=()=>{canvas.width=orig.width;canvas.height=orig.height;
    work.onload=()=>{ctx.drawImage(work,0,0,canvas.width,canvas.height)};
    work.src=im.cutout||im.src;};
  orig.src=im.src;
  $('#ceErase').onclick=()=>{mode='erase';$('#ceErase').classList.add('active');$('#ceRestore').classList.remove('active')};
  $('#ceRestore').onclick=()=>{mode='restore';$('#ceRestore').classList.add('active');$('#ceErase').classList.remove('active')};
  $('#ceToggle').onclick=()=>{showOrig=!showOrig;
    canvas.style.opacity=showOrig?'0.35':'1';
    $('#ceStage').style.backgroundImage=showOrig?`url(${im.src})`:'';
    $('#ceStage').style.backgroundSize='100% 100%'};
  $('#ceZoom').oninput=e=>{canvas.style.width=e.target.value+'%';
    $('#ceStage').style.overflow='auto'};
  $('#ceUndo').onclick=()=>{if(!undoStack.length)return;redoStack.push(snapshot());restoreFrom(undoStack.pop())};
  $('#ceRedo').onclick=()=>{if(!redoStack.length)return;undoStack.push(snapshot());restoreFrom(redoStack.pop())};
  let drawing=false;
  const pos=e=>{const r=canvas.getBoundingClientRect();
    return{x:(e.clientX-r.left)/r.width*canvas.width,y:(e.clientY-r.top)/r.height*canvas.height,
      r:+$('#ceBrush').value/2/r.width*canvas.width}};
  const paint=e=>{const p=pos(e);ctx.save();ctx.beginPath();ctx.arc(p.x,p.y,p.r,0,7);ctx.clip();
    if(mode==='erase'){ctx.globalCompositeOperation='destination-out';
      ctx.fillStyle='rgba(0,0,0,1)';ctx.fillRect(p.x-p.r,p.y-p.r,p.r*2,p.r*2)}
    else{ctx.globalCompositeOperation='source-over';ctx.drawImage(orig,0,0,canvas.width,canvas.height)}
    ctx.restore()};
  canvas.addEventListener('pointerdown',e=>{drawing=true;canvas.setPointerCapture(e.pointerId);
    undoStack.push(snapshot());if(undoStack.length>25)undoStack.shift();redoStack=[];paint(e)});
  canvas.addEventListener('pointermove',e=>{if(drawing)paint(e)});
  canvas.addEventListener('pointerup',()=>drawing=false);
  $('#ceSave').onclick=()=>{im.cutout=snapshot();closeModal();if(onBack)onBack();onSave&&onSave()};
  const back=()=>{closeModal();if(onBack)onBack()};
  $('#ceCancel').onclick=back;$('#ceClose').onclick=back;
}

/* ---------- モーダル ---------- */
function openModal(html){$('#modalRoot').innerHTML=`<div class="modal-back" id="modalBack"><div class="modal">${html}</div></div>`;
  $('#modalBack').addEventListener('click',e=>{if(e.target.id==='modalBack')closeModal()});}
function closeModal(){$('#modalRoot').innerHTML=''}
function confirmModal(title,body,okLabel='実行する'){return new Promise(res=>{
  let done=false;const finish=v=>{if(done)return;done=true;closeModal();res(v)};
  openModal(`<button class="close-x" data-x>×</button><h2>${esc(title)}</h2><div>${body}</div>
   <div class="row" style="margin-top:22px"><button class="btn ghost" data-x style="flex:1">キャンセル</button>
   <button class="btn" id="cfOk" style="flex:1">${esc(okLabel)}</button></div>`);
  $$('#modalRoot [data-x]').forEach(b=>b.onclick=()=>finish(false));
  $('#cfOk').onclick=()=>finish(true);
  $('#modalBack').addEventListener('click',e=>{if(e.target.id==='modalBack')finish(false)});})}

/* ---------- ルーター ---------- */
const VIEWS={};
function nav(view,arg=null,push=true){
  if(push&&S.view!==view)S.backStack.push({view:S.view,arg:S.viewArg});
  S.view=view;S.viewArg=arg;
  $$('#bottomnav button').forEach(b=>b.classList.toggle('active',b.dataset.nav===view||(view==='settings'&&false)));
  $('#backBtn').classList.toggle('hidden',!S.backStack.length);
  window.scrollTo(0,0);render();
}
function render(){const fn=VIEWS[S.view]||VIEWS.home;$('#view').innerHTML='';fn($('#view'),S.viewArg)}
$('#bottomnav').addEventListener('click',e=>{const b=e.target.closest('[data-nav]');if(!b)return;S.backStack=[];nav(b.dataset.nav,null,false)});
$('#backBtn').onclick=()=>{const p=S.backStack.pop();if(p)nav(p.view,p.arg,false);else nav('home',null,false)};
$('#settingsBtn').onclick=()=>nav('settings');

/* ---------- 共通部品 ---------- */
const HEART_SVG=f=>`<svg viewBox="0 0 24 24" fill="${f?'currentColor':'none'}" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M12 20s-7-4.6-9.3-9A5.2 5.2 0 0 1 12 6.4 5.2 5.2 0 0 1 21.3 11C19 15.4 12 20 12 20Z"/></svg>`;
function itemCardHTML(item,opts={}){
  const img=thumbImg(item);const showP=S.settings.showPrice&&opts.price!==false;
  const price=item.status==='wishlist'?item.listPrice:item.pricePaid;
  return `<button class="item-card" data-item="${item.id}">
    <div class="ph">${img?`<img src="${img}" alt="" loading="lazy">`:`<div class="noimg">${esc(item.brand||'NO IMAGE')}</div>`}</div>
    ${opts.select?`<span class="sel-check ${opts.selected?'on':''}">${opts.selected?'✓':''}</span>`
      :`<span class="fav-btn" data-fav="${item.id}" role="button" aria-label="お気に入り">${HEART_SVG(item.favorite)}</span>`}
    ${S.settings.listMode!=='photo'?`<div class="brand">${esc(item.brand||'')}</div>`:''}
    ${['name','info'].includes(S.settings.listMode)?`<div class="name">${esc(item.name)}</div>`:''}
    ${showP&&price!=null?`<div class="price">${yen(price)}</div>`:''}
    ${opts.extra||''}</button>`;
}
function bindItemCards(root,handler){
  root.querySelectorAll('[data-fav]').forEach(el=>el.onclick=async e=>{
    e.stopPropagation();e.preventDefault();
    const it=itemById(el.dataset.fav);if(!it)return;
    it.favorite=!it.favorite;it.updatedAt=Date.now();await dbPut('items',it);
    el.innerHTML=HEART_SVG(it.favorite);});
  root.querySelectorAll('[data-item]').forEach(el=>el.onclick=e=>{
    if(e.target.closest('[data-fav]'))return;handler(el.dataset.item)});}
function emptyHTML(en,jp,btnHtml=''){return `<div class="empty"><div class="en">${en}</div><p>${jp}</p>${btnHtml}</div>`}
function wearStats(itemId){const days=new Set();let last=null;
  S.calendar.filter(c=>c.status==='worn'&&(c.itemIds||[]).includes(itemId)).forEach(c=>{days.add(c.date);if(!last||c.date>last)last=c.date});
  return{count:days.size,last}}

/* ---------- 天気（Open-Meteo・キー不要） ---------- */
const WCODE={0:'快晴',1:'晴れ',2:'晴れ時々曇り',3:'曇り',45:'霧',48:'霧',51:'小雨',53:'小雨',55:'小雨',61:'雨',63:'雨',65:'大雨',71:'雪',73:'雪',75:'大雪',80:'にわか雨',81:'にわか雨',82:'激しい雨',95:'雷雨'};
async function fetchWeather(){
  const key='mc-weather';try{const c=JSON.parse(localStorage.getItem(key)||'null');
    if(c&&Date.now()-c.at<3600e3&&c.lat===S.settings.weatherLat)return c.data}catch(e){}
  const u=`https://api.open-meteo.com/v1/forecast?latitude=${S.settings.weatherLat}&longitude=${S.settings.weatherLon}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTokyo&forecast_days=1`;
  const r=await fetch(u);if(!r.ok)throw new Error('weather');const j=await r.json();
  const data={temp:Math.round(j.current.temperature_2m),code:j.current.weather_code,wind:Math.round(j.current.wind_speed_10m),
    max:Math.round(j.daily.temperature_2m_max[0]),min:Math.round(j.daily.temperature_2m_min[0]),
    rain:j.daily.precipitation_probability_max?.[0]??null,at:new Date().toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'})};
  localStorage.setItem(key,JSON.stringify({at:Date.now(),lat:S.settings.weatherLat,data}));return data;
}

/* ---------- ハンガールーム背景（CSS/SVG描画・架空の服なし） ---------- */
function roomBgSVG(kind){
  const pal={ivory:['#f6f1ea','#efe8dd','#e7ddcf','#c9b89e'],white:['#fbfbfb','#f2f2f2','#e6e6e6','#c8c8c8'],
    paris:['#f4efe8','#ece2d4','#ddcfba','#b49b78'],greige:['#f1ede8','#e6ded4','#d8ccbd','#a89480'],
    mono:['#f4f4f4','#e9e9e9','#d9d9d9','#9a9a9a']}[kind]||['#f6f1ea','#efe8dd','#e7ddcf','#c9b89e'];
  return `<svg class="room-bg" viewBox="0 0 400 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
   <defs><linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pal[0]}"/><stop offset="1" stop-color="${pal[1]}"/></linearGradient>
   <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fdfcfb"/><stop offset="1" stop-color="${pal[2]}"/></linearGradient></defs>
   <rect width="400" height="400" fill="url(#wall)"/><rect y="400" width="400" height="100" fill="url(#floor)"/>
   ${[0,1,2,3,4,5].map(i=>`<line x1="${i*80}" y1="400" x2="${i*80-40}" y2="500" stroke="${pal[2]}" stroke-width="1"/>`).join('')}
   <line x1="0" y1="400" x2="400" y2="400" stroke="${pal[3]}" stroke-width="1"/>
   <circle cx="200" cy="185" r="86" fill="none" stroke="#fff" stroke-width="10" opacity=".85"/>
   <circle cx="200" cy="185" r="86" fill="#fbf8f4" opacity=".55"/>
   <circle cx="200" cy="185" r="92" fill="none" stroke="${pal[3]}" stroke-width="1" opacity=".6"/>
   <rect x="18" y="70" width="86" height="300" fill="none" stroke="${pal[2]}"/>
   ${[140,215,290].map(y=>`<line x1="18" y1="${y}" x2="104" y2="${y}" stroke="${pal[2]}"/>`).join('')}
   <rect x="300" y="60" width="88" height="310" fill="${pal[1]}" opacity=".7"/>
   ${[318,340,362].map(x=>`<line x1="${x}" y1="60" x2="${x}" y2="370" stroke="${pal[2]}"/>`).join('')}
   <line x1="292" y1="108" x2="396" y2="108" stroke="#c9a86a" stroke-width="3"/>
   <rect x="120" y="352" width="160" height="26" rx="4" fill="#fff" stroke="${pal[2]}"/>
   <line x1="200" y1="352" x2="200" y2="378" stroke="${pal[2]}"/>
   ${[70,200,330].map(x=>`<circle cx="${x}" cy="26" r="4" fill="#fff" opacity=".9"/>`).join('')}
  </svg>`;
}

/* ---------- ホーム ---------- */
let roomEdit=false, roomSel=null;
let roomUndo=[], roomRedo=[];
/* 背景ごとの配置補助ゾーン（コンテナ%座標。コンテナのアスペクトは固定のため画面サイズでずれない）
   rails: 洋服を掛ける位置（x開始,y上端,w幅,perRow） shelves: バッグ/靴の棚位置リスト */
const ROOM_BGS={
 ivory:{name:'アイボリー',img:'assets/room-ivory.webp',
   rails:[{x:20,y:52,w:60,perRow:5}],
   shelves:[{x:2.5,y:24},{x:83.5,y:24},{x:2.5,y:34},{x:83.5,y:34},{x:2.5,y:44},{x:83.5,y:44},{x:2.5,y:54},{x:83.5,y:54}]},
 storage:{name:'アイボリー収納多め',img:'assets/room-ivory-storage.webp',
   rails:[{x:30,y:13,w:32,perRow:4},{x:30,y:43,w:32,perRow:4},{x:7,y:18,w:20,perRow:2}],
   shelves:[{x:75,y:14},{x:75,y:25},{x:75,y:35},{x:75,y:45},{x:75,y:53},{x:75,y:60}]},
 paris:{name:'パリ風',img:'assets/room-paris.webp',
   rails:[{x:24,y:30,w:52,perRow:5}],
   shelves:[{x:3,y:30},{x:84,y:30},{x:3,y:42},{x:84,y:42},{x:3,y:54},{x:84,y:54}]},
 greige:{name:'グレージュ',img:'assets/room-greige.webp',
   rails:[{x:22,y:32,w:56,perRow:5}],
   shelves:[{x:3,y:28},{x:84,y:28},{x:3,y:40},{x:84,y:40},{x:3,y:52},{x:84,y:52}]}};
function roomZones(room){
  return ROOM_BGS[room.bg]||ROOM_BGS.ivory;
}
function roomBgHTML(room){
  if(!room)room={bg:'ivory',placements:[]};
  if(room.bgImage)return `<img class="room-bg-img" src="${room.bgImage}" alt="">`;
  if(room.bgImagePath&&signedUrlCache.has(room.bgImagePath))
    return `<img class="room-bg-img" src="${signedUrlCache.get(room.bgImagePath)}" alt="">`;
  if(ROOM_BGS[room.bg])return `<img class="room-bg-img" src="${ROOM_BGS[room.bg].img}" alt="">`;
  return roomBgSVG(room.bg); // 旧背景（ホワイト/モノトーン等）は従来描画を維持
}
/* カテゴリ別の初期配置補助：背景ごとのレール／棚ゾーンに沿って配置 */
function roomAutoPos(item,room){
  const zones=roomZones(room);const n=room.placements.length;
  const isShelf=['BAGS','SHOES','ACCESSORIES'].includes(item.category);
  const sameCount=room.placements.filter(p=>{
    const c=itemById(p.itemId)?.category;
    return isShelf?['BAGS','SHOES','ACCESSORIES'].includes(c)
                  :!['BAGS','SHOES','ACCESSORIES'].includes(c)}).length;
  if(isShelf){
    const spot=zones.shelves[sameCount%zones.shelves.length];
    const lap=Math.floor(sameCount/zones.shelves.length);
    return {x:Math.min(86,spot.x+lap*2),y:Math.min(80,spot.y+lap*2),w:13.5,rot:0,z:n};
  }
  /* ロング丈（アウター/ワンピース）は最初のレール、その他は順にレールへ */
  const longItem=['OUTER','DRESS'].includes(item.category);
  let remain=sameCount,rail=zones.rails[0],slot=0;
  for(const r of zones.rails){
    if(remain<r.perRow){rail=r;slot=remain;break}
    remain-=r.perRow;rail=r;slot=remain%r.perRow;
  }
  if(longItem&&zones.rails.length>2){rail=zones.rails[2];slot=sameCount%rail.perRow}
  const w=Math.min(19,rail.w/rail.perRow);
  return {x:rail.x+slot*(rail.w/rail.perRow),y:rail.y,w,rot:0,z:n};
}
function roomSnapshot(room){return JSON.stringify(room.placements)}
VIEWS.home=async(root)=>{
  const room=S.rooms.find(r=>r.id===S.settings.defaultRoomId)||S.rooms[0]||{id:'',name:'My Favorite',bg:'ivory',placements:[]};
  const todays=S.calendar.filter(c=>c.date===todayStr());
  const recent=[...ownedItems()].sort((a,b)=>b.createdAt-a.createdAt).slice(0,8);
  const favs=ownedItems().filter(i=>i.favorite).slice(0,8);
  root.innerHTML=`
   <div class="row"><div><div class="page-title">Hanger Room</div><div class="page-sub">ハンガールーム</div></div>
    <div class="spacer"></div>
    <select id="roomSel" style="width:auto">${S.rooms.map(r=>`<option value="${r.id}" ${r.id===room.id?'selected':''}>${esc(r.name)}</option>`).join('')}</select></div>
   <div class="room-tools">
     <button class="chip ${!roomEdit?'active':''}" id="roomViewBtn">閲覧</button>
     <button class="chip ${roomEdit?'active':''}" id="roomEditBtn">編集</button>
     ${roomEdit?`<button class="chip" id="roomAdd">＋ 飾る（複数可）</button>
     <button class="chip" id="roomAlign">自動整列</button>
     <button class="chip" id="roomUndo" ${roomUndo.length?'':'disabled'}>取り消し</button>
     <button class="chip" id="roomRedo" ${roomRedo.length?'':'disabled'}>やり直し</button>
     <button class="chip" id="roomManage">ルーム管理</button>`:''}
   </div>
   <div class="room-wrap ${roomEdit?'edit-mode':'view-mode'}" id="roomWrap">${roomBgHTML(room)}
     ${room.placements.map((p,idx)=>{const it=itemById(p.itemId);if(!it)return'';const img=mainImg(it);
       return `<div class="room-item ${roomSel===idx?'selected':''}" data-p="${idx}" style="left:${p.x}%;top:${p.y}%;width:${p.w}%;aspect-ratio:3/4;transform:rotate(${p.rot||0}deg);z-index:${p.z||idx}">
       ${img?`<img src="${img}" alt="">`:`<div class="noimg" style="background:var(--sub);height:100%;display:flex;align-items:center;justify-content:center;font-size:11px">${esc(it.name)}</div>`}</div>`}).join('')}
     ${!room.placements.length?`<div style="position:absolute;inset:auto 0 18px;text-align:center" class="muted small jpserif">編集モードから、登録した洋服を飾れます</div>`:''}
   </div>
   ${roomEdit&&roomSel!=null&&room.placements[roomSel]?`<div class="card">
     <div class="row"><b>${esc(itemById(room.placements[roomSel].itemId)?.name||'')}</b><div class="spacer"></div>
     <button class="btn ghost small" id="rpFront">前面へ</button><button class="btn ghost small" id="rpBack">背面へ</button>
     <button class="btn danger small" id="rpDel">外す</button></div>
     <label>大きさ</label><input type="range" id="rpSize" min="8" max="70" value="${room.placements[roomSel].w}">
     <label>回転</label><input type="range" id="rpRot" min="-30" max="30" value="${room.placements[roomSel].rot||0}"></div>`:''}
   <div class="card" id="weatherCard"><span class="muted small">${esc(S.settings.weatherCity)}の天気を取得中…</span></div>
   <div class="section-head"><span class="en">Today</span><span class="jp">今日のコーデ</span></div>
   ${todays.length?todays.map(c=>{const o=S.outfits.find(x=>x.id===c.outfitId);
     return `<div class="list-row"><div class="ph">${o&&outfitThumb(o)?`<img src="${outfitThumb(o)}">`:''}</div>
     <div><div>${esc(o?o.name:'アイテム記録')} <span class="muted small">${c.status==='worn'?'着用済み':'予定'}</span></div>
     <div class="muted small">${(c.itemIds||[]).map(id=>esc(itemById(id)?.name||'')).join(' / ')}</div></div></div>`}).join('')
     :`<p class="muted jpserif">今日のコーデはまだありません。</p><button class="btn ghost" id="goStyling">コーデを作る</button>`}
   ${recent.length?`<div class="section-head"><span class="en">New In</span><span class="jp">最近追加</span></div>
     <div class="thumb-row">${recent.map(i=>`<button class="t" data-item="${i.id}"><div class="ph">${mainImg(i)?`<img src="${mainImg(i)}">`:''}</div>${esc(i.brand||i.name)}</button>`).join('')}</div>`:''}
   ${favs.length?`<div class="section-head"><span class="en">Favorites</span><span class="jp">お気に入り</span></div>
     <div class="thumb-row">${favs.map(i=>`<button class="t" data-item="${i.id}"><div class="ph">${mainImg(i)?`<img src="${mainImg(i)}">`:''}</div>${esc(i.brand||i.name)}</button>`).join('')}</div>`:''}
   ${!S.items.length?emptyHTML('Welcome','まずは洋服を1点登録してみましょう','<button class="btn" id="firstAdd">最初のアイテムを登録</button>'):''}`;
  bindItemCards(root,id=>nav('item',id));
  const fa=$('#firstAdd');if(fa)fa.onclick=()=>openItemForm(null,'owned');
  const gs=$('#goStyling');if(gs)gs.onclick=()=>nav('styling');
  $('#roomSel').onchange=e=>{S.settings.defaultRoomId=e.target.value;saveSettings();roomSel=null;roomUndo=[];roomRedo=[];render()};
  $('#roomViewBtn').onclick=()=>{roomEdit=false;roomSel=null;render()};
  $('#roomEditBtn').onclick=()=>{roomEdit=true;render()};
  const saveRoom=async()=>{await dbPut('rooms',room)};
  const pushUndo=()=>{roomUndo.push(roomSnapshot(room));if(roomUndo.length>40)roomUndo.shift();roomRedo=[]};
  if(roomEdit){
    $('#roomAdd').onclick=()=>pickItemsMultiModal(ownedItems(),'飾るアイテム（複数選択）',async ids=>{
      if(!ids.length)return;pushUndo();
      ids.forEach(id=>{const it=itemById(id);if(it)room.placements.push({itemId:id,...roomAutoPos(it,room)})});
      await saveRoom();toast(ids.length+'点を飾りました');render()});
    $('#roomAlign').onclick=async()=>{pushUndo();
      /* 背景ごとのレール／棚ゾーンへ整列し、画面内に収める */
      const zones=roomZones(room);
      const clothes=[],shelf=[];
      room.placements.forEach(p=>{const c=itemById(p.itemId)?.category;
        (['BAGS','SHOES','ACCESSORIES'].includes(c)?shelf:clothes).push(p)});
      let ci=0;
      for(const rail of zones.rails){
        for(let slot=0;slot<rail.perRow&&ci<clothes.length;slot++,ci++){
          const p=clothes[ci];const w=Math.min(19,rail.w/rail.perRow);
          p.w=w;p.x=Math.min(100-w,rail.x+slot*(rail.w/rail.perRow));
          p.y=Math.min(82,rail.y);p.rot=0;p.z=ci;
        }
      }
      for(;ci<clothes.length;ci++){const p=clothes[ci];const rail=zones.rails[zones.rails.length-1];
        p.w=15;p.x=Math.min(84,rail.x+(ci%rail.perRow)*14);p.y=Math.min(82,rail.y+8);p.rot=0;p.z=ci}
      shelf.forEach((p,i)=>{const spot=zones.shelves[i%zones.shelves.length];
        const lap=Math.floor(i/zones.shelves.length);
        p.w=13.5;p.x=Math.min(86,spot.x+lap*2);p.y=Math.min(80,spot.y+lap*2);
        p.rot=0;p.z=clothes.length+i});
      await saveRoom();render()};
    $('#roomUndo').onclick=async()=>{if(!roomUndo.length)return;
      roomRedo.push(roomSnapshot(room));room.placements=JSON.parse(roomUndo.pop());
      roomSel=null;await saveRoom();render()};
    $('#roomRedo').onclick=async()=>{if(!roomRedo.length)return;
      roomUndo.push(roomSnapshot(room));room.placements=JSON.parse(roomRedo.pop());
      roomSel=null;await saveRoom();render()};
    $('#roomManage').onclick=()=>roomManageModal(room);
    const sz=$('#rpSize'),rt=$('#rpRot');
    if(sz)sz.oninput=async()=>{room.placements[roomSel].w=+sz.value;await saveRoom();
      const el=$(`#roomWrap [data-p="${roomSel}"]`);if(el)el.style.width=sz.value+'%'};
    if(rt)rt.oninput=async()=>{room.placements[roomSel].rot=+rt.value;await saveRoom();
      const el=$(`#roomWrap [data-p="${roomSel}"]`);if(el)el.style.transform=`rotate(${rt.value}deg)`};
    const del=$('#rpDel');if(del)del.onclick=async()=>{pushUndo();room.placements.splice(roomSel,1);roomSel=null;await saveRoom();render()};
    const fr=$('#rpFront');if(fr)fr.onclick=async()=>{room.placements[roomSel].z=Math.max(0,...room.placements.map(p=>p.z||0))+1;await saveRoom();render()};
    const bk=$('#rpBack');if(bk)bk.onclick=async()=>{room.placements[roomSel].z=Math.min(0,...room.placements.map(p=>p.z||0))-1;await saveRoom();render()};
  }
  const wrap=$('#roomWrap');
  wrap.querySelectorAll('.room-item').forEach(el=>{
    el.addEventListener('pointerdown',e=>{
      const idx=+el.dataset.p;
      if(!roomEdit){
        // 閲覧モード：スクロールを妨げず、タップ（移動小）のときだけ詳細へ
        const sx=e.clientX,sy=e.clientY;
        const up=ev=>{el.removeEventListener('pointerup',up);
          if(Math.hypot(ev.clientX-sx,ev.clientY-sy)<8)nav('item',room.placements[idx].itemId)};
        el.addEventListener('pointerup',up);return;
      }
      roomSel=idx;const rect=wrap.getBoundingClientRect();const p=room.placements[idx];
      const sx=e.clientX,sy=e.clientY,ox=p.x,oy=p.y;let moved=false;
      el.setPointerCapture(e.pointerId);
      const move=ev=>{if(Math.hypot(ev.clientX-sx,ev.clientY-sy)>3&&!moved){moved=true;pushUndo()}
        p.x=Math.min(100-p.w*0.4,Math.max(-p.w*0.6,ox+(ev.clientX-sx)/rect.width*100));
        p.y=Math.min(96,Math.max(-8,oy+(ev.clientY-sy)/rect.height*100));
        el.style.left=p.x+'%';el.style.top=p.y+'%'};
      const up=async()=>{el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);
        await saveRoom();render()};
      el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);
    });
  });
  fetchWeather().then(w=>{const el=$('#weatherCard');if(!el)return;
    el.innerHTML=`<div class="row"><div><span class="serif" style="font-size:30px">${w.temp}°</span>
     <span class="jpserif">${WCODE[w.code]||''}</span></div><div class="spacer"></div>
     <div class="small muted" style="text-align:right">${esc(S.settings.weatherCity)}<br>最高 ${w.max}° / 最低 ${w.min}°${w.rain!=null?` ・ 降水 ${w.rain}%`:''}<br>${w.at} 時点</div></div>`;
  }).catch(()=>{const el=$('#weatherCard');if(el)el.innerHTML='<span class="muted small">天気を取得できませんでした（オンライン時に表示されます）</span>'});
};
function roomManageModal(room){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Rooms</h2><div class="page-sub">ルーム管理</div>
   ${S.rooms.map(r=>`<div class="list-row"><div style="flex:1">${esc(r.name)} ${r.id===S.settings.defaultRoomId?'<span class="muted small">（デフォルト）</span>':''}</div>
    <button class="btn ghost small" data-rename="${r.id}">名前</button>
    <button class="btn ghost small" data-dup="${r.id}">複製</button>
    <button class="btn ghost small" data-def="${r.id}">デフォルト</button>
    ${S.rooms.length>1?`<button class="btn danger small" data-del="${r.id}">削除</button>`:''}</div>`).join('')}
   <label>新しいルーム名</label><div class="row"><input id="newRoomName" placeholder="Winter Collection">
   <button class="btn" id="newRoomBtn">作成</button></div>
   <label>このルームの背景</label><div class="row wrap">
   ${[['ivory','アイボリー（写真）'],['storage','アイボリー収納多め（写真）'],['paris','パリ風（写真）'],['greige','グレージュ（写真）'],['white','ホワイト'],['mono','モノトーン']].map(([k,n])=>
     `<button class="chip ${room.bg===k&&!room.bgImage?'active':''}" data-bg="${k}">${n}</button>`).join('')}
   <button class="chip" id="bgUpload">背景画像をアップロード</button></div>`);
  $$('#modalRoot [data-bg]').forEach(b=>b.onclick=async()=>{room.bg=b.dataset.bg;room.bgImage=null;await dbPut('rooms',room);closeModal();render()});
  $('#bgUpload').onclick=()=>pickFiles(async urls=>{room.bgImage=urls[0];await dbPut('rooms',room);closeModal();render()});
  $('#newRoomBtn').onclick=async()=>{const name=$('#newRoomName').value.trim()||'New Room';
    const r={id:uid(),name,bg:'ivory',placements:[],order:S.rooms.length,createdAt:Date.now()};
    S.rooms.push(r);await dbPut('rooms',r);closeModal();render()};
  $$('#modalRoot [data-rename]').forEach(b=>b.onclick=async()=>{const r=S.rooms.find(x=>x.id===b.dataset.rename);
    const name=prompt('ルーム名',r.name);if(name){r.name=name;await dbPut('rooms',r);closeModal();render()}});
  $$('#modalRoot [data-dup]').forEach(b=>b.onclick=async()=>{const r=S.rooms.find(x=>x.id===b.dataset.dup);
    const c=JSON.parse(JSON.stringify(r));c.id=uid();c.name=r.name+' copy';S.rooms.push(c);await dbPut('rooms',c);closeModal();render()});
  $$('#modalRoot [data-def]').forEach(b=>b.onclick=async()=>{S.settings.defaultRoomId=b.dataset.def;await saveSettings();closeModal();render()});
  $$('#modalRoot [data-del]').forEach(b=>b.onclick=async()=>{if(!await confirmModal('ルームを削除','配置情報が削除されます。洋服の登録は残ります。','削除する'))return;
    S.rooms=S.rooms.filter(x=>x.id!==b.dataset.del);await dbDel('rooms',b.dataset.del);
    if(S.settings.defaultRoomId===b.dataset.del){S.settings.defaultRoomId=S.rooms[0].id;await saveSettings()}render()});
}
function pickItemModal(items,title,cb){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>${esc(title)}</h2>
   <input id="pickSearch" placeholder="ブランド・商品名で検索" style="margin:10px 0">
   <div class="grid c3" id="pickGrid"></div>
   ${!items.length?emptyHTML('Empty','登録アイテムがありません'):''}`);
  const draw=q=>{$('#pickGrid').innerHTML=items.filter(i=>!q||(i.name+i.brand).toLowerCase().includes(q.toLowerCase()))
    .map(i=>itemCardHTML(i)).join('')||'<p class="muted">該当なし</p>';
    bindItemCards($('#pickGrid'),id=>{closeModal();cb(id)})};
  draw('');$('#pickSearch').oninput=e=>draw(e.target.value);
}

function pickItemsMultiModal(items,title,cb){
  const selected=new Set();
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>${esc(title)}</h2>
   <input id="pickSearchM" placeholder="ブランド・商品名で検索" style="margin:10px 0">
   <div class="multi-pick" id="pickGridM"></div>
   ${!items.length?emptyHTML('Empty','登録アイテムがありません'):''}
   <button class="btn" id="pickDoneM" style="width:100%;margin-top:14px">選択したアイテムを追加（0点）</button>`);
  const draw=q=>{$('#pickGridM').innerHTML=items.filter(i=>!q||(i.name+i.brand).toLowerCase().includes(q.toLowerCase()))
    .map(i=>itemCardHTML(i,{select:true,selected:selected.has(i.id)})).join('')||'<p class="muted">該当なし</p>';
    $$('#pickGridM [data-item]').forEach(el=>el.onclick=()=>{
      const id=el.dataset.item;selected.has(id)?selected.delete(id):selected.add(id);draw($('#pickSearchM').value)})};
  draw('');
  $('#pickSearchM').oninput=e=>draw(e.target.value);
  const done=$('#pickDoneM');
  const obs=new MutationObserver(()=>{done.textContent=`選択したアイテムを追加（${selected.size}点）`});
  obs.observe($('#pickGridM'),{childList:true});
  done.onclick=()=>{obs.disconnect();closeModal();cb([...selected])};
}
function outfitThumb(o){if(!o)return null;const im=o.images||{};
  return im[o.displayImage]||im.photo||im.aiSelf||im.aiMannequin||im.mannequin||im.flat||
    (o.itemIds&&o.itemIds[0]?mainImg(itemById(o.itemIds[0])):null)}

/* ---------- 洋服一覧 ---------- */
let closetFilter={q:'',cat:'ALL',sub:'',brand:'',color:'',size:'',season:'',fav:false,sort:'new',selectMode:false,selected:new Set()};
VIEWS.closet=(root)=>{
  const f=closetFilter;const cats=allCategories();const layout=S.settings.layout||'magazine';
  const base=S.items.filter(i=>['owned','saleCandidate','listed'].includes(i.status));
  let items=base;
  if(f.cat!=='ALL')items=items.filter(i=>i.category===f.cat);
  if(f.sub)items=items.filter(i=>i.subcategory===f.sub);
  if(f.brand)items=items.filter(i=>i.brand===f.brand);
  if(f.color)items=items.filter(i=>(i.color||'').includes(f.color));
  if(f.size)items=items.filter(i=>i.size===f.size);
  if(f.season)items=items.filter(i=>(i.season||[]).includes(f.season));
  if(f.fav)items=items.filter(i=>i.favorite);
  if(f.q)items=items.filter(i=>(i.name+' '+i.brand+' '+i.color).toLowerCase().includes(f.q.toLowerCase()));
  const sorters={new:(a,b)=>b.createdAt-a.createdAt,buyNew:(a,b)=>(b.purchaseDate||'').localeCompare(a.purchaseDate||''),
    buyOld:(a,b)=>(a.purchaseDate||'9999').localeCompare(b.purchaseDate||'9999'),brand:(a,b)=>(a.brand||'').localeCompare(b.brand||''),
    priceHi:(a,b)=>(b.pricePaid||0)-(a.pricePaid||0),priceLo:(a,b)=>(a.pricePaid||1e12)-(b.pricePaid||1e12),
    wearHi:(a,b)=>wearStats(b.id).count-wearStats(a.id).count,wearLo:(a,b)=>wearStats(a.id).count-wearStats(b.id).count};
  items.sort(sorters[f.sort]||sorters.new);
  const grouped=layout==='magazine'&&f.cat==='ALL'&&!f.q&&!f.brand&&!f.color&&!f.size&&!f.sub;
  const brands=[...new Set(base.map(i=>i.brand).filter(Boolean))].sort();
  const sizes=[...new Set(base.map(i=>i.size).filter(Boolean))].sort();
  const cardFor=i=>{
    if(layout==='catalog'){
      const img=mainImg(i);
      return `<button class="item-card" data-item="${i.id}">
        <div class="ph">${img?`<img src="${img}" loading="lazy">`:`<div class="noimg">${esc(i.brand||'NO IMAGE')}</div>`}</div>
        ${f.selectMode?`<span class="sel-check ${f.selected.has(i.id)?'on':''}">${f.selected.has(i.id)?'✓':''}</span>`
          :`<span class="fav-btn" data-fav="${i.id}" role="button" aria-label="お気に入り">${HEART_SVG(i.favorite)}</span>`}
        <div class="meta"><div class="brand">${esc(i.brand||'')}</div><div class="name">${esc(i.name)}</div>
        <div class="muted small">${catOf(i.category).jp}${i.subcategory?' ・ '+esc(i.subcategory):''}${i.color?' ・ '+esc(i.color):''}${i.size?' ・ '+esc(i.size):''}</div>
        ${S.settings.showPrice&&i.pricePaid!=null?`<div class="price">${yen(i.pricePaid)}</div>`:''}</div></button>`;
    }
    return itemCardHTML(i,{select:f.selectMode,selected:f.selected.has(i.id)});
  };
  const gridFor=list=>layout==='catalog'
    ?`<div class="layout-catalog">${list.map(cardFor).join('')}</div>`
    :layout==='mood'
    ?`<div class="layout-mood c${S.settings.cols}">${list.map(cardFor).join('')}</div>`
    :`<div class="grid c${S.settings.cols}">${list.map(cardFor).join('')}</div>`;
  root.innerHTML=`
   <div class="page-title">Closet</div><div class="page-sub">クローゼット ・ ${ownedItems().length} PIECES</div>
   <input id="clSearch" placeholder="商品名・ブランド・カラーで検索" value="${esc(f.q)}">
   <div class="toolbar" id="clCats">
     <button class="chip ${f.cat==='ALL'?'active':''}" data-cat="ALL">すべて</button>
     ${cats.map(c=>`<button class="chip ${f.cat===c.key?'active':''}" data-cat="${c.key}">${c.jp}</button>`).join('')}
     <button class="chip" id="clCatEdit">カテゴリー編集</button>
   </div>
   <div class="row wrap small">
     <select id="clBrand" style="width:auto"><option value="">ブランド：すべて</option>
       ${brands.map(b=>`<option ${f.brand===b?'selected':''}>${esc(b)}</option>`).join('')}</select>
     <select id="clSub" style="width:auto"><option value="">サブ：すべて</option>
       ${(f.cat!=='ALL'?catOf(f.cat).subs:[...new Set(cats.flatMap(c=>c.subs))]).map(x=>
         `<option ${f.sub===x?'selected':''}>${esc(x)}</option>`).join('')}</select>
     <select id="clSize" style="width:auto"><option value="">サイズ：すべて</option>
       ${sizes.map(x=>`<option ${f.size===x?'selected':''}>${esc(x)}</option>`).join('')}</select>
     <input id="clColor" placeholder="カラーで絞る" value="${esc(f.color)}" style="width:120px">
   </div>
   <div class="toolbar">
     ${['春','夏','秋','冬'].map(x=>`<button class="chip ${f.season===x?'active':''}" data-season="${x}">${x}</button>`).join('')}
     <button class="chip ${f.fav?'active':''}" id="clFav">お気に入り</button>
     <div class="spacer"></div>
     <button class="chip" id="clPrice">${S.settings.showPrice?'金額を隠す':'金額を表示'}</button>
     <button class="chip" id="clSelect">${f.selectMode?'選択を終了':'一括編集'}</button>
   </div>
   <div class="row wrap small">
     <span class="muted">レイアウト</span>
     ${[['magazine','雑誌風'],['catalog','カタログ風'],['mood','ムードボード']].map(([k,n])=>
       `<button class="chip ${layout===k?'active':''}" data-layout="${k}">${n}</button>`).join('')}
     <span class="muted">並び順</span>
     <select id="clSort" style="width:auto">${[['new','登録が新しい順'],['buyNew','購入日が新しい順'],['buyOld','購入日が古い順'],['brand','ブランド順'],['priceHi','価格が高い順'],['priceLo','価格が低い順'],['wearHi','着用回数が多い順'],['wearLo','着用回数が少ない順']].map(([k,n])=>`<option value="${k}" ${f.sort===k?'selected':''}>${n}</option>`).join('')}</select>
     <span class="muted">列数</span>
     ${[2,3,4,5].map(n=>`<button class="chip ${S.settings.cols===n?'active':''}" data-cols="${n}">${n}</button>`).join('')}
     <span class="muted">表示</span>
     <select id="clMode" style="width:auto">${[['photo','写真のみ'],['brand','写真＋ブランド'],['name','写真＋商品名'],['info','商品情報あり']].map(([k,n])=>`<option value="${k}" ${S.settings.listMode===k?'selected':''}>${n}</option>`).join('')}</select>
   </div>
   ${f.selectMode?`<div class="card"><b>${f.selected.size}点選択中</b>
     <div class="row wrap" style="margin-top:10px">
     <button class="btn ghost small" id="bulkFav">お気に入りにする</button>
     <button class="btn ghost small" id="bulkCat">カテゴリー変更</button>
     <button class="btn ghost small" id="bulkSeason">季節タグ追加</button>
     <button class="btn danger small" id="bulkDel">ゴミ箱へ</button></div></div>`:''}
   ${!items.length?emptyHTML('Collection','条件に合うアイテムがありません。右下の「追加」から登録できます')
     :grouped?cats.map((c,ci)=>{const list=items.filter(i=>i.category===c.key);if(!list.length)return'';
        const label=c.key.charAt(0)+c.key.slice(1).toLowerCase();
        return `<div class="section-head"><span class="en">${String(ci+1).padStart(2,'0')}. ${label}</span><span class="jp">${c.jp}</span><span class="count">${list.length} PIECES</span></div>${gridFor(list)}`}).join('')
     :`<p class="muted small" style="margin-top:16px">${items.length}件</p>${gridFor(items)}`}
   <hr class="hairline">
   <div class="row wrap">
     <button class="btn ghost" id="goArchive">Archive（売却管理）</button>
     <button class="btn ghost" id="goTrash">ゴミ箱</button>
     <button class="btn ghost" id="goExport">外部AI用に書き出す</button>
   </div>
   <button class="fab" id="addItemBtn">＋ 追加</button>`;
  bindItemCards(root,id=>{
    if(f.selectMode){f.selected.has(id)?f.selected.delete(id):f.selected.add(id);render()}
    else nav('item',id)});
  $('#addItemBtn').onclick=()=>addItemMenu('owned');
  $('#clSearch').oninput=e=>{f.q=e.target.value;const pos=e.target.selectionStart;render();
    const el=$('#clSearch');el.focus();el.setSelectionRange(pos,pos)};
  $('#clColor').oninput=e=>{f.color=e.target.value.trim();const pos=e.target.selectionStart;render();
    const el=$('#clColor');el.focus();el.setSelectionRange(pos,pos)};
  $$('#clCats [data-cat]').forEach(b=>b.onclick=()=>{f.cat=b.dataset.cat;f.sub='';render()});
  $('#clBrand').onchange=e=>{f.brand=e.target.value;render()};
  $('#clSub').onchange=e=>{f.sub=e.target.value;render()};
  $('#clSize').onchange=e=>{f.size=e.target.value;render()};
  $$('[data-season]').forEach(b=>b.onclick=()=>{f.season=f.season===b.dataset.season?'':b.dataset.season;render()});
  $('#clFav').onclick=()=>{f.fav=!f.fav;render()};
  $('#clPrice').onclick=async()=>{S.settings.showPrice=!S.settings.showPrice;await saveSettings();render()};
  $('#clSelect').onclick=()=>{f.selectMode=!f.selectMode;f.selected.clear();render()};
  $('#clSort').onchange=e=>{f.sort=e.target.value;render()};
  $('#clMode').onchange=async e=>{S.settings.listMode=e.target.value;await saveSettings();render()};
  $$('[data-cols]').forEach(b=>b.onclick=async()=>{S.settings.cols=+b.dataset.cols;await saveSettings();render()});
  $$('[data-layout]').forEach(b=>b.onclick=async()=>{S.settings.layout=b.dataset.layout;await saveSettings();render()});
  $('#clCatEdit').onclick=()=>categoryEditModal();
  $('#goArchive').onclick=()=>nav('archive');$('#goTrash').onclick=()=>nav('trash');
  $('#goExport').onclick=()=>nav('export');
  if(f.selectMode){
    const sel=()=>[...f.selected].map(itemById).filter(Boolean);
    $('#bulkFav').onclick=async()=>{for(const i of sel()){i.favorite=true;await dbPut('items',i)}toast('お気に入りにしました');render()};
    $('#bulkCat').onclick=()=>{openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>カテゴリー変更</h2>
      ${allCategories().map(c=>`<button class="list-row" data-bc="${c.key}">${c.key} ${c.jp}</button>`).join('')}`);
      $$('#modalRoot [data-bc]').forEach(b=>b.onclick=async()=>{for(const i of sel()){i.category=b.dataset.bc;await dbPut('items',i)}closeModal();render()})};
    $('#bulkSeason').onclick=()=>{openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>季節タグ追加</h2>
      ${['春','夏','秋','冬'].map(x=>`<button class="list-row" data-bs="${x}">${x}</button>`).join('')}`);
      $$('#modalRoot [data-bs]').forEach(b=>b.onclick=async()=>{for(const i of sel()){i.season=[...new Set([...(i.season||[]),b.dataset.bs])];await dbPut('items',i)}closeModal();render()})};
    $('#bulkDel').onclick=async()=>{if(!await confirmModal('ゴミ箱へ移動',`${f.selected.size}点をゴミ箱へ移動します。30日間は復元できます。`,'移動する'))return;
      for(const i of sel())await trashItem(i);f.selected.clear();render()};
  }
};
function categoryEditModal(){
  const custom=S.settings.customCats||[],customSubs=S.settings.customSubs||{};
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Categories</h2><div class="page-sub">カテゴリー編集</div>
   <p class="muted small">標準カテゴリーへのサブカテゴリー追加と、カスタムカテゴリーの作成ができます。</p>
   <label>サブカテゴリーを追加</label>
   <div class="row"><select id="ceCat" style="width:auto">${CATEGORIES.map(c=>`<option value="${c.key}">${c.jp}</option>`).join('')}</select>
   <input id="ceSub" placeholder="例: ペプラム"><button class="btn" id="ceSubBtn">追加</button></div>
   ${Object.entries(customSubs).flatMap(([k,v])=>v.map(x=>
     `<div class="list-row"><div style="flex:1">${catOf(k).jp} ／ ${esc(x)}</div>
      <button class="btn danger small" data-subdel="${k}|${esc(x)}">削除</button></div>`)).join('')}
   <label>カスタムカテゴリーを作成</label>
   <div class="row"><input id="ceName" placeholder="例: ルームウェア"><button class="btn" id="ceCatBtn">作成</button></div>
   ${custom.map(c=>`<div class="list-row"><div style="flex:1">${esc(c.jp)}</div>
     <button class="btn danger small" data-catdel="${c.key}">削除</button></div>`).join('')}`);
  $('#ceSubBtn').onclick=async()=>{const v=$('#ceSub').value.trim();if(!v)return;
    S.settings.customSubs=S.settings.customSubs||{};
    const k=$('#ceCat').value;S.settings.customSubs[k]=[...new Set([...(S.settings.customSubs[k]||[]),v])];
    await saveSettings();toast('追加しました');categoryEditModal()};
  $$('#modalRoot [data-subdel]').forEach(b=>b.onclick=async()=>{
    const [k,x]=b.dataset.subdel.split('|');
    S.settings.customSubs[k]=(S.settings.customSubs[k]||[]).filter(y=>y!==x);
    await saveSettings();categoryEditModal()});
  $('#ceCatBtn').onclick=async()=>{const v=$('#ceName').value.trim();if(!v)return;
    S.settings.customCats=[...(S.settings.customCats||[]),
      {key:'CUSTOM_'+uid().toUpperCase(),jp:v,subs:['その他'],dims:['着丈','身幅']}];
    await saveSettings();toast('作成しました');categoryEditModal()};
  $$('#modalRoot [data-catdel]').forEach(b=>b.onclick=async()=>{
    S.settings.customCats=(S.settings.customCats||[]).filter(c=>c.key!==b.dataset.catdel);
    await saveSettings();categoryEditModal()});
}
async function trashItem(item){const t={...item,deletedAt:Date.now()};await dbPut('trash',t);
  S.trash.push(t);S.items=S.items.filter(i=>i.id!==item.id);await dbDel('items',item.id)}

/* ---------- アイテム登録メニュー ---------- */
function addItemMenu(status){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Add Item</h2><div class="page-sub">アイテム登録</div>
   <button class="list-row" id="addManual"><div><b>手動で登録</b><div class="muted small">写真と情報を入力します</div></div></button>
   <button class="list-row" id="addPhoto"><div><b>写真から登録</b><div class="muted small">カメラロール／撮影した写真を選んで登録</div></div></button>
   <button class="list-row" id="addUrl"><div><b>商品URLから登録</b><div class="muted small">取得できる範囲で自動入力を試みます</div></div></button>
   <button class="list-row" id="addShot"><div><b>スクリーンショットから登録</b><div class="muted small">AI画像認識で商品情報を抽出（APIキー必要）</div></div></button>
   <button class="list-row" id="addBulk"><div><b>複数URL・複数画像を一括登録</b><div class="muted small">まとめて下書き登録し、後から編集できます</div></div></button>
   <button class="list-row" id="addSearch"><div><b>ブランド名・商品名から検索して登録</b><div class="muted small">通販サイトの検索を開いて、見つけた商品を登録します</div></div></button>`);
  $('#addManual').onclick=()=>openItemForm(null,status);
  $('#addPhoto').onclick=()=>pickFiles(urls=>openItemForm({images:urls.map(src=>({src}))},status));
  $('#addUrl').onclick=()=>urlRegisterModal(status);
  $('#addShot').onclick=()=>screenshotRegisterModal(status);
  $('#addBulk').onclick=()=>bulkRegisterModal(status);
  $('#addSearch').onclick=()=>searchRegisterModal(status);
}

function bulkRegisterModal(status){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Bulk Add</h2><div class="page-sub">複数URL・複数画像の一括登録</div>
   <label>商品URL（1行に1つ）</label><textarea id="bulkUrls" rows="5" placeholder="https://…&#10;https://…"></textarea>
   <p class="muted small">URLごとに下書きアイテムを作成します（名前は後から編集）。取得できない情報を推測で埋めることはしません。</p>
   <button class="btn" id="bulkUrlBtn" style="width:100%">URLを一括登録</button>
   <hr class="hairline">
   <p class="small">複数画像は、画像ごとに1アイテムの下書きとして登録します。</p>
   <button class="btn ghost" id="bulkImgBtn" style="width:100%">複数画像を選んで一括登録</button>`);
  $('#bulkUrlBtn').onclick=async()=>{
    const urls=$('#bulkUrls').value.split(/\n+/).map(x=>x.trim()).filter(x=>/^https?:\/\//.test(x));
    if(!urls.length)return toast('URLを入力してください');
    let made=0,dup=0;
    for(const url of urls){
      if(S.items.some(i=>i.url===url)){dup++;continue}
      const obj={id:uid(),name:'（未入力）URL登録アイテム',brand:'',category:'TOPS',subcategory:'',
        color:'',size:'',pricePaid:null,listPrice:null,purchaseDate:'',url,shop:'',material:'',dims:{},
        warmth:'',fit:'',favorite:false,memo:'一括登録の下書きです。商品名などを編集してください。',care:'',
        season:[],weight:null,heel:null,status,desire:3,priority:'中',images:[],mainImage:0,
        createdAt:Date.now(),updatedAt:Date.now()};
      await dbPut('items',obj);S.items.push(obj);made++;
    }
    closeModal();toast(`${made}件を登録しました${dup?`（重複URL ${dup}件は除外）`:''}`);render()};
  $('#bulkImgBtn').onclick=()=>pickFiles(async urls=>{
    for(const src of urls){
      const obj={id:uid(),name:'（未入力）写真登録アイテム',brand:'',category:'TOPS',subcategory:'',
        color:'',size:'',pricePaid:null,listPrice:null,purchaseDate:'',url:'',shop:'',material:'',dims:{},
        warmth:'',fit:'',favorite:false,memo:'一括登録の下書きです。商品名などを編集してください。',care:'',
        season:[],weight:null,heel:null,status,desire:3,priority:'中',images:[{src}],mainImage:0,
        createdAt:Date.now(),updatedAt:Date.now()};
      await dbPut('items',obj);S.items.push(obj);
    }
    closeModal();toast(urls.length+'件を登録しました');render()});
}
function searchRegisterModal(status){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Search &amp; Add</h2><div class="page-sub">ブランド名・商品名から検索して登録</div>
   <div class="form-grid">
     <div><label>ブランド名</label><input id="srBrand" placeholder="AND MARY"></div>
     <div><label>商品名</label><input id="srName" placeholder="商品名"></div>
   </div>
   <p class="muted small">検索結果は新しいタブで開きます。商品ページのURLをコピーして「商品URLから登録」へ貼るか、下のボタンで名前を引き継いで手動登録してください。</p>
   <div class="row wrap">
     <button class="btn ghost" data-sr="zozo">ZOZOTOWNで検索</button>
     <button class="btn ghost" data-sr="musinsa">MUSINSAで検索</button>
     <button class="btn ghost" data-sr="google">Googleで検索</button>
   </div>
   <button class="btn" id="srManual" style="width:100%;margin-top:14px">この名前で手動登録する</button>`);
  const q=()=>encodeURIComponent([$('#srBrand').value,$('#srName').value].join(' ').trim());
  $$('#modalRoot [data-sr]').forEach(b=>b.onclick=()=>{
    if(!q())return toast('ブランド名か商品名を入力してください');
    const urls={zozo:`https://zozo.jp/search/?p_keyv=${q()}`,
      musinsa:`https://global.musinsa.com/jp/search/${q()}`,
      google:`https://www.google.com/search?q=${q()}`};
    window.open(urls[b.dataset.sr],'_blank','noopener')});
  $('#srManual').onclick=()=>openItemForm({brand:$('#srBrand').value.trim(),name:$('#srName').value.trim()},status);
}
function fetchProductEndpoint(){
  if(S.settings.fetchProxyUrl)return S.settings.fetchProxyUrl.replace(/\/$/,'');
  if(S.settings.supabase?.url)return S.settings.supabase.url.replace(/\/$/,'')+'/functions/v1/fetch-product';
  return '';
}
async function fetchProductInfo(url){
  /* 1) サーバー側取得（Edge Function: OGP/JSON-LD解析・SSRF対策済み） */
  const ep=fetchProductEndpoint();
  if(ep&&sbUser){
    const token=await sbAccessToken();
    const r=await fetch(ep,{method:'POST',
      headers:{'Content-Type':'application/json',...(token?{'Authorization':'Bearer '+token}:{})},
      body:JSON.stringify({url})});
    if(r.ok){const j=await r.json();if(j&&j.ok)return j}
    else{const j=await r.json().catch(()=>null);
      if(j&&j.error)throw new Error(j.error)}
  }
  /* 2) ブラウザ直接取得（CORS許可サイトのみ） */
  const r=await fetch(url);if(!r.ok)throw new Error('HTTP '+r.status);
  const html=await r.text();const doc=new DOMParser().parseFromString(html,'text/html');
  const meta=p=>doc.querySelector(`meta[property="${p}"],meta[name="${p}"]`)?.content||'';
  let ld={};
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(sc=>{
    try{const j=JSON.parse(sc.textContent);
      const arr=Array.isArray(j)?j:(j['@graph']||[j]);
      const p=arr.find(x=>x&&String(x['@type']).includes('Product'));
      if(p)ld=p}catch(e){}});
  const offer=Array.isArray(ld.offers)?ld.offers[0]:(ld.offers||{});
  return {ok:true,
    name:(ld.name||meta('og:title')||doc.title||'').replace(/\s*[|｜].*$/,''),
    brand:(typeof ld.brand==='object'?ld.brand?.name:ld.brand)||meta('og:site_name')||'',
    image:(Array.isArray(ld.image)?ld.image[0]:ld.image)||meta('og:image')||'',
    price:offer.price?+offer.price:(meta('product:price:amount')?+meta('product:price:amount'):null),
    color:ld.color||'',material:ld.material||'',description:ld.description||meta('og:description')||''};
}
function urlRegisterModal(status){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>From URL</h2><div class="page-sub">商品URLから登録</div>
   <label>商品ページURL</label><input id="regUrl" placeholder="https://…" inputmode="url">
   <p class="muted small">サイト側の制限により、ブラウザからは取得できない場合があります。その場合はURLだけ引き継いで手動入力・スクリーンショット登録に切り替えます。取得できない情報を推測で埋めることはしません。</p>
   <div class="row" style="margin-top:16px"><button class="btn ghost" id="urlManual" style="flex:1">URLだけ引き継いで手動登録</button>
   <button class="btn" id="urlFetch" style="flex:1">取得を試みる</button></div>
   <div id="urlMsg" class="small" style="margin-top:12px"></div>`);
  $('#urlManual').onclick=()=>openItemForm({url:$('#regUrl').value.trim()},status);
  $('#urlFetch').onclick=async()=>{
    const url=$('#regUrl').value.trim();if(!url)return toast('URLを入力してください');
    if(S.items.some(i=>i.url===url)){$('#urlMsg').textContent='同じURLのアイテムが登録済みです。重複でないか確認してください。';return}
    $('#urlMsg').textContent='取得中…';
    try{
      const info=await fetchProductInfo(url);
      let images=[];
      if(info.image){
        try{const ir=await fetch(info.image);
          if(ir.ok){const blob=await ir.blob();
            images=[{id:uid(),src:await fileToDataURL(new File([blob],'item',{type:blob.type||'image/jpeg'}))}]}
          else images=[{id:uid(),src:info.image}]}
        catch(e){images=[{id:uid(),src:info.image}]}
      }
      openItemForm({url,name:info.name||'',brand:info.brand||'',
        listPrice:info.price??null,color:info.color||'',material:info.material||'',
        memo:info.description?String(info.description).slice(0,300):'',images},status);
      toast('取得できた情報を入力しました。空欄は推測で埋めていません。内容を確認してください');
    }catch(e){
      $('#urlMsg').innerHTML='このサイトからは取得できませんでした（'+esc(e.message)+'）。<br>スクリーンショット登録か、URLを引き継いだ手動登録をお使いください。取得できない情報は空欄のままにします。';
    }};
}
function screenshotRegisterModal(status){
  if(!aiConfigured()){
    openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>AI未接続</h2>
     <p>スクリーンショットの商品情報認識にはAI APIキーが必要です。設定画面でご自身のAPIキーを登録すると使えるようになります。</p>
     <p class="muted small">キーがなくても「写真から登録」で画像を保存し、手動入力できます。</p>
     <div class="row"><button class="btn ghost" id="shotPhoto" style="flex:1">写真から登録</button>
     <button class="btn" id="shotSettings" style="flex:1">設定へ</button></div>`);
    $('#shotPhoto').onclick=()=>pickFiles(urls=>openItemForm({images:urls.map(src=>({src}))},status));
    $('#shotSettings').onclick=()=>{closeModal();nav('settings')};return;
  }
  pickFiles(async urls=>{
    /* 複数スクリーンショットをまとめて認識し、確認画面で登録する */
    const ok=await aiCostConfirm('スクリーンショット認識（'+urls.length+'枚）',aiEstCost('text'));if(!ok)return;
    toast('認識中…');
    try{
      const content=[{type:'text',text:'添付の商品ページのスクリーンショット（複数枚の場合は同一商品の続き、または別商品）から商品情報を抽出し、JSON配列で返してください。同一商品は1件にまとめること。読み取れない項目はnull。形式: [{"name":"","brand":"","price":null,"color":"","size":"","material":"","dims":{"着丈":null,"身幅":null,"肩幅":null,"袖丈":null,"総丈":null,"ウエスト":null}}]'}];
      urls.forEach(u=>content.push({type:'image_url',image_url:{url:u}}));
      const txt=await aiChat([{role:'user',content}],'screenshot');
      const m=txt.match(/\[[\s\S]*\]/);let arr=[];
      try{arr=m?JSON.parse(m[0]):[]}catch(e){arr=[]}
      if(!arr.length){const m2=txt.match(/\{[\s\S]*\}/);if(m2)try{arr=[JSON.parse(m2[0])]}catch(e){}}
      if(!arr.length)throw new Error('抽出結果を読み取れませんでした');
      if(arr.length===1){
        const j=arr[0];
        const dims={};Object.entries(j.dims||{}).forEach(([k,v])=>{if(v!=null)dims[k]=+v});
        openItemForm({name:j.name||'',brand:j.brand||'',listPrice:j.price,color:j.color||'',
          size:j.size||'',material:j.material||'',dims,
          images:urls.map(src=>({id:uid(),src}))},status);
        toast('抽出結果を確認・修正してください');return;
      }
      /* 複数商品：確認画面 */
      openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Confirm</h2>
       <div class="page-sub">認識結果の確認（${arr.length}件）</div>
       <p class="muted small">チェックした商品を下書きとして登録します。画像は先頭のスクリーンショットを付けます。登録後に編集できます。</p>
       ${arr.map((j,i)=>`<label class="check-row"><input type="checkbox" data-shot="${i}" checked>
         <span><b>${esc(j.brand||'')} ${esc(j.name||'（商品名未取得）')}</b>
         <span class="muted small">${j.price!=null?yen(j.price):''} ${esc(j.color||'')} ${esc(j.size||'')}</span></span></label>`).join('')}
       <button class="btn" id="shotRegister" style="width:100%;margin-top:16px">選択した商品を登録</button>`);
      $('#shotRegister').onclick=async()=>{
        let made=0;
        for(const cb of $$('#modalRoot [data-shot]')){
          if(!cb.checked)continue;
          const j=arr[+cb.dataset.shot];
          const dims={};Object.entries(j.dims||{}).forEach(([k,v])=>{if(v!=null)dims[k]=+v});
          const obj={id:uid(),name:j.name||'（未入力）スクショ登録アイテム',brand:j.brand||'',
            category:'TOPS',subcategory:'',color:j.color||'',size:j.size||'',pricePaid:null,
            listPrice:j.price??null,purchaseDate:'',url:'',shop:'',material:j.material||'',dims,
            warmth:'',fit:'',favorite:false,memo:'スクリーンショット認識の下書きです。確認・編集してください。',
            care:'',season:[],weight:null,heel:null,status,desire:3,priority:'中',
            images:urls[0]?[{id:uid(),src:urls[0]}]:[],mainImage:0,
            createdAt:Date.now(),updatedAt:Date.now()};
          await dbPut('items',obj);S.items.push(obj);made++;
        }
        closeModal();toast(made+'件を登録しました');render();
      };
    }catch(e){toast('認識に失敗しました: '+e.message)}
  });
}

/* ---------- アイテム登録・編集フォーム ---------- */
function openItemForm(existing,status='owned'){
  const it=Object.assign({id:null,name:'',brand:'',category:'TOPS',subcategory:'',color:'',size:'',
    pricePaid:null,listPrice:null,purchaseDate:'',url:'',shop:'',material:'',dims:{},warmth:'',fit:'',
    favorite:false,memo:'',care:'',season:[],weight:null,heel:null,status,desire:3,priority:'中',
    images:[],mainImage:0},existing||{});
  if(existing&&existing.id)it.status=existing.status;
  let images=JSON.parse(JSON.stringify(it.images||[]));let mainImage=it.mainImage||0;
  const dup=S.items.find(i=>i.id!==it.id&&it.url&&i.url===it.url);
  const dupName=!dup&&it.name?S.items.find(i=>i.id!==it.id&&i.name===it.name&&
    (i.brand||'')===(it.brand||'')):null;
  openModal(`<button class="close-x" onclick="closeModal()">×</button>
   <h2>${it.id?'Edit Item':'New Item'}</h2><div class="page-sub">${it.id?'アイテム編集':'アイテム登録'}</div>
   ${dup?`<div class="notice">同じURLの登録済みアイテム「${esc(dup.name)}」があります。重複でないか確認してください。</div>`:''}
   ${dupName?`<div class="notice">同じブランド・商品名の登録済みアイテム「${esc(dupName.name)}${dupName.color?'（'+esc(dupName.color)+'）':''}」があります。カラー違いの場合は保存後に詳細画面から関連付けできます。</div>`:''}
   <label>写真（複数可・メイン画像をタップで指定）</label>
   <div class="thumb-row" id="fImgs"></div>
   <div class="row wrap"><button class="btn ghost small" id="fAddImg">＋ 写真を追加</button>
   <button class="btn ghost small" id="fCutout">メイン画像の背景を透過</button>
   <button class="btn ghost small" id="fCutoutEdit">透過を手動修正</button></div>
   <div class="form-grid">
    <div class="full"><label>商品名 *</label><input id="fName" value="${esc(it.name)}"></div>
    <div><label>ブランド</label><input id="fBrand" value="${esc(it.brand)}"></div>
    <div><label>カラー</label><input id="fColor" value="${esc(it.color)}"></div>
    <div><label>カテゴリー</label><select id="fCat">${allCategories().map(c=>`<option value="${c.key}" ${it.category===c.key?'selected':''}>${c.key.startsWith('CUSTOM')?'':c.key+' '}${c.jp}</option>`).join('')}</select></div>
    <div><label>サブカテゴリー</label><select id="fSub"></select></div>
    <div><label>サイズ</label><input id="fSize" value="${esc(it.size)}"></div>
    <div><label>ステータス</label><select id="fStatus">${Object.entries(STATUS_JP).map(([k,n])=>`<option value="${k}" ${it.status===k?'selected':''}>${n}</option>`).join('')}</select></div>
    <div><label>実際の購入金額（円）</label><input id="fPaid" type="number" inputmode="numeric" value="${it.pricePaid??''}"></div>
    <div><label>定価・表示価格（円）</label><input id="fList" type="number" inputmode="numeric" value="${it.listPrice??''}"></div>
    <div><label>購入日</label><input id="fDate" type="date" value="${esc(it.purchaseDate||'')}"></div>
    <div><label>購入先</label><input id="fShop" value="${esc(it.shop)}"></div>
    <div class="full"><label>商品URL</label><input id="fUrl" value="${esc(it.url)}" inputmode="url"></div>
    <div class="full"><label>素材・生地</label><input id="fMaterial" value="${esc(it.material)}"></div>
   </div>
   <label>寸法（cm・任意）</label><div class="form-grid" id="fDims"></div>
   <div class="form-grid">
    <div><label>暖かさ</label><select id="fWarmth">${['','薄手','普通','暖かい','真冬対応'].map(w=>`<option ${it.warmth===w?'selected':''}>${w}</option>`).join('')}</select></div>
    <div><label>着心地・サイズ感</label><input id="fFit" value="${esc(it.fit)}"></div>
    <div><label>重量（g・任意）</label><input id="fWeight" type="number" inputmode="numeric" value="${it.weight??''}"></div>
    <div><label>ヒール／ソール高（cm・靴）</label><input id="fHeel" type="number" step="0.5" inputmode="decimal" value="${it.heel??''}"></div>
   </div>
   <label>季節タグ</label><div class="row" id="fSeason">${['春','夏','秋','冬'].map(s=>
     `<button type="button" class="chip ${(it.season||[]).includes(s)?'active':''}" data-s="${s}">${s}</button>`).join('')}</div>
   ${it.status==='wishlist'?`<label>欲しい度</label><div class="hearts" id="fDesire">${[1,2,3,4,5].map(n=>
     `<button type="button" data-d="${n}" class="${n<=(it.desire||3)?'on':''}">♥</button>`).join('')}</div>
    <label>購入優先度</label><select id="fPriority">${['高','中','低'].map(p=>`<option ${it.priority===p?'selected':''}>${p}</option>`).join('')}</select>`:''}
   <label>洗濯・お手入れ</label><input id="fCare" value="${esc(it.care)}">
   <label>メモ</label><textarea id="fMemo" rows="3">${esc(it.memo)}</textarea>
   <div class="row" style="margin-top:22px"><button class="btn ghost" onclick="closeModal()" style="flex:1">キャンセル</button>
   <button class="btn" id="fSave" style="flex:2">保存する</button></div>`);
  const drawImgs=()=>{$('#fImgs').innerHTML=images.map((im,i)=>
    `<div class="t ${i===mainImage?'sel':''}"><button class="ph" data-main="${i}" style="width:74px;height:92px">
     <img src="${im.cutout||im.src}"></button>
     <button class="small muted" data-delimg="${i}">削除</button>${im.cutout?'<div class="small muted">透過済</div>':''}</div>`).join('')
    ||'<span class="muted small">写真なしでも保存できます</span>';
    $$('#fImgs [data-main]').forEach(b=>b.onclick=()=>{mainImage=+b.dataset.main;drawImgs()});
    $$('#fImgs [data-delimg]').forEach(b=>b.onclick=()=>{images.splice(+b.dataset.delimg,1);mainImage=0;drawImgs()})};
  drawImgs();
  const drawSub=()=>{const c=catOf($('#fCat').value);
    $('#fSub').innerHTML='<option value="">—</option>'+c.subs.map(s=>`<option ${it.subcategory===s?'selected':''}>${s}</option>`).join('');
    $('#fDims').innerHTML=c.dims.map(d=>`<div><label>${d}</label><input data-dim="${d}" type="number" step="0.1" inputmode="decimal" value="${it.dims?.[d]??''}"></div>`).join('')
      ||'<span class="muted small">このカテゴリーの寸法欄はありません</span>'};
  drawSub();$('#fCat').onchange=drawSub;
  $('#fAddImg').onclick=()=>pickFiles(urls=>{urls.forEach(src=>images.push({src}));drawImgs()});
  $('#fCutout').onclick=async()=>{const im=images[mainImage];if(!im)return toast('先に写真を追加してください');
    toast('背景を透過中…');im.cutout=await removeWhiteBg(im.src);drawImgs();toast('透過しました（元画像も保持しています）')};
  $('#fCutoutEdit').onclick=()=>{const im=images[mainImage];if(!im)return toast('先に写真を追加してください');
    cutoutEditorModal(im,()=>{drawImgs();toast('透過画像を更新しました')},
      ()=>openItemForm({...it,images,mainImage},status))};
  $$('#fSeason [data-s]').forEach(b=>b.onclick=()=>b.classList.toggle('active'));
  let desire=it.desire||3;
  $$('#fDesire [data-d]').forEach(b=>b.onclick=()=>{desire=+b.dataset.d;
    $$('#fDesire [data-d]').forEach(x=>x.classList.toggle('on',+x.dataset.d<=desire))});
  $('#fSave').onclick=async()=>{
    const name=$('#fName').value.trim();if(!name)return toast('商品名を入力してください');
    const dims={};$$('#fDims [data-dim]').forEach(el=>{if(el.value!=='')dims[el.dataset.dim]=+el.value});
    const num=id=>{const v=$(id).value;return v===''?null:+v};
    const obj={...it,id:it.id||uid(),name,brand:$('#fBrand').value.trim(),color:$('#fColor').value.trim(),
      category:$('#fCat').value,subcategory:$('#fSub').value,size:$('#fSize').value.trim(),
      status:$('#fStatus').value,pricePaid:num('#fPaid'),listPrice:num('#fList'),
      purchaseDate:$('#fDate').value,shop:$('#fShop').value.trim(),url:$('#fUrl').value.trim(),
      material:$('#fMaterial').value.trim(),dims,warmth:$('#fWarmth').value,fit:$('#fFit').value.trim(),
      weight:num('#fWeight'),heel:num('#fHeel'),
      season:$$('#fSeason .chip.active').map(b=>b.dataset.s),
      desire,priority:$('#fPriority')?.value||it.priority||'中',
      care:$('#fCare').value.trim(),memo:$('#fMemo').value.trim(),
      images,mainImage,createdAt:it.createdAt||Date.now(),updatedAt:Date.now()};
    await dbPut('items',obj);
    const ix=S.items.findIndex(i=>i.id===obj.id);ix>=0?S.items[ix]=obj:S.items.push(obj);
    closeModal();toast('保存しました');render();
  };
}

/* ---------- アイテム詳細 ---------- */
VIEWS.item=(root,id)=>{
  const it=itemById(id);if(!it){root.innerHTML=emptyHTML('Not Found','アイテムが見つかりません');return}
  const ws=wearStats(id);const related=S.outfits.filter(o=>(o.itemIds||[]).includes(id));
  const similar=S.items.filter(i=>i.id!==id&&i.status!=='sold'&&
    (i.category===it.category&&(i.color===it.color&&it.color||i.subcategory===it.subcategory&&it.subcategory))).slice(0,6);
  const cpw=(it.pricePaid!=null&&ws.count>0)?Math.round(it.pricePaid/ws.count):null;
  root.innerHTML=`
   <div class="detail-gallery">${(it.images&&it.images.length)?it.images.map(im=>
     `<div class="slide"><img src="${im.cutout||im.src}"></div>`).join('')
     :`<div class="slide"><div class="noimg serif" style="letter-spacing:.2em;color:var(--accent)">NO IMAGE</div></div>`}</div>
   <div class="row" style="margin-top:16px"><div>
     <div class="small" style="letter-spacing:.18em;text-transform:uppercase">${esc(it.brand||'')}</div>
     <div class="jpserif" style="font-size:20px">${esc(it.name)}</div>
     <div class="muted small">${catOf(it.category).key} ${catOf(it.category).jp}${it.subcategory?' ・ '+esc(it.subcategory):''} ・ ${STATUS_JP[it.status]}</div></div>
     <div class="spacer"></div>
     <button class="icon-btn" id="dFav" style="color:var(--accent);font-size:26px">${it.favorite?'♥':'♡'}</button></div>
   <dl class="kv">
     ${it.color?`<dt>カラー</dt><dd>${esc(it.color)}</dd>`:''}
     ${it.size?`<dt>サイズ</dt><dd>${esc(it.size)}</dd>`:''}
     ${S.settings.showPrice&&it.pricePaid!=null?`<dt>購入金額</dt><dd>${yen(it.pricePaid)}</dd>`:''}
     ${S.settings.showPrice&&it.listPrice!=null?`<dt>定価・表示価格</dt><dd>${yen(it.listPrice)}</dd>`:''}
     ${it.purchaseDate?`<dt>購入日</dt><dd>${fmtDate(it.purchaseDate)}</dd>`:''}
     ${it.shop?`<dt>購入先</dt><dd>${esc(it.shop)}</dd>`:''}
     ${it.material?`<dt>素材</dt><dd>${esc(it.material)}</dd>`:''}
     ${Object.entries(it.dims||{}).map(([k,v])=>`<dt>${esc(k)}</dt><dd>${v} cm</dd>`).join('')}
     ${it.warmth?`<dt>暖かさ</dt><dd>${esc(it.warmth)}</dd>`:''}
     ${(it.season||[]).length?`<dt>季節</dt><dd>${it.season.join('・')}</dd>`:''}
     <dt>着用回数</dt><dd>${ws.count}回${ws.last?'（最終 '+fmtDate(ws.last)+'）':''}</dd>
     ${cpw!=null&&S.settings.showPrice?`<dt>Cost per Wear</dt><dd>${yen(cpw)} / 回</dd>`:''}
     ${it.care?`<dt>お手入れ</dt><dd>${esc(it.care)}</dd>`:''}
     ${it.memo?`<dt>メモ</dt><dd>${esc(it.memo)}</dd>`:''}
   </dl>
   <div class="row wrap">
     <button class="btn" id="dEdit">編集</button>
     <button class="btn ghost" id="dStyling">コーデに追加</button>
     <button class="btn ghost" id="dRoom">ハンガールームに配置</button>
     <button class="btn ghost" id="dWear">着用記録を追加</button>
     ${it.url?`<a class="btn ghost" href="${esc(it.url)}" target="_blank" rel="noopener" style="text-decoration:none">商品ページ</a>`:''}
     <button class="btn ghost" id="dExport">外部AI用に書き出す</button>
     ${it.status==='wishlist'?`<button class="btn accent" id="dBought">購入済みにする</button>
       <button class="btn ghost" id="dCompat">手持ちとの相性</button>`:''}
     ${['owned'].includes(it.status)?`<button class="btn ghost" id="dSell">売却候補へ</button>`:''}
     <button class="btn ghost" id="dRelate">カラー違い・セットアップを関連付け</button>
     ${it.status==='wishlist'?`<button class="btn ghost" id="dPriceCheck">価格を確認して記録</button>`:''}
     <button class="btn danger" id="dDel">削除</button>
   </div>
   ${(it.relations||[]).length?`<div class="section-head"><span class="en">Related</span><span class="jp">関連アイテム</span></div>
     <div class="grid c3">${it.relations.map(r=>{const x=itemById(r.id);if(!x)return'';
       return itemCardHTML(x,{extra:`<div class="muted small">${esc(r.type)}</div>`})}).join('')}</div>`:''}
   ${related.length?`<div class="section-head"><span class="en">Outfits</span><span class="jp">関連コーデ</span></div>
     <div class="thumb-row">${related.map(o=>`<button class="t" data-outfit="${o.id}"><div class="ph">${outfitThumb(o)?`<img src="${outfitThumb(o)}">`:''}</div>${esc(o.name||'コーデ')}</button>`).join('')}</div>`:''}
   ${similar.length?`<div class="section-head"><span class="en">Similar</span><span class="jp">似ている手持ち</span></div>
     <div class="grid c3">${similar.map(i=>itemCardHTML(i)).join('')}</div>`:''}`;
  bindItemCards(root,x=>nav('item',x));
  $$('[data-outfit]').forEach(b=>b.onclick=()=>openStylingRoom(b.dataset.outfit));
  $('#dFav').onclick=async()=>{it.favorite=!it.favorite;await dbPut('items',it);render()};
  $('#dEdit').onclick=()=>openItemForm(it);
  $('#dStyling').onclick=()=>{stylingState.itemIds=[id];stylingState.outfitId=null;nav('stylingRoom')};
  $('#dRoom').onclick=async()=>{const room=S.rooms.find(r=>r.id===S.settings.defaultRoomId)||S.rooms[0];
    room.placements.push({itemId:id,x:38,y:22,w:26,rot:0,z:room.placements.length});
    await dbPut('rooms',room);toast('ハンガールームに配置しました');nav('home')};
  $('#dWear').onclick=()=>calendarEntryModal(todayStr(),null,[id]);
  $('#dExport').onclick=()=>{exportState.selected=new Set([id]);nav('export')};
  const bought=$('#dBought');if(bought)bought.onclick=async()=>{
    it.status='owned';it.purchaseDate=it.purchaseDate||todayStr();
    if(it.pricePaid==null)it.pricePaid=it.listPrice;
    await dbPut('items',it);toast('クローゼットへ移動しました');render()};
  const compat=$('#dCompat');if(compat)compat.onclick=()=>compatModal(it);
  const sell=$('#dSell');if(sell)sell.onclick=async()=>{it.status='saleCandidate';await dbPut('items',it);toast('売却候補にしました');render()};
  $('#dRelate').onclick=()=>{
    openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Relate</h2><div class="page-sub">関連付け</div>
     <label>関連の種類</label><select id="relType"><option>カラー違い</option><option>セットアップ</option><option>関連商品</option></select>
     <p class="muted small">関連付けるアイテムを選んでください（相互に登録されます）。</p>
     <div class="grid c3" id="relGrid">${S.items.filter(x=>x.id!==it.id&&x.status!=='sold')
       .map(x=>itemCardHTML(x)).join('')||'<p class="muted">他アイテムがありません</p>'}</div>`);
    bindItemCards($('#relGrid'),async id=>{
      const type=$('#relType').value;const other=itemById(id);
      it.relations=[...(it.relations||[]).filter(r=>r.id!==id),{id,type}];
      other.relations=[...(other.relations||[]).filter(r=>r.id!==it.id),{id:it.id,type}];
      await dbPut('items',it);await dbPut('items',other);
      closeModal();toast(type+'として関連付けました');render()});};
  const pc=$('#dPriceCheck');
  if(pc)pc.onclick=async()=>{
    const v=prompt(`現在の価格（円）を入力してください。
登録時価格: ${it.listPrice!=null?yen(it.listPrice):'不明'}`+
      (it.url?`
商品ページ: ${it.url}`:''));
    if(v==null||v.trim()==='')return;
    const price=+v.replace(/[^0-9]/g,'');if(!price)return toast('価格を読み取れませんでした');
    const prev=it.listPrice;
    it.priceHistory=[...(it.priceHistory||[]),{at:todayStr(),price}];
    it.listPrice=price;it.lastChecked=todayStr();it.updatedAt=Date.now();
    await dbPut('items',it);
    if(prev!=null&&price<prev){await notify('wishlist','欲しいものが値下げされました',
      `${it.brand} ${it.name}：${yen(prev)} → ${yen(price)}`);toast('値下げを検知して通知しました')}
    else toast('価格を記録しました');
    render()};
  $('#dDel').onclick=async()=>{if(!await confirmModal('削除','ゴミ箱へ移動します（30日間復元可能）。過去のコーデ・記録は残ります。','削除する'))return;
    await trashItem(it);toast('ゴミ箱へ移動しました');nav('closet',null,false)};
};

/* ---------- AI（利用者自身のAPIキー） ---------- */
function aiMonthTotal(){const m=todayStr().slice(0,7);
  return S.aiUsage.filter(u=>u.at&&u.at.startsWith(m)).reduce((s,u)=>s+(u.cost||0),0)}
let aiBusy=false,aiAllowOverBudget=false;
function aiConfigured(){return !!(S.settings.ai.key||S.settings.ai.proxyUrl)}
function aiEstCost(kind){
  const ai=S.settings.ai;const t=ai.priceTable||{};
  if(kind==='image'){const k=ai.imageModel+'|'+(ai.imageSize||'1024x1536');
    return t[k]??t[ai.imageModel]??ai.imageCost}
  return t[ai.model]??ai.textCost;
}
async function aiCostConfirm(feature,estCost){
  if(aiBusy){toast('AI処理を実行中です。完了までお待ちください');return false}
  if(!aiConfigured()){
    openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>AI未接続</h2>
     <p>「${esc(feature)}」にはAI接続が必要です。設定画面でご自身のAPIキー、またはサーバープロキシURL（推奨）を登録してください。</p>
     <p class="muted small">未接続のまま偽の生成結果を表示することはしません。平置き・簡易マネキン・書き出しは無料で使えます。</p>
     <button class="btn" id="aiGoSettings" style="width:100%">設定へ</button>`);
    $('#aiGoSettings').onclick=()=>{closeModal();nav('settings')};return false;
  }
  aiAllowOverBudget=false;
  const total=aiMonthTotal(),budget=S.settings.ai.budget||500;
  const remain=budget-total,over=total+estCost>budget;
  const ok=await confirmModal('AI生成の確認',`
    <dl class="kv"><dt>機能</dt><dd>${esc(feature)}</dd>
    <dt>今回の推定料金</dt><dd>約 ${yen(estCost)}（概算）</dd>
    <dt>今月の累積（推定）</dt><dd>約 ${yen(total)}</dd>
    <dt>月予算の目安</dt><dd>${yen(budget)}</dd>
    <dt>予算残額</dt><dd>${yen(Math.max(0,remain))}${remain<0?'（すでに超過）':''}</dd>
    <dt>実行後の累積（推定）</dt><dd>約 ${yen(total+estCost)}${over?' <b style="color:#a33">— 予算超過</b>':''}</dd></dl>
    <p class="muted small">推定料金は設定画面の単価表に基づく概算です。実際の請求額とは異なる場合があります。</p>`,
    over?'次へ（超過の追加承認）':'生成する');
  if(!ok)return false;
  if(over){
    const ok2=await confirmModal('予算超過の追加承認',
      `<p>今月のAI利用が予算目安 ${yen(budget)} を超えます（実行後 約 ${yen(total+estCost)}）。</p>
       <p class="muted small">本当に実行しますか？</p>`,'超過を承知で実行する');
    if(!ok2)return false;
    aiAllowOverBudget=true;
    if(S.settings.notifications.budget)await notify('budget','AI予算を超過しました',
      `今月の推定累積 約${yen(total+estCost)}（目安 ${yen(budget)}）`);
  }
  return true;
}
async function logAiUsage(feature,cost,ok,model){const u={id:uid(),feature,cost:ok?cost:0,ok,model:model||'',
  at:new Date().toISOString()};S.aiUsage.push(u);await dbPut('aiUsage',u)}
async function aiChat(messages,feature){
  const ai=S.settings.ai;
  if(aiBusy)throw new Error('AI処理を実行中です');
  aiBusy=true;
  try{
  const useProxy=!!ai.proxyUrl;
  const token=useProxy?await sbAccessToken():null;
  const r=await fetch((useProxy?ai.proxyUrl:ai.endpoint).replace(/\/$/,'')+'/chat/completions',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':uid()+uid(),...(aiAllowOverBudget?{'x-allow-over-budget':'1'}:{}),
      ...(useProxy?(token?{'Authorization':'Bearer '+token}:{}):{'Authorization':'Bearer '+ai.key})},
    body:JSON.stringify({model:ai.model,messages,feature})});
  if(!r.ok){await logAiUsage(feature,0,false,ai.model);throw new Error('APIエラー '+r.status)}
  const j=await r.json();await logAiUsage(feature,aiEstCost('text'),true,ai.model);
  return j.choices?.[0]?.message?.content||'';
  }finally{aiBusy=false}
}
function dataURLtoBlob(d){const[a,b]=d.split(',');const mime=a.match(/:(.*?);/)[1];
  const bin=atob(b);const arr=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);return new Blob([arr],{type:mime})}
async function aiImageEdit(prompt,imageDataURLs,feature){
  const ai=S.settings.ai;
  if(aiBusy)throw new Error('AI処理を実行中です');
  aiBusy=true;
  try{
  const fd=new FormData();
  fd.append('model',ai.imageModel);fd.append('prompt',prompt);fd.append('size',ai.imageSize||'1024x1536');
  imageDataURLs.forEach((d,i)=>fd.append('image[]',dataURLtoBlob(d),`img${i}.png`));
  fd.append('feature',feature);
  const useProxy=!!ai.proxyUrl;
  const token=useProxy?await sbAccessToken():null;
  const r=await fetch((useProxy?ai.proxyUrl:ai.endpoint).replace(/\/$/,'')+'/images/edits',{method:'POST',
    headers:{'Idempotency-Key':uid()+uid(),...(aiAllowOverBudget?{'x-allow-over-budget':'1'}:{}),
      ...(useProxy?(token?{'Authorization':'Bearer '+token}:{}):{'Authorization':'Bearer '+ai.key})},body:fd});
  if(!r.ok){await logAiUsage(feature,0,false,ai.imageModel);
    throw new Error('画像APIエラー '+r.status+'（モデルが画像編集に対応しているか設定を確認してください）')}
  const j=await r.json();await logAiUsage(feature,aiEstCost('image'),true,ai.imageModel);
  const b64=j.data?.[0]?.b64_json;if(b64)return 'data:image/png;base64,'+b64;
  if(j.data?.[0]?.url)return j.data[0].url;
  throw new Error('生成結果を取得できませんでした');
  }finally{aiBusy=false}
}

/* ---------- コーデ一覧 ---------- */
VIEWS.styling=(root)=>{
  root.innerHTML=`
   <div class="page-title">Styling</div><div class="page-sub">コーデ</div>
   <div class="row wrap">
     <button class="btn" id="newOutfit">Styling Roomで作る</button>
     <button class="btn ghost" id="aiStylist">AIスタイリスト</button>
     <button class="btn ghost" id="folderBtn">フォルダ</button>
   </div>
   <div class="toolbar">${['すべて','お気に入り',...S.folders.map(f=>f.name)].map((n,i)=>
     `<button class="chip ${i===0?'active':''}" data-folder="${i===0?'':i===1?'fav':S.folders[i-2].id}">${esc(n)}</button>`).join('')}</div>
   <div id="outfitGrid"></div>
   <button class="fab" id="newOutfit2">＋ コーデ</button>`;
  const draw=fid=>{
    let list=[...S.outfits].sort((a,b)=>b.createdAt-a.createdAt);
    if(fid==='fav')list=list.filter(o=>o.favorite);
    else if(fid)list=list.filter(o=>(o.folderIds||[]).includes(fid));
    $('#outfitGrid').innerHTML=list.length?`<div class="grid c3">${list.map(o=>`
      <button class="item-card" data-outfit="${o.id}">
       <div class="ph">${outfitThumb(o)?`<img src="${outfitThumb(o)}">`:`<div class="noimg">OUTFIT</div>`}</div>
       <div class="name">${esc(o.name||'無題のコーデ')}</div>
       <div class="muted small">${(o.itemIds||[]).length}点</div></button>`).join('')}</div>`
      :emptyHTML('Outfits','保存済みコーデはまだありません');
    $$('#outfitGrid [data-outfit]').forEach(b=>b.onclick=()=>openStylingRoom(b.dataset.outfit));
  };
  draw('');
  $$('[data-folder]').forEach(b=>b.onclick=()=>{$$('[data-folder]').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');draw(b.dataset.folder)});
  const goNew=()=>{stylingState={outfitId:null,itemIds:[],mode:'flat',flat:{},mannequin:{},name:'',memo:'',bg:'#FFFCFC'};nav('stylingRoom')};
  $('#newOutfit').onclick=goNew;$('#newOutfit2').onclick=goNew;
  $('#aiStylist').onclick=()=>aiStylistModal();
  $('#folderBtn').onclick=()=>{
    openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Folders</h2><div class="page-sub">コーデフォルダ</div>
     ${S.folders.map(f=>`<div class="list-row"><div style="flex:1">${esc(f.name)}</div>
       <button class="btn danger small" data-fdel="${f.id}">削除</button></div>`).join('')||'<p class="muted">フォルダはまだありません</p>'}
     <label>新しいフォルダ名</label><div class="row"><input id="nfName" placeholder="デート">
     <button class="btn" id="nfBtn">作成</button></div>`);
    $('#nfBtn').onclick=async()=>{const name=$('#nfName').value.trim();if(!name)return;
      const f={id:uid(),name};S.folders.push(f);await dbPut('folders',f);closeModal();render()};
    $$('#modalRoot [data-fdel]').forEach(b=>b.onclick=async()=>{
      S.folders=S.folders.filter(f=>f.id!==b.dataset.fdel);await dbDel('folders',b.dataset.fdel);closeModal();render()});
  };
};
function openStylingRoom(outfitId){
  const o=S.outfits.find(x=>x.id===outfitId);
  stylingState={outfitId,itemIds:o?[...(o.itemIds||[])]:[],mode:'flat',
    flat:JSON.parse(JSON.stringify(o?.flat||{})),mannequin:JSON.parse(JSON.stringify(o?.mannequin||{})),
    name:o?.name||'',memo:o?.memo||'',bg:o?.bg||'#FFFCFC'};
  nav('stylingRoom');
}

/* ---------- Styling Room ---------- */
let stylingState={outfitId:null,itemIds:[],mode:'flat',flat:{},mannequin:{},name:'',memo:'',bg:'#FFFCFC'};
let stageSel=null;
/* マネキン写真（1152x2048）の実測基準位置。ステージ(3:4)内で contain 表示されるため
   マネキン本体は横12.5%〜87.5%・縦0〜100%の範囲に収まる。以下はステージ%座標 */
const MQ={cx:50,headY:4.5,shoulderY:19.5,waistY:37.5,hipY:45.5,kneeY:65.5,ankleY:93,feetY:96.5,
  heightPct:92 /* 頭頂〜足元がステージ高さに占める% */};
const STAGE_ASPECT=0.75; /* ステージ幅/高さ */
function cmToStageH(cm){const h=S.settings.height||158;return cm/h*MQ.heightPct}
function cmToStageW(cm){const h=S.settings.height||158;return cm*MQ.heightPct/(h*STAGE_ASPECT)}
/* 商品画像の透明余白（アルファ境界）を計算してキャッシュ */
const trimCache=new Map();
async function computeTrim(src){
  if(!src||trimCache.has(src))return trimCache.get(src);
  try{
    const img=await loadImg(src);
    const W=160,H=Math.max(1,Math.round(160*img.height/img.width));
    const c=document.createElement('canvas');c.width=W;c.height=H;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0,W,H);
    const d=ctx.getImageData(0,0,W,H).data;
    let minX=W,minY=H,maxX=-1,maxY=-1;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      if(d[(y*W+x)*4+3]>12){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y}
    }
    const trim=maxX<0?{x:0,y:0,w:1,h:1}
      :{x:minX/W,y:minY/H,w:(maxX-minX+1)/W,h:(maxY-minY+1)/H};
    trimCache.set(src,trim);return trim;
  }catch(e){const t={x:0,y:0,w:1,h:1};trimCache.set(src,t);return t}
}
function defaultPlacement(item,idx,mode){
  const saved=S.settings.mannequinPlacements[item.id];
  if(mode==='mannequin'&&saved)return{...saved};
  if(mode!=='mannequin')return{x:8+(idx%3)*32,y:6+Math.floor(idx/3)*44,w:30,rot:0,z:idx};
  const d=item.dims||{};
  const len=d['着丈']||d['総丈']||null;
  const widthCm=d['身幅']||d['肩幅']||d['ウエスト']||null;
  const approx=!len&&!widthCm;
  /* カテゴリ別の基準位置（肩・ウエスト・足元）と既定寸法（概算） */
  const spec={
    OUTER:{topY:MQ.shoulderY-2,len:len||62,wCm:widthCm||50,z:5},
    TOPS:{topY:MQ.shoulderY-1,len:len||55,wCm:widthCm||46,z:3},
    DRESS:{topY:MQ.shoulderY-1,len:len||85,wCm:widthCm||44,z:3},
    BOTTOMS:{topY:MQ.waistY,len:len||45,wCm:widthCm||40,z:2},
    SHOES:{topY:null,len:d['筒丈']||(item.heel?item.heel+9:12),wCm:27,z:1},
    BAGS:{topY:MQ.hipY-4,len:d['高さ']||22,wCm:d['幅']||26,z:6},
    ACCESSORIES:{topY:MQ.headY+6,len:16,wCm:16,z:7},
    OTHERS:{topY:MQ.shoulderY,len:len||40,wCm:widthCm||34,z:6},
  }[item.category]||{topY:MQ.shoulderY,len:len||55,wCm:widthCm||44,z:3};
  let hPct=cmToStageH(spec.len);
  let wPct=cmToStageW(spec.wCm);
  let topY=spec.topY;
  if(item.category==='SHOES'){
    const heel=item.heel||0;
    topY=MQ.feetY-hPct+cmToStageH(heel)*0.5; /* ヒール分だけ足元基準を上げる */
  }
  let cx=MQ.cx;
  if(item.category==='BAGS')cx=MQ.cx+30;
  if(item.category==='OTHERS')cx=MQ.cx-32;
  /* 透明余白を考慮：洋服の実表示寸法が着丈・身幅に一致するよう箱を広げる */
  const img=mainImg(item);
  const trim=img?trimCache.get(img):null;
  let x=cx-wPct/2,y=topY;
  if(trim&&(trim.w<0.98||trim.h<0.98)){
    const boxW=wPct/trim.w,boxH=hPct/trim.h;
    x=cx-boxW*(trim.x+trim.w/2);
    y=topY-boxH*trim.y;
    wPct=boxW;hPct=boxH;
  }
  return{x:Math.round(x*10)/10,y:Math.round(y*10)/10,
    w:Math.round(Math.min(92,wPct)*10)/10,h:Math.round(Math.min(98,hPct)*10)/10,
    rot:0,z:spec.z,approx};
}
function mannequinPhotoHTML(){
  const h=S.settings.height||158,m=S.settings.measures||{};
  const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
  const sxShoulder=m.shoulder?clamp(m.shoulder/38,.82,1.18):1;
  const sxWaist=m.waist?clamp(m.waist/64,.8,1.25):1;
  const sxHip=m.hip?clamp(m.hip/88,.82,1.22):1;
  const syTorso=m.torso?clamp(m.torso/58,.9,1.12):1;
  const syLegs=m.inseam?clamp(m.inseam/72,.88,1.12):1;
  const syAll=clamp(h/158,.94,1.06);
  /* 部位ごとのスケール近似：上半身（肩）／胴（ウエスト・胴長）／下半身（ヒップ・股下）を
     クリップした3枚重ねで個別に伸縮する。継ぎ目や布の落ち方は再現しない近似表示 */
  const seg=(clip,sx,sy,originY)=>`<img class="mannequin-seg" src="assets/mannequin.webp" alt=""
    style="clip-path:inset(${clip});transform:scale(${sx.toFixed(3)},${(sy*syAll).toFixed(3)});transform-origin:50% ${originY}">`;
  const guides=S.settings.guideLines?`
    ${[['肩',MQ.shoulderY],['ウエスト',MQ.waistY],['ヒップ',MQ.hipY],['膝',MQ.kneeY],['足元',MQ.feetY]]
      .map(([n,y])=>`<div class="mq-guide" style="top:${y}%"><span>${n}</span></div>`).join('')}`:'';
  return `<div class="mannequin-wrap">
    ${seg('0 0 68% 0',sxShoulder,1,'18%')}
    ${seg('30% 0 52% 0',(sxWaist+sxHip)/2,syTorso,'38%')}
    ${seg('46% 0 0 0',sxHip,syLegs,'46%')}
    ${guides}
    <span class="height-mark">${h}cm</span></div>`;
}
VIEWS.stylingRoom=(root)=>{
  const st=stylingState;
  const outfit=S.outfits.find(o=>o.id===st.outfitId);
  const placements=st.mode==='mannequin'?st.mannequin:st.flat;
  st.itemIds.forEach((id,idx)=>{if(!placements[id]){const it=itemById(id);
    if(it)placements[id]=defaultPlacement(it,idx,st.mode==='mannequin'?'mannequin':'flat')}});
  const modeBtns=[['flat','平置き'],['mannequin','簡易試着'],['aiMannequin','AI試着'],['aiSelf','自分']];
  root.innerHTML=`
   <div class="page-title" style="font-size:32px">Styling Room</div>
   <div class="page-sub">コーデ作成</div>
   <div class="seg">${modeBtns.map(([k,n])=>`<button data-mode="${k}" class="${st.mode===k?'active':''}">${n}</button>`).join('')}</div>
   <div id="stageArea"></div>
   <div class="section-head"><span class="en" style="font-size:18px">Items</span><span class="jp">選択中</span></div>
   <div class="thumb-row" id="selRow">
     ${st.itemIds.map(id=>{const it=itemById(id);if(!it)return'';
       return `<div class="t"><button class="ph" data-change="${id}" style="width:74px;height:92px">${mainImg(it)?`<img src="${mainImg(it)}">`:''}</button>
       <div>${esc(catOf(it.category).jp)}</div><button class="small muted" data-remove="${id}">外す</button></div>`}).join('')}
     <div class="t"><button class="ph" id="addToOutfit" style="width:74px;height:92px;font-size:26px;color:var(--accent)">＋</button><div>追加</div></div>
   </div>
   <div class="form-grid">
     <div><label>コーデ名</label><input id="oName" value="${esc(st.name)}" placeholder="冬のデートコーデ"></div>
     <div><label>メモ</label><input id="oMemo" value="${esc(st.memo)}"></div>
   </div>
   <div class="row wrap" style="margin-top:18px">
     <button class="btn" id="saveOutfit">コーデを保存</button>
     ${outfit?`<button class="btn ghost" id="dupOutfit">複製</button>
     <button class="btn ghost" id="calOutfit">カレンダーに登録</button>
     <button class="btn ghost" id="tplOutfit">画像テンプレート書き出し</button>
     <button class="btn danger" id="delOutfit">削除</button>`:''}
   </div>`;
  const area=$('#stageArea');
  if(st.mode==='flat'||st.mode==='mannequin'){
    area.innerHTML=`
     ${st.mode==='mannequin'?`<div class="notice small">簡易マネキンは身長${S.settings.height}cmを基準に、着丈・身幅などの登録寸法をcm換算して配置します。部位ごとの伸縮は近似で、実際のフィット感や布の落ち方は再現しません。有料AIは使用しません。
       ${st.itemIds.some(id=>placements[id]?.approx)?'<br>寸法が未登録のアイテムは概算サイズで表示しています。':''}
       <button class="chip" id="guideToggle" style="margin-left:8px">寸法ガイド線 ${S.settings.guideLines?'ON':'OFF'}</button></div>`:''}
     <div class="stage" id="stage" style="background:${st.mode==='flat'?st.bg:'#FFFCFC'}">
       ${st.mode==='mannequin'?mannequinPhotoHTML():''}
       ${st.itemIds.map(id=>{const it=itemById(id);if(!it)return'';const p=placements[id];const img=mainImg(it);
         return `<div class="stage-item ${stageSel===id?'selected':''}" data-sid="${id}"
          style="left:${p.x}%;top:${p.y}%;width:${p.w}%;${p.h?`height:${p.h}%`:'aspect-ratio:3/4'};transform:rotate(${p.rot||0}deg);z-index:${p.z||0}">
          ${img?`<img src="${img}">`:`<div style="background:var(--sub);height:100%;display:flex;align-items:center;justify-content:center;font-size:11px;padding:4px">${esc(it.name)}</div>`}</div>`}).join('')}
       ${!st.itemIds.length?`<div style="position:absolute;inset:45% 0 auto;text-align:center" class="muted jpserif">下の「追加」から洋服を選んでください</div>`:''}
     </div>
     ${st.mode==='flat'?`<div class="toolbar"><span class="muted small">背景</span>
       ${['#FFFCFC','#F6EDEF','#F0EBE2','#EBF0F5','#3F3336'].map(c=>
         `<button class="chip" data-bg="${c}" style="background:${c};width:40px;height:36px;padding:0"></button>`).join('')}</div>`:''}
     ${stageSel&&placements[stageSel]?`<div class="card">
       <div class="row"><b>${esc(itemById(stageSel)?.name||'')}</b><div class="spacer"></div>
       <button class="btn ghost small" id="stFront">前面へ</button><button class="btn ghost small" id="stBack">背面へ</button>
       ${st.mode==='mannequin'?`<button class="btn ghost small" id="stInOut">イン／アウト切替</button>
       <button class="btn ghost small" id="stStd">標準配置として保存</button>`:''}</div>
       <label>大きさ</label><input type="range" id="stSize" min="8" max="90" value="${placements[stageSel].w}">
       <label>回転</label><input type="range" id="stRot" min="-40" max="40" value="${placements[stageSel].rot||0}"></div>`:''}`;
    $$('#stageArea [data-bg]').forEach(b=>b.onclick=()=>{st.bg=b.dataset.bg;render()});
    const gt=$('#guideToggle');if(gt)gt.onclick=async()=>{S.settings.guideLines=!S.settings.guideLines;
      await saveSettings();render()};
    if(st.mode==='mannequin'){
      /* 透明余白を計算し、未計算のアイテムは配置を再計算する */
      st.itemIds.forEach(id=>{const it=itemById(id);const img=it?mainImg(it):null;
        if(img&&!trimCache.has(img))computeTrim(img).then(()=>{
          if(stylingState.mode==='mannequin'&&!S.settings.mannequinPlacements[id]){
            const ix=st.itemIds.indexOf(id);
            st.mannequin[id]=defaultPlacement(it,ix,'mannequin');render()}})});
    }
    const stage=$('#stage');
    stage.querySelectorAll('.stage-item').forEach(el=>{
      el.addEventListener('pointerdown',e=>{
        const id=el.dataset.sid;stageSel=id;const rect=stage.getBoundingClientRect();const p=placements[id];
        const sx=e.clientX,sy=e.clientY,ox=p.x,oy=p.y;el.setPointerCapture(e.pointerId);
        el.classList.add('selected');
        const move=ev=>{p.x=Math.min(94,Math.max(-20,ox+(ev.clientX-sx)/rect.width*100));
          p.y=Math.min(94,Math.max(-20,oy+(ev.clientY-sy)/rect.height*100));
          el.style.left=p.x+'%';el.style.top=p.y+'%'};
        const up=()=>{el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);render()};
        el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);
      })});
    const sz=$('#stSize'),rt=$('#stRot');
    if(sz)sz.oninput=()=>{const p=placements[stageSel];const ratio=p.h?p.h/p.w:0;
      p.w=+sz.value;if(ratio)p.h=Math.round(p.w*ratio*10)/10;render()};
    if(rt)rt.oninput=()=>{placements[stageSel].rot=+rt.value;render()};
    const fr=$('#stFront');if(fr)fr.onclick=()=>{placements[stageSel].z=Math.max(0,...Object.values(placements).map(p=>p.z||0))+1;render()};
    const bk=$('#stBack');if(bk)bk.onclick=()=>{placements[stageSel].z=Math.min(0,...Object.values(placements).map(p=>p.z||0))-1;render()};
    const io=$('#stInOut');if(io)io.onclick=()=>{const p=placements[stageSel];
      const bottoms=st.itemIds.map(itemById).find(i=>i&&i.category==='BOTTOMS');
      if(bottoms&&placements[bottoms.id]){const bz=placements[bottoms.id].z||2;p.z=p.z>bz?bz-1:bz+1}
      else p.z=(p.z||0)>2?1:4;render()};
    const std=$('#stStd');if(std)std.onclick=async()=>{
      S.settings.mannequinPlacements[stageSel]={...placements[stageSel]};await saveSettings();
      toast('この商品の標準配置として保存しました')};
  }else{
    renderAiStage(area,outfit);
  }
  $$('[data-mode]').forEach(b=>b.onclick=()=>{st.mode=b.dataset.mode;stageSel=null;render()});
  $('#addToOutfit').onclick=()=>pickItemModal(ownedItems(),'アイテムを追加',id=>{
    if(!st.itemIds.includes(id))st.itemIds.push(id);render()});
  $$('[data-change]').forEach(b=>b.onclick=()=>pickItemModal(ownedItems(),'アイテムを変更',id=>{
    const ix=st.itemIds.indexOf(b.dataset.change);if(ix>=0)st.itemIds[ix]=id;render()}));
  $$('[data-remove]').forEach(b=>b.onclick=()=>{st.itemIds=st.itemIds.filter(x=>x!==b.dataset.remove);render()});
  $('#oName').oninput=e=>st.name=e.target.value;$('#oMemo').oninput=e=>st.memo=e.target.value;
  $('#saveOutfit').onclick=async()=>{const o=await persistOutfit();toast('コーデを保存しました');st.outfitId=o.id;render()};
  const dup=$('#dupOutfit');if(dup)dup.onclick=async()=>{st.outfitId=null;st.name=(st.name||'コーデ')+' copy';
    const o=await persistOutfit();st.outfitId=o.id;toast('複製しました');render()};
  const cal=$('#calOutfit');if(cal)cal.onclick=()=>calendarEntryModal(todayStr(),st.outfitId,[...st.itemIds]);
  const tpl=$('#tplOutfit');if(tpl)tpl.onclick=()=>templateExportModal(outfit);
  const del=$('#delOutfit');if(del)del.onclick=async()=>{
    if(!await confirmModal('コーデを削除','このコーデをゴミ箱へ移動します。','削除する'))return;
    const t={...outfit,deletedAt:Date.now(),kind:'outfit'};await dbPut('trash',t);S.trash.push(t);
    S.outfits=S.outfits.filter(o=>o.id!==outfit.id);await dbDel('outfits',outfit.id);nav('styling',null,false)};
};
async function persistOutfit(){
  const st=stylingState;const existing=S.outfits.find(o=>o.id===st.outfitId);
  const o={...(existing||{}),id:st.outfitId||uid(),name:st.name,memo:st.memo,bg:st.bg,
    itemIds:[...st.itemIds],flat:JSON.parse(JSON.stringify(st.flat)),
    mannequin:JSON.parse(JSON.stringify(st.mannequin)),
    images:existing?.images||{},folderIds:existing?.folderIds||[],favorite:existing?.favorite||false,
    displayImage:existing?.displayImage||'flat',createdAt:existing?.createdAt||Date.now(),updatedAt:Date.now()};
  // 平置き・簡易マネキンの画像をcanvasで保存（再表示時にAI不要）
  try{o.images.flat=await renderStageImage(o.itemIds,o.flat,o.bg,false)}catch(e){}
  try{o.images.mannequin=await renderStageImage(o.itemIds,o.mannequin,'#FFFCFC',true)}catch(e){}
  await dbPut('outfits',o);
  const ix=S.outfits.findIndex(x=>x.id===o.id);ix>=0?S.outfits[ix]=o:S.outfits.push(o);
  return o;
}
function loadImg(src){return new Promise((res,rej)=>{const i=new Image();i.crossOrigin='anonymous';
  i.onload=()=>res(i);i.onerror=rej;i.src=src})}
async function renderStageImage(itemIds,placements,bg,withMannequin){
  const W=750,H=1000,c=document.createElement('canvas');c.width=W;c.height=H;
  const ctx=c.getContext('2d');ctx.fillStyle=bg||'#FFFCFC';ctx.fillRect(0,0,W,H);
  if(withMannequin){ctx.fillStyle='#f6f0e8';ctx.fillRect(0,0,W,H);
    try{const mq=await loadImg('assets/mannequin.webp');
      const sc=Math.min(W/mq.width,H/mq.height);
      ctx.drawImage(mq,(W-mq.width*sc)/2,(H-mq.height*sc)/2,mq.width*sc,mq.height*sc);
    }catch(e){ctx.fillStyle='#e9ded6';ctx.fillRect(W/2-110,210,220,330)}}
  const sorted=[...itemIds].sort((a,b)=>((placements[a]?.z||0)-(placements[b]?.z||0)));
  for(const id of sorted){const it=itemById(id);const p=placements[id];if(!it||!p)continue;
    const src=mainImg(it);if(!src)continue;
    try{const img=await loadImg(src);const w=p.w/100*W,h=p.h?p.h/100*H:w*4/3;
      ctx.save();ctx.translate(p.x/100*W+w/2,p.y/100*H+h/2);ctx.rotate((p.rot||0)*Math.PI/180);
      const s=Math.min(w/img.width,h/img.height);
      ctx.drawImage(img,-img.width*s/2,-img.height*s/2,img.width*s,img.height*s);ctx.restore();
    }catch(e){}}
  return c.toDataURL('image/jpeg',0.85);
}

/* ---------- AI試着ステージ ---------- */
let aiStageState={profileId:null,singleItemId:null};
function renderAiStage(area,outfit){
  const st=stylingState;const isSelf=st.mode==='aiSelf';
  const saved=outfit?.images?.[isSelf?'aiSelf':'aiMannequin'];
  area.innerHTML=`
   <div class="notice small">${isSelf
     ?'登録した全身写真に選択中のアイテムを着せた画像を生成します。着用画像は実際のフィット感を保証するものではありません。'
     :'身長・寸法を参考にした写実的なマネキンに選択中のアイテムを着せた画像を生成します。実際のフィット感を保証するものではありません。'}
     生成前に料金確認が表示されます。保存済み画像の再表示ではAIを呼び出しません。</div>
   ${saved?`<div class="stage" style="aspect-ratio:3/4"><img src="${saved}" style="width:100%;height:100%;object-fit:contain"></div>
     <p class="muted small">保存済みの生成画像です${outfit.updatedAt?'（コーデ変更後は変更前の画像の場合があります）':''}</p>`
     :`<div class="stage" style="display:flex;align-items:center;justify-content:center">
       <div class="empty"><div class="en">${isSelf?'AI Fitting':'AI Mannequin'}</div>
       <p>まだ生成画像がありません</p></div></div>`}
   ${isSelf?`<label>全身写真（複数登録・切替可）</label>
     <div class="thumb-row" id="profileRow">
       ${S.fittingProfiles.map(p=>`<div class="t ${aiStageState.profileId===p.id?'sel':''}">
         <button class="ph" data-profile="${p.id}" style="width:74px;height:92px"><img src="${p.photo}"></button>
         <div>${esc(p.name||'写真')}</div><button class="small muted" data-pdel="${p.id}">削除</button></div>`).join('')}
       <div class="t"><button class="ph" id="addProfile" style="width:74px;height:92px;font-size:26px;color:var(--accent)">＋</button><div>写真を追加</div></div>
     </div>
     <label>着せ替えモード</label>
     <select id="fitMode"><option value="full">Full Look（全身コーデ）</option>
       <option value="single">Single Item（1アイテムのみ変更）</option></select>
     <div id="singleWrap" class="hidden"><label>変更するアイテム</label>
       <select id="singleItem">${st.itemIds.map(id=>`<option value="${id}">${esc(itemById(id)?.name||'')}</option>`).join('')}</select></div>`:''}
   <div class="row wrap" style="margin-top:14px">
     <button class="btn" id="genAi">${saved?'再生成する':'着用イメージを生成'}</button>
     ${saved?`<button class="btn ghost" id="saveAiImg">画像を保存</button>`:''}
   </div>`;
  if(isSelf){
    if(!aiStageState.profileId&&S.fittingProfiles.length)aiStageState.profileId=S.fittingProfiles[0].id;
    $$('#profileRow [data-profile]').forEach(b=>b.onclick=()=>{aiStageState.profileId=b.dataset.profile;render()});
    $$('#profileRow [data-pdel]').forEach(b=>b.onclick=async()=>{
      if(!await confirmModal('写真を削除','この全身写真を完全に削除します。','削除する'))return;
      S.fittingProfiles=S.fittingProfiles.filter(p=>p.id!==b.dataset.pdel);
      await dbDel('fittingProfiles',b.dataset.pdel);render()});
    $('#addProfile').onclick=()=>pickFiles(async urls=>{
      const p={id:uid(),name:'全身写真'+(S.fittingProfiles.length+1),photo:urls[0],createdAt:Date.now()};
      S.fittingProfiles.push(p);await dbPut('fittingProfiles',p);aiStageState.profileId=p.id;render()});
    $('#fitMode').onchange=e=>$('#singleWrap').classList.toggle('hidden',e.target.value!=='single');
  }
  const sv=$('#saveAiImg');if(sv)sv.onclick=()=>downloadDataURL(saved,'my-closet-ai.jpg');
  $('#genAi').onclick=async()=>{
    if(!st.itemIds.length)return toast('先にアイテムを選んでください');
    const profile=isSelf?S.fittingProfiles.find(p=>p.id===aiStageState.profileId):null;
    if(isSelf&&!profile)return toast('全身写真を登録してください');
    const feature=isSelf?'本人へのAI着せ替え':'AIマネキン';
    if(!await aiCostConfirm(feature,aiEstCost('image')))return;
    const items=st.itemIds.map(itemById).filter(Boolean);
    const single=isSelf&&$('#fitMode')?.value==='single';
    const targetItems=single?items.filter(i=>i.id===$('#singleItem').value):items;
    const desc=targetItems.map(i=>`${catOf(i.category).jp}: ${i.brand} ${i.name}（${i.color||''} ${i.material||''} ${Object.entries(i.dims||{}).map(([k,v])=>k+v+'cm').join(' ')}）`).join('、');
    const prompt=isSelf
      ?`1枚目の写真の人物に、2枚目以降の商品画像の洋服を着せてください。対象: ${desc}。本人の顔立ち・体型・身長・身体の比率を維持し、細身加工・脚長加工・過度な美化をしないこと。商品の色・形・素材・柄・ボタン・襟・シルエット・着丈を忠実に再現すること。${single?'指定アイテム以外は元の写真のまま維持すること。':'指定していない洋服・髪型・背景・アクセサリーを追加・変更しないこと。'}元の靴のソール高と新しい靴の高さを重複加算しないこと。`
      :`身長${S.settings.height}cmの女性マネキン（写実的、極端なモデル体型にしない、白〜アイボリーのシンプルなスタジオ背景、全身）に、添付の商品画像の洋服を着せてください。対象: ${desc}。商品の色・形・素材・柄・ディテール・着丈を忠実に維持し、指定していない洋服を追加しないこと。`;
    const imgs=[];if(profile)imgs.push(profile.photo);
    for(const i of targetItems){const src=mainImg(i,false);if(src&&src.startsWith('data:'))imgs.push(src)}
    if(!imgs.length)return toast('商品画像が登録されていません');
    toast('生成中…（しばらくお待ちください）');
    try{
      const result=await aiImageEdit(prompt,imgs,feature);
      const o=await persistOutfit();
      o.images[isSelf?'aiSelf':'aiMannequin']=result;o.displayImage=isSelf?'aiSelf':'aiMannequin';
      await dbPut('outfits',o);st.outfitId=o.id;toast('生成して保存しました');render();
    }catch(e){toast(e.message)}
  };
}
function downloadDataURL(dataURL,filename){
  const a=document.createElement('a');a.href=dataURL;a.download=filename;a.click();
}
/* ---------- コーデ画像テンプレート書き出し ---------- */
function templateExportModal(outfit){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Template</h2><div class="page-sub">雑誌風コーデ画像</div>
   <div class="row wrap">
     <button class="btn ghost" data-tpl="simple">シンプルなフラットレイ</button>
     <button class="btn ghost" data-tpl="magazine">ファッション雑誌風</button>
     <button class="btn ghost" data-tpl="brand">ブランド名入り</button>
     <button class="btn ghost" data-tpl="photo">写真のみ</button>
   </div><p class="muted small">生成した画像はダウンロード／共有シートからカメラロールへ保存できます。</p>`);
  $$('#modalRoot [data-tpl]').forEach(b=>b.onclick=async()=>{
    const kind=b.dataset.tpl;const W=900,H=1200,c=document.createElement('canvas');c.width=W;c.height=H;
    const ctx=c.getContext('2d');ctx.fillStyle='#FFFCFC';ctx.fillRect(0,0,W,H);
    const base=outfitThumb(outfit);
    if(base){try{const img=await loadImg(base);
      const s=Math.min((W-120)/img.width,(H-300)/img.height);
      ctx.drawImage(img,(W-img.width*s)/2,150,img.width*s,img.height*s)}catch(e){}}
    ctx.fillStyle='#3F3336';ctx.textAlign='center';
    if(kind!=='photo'){
      ctx.font='44px "Bodoni Moda",serif';ctx.fillText('My Closet',W/2,84);
      ctx.font='15px "Bodoni Moda",serif';ctx.fillStyle='#B58F99';
      ctx.fillText('P E R S O N A L   C O L L E C T I O N',W/2,116);
      ctx.strokeStyle='#E3D3D7';ctx.beginPath();ctx.moveTo(90,132);ctx.lineTo(W-90,132);ctx.stroke();
    }
    if(kind==='magazine'||kind==='brand'){
      ctx.fillStyle='#3F3336';ctx.font='30px "Noto Serif JP",serif';
      ctx.fillText(outfit.name||'Today\'s Outfit',W/2,H-150);
      if(kind==='brand'){ctx.font='20px "Noto Sans JP",sans-serif';ctx.fillStyle='#8d7a80';
        const names=(outfit.itemIds||[]).map(id=>{const i=itemById(id);return i?`${i.brand} ${i.name}`:''}).filter(Boolean);
        names.slice(0,4).forEach((n,i)=>ctx.fillText(n,W/2,H-108+i*28));}
    }
    const url=c.toDataURL('image/jpeg',0.9);
    if(navigator.canShare){try{const file=new File([dataURLtoBlob(url)],'my-closet-outfit.jpg',{type:'image/jpeg'});
      if(navigator.canShare({files:[file]})){await navigator.share({files:[file]});closeModal();return}}catch(e){}}
    downloadDataURL(url,'my-closet-outfit.jpg');closeModal();toast('画像を書き出しました');
  });
}
/* ---------- AIスタイリスト ---------- */
function aiStylistModal(){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>AI Stylist</h2><div class="page-sub">コーデ提案</div>
   <div class="form-grid">
     <div><label>お出かけの目的</label><input id="stPurpose" placeholder="友達とカフェ"></div>
     <div><label>希望する雰囲気</label><select id="stMood">${['おまかせ','フェミニン','韓国っぽい','きれいめ','大人っぽい','フレンチガーリー','カジュアル','モード'].map(m=>`<option>${m}</option>`).join('')}</select></div>
     <div><label>最高気温（℃）</label><input id="stMax" type="number" inputmode="numeric"></div>
     <div><label>最低気温（℃）</label><input id="stMin" type="number" inputmode="numeric"></div>
   </div>
   <label>自由記入条件</label><input id="stFree" placeholder="歩きやすい靴で、防寒重視 など">
   <p class="muted small">${aiConfigured()?'AIが登録済みアイテムだけを使って提案します。生成前に料金確認があります。':'AI未接続のため、暖かさ・カテゴリーに基づくルールベース提案（無料）を行います。'}</p>
   <button class="btn" id="stGo" style="width:100%">提案してもらう</button>
   <div id="stResult" style="margin-top:16px"></div>`);
  $('#stGo').onclick=async()=>{
    const owned=ownedItems();
    if(owned.length<2)return toast('先に洋服を登録してください');
    const cond={purpose:$('#stPurpose').value,mood:$('#stMood').value,
      max:$('#stMax').value,min:$('#stMin').value,free:$('#stFree').value};
    let plans=null;
    if(aiConfigured()){
      if(!await aiCostConfirm('AIコーデ提案',aiEstCost('text')))return;
      toast('提案を作成中…');
      try{
        const list=owned.map(i=>({id:i.id,name:i.name,brand:i.brand,cat:i.category,color:i.color,warmth:i.warmth,season:i.season}));
        const txt=await aiChat([{role:'user',content:
          `手持ちの洋服リスト(JSON): ${JSON.stringify(list)}\n条件: 目的=${cond.purpose} 雰囲気=${cond.mood} 最高${cond.max}℃ 最低${cond.min}℃ ${cond.free}\n`+
          `登録アイテムのidだけを使い、3〜5パターンのコーデをJSON配列で返してください。形式: [{"title":"","itemIds":[],"reason":""}]。存在しないidは使わないこと。`}],'AIコーデ提案');
        const m=txt.match(/\[[\s\S]*\]/);plans=m?JSON.parse(m[0]):null;
        if(plans)plans=plans.map(p=>({...p,itemIds:(p.itemIds||[]).filter(id=>itemById(id))})).filter(p=>p.itemIds.length);
      }catch(e){toast('AI提案に失敗しました: '+e.message)}
    }
    if(!plans||!plans.length)plans=ruleBasedPlans(owned,cond);
    const el=$('#stResult');if(!el)return;
    el.innerHTML=plans.map((p,i)=>`<div class="card"><b>${esc(p.title||'コーデ案'+(i+1))}</b>
      <div class="thumb-row">${p.itemIds.map(id=>{const it=itemById(id);
        return `<div class="t"><div class="ph">${mainImg(it)?`<img src="${mainImg(it)}">`:''}</div>${esc(it?.brand||'')}</div>`}).join('')}</div>
      <p class="small muted">${esc(p.reason||'')}</p>
      <button class="btn ghost small" data-plan="${i}">Styling Roomで開く</button></div>`).join('');
    $$('#stResult [data-plan]').forEach(b=>b.onclick=()=>{
      stylingState={outfitId:null,itemIds:[...plans[+b.dataset.plan].itemIds],mode:'flat',flat:{},mannequin:{},
        name:plans[+b.dataset.plan].title||'',memo:'',bg:'#FFFCFC'};
      closeModal();nav('stylingRoom')});
  };
}
function ruleBasedPlans(owned,cond){
  const pick=cat=>owned.filter(i=>i.category===cat);
  const tops=[...pick('TOPS'),...pick('DRESS')];const bottoms=pick('BOTTOMS');
  const outers=pick('OUTER');const shoes=pick('SHOES');const bags=pick('BAGS');
  const cold=cond.max!==''&&+cond.max<=12;
  const plans=[];
  for(let i=0;i<Math.min(4,Math.max(tops.length,1));i++){
    const ids=[];const top=tops[i%Math.max(tops.length,1)];
    if(top)ids.push(top.id);
    if(top&&top.category!=='DRESS'&&bottoms.length)ids.push(bottoms[i%bottoms.length].id);
    if(cold&&outers.length)ids.push(outers[i%outers.length].id);
    if(shoes.length)ids.push(shoes[i%shoes.length].id);
    if(bags.length)ids.push(bags[i%bags.length].id);
    if(ids.length>=2)plans.push({title:'コーデ案'+(i+1),itemIds:[...new Set(ids)],
      reason:(cold?'気温が低めのためアウターを含めました。':'')+'ルールベース提案（暖かさ・カテゴリー）です。'});
  }
  return plans.length?plans:[{title:'コーデ案',itemIds:owned.slice(0,3).map(i=>i.id),reason:'ルールベース提案です。'}];
}
/* ---------- 相性チェック ---------- */
async function compatModal(wish){
  const owned=ownedItems();
  const similar=owned.filter(i=>i.category===wish.category&&(i.color===wish.color||i.subcategory===wish.subcategory));
  const matchCats={OUTER:['TOPS','DRESS','BOTTOMS'],TOPS:['BOTTOMS','OUTER'],BOTTOMS:['TOPS','OUTER'],
    DRESS:['OUTER','SHOES','BAGS'],SHOES:['DRESS','BOTTOMS'],BAGS:['DRESS','TOPS'],ACCESSORIES:['TOPS','DRESS'],OTHERS:['OUTER','TOPS']};
  const matches=owned.filter(i=>(matchCats[wish.category]||[]).includes(i.category)).slice(0,9);
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Compatibility</h2>
   <div class="page-sub">手持ちとの相性</div>
   <p><b>${esc(wish.brand)} ${esc(wish.name)}</b> ${wish.color?'（'+esc(wish.color)+'）':''}</p>
   <div class="section-head"><span class="en" style="font-size:18px">Match</span><span class="jp">合わせやすい手持ち</span></div>
   ${matches.length?`<div class="grid c3">${matches.map(i=>itemCardHTML(i)).join('')}</div>`:'<p class="muted">該当する手持ちがまだありません</p>'}
   <div class="section-head"><span class="en" style="font-size:18px">Similar</span><span class="jp">似ていて重複しそうな手持ち</span></div>
   ${similar.length?`<div class="grid c3">${similar.map(i=>itemCardHTML(i)).join('')}</div>`:'<p class="muted">重複しそうな手持ちはありません</p>'}
   <div class="row wrap" style="margin-top:16px">
     <button class="btn ghost" id="compatFlat">平置きで組み合わせる</button>
     ${aiConfigured()?`<button class="btn" id="compatAi">AI相性分析</button>`:''}
   </div><div id="compatAiResult" style="margin-top:12px"></div>`);
  bindItemCards($('#modalRoot'),id=>{closeModal();nav('item',id)});
  $('#compatFlat').onclick=()=>{stylingState={outfitId:null,
    itemIds:[wish.id,...matches.slice(0,3).map(i=>i.id)],mode:'flat',flat:{},mannequin:{},
    name:'購入候補コーデ案',memo:'未購入アイテムを含みます',bg:'#FFFCFC'};closeModal();nav('stylingRoom')};
  const aiBtn=$('#compatAi');
  if(aiBtn)aiBtn.onclick=async()=>{
    if(!await aiCostConfirm('相性分析',aiEstCost('text')))return;
    toast('分析中…');
    try{const txt=await aiChat([{role:'user',content:
      `購入候補: ${wish.brand} ${wish.name} カラー${wish.color} 素材${wish.material}\n手持ち: ${owned.map(i=>`${i.brand} ${i.name}(${i.category}/${i.color})`).join('、')}\n`+
      `合わせやすい手持ち、重複、着回しやすさ、購入メリット、確認点を簡潔に分析してください。スコアを出す場合は参考評価と理由を明示すること。`}],'相性分析');
      $('#compatAiResult').innerHTML=`<div class="card" style="white-space:pre-wrap">${esc(txt)}</div>`;
    }catch(e){toast(e.message)}};
}

/* ---------- 欲しいもの ---------- */
VIEWS.wish=(root)=>{
  const list=[...wishItems()].sort((a,b)=>({高:0,中:1,低:2}[a.priority]??1)-({高:0,中:1,低:2}[b.priority]??1)||(b.desire||0)-(a.desire||0));
  const priced=list.filter(i=>i.listPrice!=null);
  const total=priced.reduce((s,i)=>s+i.listPrice,0);
  root.innerHTML=`
   <div class="page-title">Wish List</div><div class="page-sub">欲しいもの</div>
   <div class="row" style="align-items:flex-end">
     <div><div class="muted small">欲しい商品</div><span class="big-num">${list.length}</span> 点</div>
     <div style="margin-left:32px"><div class="muted small">金額の合計（価格入力済み${priced.length}点分${list.length-priced.length?`・不明${list.length-priced.length}点は除外`:''}）</div>
     <span class="serif" style="font-size:30px">${S.settings.showPrice?yen(total):'＊ ＊ ＊'}</span></div>
     <div class="spacer"></div>
     <button class="btn ghost small" id="wishPrice">${S.settings.showPrice?'金額を隠す':'金額を表示'}</button>
   </div>
   <hr class="hairline">
   ${list.length?`<div class="grid c${S.settings.cols}">${list.map(i=>itemCardHTML(i,{
      extra:`<div style="color:var(--accent);letter-spacing:2px">${'♥'.repeat(i.desire||0)}<span style="color:var(--line)">${'♥'.repeat(5-(i.desire||0))}</span></div>
      <div class="muted small">優先度 ${esc(i.priority||'中')}${i.lastChecked?' ・ 確認 '+fmtDate(i.lastChecked):''}</div>`})).join('')}</div>`
     :emptyHTML('Wish List','欲しいものはまだありません')}
   <div class="section-head"><span class="en">Inspiration</span><span class="jp">着たいイメージ</span>
     <span class="count">${S.inspiration.length}点</span></div>
   <div class="toolbar"><button class="chip" id="addInspo">＋ 参考画像を追加</button>
     <button class="chip" id="goExport2">外部AI用に書き出す</button></div>
   ${S.inspiration.length?`<div class="grid c3">${S.inspiration.map(p=>`
     <div class="item-card"><div class="ph"><img src="${p.image}"></div>
     <div class="name">${esc(p.memo||'')}</div>
     <button class="small muted" data-inspodel="${p.id}">削除</button></div>`).join('')}</div>`
     :'<p class="muted jpserif">参考にしたいコーデ画像を保存できます。</p>'}
   <div class="notice small">値下げ・再入荷の自動定期確認にはサーバー側の定期処理が必要です（現状は未対応）。各商品の詳細「価格を確認して記録」で価格を記録すると、値下げ検知時に通知します。</div>
   <button class="fab" id="addWish">＋ 追加</button>`;
  bindItemCards(root,id=>nav('item',id));
  $('#addWish').onclick=()=>addItemMenu('wishlist');
  $('#wishPrice').onclick=async()=>{S.settings.showPrice=!S.settings.showPrice;await saveSettings();render()};
  $('#goExport2').onclick=()=>nav('export');
  $('#addInspo').onclick=()=>pickFiles(async urls=>{
    for(const image of urls){const p={id:uid(),image,memo:'',createdAt:Date.now()};
      S.inspiration.push(p);await dbPut('inspiration',p)}render()});
  $$('[data-inspodel]').forEach(b=>b.onclick=async()=>{
    S.inspiration=S.inspiration.filter(p=>p.id!==b.dataset.inspodel);
    await dbDel('inspiration',b.dataset.inspodel);render()});
};

/* ---------- 外部AI用書き出し ---------- */
let exportState={selected:new Set(),includePhoto:false};
VIEWS.export=(root)=>{
  const all=[...ownedItems(),...wishItems()];
  root.innerHTML=`
   <div class="page-title" style="font-size:34px">Export Collection</div>
   <div class="page-sub">外部AI用の画像・商品情報書き出し</div>
   <p class="muted small">所有アイテムと購入候補を同時に選べます。本人の全身写真は、明示的に選択した場合のみ含まれます。書き出しにAI料金はかかりません。</p>
   <div class="toolbar">
     <button class="chip" id="expCollage">コラージュ画像を作成</button>
     <button class="chip" id="expText">商品情報テキストをコピー</button>
     <button class="chip" id="expPrompt">AIへの依頼文をコピー</button>
     <button class="chip" id="expImages">画像を個別保存</button>
   </div>
   <div class="toggle-row"><span>本人の全身写真を含める</span>
     <button class="switch ${exportState.includePhoto?'on':''}" id="expPhotoToggle" aria-label="全身写真を含める"></button></div>
   <p class="small muted">${exportState.selected.size}点選択中</p>
   <div class="grid c${S.settings.cols}" id="expGrid">
     ${all.map(i=>itemCardHTML(i,{select:true,selected:exportState.selected.has(i.id),
       extra:`<div class="muted small">${i.status==='wishlist'?'未購入':'所有済み'}</div>`})).join('')}
   </div>
   ${!all.length?emptyHTML('Export','書き出せるアイテムがありません'):''}`;
  bindItemCards(root,id=>{exportState.selected.has(id)?exportState.selected.delete(id):exportState.selected.add(id);render()});
  $('#expPhotoToggle').onclick=()=>{exportState.includePhoto=!exportState.includePhoto;render()};
  const sel=()=>[...exportState.selected].map(itemById).filter(Boolean);
  const label=i=>String.fromCharCode(65+i);
  const infoText=()=>sel().map((it,i)=>
    `${label(i)}. ${it.brand||''} ${it.name}｜${it.status==='wishlist'?'未購入':'所有済み'}｜カラー:${it.color||'不明'} サイズ:${it.size||'不明'} 素材:${it.material||'不明'} 寸法:${Object.entries(it.dims||{}).map(([k,v])=>k+v+'cm').join(' ')||'不明'} ${it.url||''}`).join('\n');
  $('#expText').onclick=async()=>{if(!sel().length)return toast('アイテムを選んでください');
    await navigator.clipboard.writeText(infoText());toast('商品情報をコピーしました')};
  $('#expPrompt').onclick=async()=>{if(!sel().length)return toast('アイテムを選んでください');
    const text=`添付画像のアイテム（A〜${label(sel().length-1)}）について、以下の商品情報を参考に着用イメージを作成・比較してください。\n\n${infoText()}\n\n条件:\n- 本人の顔立ち・体型・身長（${S.settings.height}cm）・身体の比率を維持し、細身加工・脚長加工・過度な美化をしないこと\n- 商品の色・形・素材・柄・着丈・寸法を忠実に再現すること\n- 指定していない洋服・髪型・背景・アクセサリーを追加・変更しないこと\n- 実際のフィット感は保証されない前提で、丈感と全体のバランスが分かるようにすること`;
    await navigator.clipboard.writeText(text);toast('依頼文をコピーしました')};
  $('#expImages').onclick=async()=>{const list=sel();if(!list.length)return toast('アイテムを選んでください');
    for(let i=0;i<list.length;i++){const img=mainImg(list[i]);if(img&&img.startsWith('data:'))
      downloadDataURL(img,`my-closet-${label(i)}.png`)}
    if(exportState.includePhoto&&S.fittingProfiles.length)
      downloadDataURL(S.fittingProfiles[0].photo,'my-closet-photo.jpg');
    toast('画像を保存しました')};
  $('#expCollage').onclick=async()=>{
    const list=sel();if(!list.length)return toast('アイテムを選んでください');
    const cols=Math.min(3,list.length),rows=Math.ceil(list.length/cols);
    const cw=420,ch=560,c=document.createElement('canvas');c.width=cols*cw;c.height=rows*ch+90;
    const ctx=c.getContext('2d');ctx.fillStyle='#FFFCFC';ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle='#3F3336';ctx.font='40px "Bodoni Moda",serif';ctx.textAlign='center';
    ctx.fillText('My Closet',c.width/2,58);
    for(let i=0;i<list.length;i++){const it=list[i];const x=(i%cols)*cw,y=90+Math.floor(i/cols)*ch;
      const src=mainImg(it);
      if(src){try{const img=await loadImg(src);const s=Math.min((cw-40)/img.width,(ch-110)/img.height);
        ctx.drawImage(img,x+(cw-img.width*s)/2,y+10,img.width*s,img.height*s)}catch(e){}}
      ctx.fillStyle='#B58F99';ctx.beginPath();ctx.arc(x+36,y+36,24,0,7);ctx.fill();
      ctx.fillStyle='#fff';ctx.font='28px "Bodoni Moda",serif';ctx.fillText(label(i),x+36,y+46);
      ctx.fillStyle='#3F3336';ctx.font='21px "Noto Sans JP",sans-serif';
      ctx.fillText(`${it.brand||''} ${it.name}`.slice(0,22),x+cw/2,y+ch-58);
      ctx.fillStyle='#8d7a80';ctx.font='18px "Noto Sans JP",sans-serif';
      ctx.fillText(`${it.status==='wishlist'?'未購入':'所有済み'} ${it.color||''} ${it.size||''}`,x+cw/2,y+ch-28);}
    const url=c.toDataURL('image/jpeg',0.9);
    if(navigator.canShare){try{const file=new File([dataURLtoBlob(url)],'my-closet-collage.jpg',{type:'image/jpeg'});
      if(navigator.canShare({files:[file]})){await navigator.share({files:[file]});return}}catch(e){}}
    downloadDataURL(url,'my-closet-collage.jpg');toast('コラージュを書き出しました');
  };
};

/* ---------- 記録（カレンダー／まとめ／旅行） ---------- */
let recordTab='calendar', calCursor=new Date();calCursor.setDate(1);
VIEWS.record=(root)=>{
  root.innerHTML=`
   <div class="seg">${[['calendar','カレンダー'],['summary','まとめ'],['travel','旅行']].map(([k,n])=>
     `<button data-rtab="${k}" class="${recordTab===k?'active':''}">${n}</button>`).join('')}</div>
   <div id="recordBody"></div>`;
  $$('[data-rtab]').forEach(b=>b.onclick=()=>{recordTab=b.dataset.rtab;render()});
  ({calendar:renderCalendar,summary:renderSummary,travel:renderTravel}[recordTab])($('#recordBody'));
};
function renderCalendar(root){
  const y=calCursor.getFullYear(),m=calCursor.getMonth();
  const first=new Date(y,m,1),startDow=first.getDay();
  const daysInMonth=new Date(y,m+1,0).getDate();
  const cells=[];
  for(let i=0;i<startDow;i++)cells.push(null);
  for(let d=1;d<=daysInMonth;d++)cells.push(d);
  root.innerHTML=`
   <div class="page-title">Calendar</div><div class="page-sub">着用カレンダー</div>
   <div class="row"><button class="icon-btn" id="calPrev">‹</button>
     <div style="text-align:center;flex:1"><span class="serif" style="font-size:40px">${m+1}</span>
     <span class="jpserif muted"> ${y}年${m+1}月</span></div>
     <button class="icon-btn" id="calNext">›</button></div>
   <div class="toolbar"><button class="chip" id="calToday">今日へ戻る</button>
     <button class="chip" id="calAdd">＋ 記録を追加</button></div>
   <div class="cal-dow">${'日月火水木金土'.split('').map(d=>`<div>${d}</div>`).join('')}</div>
   <div class="cal-grid">${cells.map(d=>{
     if(!d)return '<div class="cal-cell dim"></div>';
     const ds=`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
     const entries=S.calendar.filter(c=>c.date===ds);
     const e=entries[0];let img=null;
     if(e){const o=S.outfits.find(x=>x.id===e.outfitId);
       img=e.photo||(o?outfitThumb(o):null)||(e.itemIds?.[0]?mainImg(itemById(e.itemIds[0])):null)}
     return `<button class="cal-cell ${ds===todayStr()?'today':''}" data-date="${ds}">
       <span class="dnum">${d}</span>${entries.length>1?`<span class="muted small"> +${entries.length-1}</span>`:''}
       ${img?`<img src="${img}">`:''}</button>`}).join('')}</div>`;
  $('#calPrev').onclick=()=>{calCursor.setMonth(m-1);render()};
  $('#calNext').onclick=()=>{calCursor.setMonth(m+1);render()};
  $('#calToday').onclick=()=>{calCursor=new Date();calCursor.setDate(1);render()};
  $('#calAdd').onclick=()=>calendarEntryModal(todayStr(),null,[]);
  $$('.cal-cell[data-date]').forEach(b=>b.onclick=()=>dayModal(b.dataset.date));
}
function dayModal(date){
  const entries=S.calendar.filter(c=>c.date===date);
  openModal(`<button class="close-x" onclick="closeModal()">×</button>
   <h2>${fmtDate(date)}</h2><div class="page-sub">着用記録</div>
   ${entries.length?entries.map(e=>{const o=S.outfits.find(x=>x.id===e.outfitId);
     return `<div class="card"><div class="row"><b>${esc(o?o.name||'コーデ':'アイテム記録')}</b>
       <span class="chip ${e.status==='worn'?'active':''}">${e.status==='worn'?'着用済み':'予定'}</span>
       <div class="spacer"></div>
       <button class="btn ghost small" data-toggle="${e.id}">${e.status==='worn'?'予定に戻す':'着用済みにする'}</button>
       <button class="btn danger small" data-cdel="${e.id}">削除</button></div>
       <div class="thumb-row">${(e.itemIds||[]).map(id=>{const it=itemById(id);
         return `<div class="t"><div class="ph">${mainImg(it)?`<img src="${mainImg(it)}">`:''}</div>${esc(it?.brand||'')}</div>`}).join('')}</div>
       ${e.purpose||e.place||e.memo?`<p class="small muted">${esc([e.purpose,e.place,e.memo].filter(Boolean).join(' ・ '))}</p>`:''}
       ${e.photo?`<img src="${e.photo}" style="border-radius:5px;max-height:300px">`:''}
       <div class="row wrap"><button class="btn ghost small" data-photo="${e.id}">実際の着用写真を追加</button></div>
     </div>`}).join(''):'<p class="muted jpserif">この日の記録はありません。</p>'}
   <button class="btn" id="dayAdd" style="width:100%">この日に記録を追加</button>`);
  $('#dayAdd').onclick=()=>calendarEntryModal(date,null,[]);
  $$('#modalRoot [data-toggle]').forEach(b=>b.onclick=async()=>{
    const e=S.calendar.find(c=>c.id===b.dataset.toggle);
    e.status=e.status==='worn'?'planned':'worn';await dbPut('calendar',e);closeModal();render()});
  $$('#modalRoot [data-cdel]').forEach(b=>b.onclick=async()=>{
    S.calendar=S.calendar.filter(c=>c.id!==b.dataset.cdel);await dbDel('calendar',b.dataset.cdel);
    closeModal();render()});
  $$('#modalRoot [data-photo]').forEach(b=>b.onclick=()=>pickFiles(async urls=>{
    const e=S.calendar.find(c=>c.id===b.dataset.photo);e.photo=urls[0];
    await dbPut('calendar',e);closeModal();render()}));
}
function calendarEntryModal(date,outfitId,itemIds){
  let selItems=[...(itemIds||[])];let selOutfit=outfitId;
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Record</h2><div class="page-sub">着用記録</div>
   <label>日付</label><input type="date" id="ceDate" value="${date}">
   <label>保存済みコーデ（任意）</label>
   <select id="ceOutfit"><option value="">使わない（アイテムだけ記録）</option>
     ${S.outfits.map(o=>`<option value="${o.id}" ${o.id===selOutfit?'selected':''}>${esc(o.name||'無題のコーデ')}</option>`).join('')}</select>
   <label>アイテム</label><div class="thumb-row" id="ceItems"></div>
   <button class="btn ghost small" id="ceAddItem">＋ アイテムを追加</button>
   <div class="form-grid">
     <div><label>ステータス</label><select id="ceStatus">
       <option value="worn">着用済み</option><option value="planned">着用予定</option></select></div>
     <div><label>お出かけの目的</label><input id="cePurpose"></div>
     <div><label>場所</label><input id="cePlace"></div>
     <div><label>メモ</label><input id="ceMemo"></div>
   </div>
   <p class="muted small">着用回数は「着用済み」のみ、1日1回で集計されます。</p>
   <button class="btn" id="ceSave" style="width:100%">保存する</button>`);
  const drawItems=()=>{$('#ceItems').innerHTML=selItems.map(id=>{const it=itemById(id);
    return `<div class="t"><div class="ph">${mainImg(it)?`<img src="${mainImg(it)}">`:''}</div>
    <button class="small muted" data-ce-rm="${id}">外す</button></div>`}).join('')||'<span class="muted small">未選択</span>';
    $$('#ceItems [data-ce-rm]').forEach(b=>b.onclick=()=>{selItems=selItems.filter(x=>x!==b.dataset.ce-rm);drawItems()})};
  drawItems();
  $('#ceOutfit').onchange=e=>{selOutfit=e.target.value||null;
    const o=S.outfits.find(x=>x.id===selOutfit);if(o)selItems=[...(o.itemIds||[])];drawItems()};
  $('#ceAddItem').onclick=()=>pickItemModal(ownedItems(),'アイテムを追加',id=>{
    if(!selItems.includes(id))selItems.push(id);
    // pickItemModalでモーダルが差し替わるため再表示
    calendarEntryModal($('#ceDate')?.value||date,selOutfit,selItems)});
  $('#ceSave').onclick=async()=>{
    const entry={id:uid(),date:$('#ceDate').value,outfitId:selOutfit,itemIds:selItems,
      status:$('#ceStatus').value,purpose:$('#cePurpose').value,place:$('#cePlace').value,
      memo:$('#ceMemo').value,createdAt:Date.now()};
    S.calendar.push(entry);await dbPut('calendar',entry);closeModal();toast('記録しました');render()};
}
function renderSummary(root){
  const owned=S.items.filter(i=>i.status!=='wishlist');
  const sold=S.items.filter(i=>i.status==='sold');
  const priced=owned.filter(i=>i.pricePaid!=null);
  const totalPaid=priced.reduce((s,i)=>s+i.pricePaid,0);
  const received=sold.reduce((s,i)=>s+(i.sale?.received||0),0);
  const byCat=CATEGORIES.map(c=>({name:`${c.key} ${c.jp}`,n:owned.filter(i=>i.category===c.key&&i.status!=='sold').length}))
    .filter(x=>x.n);
  const maxCat=Math.max(1,...byCat.map(x=>x.n));
  const byMonth={};priced.forEach(i=>{if(i.purchaseDate){const k=i.purchaseDate.slice(0,7);
    byMonth[k]=(byMonth[k]||0)+i.pricePaid}});
  const months=Object.entries(byMonth).sort().slice(-12);
  const maxMonth=Math.max(1,...months.map(([,v])=>v));
  const withWear=owned.filter(i=>i.status!=='sold').map(i=>({i,...wearStats(i.id)}));
  const never=withWear.filter(x=>x.count===0);
  const stale=withWear.filter(x=>x.last&&(Date.now()-new Date(x.last))/864e5>90);
  const cpwList=withWear.filter(x=>x.i.pricePaid!=null&&x.count>0)
    .map(x=>({...x,cpw:Math.round(x.i.pricePaid/x.count)})).sort((a,b)=>a.cpw-b.cpw).slice(0,8);
  const money=v=>S.settings.showPrice?yen(v):'＊ ＊ ＊';
  root.innerHTML=`
   <div class="page-title">Summary</div><div class="page-sub">まとめ</div>
   <div class="row" style="align-items:flex-end">
     <div><div class="muted small">全部で</div><span class="big-num">${owned.filter(i=>i.status!=='sold').length}</span> 点</div>
     <div style="margin-left:28px"><div class="muted small">購入金額の合計（入力済み${priced.length}点分）</div>
       <span class="serif" style="font-size:28px">${money(totalPaid)}</span></div>
     <div class="spacer"></div>
     <button class="btn ghost small" id="sumPrice">${S.settings.showPrice?'金額を隠す':'金額を表示'}</button>
   </div>
   ${sold.length?`<p class="small muted">売却受取額 ${money(received)} ・ 実質支出 ${money(totalPaid-received)}</p>`:''}
   <div class="section-head"><span class="en">Category</span><span class="jp">カテゴリーごと</span></div>
   ${byCat.map(x=>`<div class="bar-row"><span>${x.name}</span>
     <div class="bar-track"><div class="bar-fill" style="width:${x.n/maxCat*100}%"></div></div>
     <span class="serif">${x.n}点</span></div>`).join('')||'<p class="muted">データがありません</p>'}
   ${months.length?`<div class="section-head"><span class="en">Monthly</span><span class="jp">月別購入金額</span></div>
     ${months.map(([k,v])=>`<div class="bar-row"><span class="serif">${k}</span>
       <div class="bar-track"><div class="bar-fill" style="width:${v/maxMonth*100}%"></div></div>
       <span class="serif">${money(v)}</span></div>`).join('')}`:''}
   ${cpwList.length?`<div class="section-head"><span class="en">Cost per Wear</span><span class="jp">1回あたりのコスト</span></div>
     ${cpwList.map(x=>`<div class="list-row"><div class="ph">${mainImg(x.i)?`<img src="${mainImg(x.i)}">`:''}</div>
       <div style="flex:1">${esc(x.i.brand)} ${esc(x.i.name)}<div class="muted small">${x.count}回着用</div></div>
       <div class="serif">${money(x.cpw)} / 回</div></div>`).join('')}`:''}
   ${never.length?`<div class="section-head"><span class="en">Unworn</span><span class="jp">未着用</span><span class="count">${never.length}点</span></div>
     <div class="grid c${S.settings.cols}">${never.slice(0,12).map(x=>itemCardHTML(x.i)).join('')}</div>`:''}
   ${stale.length?`<div class="section-head"><span class="en">Resting</span><span class="jp">90日以上着ていない</span><span class="count">${stale.length}点</span></div>
     <div class="grid c${S.settings.cols}">${stale.slice(0,12).map(x=>itemCardHTML(x.i)).join('')}</div>`:''}`;
  bindItemCards(root,id=>nav('item',id));
  $('#sumPrice').onclick=async()=>{S.settings.showPrice=!S.settings.showPrice;await saveSettings();render()};
}

/* ---------- 旅行 ---------- */
function renderTravel(root){
root.innerHTML=`
<div class="page-title" style="font-size:34px">Travel Closet</div><div class="page-sub">旅行コーデ</div>
<button class="btn" id="newTrip">旅行を登録</button>
${S.trips.length?S.trips.map(t=>`
<button class="list-row" data-trip="${t.id}"><div style="flex:1">
<div class="jpserif" style="font-size:17px">${esc(t.name)}</div>
<div class="muted small">${fmtDate(t.start)} 〜 ${fmtDate(t.end)} ・ ${esc(t.cities||'')}</div></div>
<span class="serif">›</span></button>`).join('')
:emptyHTML('Travel','旅行の予定はまだありません')}`;
$('#newTrip').onclick=()=>tripFormModal(null);
$$('[data-trip]').forEach(b=>b.onclick=()=>nav('trip',b.dataset.trip));
}
function tripFormModal(trip){
const t=trip||{name:'',start:todayStr(),end:todayStr(),cities:'',weightLimit:'',suitcaseWeight:'',memo:''};
openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Trip</h2><div class="page-sub">旅行登録</div>
<label>旅行名</label><input id="tName" value="${esc(t.name)}" placeholder="ヨーロッパ旅行">
<div class="form-grid">
<div><label>出発日</label><input type="date" id="tStart" value="${t.start}"></div>
<div><label>帰着日</label><input type="date" id="tEnd" value="${t.end}"></div>
<div class="full"><label>旅行先（複数都市可）</label><input id="tCities" value="${esc(t.cities)}" placeholder="パリ → ミラノ → ウィーン"></div>
<div><label>荷物の重量上限（kg）</label><input type="number" id="tLimit" value="${t.weightLimit??''}"></div>
<div><label>スーツケース本体（kg）</label><input type="number" id="tCase" value="${t.suitcaseWeight??''}"></div>
</div>
<label>メモ</label><textarea id="tMemo" rows="2">${esc(t.memo||'')}</textarea>
<button class="btn" id="tSave" style="width:100%;margin-top:18px">保存する</button>`);
$('#tSave').onclick=async()=>{
const obj={...(trip||{id:uid(),days:[],packing:[],createdAt:Date.now()}),
name:$('#tName').value.trim()||'旅行',start:$('#tStart').value,end:$('#tEnd').value,
cities:$('#tCities').value.trim(),
weightLimit:$('#tLimit').value===''?null:+$('#tLimit').value,
suitcaseWeight:$('#tCase').value===''?null:+$('#tCase').value,
memo:$('#tMemo').value.trim()};
// 日程を生成（既存の日別コーデは保持）
const days=[];const d=new Date(obj.start),end=new Date(obj.end);
while(d<=end&&days.length<60){const ds=d.toISOString().slice(0,10);
days.push((obj.days||[]).find(x=>x.date===ds)||{date:ds,city:'',plan:'',outfitId:null,itemIds:[]});
d.setDate(d.getDate()+1)}
obj.days=days;
await dbPut('trips',obj);
const ix=S.trips.findIndex(x=>x.id===obj.id);ix>=0?S.trips[ix]=obj:S.trips.push(obj);
closeModal();nav('trip',obj.id)};
}
VIEWS.trip=(root,id)=>{
const t=S.trips.find(x=>x.id===id);if(!t){root.innerHTML=emptyHTML('Not Found','旅行が見つかりません');return}
const usedIds=[...new Set((t.days||[]).flatMap(d=>d.itemIds||[]))];
const packing=t.packing||[];
const autoPack=usedIds.map(itemId=>({itemId,label:itemById(itemId)?.name||'',checked:false}));
const merged=[...autoPack.map(a=>packing.find(p=>p.itemId===a.itemId)||a),
...packing.filter(p=>!p.itemId)];
const weightOf=p=>p.itemId?(itemById(p.itemId)?.weight||null):(p.weight||null);
const known=merged.filter(p=>weightOf(p)!=null);
const totalG=known.reduce((s,p)=>s+weightOf(p),0)+((t.suitcaseWeight||0)*1000);
root.innerHTML=`
<div class="page-title" style="font-size:32px">${esc(t.name)}</div>
<div class="page-sub">${fmtDate(t.start)} 〜 ${fmtDate(t.end)} ・ ${esc(t.cities||'')}</div>
<div class="row wrap"><button class="btn ghost small" id="tripEdit">編集</button>
<button class="btn ghost small" id="tripSuggest">着回し提案</button>
<button class="btn danger small" id="tripDel">削除</button></div>
<div class="section-head"><span class="en">Days</span><span class="jp">日程別コーデ</span></div>
${(t.days||[]).map((d,i)=>{const o=S.outfits.find(x=>x.id===d.outfitId);
return `<div class="card"><div class="row"><b class="serif">${fmtDate(d.date)}</b>
<input data-city="${i}" placeholder="都市" value="${esc(d.city||'')}" style="width:130px">
<input data-plan="${i}" placeholder="予定" value="${esc(d.plan||'')}" style="flex:1"></div>
<div class="thumb-row">${(d.itemIds||[]).map(itemId=>{const it=itemById(itemId);
return `<div class="t"><div class="ph">${mainImg(it)?`<img src="${mainImg(it)}">`:''}</div>${esc(it?.brand||'')}</div>`}).join('')}
<div class="t"><button class="ph" data-dayadd="${i}" style="width:74px;height:92px;font-size:24px;color:var(--accent)">＋</button><div>追加</div></div></div>
${o?`<p class="small muted">コーデ: ${esc(o.name||'無題')}</p>`:''}
<button class="btn ghost small" data-dayoutfit="${i}">保存済みコーデを選ぶ</button></div>`}).join('')}
<div class="section-head"><span class="en">Packing</span><span class="jp">持ち物リスト</span></div>
<p class="small muted">日程コーデのアイテムから自動生成（重複なし）。進捗 ${merged.filter(p=>p.checked).length} / ${merged.length}</p>
<div id="packList">${merged.map((p,i)=>`
<div class="check-row"><input type="checkbox" data-pack="${i}" ${p.checked?'checked':''}>
<div style="flex:1">${esc(p.label)}${p.itemId?'':'（手動）'}</div>
<span class="muted small">${weightOf(p)!=null?weightOf(p)+'g':'重量不明'}</span></div>`).join('')}</div>
<div class="row" style="margin-top:12px"><input id="packManual" placeholder="洋服以外の荷物を追加">
<button class="btn ghost" id="packAdd">追加</button></div>
<div class="card"><b>重量</b>
<p class="small">判明分合計 ${(totalG/1000).toFixed(1)} kg（スーツケース本体含む）
${merged.length-known.length?`・ 重量不明 ${merged.length-known.length}点`:''}
${t.weightLimit?`<br>上限 ${t.weightLimit} kg との差 ${(t.weightLimit-totalG/1000).toFixed(1)} kg`:''}</p></div>`;
const saveTrip=async()=>{t.packing=merged;await dbPut('trips',t)};
$$('[data-city]').forEach(el=>el.onchange=async()=>{t.days[+el.dataset.city].city=el.value;await dbPut('trips',t)});
$$('[data-plan]').forEach(el=>el.onchange=async()=>{t.days[+el.dataset.plan].plan=el.value;await dbPut('trips',t)});
$$('[data-dayadd]').forEach(b=>b.onclick=()=>pickItemModal(ownedItems(),'アイテムを追加',async itemId=>{
const d=t.days[+b.dataset.dayadd];if(!d.itemIds.includes(itemId))d.itemIds.push(itemId);
await dbPut('trips',t);render()}));
$$('[data-dayoutfit]').forEach(b=>b.onclick=()=>{
openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Outfits</h2>
${S.outfits.map(o=>`<button class="list-row" data-pick-outfit="${o.id}">${esc(o.name||'無題のコーデ')}（${(o.itemIds||[]).length}点）</button>`).join('')||'<p class="muted">保存済みコーデがありません</p>'}`);
$$('#modalRoot [data-pick-outfit]').forEach(x=>x.onclick=async()=>{
const o=S.outfits.find(y=>y.id===x.dataset.pickOutfit);const d=t.days[+b.dataset.dayoutfit];
d.outfitId=o.id;d.itemIds=[...(o.itemIds||[])];await dbPut('trips',t);closeModal();render()})});
$$('[data-pack]').forEach(el=>el.onchange=async()=>{merged[+el.dataset.pack].checked=el.checked;await saveTrip();render()});
$('#packAdd').onclick=async()=>{const label=$('#packManual').value.trim();if(!label)return;
merged.push({label,checked:false});await saveTrip();render()};
$('#tripEdit').onclick=()=>tripFormModal(t);
$('#tripDel').onclick=async()=>{if(!await confirmModal('旅行を削除','この旅行計画を削除します。','削除する'))return;
S.trips=S.trips.filter(x=>x.id!==t.id);await dbDel('trips',t.id);nav('record',null,false)};
$('#tripSuggest').onclick=async()=>{
const owned=ownedItems();const days=(t.days||[]).length;
if(aiConfigured()){
if(!await aiCostConfirm('旅行の着回し提案',aiEstCost('text')))return;
toast('提案を作成中…');
try{const txt=await aiChat([{role:'user',content:
`${days}日間の旅行（${t.cities}）の着回しを、手持ちの洋服だけで提案してください。同じアウターの複数日使用、トップスとボトムスの組み替え、靴・バッグは最小限に。手持ち: ${owned.map(i=>`${i.brand} ${i.name}(${i.category})`).join('、')}`}],'旅行着回し提案');
openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Travel Plan</h2>
<div style="white-space:pre-wrap">${esc(txt)}</div>`);return;
}catch(e){toast(e.message)}
}
const outers=owned.filter(i=>i.category==='OUTER'),tops=owned.filter(i=>i.category==='TOPS'),
bottoms=owned.filter(i=>i.category==='BOTTOMS'),shoes=owned.filter(i=>i.category==='SHOES');
openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Travel Plan</h2>
<p class="muted small">ルールベース提案（APIキー未設定時）</p>
${(t.days||[]).map((d,i)=>`<div class="list-row"><div><b>${fmtDate(d.date)}</b>
<div class="small muted">${[outers[i%Math.max(outers.length,1)],tops[i%Math.max(tops.length,1)],
bottoms[i%Math.max(bottoms.length,1)],shoes[0]].filter(Boolean).map(x=>esc(x.brand+' '+x.name)).join(' / ')||'手持ち不足'}</div></div></div>`).join('')}`);
};
};

/* ---------- Archive（売却管理） ---------- */
VIEWS.archive=(root)=>{
const list=S.items.filter(i=>['saleCandidate','listed','sold'].includes(i.status));
root.innerHTML=`
<div class="page-title">Archive</div><div class="page-sub">売却管理</div>
${list.length?list.map(i=>{const s=i.sale||{};
return `<div class="list-row"><div class="ph">${mainImg(i)?`<img src="${mainImg(i)}">`:''}</div>
<div style="flex:1"><div>${esc(i.brand)} ${esc(i.name)}</div>
<div class="muted small">${STATUS_JP[i.status]}${s.received!=null&&S.settings.showPrice?' ・ 受取 '+yen(s.received):''}</div></div>
<button class="btn ghost small" data-sale="${i.id}">売却情報</button>
<button class="btn ghost small" data-item="${i.id}">詳細</button></div>`}).join('')
:emptyHTML('Archive','売却候補・出品中・売却済みはありません')}
<p class="muted small">売却済みアイテムは通常一覧とコーデ提案から除外されます。過去の記録には残ります。</p>`;
bindItemCards(root,id=>nav('item',id));
$$('[data-sale]').forEach(b=>b.onclick=()=>saleModal(itemById(b.dataset.sale)));
};
function saleModal(it){
const s=it.sale||{};
openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Sale</h2>
<div class="page-sub">${esc(it.brand)} ${esc(it.name)}</div>
<label>ステータス</label><select id="sStatus">${['saleCandidate','listed','sold','owned'].map(k=>
`<option value="${k}" ${it.status===k?'selected':''}>${STATUS_JP[k]}</option>`).join('')}</select>
<div class="form-grid">
<div><label>出品価格（円）</label><input type="number" id="sList" value="${s.listPrice??''}"></div>
<div><label>売却価格（円）</label><input type="number" id="sSold" value="${s.soldPrice??''}"></div>
<div><label>販売手数料（円）</label><input type="number" id="sFee" value="${s.fee??''}"></div>
<div><label>送料（円）</label><input type="number" id="sShip" value="${s.shipping??''}"></div>
<div><label>出品日</label><input type="date" id="sListDate" value="${s.listDate||''}"></div>
<div><label>売却日</label><input type="date" id="sSoldDate" value="${s.soldDate||''}"></div>
<div><label>出品先</label><input id="sPlatform" value="${esc(s.platform||'メルカリ')}"></div>
<div><label>出品ページURL</label><input id="sUrl" value="${esc(s.url||'')}"></div>
</div>
<p class="small" id="sReceived"></p>
<div class="row wrap"><button class="btn ghost" id="sMercari">メルカリ出品文を作成</button>
<button class="btn" id="sSave" style="flex:1">保存する</button></div>
<div id="sText" style="margin-top:14px"></div>`);
const calc=()=>{const sold=+$('#sSold').value||0,fee=+$('#sFee').value||0,ship=+$('#sShip').value||0;
$('#sReceived').textContent=sold?`実際の受取金額: ${yen(sold-fee-ship)}`:'';return sold?sold-fee-ship:null};
['sSold','sFee','sShip'].forEach(id=>$('#'+id).oninput=calc);calc();
$('#sSave').onclick=async()=>{
const num=id=>$('#'+id).value===''?null:+$('#'+id).value;
it.status=$('#sStatus').value;
it.sale={listPrice:num('sList'),soldPrice:num('sSold'),fee:num('sFee'),shipping:num('sShip'),
received:calc(),listDate:$('#sListDate').value,soldDate:$('#sSoldDate').value,
platform:$('#sPlatform').value,url:$('#sUrl').value};
await dbPut('items',it);closeModal();toast('保存しました');render()};
$('#sMercari').onclick=async()=>{
const base=`${it.name}\n\nブランド: ${it.brand||'不明'}\nカラー: ${it.color||'不明'}\nサイズ: ${it.size||'不明'}\n素材: ${it.material||'不明'}\n寸法: ${Object.entries(it.dims||{}).map(([k,v])=>k+' '+v+'cm').join(' / ')||'不明'}\n\n状態・傷汚れは写真でご確認ください。${it.memo?'\n'+it.memo:''}\n\nご質問はコメントからお願いいたします。`;
if(aiConfigured()){
if(!await aiCostConfirm('メルカリ出品文生成',aiEstCost('text')))return;
toast('生成中…');
try{const txt=await aiChat([{role:'user',content:
`以下の商品情報からメルカリ出品文（タイトル＋説明）を作成してください。確認できない情報（状態・購入時期・使用回数）は作らないこと。\n${base}`}],'メルカリ出品文');
$('#sText').innerHTML=`<textarea rows="12" id="sTextArea">${esc(txt)}</textarea>
<button class="btn ghost small" id="sCopy" style="margin-top:8px">コピー</button>`;
}catch(e){toast(e.message);return}
}else{
$('#sText').innerHTML=`<p class="muted small">APIキー未設定のため、登録情報からテンプレート文を作成しました。</p>
<textarea rows="12" id="sTextArea">${esc(base)}</textarea>
<button class="btn ghost small" id="sCopy" style="margin-top:8px">コピー</button>`;
}
$('#sCopy').onclick=async()=>{await navigator.clipboard.writeText($('#sTextArea').value);toast('コピーしました')};
};
}
/* ---------- ゴミ箱 ---------- */
VIEWS.trash=(root)=>{
root.innerHTML=`
<div class="page-title">Trash</div><div class="page-sub">ゴミ箱（30日間保持）</div>
${S.trash.length?S.trash.map(t=>`<div class="list-row">
<div class="ph">${t.images?.[0]?`<img src="${t.images[0].cutout||t.images[0].src}">`:''}</div>
<div style="flex:1"><div>${esc(t.brand||'')} ${esc(t.name||'コーデ')}</div>
<div class="muted small">削除 ${new Date(t.deletedAt).toLocaleDateString('ja-JP')}</div></div>
<button class="btn ghost small" data-restore="${t.id}">復元</button>
<button class="btn danger small" data-purge="${t.id}">完全削除</button></div>`).join('')
:emptyHTML('Trash','ゴミ箱は空です')}
${S.trash.length?`<button class="btn danger" id="emptyTrash" style="margin-top:16px">ゴミ箱を空にする</button>`:''}`;
$$('[data-restore]').forEach(b=>b.onclick=async()=>{
const t=S.trash.find(x=>x.id===b.dataset.restore);const {deletedAt,kind,_deletedAt,...obj}=t;obj._restored=true;obj.updatedAt=Date.now();
const store=kind==='outfit'?'outfits':'items';
await dbPut(store,obj);S[store].push(obj);
S.trash=S.trash.filter(x=>x.id!==t.id);await dbDel('trash',t.id);toast('復元しました');render()});
$$('[data-purge]').forEach(b=>b.onclick=async()=>{
if(!await confirmModal('完全削除','このデータを完全に削除します。元に戻せません。','完全削除する'))return;
S.trash=S.trash.filter(x=>x.id!==b.dataset.purge);await dbDel('trash',b.dataset.purge);render()});
const et=$('#emptyTrash');if(et)et.onclick=async()=>{
if(!await confirmModal('ゴミ箱を空にする','すべてのデータを完全に削除します。','空にする'))return;
S.trash=[];await dbClear('trash');render()};
};

/* ---------- 設定 ---------- */
VIEWS.settings=(root)=>{
  const s=S.settings,m=s.measures||{};
  root.innerHTML=`
   <div class="page-title">Settings</div><div class="page-sub">設定</div>
   <div class="section-head"><span class="en">Profile</span><span class="jp">身長・寸法</span></div>
   <div class="form-grid">
     <div><label>身長（cm）</label><input type="number" id="setHeight" value="${s.height}"></div>
     <div><label>肩幅（cm・任意）</label><input type="number" id="setShoulder" value="${m.shoulder??''}"></div>
     <div><label>バスト（cm・任意）</label><input type="number" id="setBust" value="${m.bust??''}"></div>
     <div><label>ウエスト（cm・任意）</label><input type="number" id="setWaist" value="${m.waist??''}"></div>
     <div><label>ヒップ（cm・任意）</label><input type="number" id="setHip" value="${m.hip??''}"></div>
     <div><label>股下（cm・任意）</label><input type="number" id="setInseam" value="${m.inseam??''}"></div>
     <div><label>胴の長さ（cm・任意）</label><input type="number" id="setTorso" value="${m.torso??''}"></div>
   </div>
   <p class="muted small">簡易マネキンとAI試着の参考に使います。未入力の寸法は推定値で表示します。</p>
   <div class="section-head"><span class="en">Theme</span><span class="jp">テーマ</span></div>
   <div class="theme-swatches">${THEMES.map((t,i)=>`
     <button class="theme-sw ${s.theme===i?'sel':''}" data-theme="${i}">
       <span class="dots">${t.c.map(c=>`<span style="background:${c}"></span>`).join('')}</span>${t.name}</button>`).join('')}</div>
   <div class="section-head"><span class="en">Display</span><span class="jp">表示</span></div>
   <div class="toggle-row"><span>金額を表示する（初期は非表示）</span>
     <button class="switch ${s.showPrice?'on':''}" id="setPrice"></button></div>
   <div class="row"><span>一覧の列数</span><div class="spacer"></div>
     ${[2,3,4,5].map(n=>`<button class="chip ${s.cols===n?'active':''}" data-setcols="${n}">${n}列</button>`).join('')}</div>
   <div class="section-head"><span class="en">Weather</span><span class="jp">天気の地域</span></div>
   <div class="row"><input id="setCity" value="${esc(s.weatherCity)}" placeholder="都市名（例: 大阪）">
     <button class="btn ghost" id="setCityBtn">設定</button>
     <button class="btn ghost" id="setGeo">現在地を使う</button></div>
   <div class="section-head"><span class="en">AI</span><span class="jp">AI接続・予算</span></div>
   <p class="small muted">AI機能はご自身のAPIキー（OpenAI互換）で接続します。キーはこの端末内にのみ保存され、生成前に必ず料金確認が表示されます。キー未設定でも基本機能・平置き・簡易マネキン・書き出しは無料で使えます。</p>
   <label>サーバープロキシURL（推奨・Supabase Edge Function等）</label>
   <input id="aiProxy" value="${esc(s.ai.proxyUrl||'')}" placeholder="https://xxxx.supabase.co/functions/v1/ai-proxy">
   <p class="muted small">プロキシを設定すると、APIキーをこの端末に保存せずサーバー側の環境変数で管理できます（手順はREADME）。プロキシ未設定の場合は下のAPIキーを端末内に保存して直接接続します。キーはバックアップ・書き出しに含まれません。</p>
   <label>商品情報取得プロキシURL（任意・未入力時はSupabaseのfetch-productを使用）</label>
   <input id="fetchProxy" value="${esc(s.fetchProxyUrl||'')}" placeholder="https://xxxx.supabase.co/functions/v1/fetch-product">
   <label>APIキー（プロキシ未使用時のみ）</label><input type="password" id="aiKey" value="${esc(s.ai.key)}" placeholder="sk-…" autocomplete="off">
   <div class="form-grid">
     <div><label>エンドポイント</label><input id="aiEndpoint" value="${esc(s.ai.endpoint)}"></div>
     <div><label>テキストモデル</label><input id="aiModel" value="${esc(s.ai.model)}"></div>
     <div><label>画像編集モデル</label><input id="aiImageModel" value="${esc(s.ai.imageModel)}"></div>
     <div><label>月予算の目安（円）</label><input type="number" id="aiBudget" value="${s.ai.budget}"></div>
     <div><label>テキスト1回の推定料金（円）</label><input type="number" id="aiTextCost" value="${s.ai.textCost}"></div>
     <div><label>画像生成1回の推定料金（円）</label><input type="number" id="aiImageCost" value="${s.ai.imageCost}"></div>
     <div><label>画像サイズ</label><select id="aiImageSize">${['1024x1024','1024x1536','1536x1024'].map(z=>
       `<option ${s.ai.imageSize===z?'selected':''}>${z}</option>`).join('')}</select></div>
     <div class="full"><label>モデル別単価表（JSON・任意）例 {"gpt-4o-mini":3,"gpt-image-1|1024x1536":25}</label>
       <input id="aiPriceTable" value="${esc(JSON.stringify(s.ai.priceTable||{}))}"></div>
   </div>
   <p class="small">今月のAI利用（推定）: <b>${yen(aiMonthTotal())}</b> / 目安 ${yen(s.ai.budget)}</p>
   ${S.aiUsage.length?`<div class="card"><b>利用履歴</b>${[...S.aiUsage].reverse().slice(0,10).map(u=>
     `<div class="list-row"><div style="flex:1">${esc(u.feature)}<div class="muted small">${new Date(u.at).toLocaleString('ja-JP')} ・ ${esc(u.model||'')} ・ ${u.ok?'成功':'失敗'}</div></div>
      <span class="serif">${yen(u.cost)}</span></div>`).join('')}</div>`:''}
   <div class="section-head"><span class="en">Notification</span><span class="jp">通知</span></div>
   ${[['budget','AI利用予算の超過警告'],['backup','バックアップのお知らせ'],['record','今日のコーデ記録'],['wishlist','欲しいものの値下げ・再入荷']]
     .map(([k,n])=>`<div class="toggle-row"><span>${n}</span>
       <button class="switch ${s.notifications[k]?'on':''}" data-notif="${k}"></button></div>`).join('')}
   <div class="row"><span>コーデ記録リマインド時刻</span><div class="spacer"></div>
     <input type="time" id="remindTime" value="${esc(s.recordRemindTime||'21:00')}" style="width:auto"></div>
   <p class="muted small">通知はアプリ内通知として実際に発生します（右上のベル）。Web Push（アプリを閉じた状態での通知）は、iPhoneではホーム画面追加済みPWA＋サーバー側のPush送信基盤（VAPID鍵・購読管理）が必要なため、現状は未対応です。値下げ・再入荷の自動定期確認もサーバー処理が必要です（手動価格確認で値下げ検知時は通知します）。</p>
   <div class="section-head"><span class="en">Cloud Sync</span><span class="jp">クラウド同期・ログイン</span></div>
   <div id="syncArea"></div>
   <div class="section-head"><span class="en">Security</span><span class="jp">アプリロック</span></div>
   <p class="small muted">PINロックは画面を隠す簡易ロックです。端末やブラウザのデータを直接読める人からは保護できません（完全な暗号化ではありません）。Face IDはPWAから直接制御できないため、対応を偽って表示しません。端末自体のロックと併用してください。</p>
   <div class="row wrap">
     <button class="btn ghost" id="pinSetBtn">${s.pinHash?'PINを変更':'PINを設定'}</button>
     ${s.pinHash?'<button class="btn danger" id="pinClearBtn">PINを解除</button>':''}
   </div>
   <div class="section-head"><span class="en">Share</span><span class="jp">iPhone共有からの登録</span></div>
   <p class="small">iOSのPWAは共有シートから直接データを受け取れないため、ショートカットで代替できます。手順：ショートカットアプリで「URLを受け取る」→「URLを開く」に <b>このアプリのURL + ?addUrl=</b> の後に受け取ったURLを付ける形で作成し、共有シートに表示をONにしてください。開くと商品URL登録画面が自動で表示されます（詳細はREADME）。</p>
   <div class="section-head"><span class="en">Data</span><span class="jp">バックアップ・データ</span></div>
   <div class="notice small">データはこの端末のブラウザ内（IndexedDB）に保存され、クラウド同期を設定した場合はSupabaseにも同期されます。バックアップにはAPIキーは含まれません。最終バックアップ：${s.lastBackupAt?new Date(s.lastBackupAt).toLocaleString('ja-JP'):'未実施'}</div>
   <div class="row wrap">
     <button class="btn" id="backupBtn">バックアップJSONを書き出す</button>
     <button class="btn ghost" id="backupZipBtn">ZIP一括バックアップ（画像・CSV含む）</button>
     <button class="btn ghost" id="csvBtn">アイテムCSVを書き出す</button>
     <button class="btn ghost" id="restoreBtn">バックアップから復元</button>
     <button class="btn ghost" id="goTrash2">ゴミ箱</button>
   </div>
   <p class="small muted" id="storageInfo">ストレージ使用量を確認中…</p>
   <div class="section-head"><span class="en">Install</span><span class="jp">ホーム画面に追加</span></div>
   <p class="small">iPhoneの場合: Safariでこのページを開き、共有ボタン（□に↑）→「ホーム画面に追加」を選ぶと、ハンガーのアイコンからアプリとして起動できます。</p>
   <hr class="hairline">
   <p class="muted small">My Closet — PERSONAL COLLECTION / Version 3.0<br>
   個人写真は端末内にのみ保存されます。外部AIへ送信するのは、AI機能の実行をあなたが確認した場合のみです。</p>
   <button class="btn" id="settingsSave" style="width:100%;margin-top:14px">設定を保存する</button>`;
  $$('[data-theme]').forEach(b=>b.onclick=async()=>{S.settings.theme=+b.dataset.theme;
    applyTheme();await saveSettings();render()});
  $('#setPrice').onclick=async()=>{S.settings.showPrice=!S.settings.showPrice;await saveSettings();render()};
  $$('[data-setcols]').forEach(b=>b.onclick=async()=>{S.settings.cols=+b.dataset.setcols;await saveSettings();render()});
  $$('[data-notif]').forEach(b=>b.onclick=async()=>{
    S.settings.notifications[b.dataset.notif]=!S.settings.notifications[b.dataset.notif];
    await saveSettings();render()});
  $('#setCityBtn').onclick=async()=>{
    const city=$('#setCity').value.trim();if(!city)return;
    try{const r=await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=ja`);
      const j=await r.json();const g=j.results?.[0];if(!g)return toast('都市が見つかりませんでした');
      S.settings.weatherCity=g.name;S.settings.weatherLat=g.latitude;S.settings.weatherLon=g.longitude;
      localStorage.removeItem('mc-weather');await saveSettings();toast(g.name+'に設定しました');render();
    }catch(e){toast('都市検索に失敗しました')}};
  $('#setGeo').onclick=()=>{
    if(!navigator.geolocation)return toast('位置情報を利用できません');
    navigator.geolocation.getCurrentPosition(async pos=>{
      S.settings.weatherLat=pos.coords.latitude;S.settings.weatherLon=pos.coords.longitude;
      S.settings.weatherCity='現在地';localStorage.removeItem('mc-weather');
      await saveSettings();toast('現在地を設定しました');render();
    },()=>toast('位置情報の許可が必要です'))};
  $('#backupBtn').onclick=exportBackup;
  $('#backupZipBtn').onclick=exportBackupZip;
  $('#csvBtn').onclick=exportItemsCSV;
  $('#restoreBtn').onclick=importBackup;
  renderSyncArea();
  $('#pinSetBtn').onclick=setPinModal;
  const pc=$('#pinClearBtn');if(pc)pc.onclick=async()=>{
    if(!await confirmModal('PINを解除','アプリロックを解除します。','解除する'))return;
    S.settings.pinHash='';await saveSettings();render()};
  $('#remindTime').onchange=async e=>{S.settings.recordRemindTime=e.target.value;await saveSettings()};
  $('#goTrash2').onclick=()=>nav('trash');
  if(navigator.storage?.estimate)navigator.storage.estimate().then(e=>{
    const el=$('#storageInfo');if(el)el.textContent=
      `ストレージ使用量: 約${(e.usage/1048576).toFixed(1)} MB / 上限 約${(e.quota/1073741824).toFixed(1)} GB`});
  $('#settingsSave').onclick=async()=>{
    const num=id=>{const v=$(id).value;return v===''?null:+v};
    S.settings.height=num('#setHeight')||158;
    S.settings.measures={shoulder:num('#setShoulder'),bust:num('#setBust'),waist:num('#setWaist'),
      hip:num('#setHip'),inseam:num('#setInseam'),torso:num('#setTorso')};
    let priceTable={};try{priceTable=JSON.parse($('#aiPriceTable').value||'{}')}catch(e){toast('単価表JSONの形式が正しくありません')}
    S.settings.ai={key:$('#aiKey').value.trim(),proxyUrl:$('#aiProxy').value.trim(),
      endpoint:$('#aiEndpoint').value.trim()||'https://api.openai.com/v1',
      model:$('#aiModel').value.trim(),imageModel:$('#aiImageModel').value.trim(),
      budget:num('#aiBudget')??500,textCost:num('#aiTextCost')??3,imageCost:num('#aiImageCost')??25,
      imageSize:$('#aiImageSize').value,priceTable};
    S.settings.fetchProxyUrl=$('#fetchProxy')?.value.trim()||'';
    S.settings._settingsUpdatedAt=Date.now();
    S.settings._settingsRev=(S.settings._settingsRev||0)+1;
    await saveSettings();toast('設定を保存しました');render()};
};
/* ---------- バックアップ ---------- */
async function collectBackupData(){
  const data={app:'My Closet',version:3,exportedAt:new Date().toISOString()};
  for(const s of STORES)data[s]=await dbAll(s);
  // APIキー・PINハッシュ・認証トークンはバックアップに含めない
  if(data.settings?.[0]){const st=data.settings[0];
    if(st.ai)st.ai={...st.ai,key:''};st.pinHash='';
    delete st.accessToken;delete st.refreshToken;}
  data.imageCount=0;
  for(const it of (data.items||[]))for(const im of (it.images||[]))
    if(im.src?.startsWith('data:')||im.cutout?.startsWith('data:'))data.imageCount++;
  return data;
}
async function exportBackup(){
  try{
    const data=await collectBackupData();
    const blob=new Blob([JSON.stringify(data)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;
    a.download=`my-closet-backup-${todayStr()}.json`;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),4000);
    S.settings.lastBackupAt=Date.now();await saveSettings();
    toast('バックアップを書き出しました（APIキーは含まれません）');
  }catch(e){
    if(S.settings.notifications.backup)await notify('backup','バックアップに失敗しました',e.message);
    toast('バックアップに失敗しました: '+e.message);
  }
}
function itemsCSV(){
  const head=['id','商品名','ブランド','カテゴリー','サブカテゴリー','カラー','サイズ','ステータス','購入金額','定価','購入日','購入先','素材','URL','着用回数','最終着用日'];
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const rows=S.items.map(i=>{const ws=wearStats(i.id);
    return [i.id,i.name,i.brand,catOf(i.category).jp,i.subcategory,i.color,i.size,STATUS_JP[i.status],
      i.pricePaid,i.listPrice,i.purchaseDate,i.shop,i.material,i.url,ws.count,ws.last||''].map(q).join(',')});
  return '\uFEFF'+[head.map(q).join(','),...rows].join('\r\n');
}
function exportItemsCSV(){
  const blob=new Blob([itemsCSV()],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob);const a=document.createElement('a');
  a.href=url;a.download=`my-closet-items-${todayStr()}.csv`;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),4000);toast('CSVを書き出しました');
}
async function exportBackupZip(){
  if(typeof JSZip==='undefined'){toast('ZIPライブラリを読み込めませんでした（オンラインで再試行してください）。JSONバックアップをお使いください');return}
  try{
    toast('ZIPを作成中…');
    const data=await collectBackupData();
    const zip=new JSZip();
    zip.file('backup.json',JSON.stringify(data,null,2));
    zip.file('items.csv',itemsCSV());
    const imgFolder=zip.folder('images');
    let n=0;
    for(const it of S.items){(it.images||[]).forEach((im,ix)=>{
      ['src','cutout'].forEach(kind=>{const d=im[kind];
        if(d&&d.startsWith('data:')){const ext=d.includes('image/png')?'png':'jpg';
          imgFolder.file(`${it.id}-${ix}-${kind}.${ext}`,dataURLtoBlob(d));n++}})})}
    for(const o of S.outfits){Object.entries(o.images||{}).forEach(([k,d])=>{
      if(d&&d.startsWith('data:')){imgFolder.file(`outfit-${o.id}-${k}.jpg`,dataURLtoBlob(d));n++}})}
    for(const p of S.fittingProfiles)if(p.photo?.startsWith('data:')){
      imgFolder.file(`profile-${p.id}.jpg`,dataURLtoBlob(p.photo));n++}
    for(const ins of S.inspiration){(ins.images||[]).forEach((im,ix)=>{
      const d=typeof im==='string'?im:(im.src||im.cutout);
      if(d&&d.startsWith('data:')){imgFolder.file(`inspiration-${ins.id}-${ix}.jpg`,dataURLtoBlob(d));n++}})}
    for(const r of S.rooms)if(r.bgImage?.startsWith('data:')){
      imgFolder.file(`room-${r.id}.jpg`,dataURLtoBlob(r.bgImage));n++}
    zip.file('MANIFEST.txt',
      `My Closet backup\nExported: ${new Date().toISOString()}\nImages included: ${n}\n`+
      `Items: ${S.items.length} / Outfits: ${S.outfits.length}\nAPIキー・認証トークンは含まれていません。\n`);
    const blob=await zip.generateAsync({type:'blob'});
    const url=URL.createObjectURL(blob);const a=document.createElement('a');
    a.href=url;a.download=`my-closet-backup-${todayStr()}.zip`;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),6000);
    S.settings.lastBackupAt=Date.now();await saveSettings();
    toast(`ZIPバックアップを書き出しました（画像${n}枚含む）`);
  }catch(e){
    if(S.settings.notifications.backup)await notify('backup','ZIPバックアップに失敗しました',e.message);
    toast('ZIP作成に失敗しました: '+e.message);
  }
}
function validateBackup(data){
  if(!data||typeof data!=='object')return 'データ形式が不正です';
  if(data.app!=='My Closet'||!data.version)return 'My Closetのバックアップ形式ではありません';
  if(+data.version>3)return 'このバックアップは新しいバージョンのアプリで作成されています';
  for(const s of STORES){if(data[s]!=null&&!Array.isArray(data[s]))return s+' の形式が不正です';
    const ids=new Set();
    for(const o of (data[s]||[])){
      if(!o||typeof o!=='object'||o.id==null)return s+' にIDのないデータがあります';
      if(ids.has(String(o.id)))return s+' に重複IDがあります';
      ids.add(String(o.id));
    }}
  return null;
}
function sanitizeImportedSettings(data){
  /* 復元データにAPIキー・トークンが含まれていても取り込まない */
  const st=(data.settings||[])[0];
  if(st){if(st.ai)st.ai={...st.ai,key:''};st.pinHash='';
    delete st.accessToken;delete st.refreshToken;}
}
function importBackup(){
  const input=document.createElement('input');input.type='file';
  input.accept='application/json,application/zip,.json,.zip';
  input.onchange=async()=>{
    const file=input.files[0];if(!file)return;
    let data=null;
    try{
      if(/\.zip$/i.test(file.name)||file.type.includes('zip')){
        if(typeof JSZip==='undefined')throw new Error('ZIPライブラリを読み込めませんでした（オンラインで再試行してください）');
        let zip;
        try{zip=await JSZip.loadAsync(file)}
        catch(e){throw new Error('ZIPファイルが破損しているか、形式が不正です')}
        const entry=zip.file('backup.json');
        if(!entry)throw new Error('ZIP内に backup.json がありません。My ClosetのバックアップZIPではありません');
        try{data=JSON.parse(await entry.async('string'))}
        catch(e){throw new Error('backup.json の形式が不正です')}
        /* 画像ファイルの完全性確認 */
        const imgFiles=Object.keys(zip.files).filter(p=>p.startsWith('images/')&&!zip.files[p].dir);
        data._zipImageFiles=imgFiles.length;
      }else{
        try{data=JSON.parse(await file.text())}
        catch(e){throw new Error('JSONの形式が不正です')}
      }
    }catch(e){toast('復元できません: '+e.message);return}
    const err=validateBackup(data);
    if(err){toast('復元できません: '+err);return}
    sanitizeImportedSettings(data);
    const counts=STORES.filter(s=>(data[s]||[]).length)
      .map(s=>`${s}: ${(data[s]||[]).length}件`).join(' / ');
    const imgNote=data._zipImageFiles!=null
      ?`ZIP内画像ファイル ${data._zipImageFiles}枚を確認しました。`
      :(data.imageCount!=null?`画像データ ${data.imageCount}件分を含みます。`:'');
    const mode=await new Promise(res=>{
      let done=false;const finish=v=>{if(done)return;done=true;closeModal();res(v)};
      openModal(`<button class="close-x" data-x>×</button><h2>Restore</h2>
       <div class="page-sub">バックアップから復元</div>
       <p class="small">${esc(counts||'データなし')}<br>${esc(imgNote)}</p>
       <p class="small"><b>置き換え復元</b>：現在のデータをバックアップの内容に置き換えます。<br>
       <b>追加復元</b>：既存データは残し、同じIDのものはスキップして新しいものだけ追加します（同じバックアップを複数回実行しても重複しません）。</p>
       <p class="muted small">どちらも実行前に現在のデータの自動バックアップ（JSON）を書き出し、失敗した場合は元に戻します。APIキー・認証トークンは取り込みません。</p>
       <div class="row wrap" style="margin-top:16px">
         <button class="btn ghost" data-x style="flex:1">キャンセル</button>
         <button class="btn ghost" id="restoreMerge" style="flex:1">追加復元</button>
         <button class="btn" id="restoreReplace" style="flex:1">置き換え復元</button></div>`);
      $$('#modalRoot [data-x]').forEach(b=>b.onclick=()=>finish(null));
      $('#restoreMerge').onclick=()=>finish('merge');
      $('#restoreReplace').onclick=()=>finish('replace');
      $('#modalBack').addEventListener('click',e=>{if(e.target.id==='modalBack')finish(null)});
    });
    if(!mode)return;
    let snapshot=null;
    try{
      snapshot=await collectBackupData();
      await exportBackup();
      const keepAiKey=S.settings.ai.key,keepPin=S.settings.pinHash;
      const keepSb=S.settings.supabase,keepOwner=S.settings.activeOwnerId;
      if(mode==='replace'){
        for(const s of STORES){await dbClearRawStore(s);
          for(const obj of (data[s]||[]))await dbPutRaw(s,obj)}
      }else{
        for(const s of STORES){
          if(s==='settings')continue;
          const existing=new Set((await dbAll(s)).map(o=>String(o.id)));
          for(const obj of (data[s]||[]))
            if(!existing.has(String(obj.id)))await dbPutRaw(s,obj);
        }
      }
      await loadAll();
      S.settings.ai.key=keepAiKey;S.settings.pinHash=keepPin;
      S.settings.supabase=keepSb;S.settings.activeOwnerId=keepOwner;
      await dbPutRaw('settings',S.settings);
      applyTheme();toast(mode==='merge'?'追加復元しました（重複はスキップ）':'復元しました');
      nav('home',null,false);
    }catch(e){
      if(snapshot){try{for(const s of STORES){await dbClearRawStore(s);
        for(const obj of (snapshot[s]||[]))await dbPutRaw(s,obj)}await loadAll();applyTheme()}catch(_){}}
      if(S.settings.notifications.backup)await notify('backup','復元に失敗しました','元のデータに戻しました: '+e.message);
      toast('復元に失敗しました（元のデータに戻しました）: '+e.message);
    }
  };
  input.click();
}
function dbClearRawStore(store){
  return new Promise((res,rej)=>{const q=tx(store,'readwrite').clear();
    q.onsuccess=()=>res();q.onerror=()=>rej(q.error)});
}

/* ---------- アプリ内通知 ---------- */
async function notify(type,title,body){
  const n={id:uid(),type,title,body,at:new Date().toISOString(),read:false};
  S.notifications.push(n);await dbPut('notifications',n);updateNotifBadge();return n;
}
function updateNotifBadge(){
  const unread=S.notifications.filter(n=>!n.read).length;
  const b=$('#notifBadge');if(!b)return;
  b.textContent=unread;b.classList.toggle('hidden',!unread);
}
function notifCenterModal(){
  const list=[...S.notifications].reverse().slice(0,50);
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>Notifications</h2><div class="page-sub">通知</div>
   ${list.length?list.map(n=>`<div class="notif-row ${n.read?'':'unread'}">
     <b>${esc(n.title)}</b><div class="small">${esc(n.body||'')}</div>
     <div class="muted small">${new Date(n.at).toLocaleString('ja-JP')}</div></div>`).join('')
     :'<p class="muted jpserif">通知はありません。</p>'}
   ${list.length?'<button class="btn ghost" id="notifClear" style="margin-top:14px">すべて既読にする</button>':''}`);
  const c=$('#notifClear');
  if(c)c.onclick=async()=>{for(const n of S.notifications)if(!n.read){n.read=true;await dbPut('notifications',n)}
    updateNotifBadge();closeModal()};
}
async function runNotificationChecks(){
  const today=todayStr();const done=new Set(S.notifications.map(n=>n.type+'|'+n.at.slice(0,10)));
  const once=async(type,title,body)=>{if(done.has(type+'|'+today))return;await notify(type,title,body)};
  if(S.settings.notifications.budget&&aiMonthTotal()>(S.settings.ai.budget||500))
    await once('budget','AI予算を超過しています',`今月の推定累積 約${yen(aiMonthTotal())}（目安 ${yen(S.settings.ai.budget)}）`);
  if(S.settings.notifications.backup){
    const last=S.settings.lastBackupAt;
    if(!last||Date.now()-last>14*864e5)
      await once('backup','バックアップのおすすめ',
        last?'最後のバックアップから14日以上経過しています。設定から書き出して保管してください。'
            :'まだバックアップがありません。設定から書き出して保管してください。');
  }
  if(S.settings.notifications.record){
    const now=new Date();const [hh,mm]=(S.settings.recordRemindTime||'21:00').split(':').map(Number);
    if(now.getHours()*60+now.getMinutes()>=hh*60+mm&&
       !S.calendar.some(c=>c.date===today))
      await once('record','今日のコーデ記録','今日の着用記録がまだありません。カレンダーから記録できます。');
  }
  updateNotifBadge();
}

/* ---------- PINロック（簡易・完全な保護ではない） ---------- */
async function sha256(text){
  const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('my-closet:'+text));
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
function setPinModal(){
  openModal(`<button class="close-x" onclick="closeModal()">×</button><h2>PIN</h2><div class="page-sub">アプリロック設定</div>
   <p class="muted small">4〜8桁の数字PINを設定します。画面を隠す簡易ロックで、データの暗号化ではありません。</p>
   <label>新しいPIN</label><input id="pinNew" type="password" inputmode="numeric" maxlength="8">
   <label>確認</label><input id="pinNew2" type="password" inputmode="numeric" maxlength="8">
   <button class="btn" id="pinSave" style="width:100%;margin-top:16px">設定する</button>`);
  $('#pinSave').onclick=async()=>{
    const a=$('#pinNew').value,b=$('#pinNew2').value;
    if(!/^\d{4,8}$/.test(a))return toast('4〜8桁の数字で入力してください');
    if(a!==b)return toast('PINが一致しません');
    S.settings.pinHash=await sha256(a);await saveSettings();
    closeModal();toast('PINを設定しました。次回起動時からロックされます');render()};
}
function showLockScreen(){
  return new Promise(res=>{
    $('#lockRoot').innerHTML=`<div class="lock-screen">
      <div class="logo-block"><div class="logo">My Closet</div><div class="logo-sub">PERSONAL COLLECTION</div></div>
      <p class="muted small">PINを入力してください</p>
      <input id="lockPin" type="password" inputmode="numeric" maxlength="8" autocomplete="off">
      <button class="btn" id="lockBtn">開く</button>
      <p class="muted small" id="lockMsg"></p></div>`;
    const tryUnlock=async()=>{
      if(await sha256($('#lockPin').value)===S.settings.pinHash){
        $('#lockRoot').innerHTML='';res(true)}
      else{$('#lockMsg').textContent='PINが違います';$('#lockPin').value=''}};
    $('#lockBtn').onclick=tryUnlock;
    $('#lockPin').addEventListener('keydown',e=>{if(e.key==='Enter')tryUnlock()});
    setTimeout(()=>$('#lockPin')?.focus(),100);
  });
}

/* ---------- Supabase クラウド同期（比較してから同期） ---------- */
let sbClient=null,sbUser=null,syncBusy=false,syncState='idle',syncTimer=null,lastSyncError='';
function sbConfigured(){return !!(S.settings.supabase?.url&&S.settings.supabase?.anonKey)}
function sbInit(){
  if(sbClient)return sbClient;
  if(typeof supabase==='undefined')return null;
  sbClient=supabase.createClient(S.settings.supabase.url,S.settings.supabase.anonKey);
  return sbClient;
}
async function sbRefreshUser(){
  const c=sbInit();if(!c){sbUser=null;return null}
  const {data}=await c.auth.getSession();
  sbUser=data?.session?.user||null;return sbUser;
}
async function sbAccessToken(){
  const c=sbInit();if(!c)return null;
  const {data}=await c.auth.getSession();
  return data?.session?.access_token||null;
}
/* 同期する設定項目（テーマ・寸法・カテゴリ等）。APIキー・PIN・接続設定・認証情報は含めない */
const SETTINGS_SYNC_KEYS=['theme','cols','listMode','showPrice','height','measures','customCats','customSubs',
  'weatherCity','weatherLat','weatherLon','notifications','recordRemindTime','mannequinPlacements','defaultRoomId','layout','guideLines'];
function settingsSyncPayload(){
  const o={id:'main'};for(const k of SETTINGS_SYNC_KEYS)o[k]=S.settings[k];
  o.ai={budget:S.settings.ai.budget,model:S.settings.ai.model,imageModel:S.settings.ai.imageModel,
    imageSize:S.settings.ai.imageSize,textCost:S.settings.ai.textCost,imageCost:S.settings.ai.imageCost,
    priceTable:S.settings.ai.priceTable,proxyUrl:S.settings.ai.proxyUrl};
  o.updatedAt=S.settings._settingsUpdatedAt||0;o._rev=S.settings._settingsRev||0;
  return o;
}
function applySettingsSync(data){
  for(const k of SETTINGS_SYNC_KEYS)if(data[k]!==undefined)S.settings[k]=data[k];
  if(data.ai)S.settings.ai={...S.settings.ai,...data.ai,key:S.settings.ai.key,endpoint:S.settings.ai.endpoint};
  S.settings._settingsRev=data._rev||0;S.settings._settingsUpdatedAt=data.updatedAt||0;
  S.settings._settingsBaseRev=data._rev||0;S.settings._settingsBaseAt=data.updatedAt||0;
  S.settings._settingsDirty=false;
}
/* SYNC-CORE-START */
/* 純粋な同期判定ロジック（単体テスト対象）。
   local: 端末内レコード配列（墓標含む）。remote: クラウド行 {item_id,data,updated_at}。
   戻り値: {push:[local], pull:[remoteRow], conflicts:[{winner:'local'|'remote',local,remote}], skip:件数} */
function planSync(local,remote){
  const rMap=new Map(remote.map(r=>[String(r.item_id),r]));
  const lMap=new Map(local.map(o=>[String(o.id),o]));
  const push=[],pull=[],conflicts=[];let skip=0;
  const remoteAt=r=>new Date(r.updated_at).getTime()||r.data?.updatedAt||0;
  for(const [id,l] of lMap){
    const r=rMap.get(id);
    if(!r){ if(l._dirty||!l._baseAt)push.push(l); else skip++; continue; }
    const rAt=remoteAt(r), rRev=r.data?._rev||0;
    const localChanged=!!l._dirty;
    const remoteChanged=(rRev!==(l._baseRev||0))||(rAt!==(l._baseAt||0));
    if(!localChanged&&!remoteChanged){skip++;continue}
    if(localChanged&&!remoteChanged){push.push(l);continue}
    if(!localChanged&&remoteChanged){pull.push(r);continue}
    /* 両方変更＝競合。新しい方を採用し、負けた方は競合コピーとして保持する */
    const lAt=l.updatedAt||0;
    if(lAt===rAt&&(l._rev||0)===rRev){skip++;continue}
    const winner=(lAt>rAt||(lAt===rAt&&(l._rev||0)>rRev))?'local':'remote';
    conflicts.push({winner,local:l,remote:r});
    if(winner==='local')push.push(l);else pull.push(r);
  }
  for(const [id,r] of rMap)if(!lMap.has(id))pull.push(r);
  return {push,pull,conflicts,skip};
}
/* SYNC-CORE-END */
function setSyncState(st,err=''){
  syncState=st;lastSyncError=err;
  const el=$('#syncStateLine');if(el)el.innerHTML=syncStateText();
}
function syncStateText(){
  if(!sbConfigured())return '未接続（端末内保存のみ）';
  if(!sbUser)return '接続設定済み・未ログイン';
  const map={idle:'未同期の変更があります',syncing:'同期中…',synced:'同期済み',dirty:'未同期の変更があります',
    error:'同期失敗（再試行できます）'+(lastSyncError?'：'+esc(lastSyncError):''),offline:'オフライン（復帰時に自動同期します）'};
  return (map[syncState]||syncState)+
    (S.settings.lastSyncAt?'／ 最終同期 '+new Date(S.settings.lastSyncAt).toLocaleString('ja-JP'):'');
}
function syncStatusHTML(){
  if(!sbConfigured())return `<p class="sync-status"><span class="dot"></span><span id="syncStateLine">${syncStateText()}</span>。SupabaseのProject URLとanon keyを設定すると同期できます。手順はDEPLOY.mdをご覧ください。</p>`;
  if(typeof supabase==='undefined')return `<p class="sync-status"><span class="dot"></span>接続ライブラリを読み込めませんでした（オンラインで再読み込みしてください）。</p>`;
  return `<p class="sync-status ${sbUser?'on':''}"><span class="dot"></span>${sbUser?'ログイン中：'+esc(sbUser.email||sbUser.id)+' ／ ':''}<span id="syncStateLine">${syncStateText()}</span></p>`;
}
/* データ更新後の自動同期（デバウンス）。未ログイン・未接続時は未同期表示のみ */
function scheduleSync(){
  if(syncState!=='syncing')setSyncState(navigator.onLine===false?'offline':'dirty');
  if(!sbConfigured()||!sbUser)return;
  clearTimeout(syncTimer);
  syncTimer=setTimeout(()=>{if(navigator.onLine!==false)syncNow(false,{quiet:true})},3000);
}
function renderSyncArea(){
  const area=$('#syncArea');if(!area)return;
  const sb=S.settings.supabase||{url:'',anonKey:''};
  area.innerHTML=`
   ${syncStatusHTML()}
   <label>Supabase Project URL</label><input id="sbUrl" value="${esc(sb.url)}" placeholder="https://xxxx.supabase.co">
   <label>anon key（公開用キー）</label><input id="sbAnon" value="${esc(sb.anonKey)}" placeholder="eyJ…">
   <div class="row wrap" style="margin-top:12px">
     <button class="btn ghost" id="sbSave">接続設定を保存</button>
     ${sbConfigured()&&!sbUser?`<button class="btn" id="sbGoogle">Googleでログイン</button>
     <button class="btn ghost" id="sbEmail">メールでログイン（リンク送信）</button>`:''}
     ${sbUser?`<button class="btn" id="sbSync">今すぐ同期</button>
     <button class="btn ghost" id="sbMigrate">端末内データをクラウドへ移行（初回）</button>
     <button class="btn ghost" id="sbImgMigrate">画像をStorageへ移行</button>
     <button class="btn ghost" id="sbLogout">ログアウト</button>`:''}
   </div>
   <p class="muted small">同期は「比較してから」行います。未変更データは再送信せず、削除は墓標として伝播し、同時編集の競合では新しい方を採用して古い方を競合コピーとして保持します。データはユーザーごとにRLSで保護されます（supabase/schema.sql）。画像は非公開Storageバケットへ分離できます。</p>`;
  $('#sbSave').onclick=async()=>{
    S.settings.supabase={url:$('#sbUrl').value.trim(),anonKey:$('#sbAnon').value.trim()};
    sbClient=null;await saveSettings();await sbRefreshUser().catch(()=>{});
    await onAuthChanged();
    toast(sbConfigured()?'接続設定を保存しました':'接続設定をクリアしました');render()};
  const g=$('#sbGoogle');if(g)g.onclick=async()=>{
    const c=sbInit();if(!c)return toast('ライブラリ未読込です');
    const {error}=await c.auth.signInWithOAuth({provider:'google',
      options:{redirectTo:location.href.split('#')[0].split('?')[0]}});
    if(error)toast('ログインに失敗しました: '+error.message)};
  const em=$('#sbEmail');if(em)em.onclick=async()=>{
    const email=prompt('メールアドレスを入力してください。ログインリンクを送ります。');
    if(!email)return;const c=sbInit();if(!c)return toast('ライブラリ未読込です');
    const {error}=await c.auth.signInWithOtp({email,
      options:{emailRedirectTo:location.href.split('#')[0].split('?')[0]}});
    toast(error?'送信に失敗しました: '+error.message:'ログインリンクを送信しました。メールを確認してください')};
  const sy=$('#sbSync');if(sy)sy.onclick=()=>syncNow(false);
  const mg=$('#sbMigrate');if(mg)mg.onclick=async()=>{
    if(!await confirmModal('クラウドへ移行（初回）',
      '<p>端末内の未所有データをこのアカウントのものとして登録し、全件を比較のうえ同期します。クラウド側に新しいデータがある場合は上書きせず、競合として保持します。</p>','移行する'))return;
    syncNow(true)};
  const im=$('#sbImgMigrate');if(im)im.onclick=()=>migrateImagesToStorage();
  const lo=$('#sbLogout');if(lo)lo.onclick=async()=>{
    await sbInit()?.auth.signOut();sbUser=null;
    /* ログアウト後はアカウント所有データを画面に出さない（端末内には保持され、再ログインで戻ります） */
    S.settings.activeOwnerId=null;await dbPutRaw('settings',S.settings);
    await loadAll();applyTheme();
    toast('ログアウトしました。アカウントのデータは端末内に保持され、再ログインすると表示されます');
    nav('home',null,false)};
}
/* ログイン状態が変わったとき：所有者を切り替え、別アカウントのデータを表示・送信しない */
async function onAuthChanged(){
  const uidNow=sbUser?sbUser.id:null;
  if(uidNow===(S.settings.activeOwnerId??null))return;
  S.settings.activeOwnerId=uidNow;
  await dbPutRaw('settings',S.settings);
  await loadAll();applyTheme();
  if(uidNow)setSyncState('dirty');
}
/* クラウド行の全件取得（ページネーション） */
async function fetchAllRemote(c,store){
  const rows=[];const PAGE=1000;
  for(let from=0;;from+=PAGE){
    const {data,error}=await c.from('closet_data').select('*')
      .eq('user_id',sbUser.id).eq('store',store)
      .order('item_id').range(from,from+PAGE-1);
    if(error)throw error;
    rows.push(...(data||[]));
    if(!data||data.length<PAGE)break;
  }
  return rows;
}
/* 送信前に画像dataURLを分離する（Storage移行済みの画像はパスだけ送る） */
function stripImagesForSync(store,obj){
  const copy=JSON.parse(JSON.stringify(obj));
  const stripIm=im=>{if(im&&im.storagePath){if(im.src&&im.src.startsWith('data:'))im.src='';
    if(im.cutout&&im.cutout.startsWith('data:'))im.cutout=''}};
  (copy.images||[]).forEach(stripIm);
  if(copy.images&&!Array.isArray(copy.images))
    Object.entries(copy.images).forEach(([k,v])=>{if(copy.imagePaths?.[k]&&typeof v==='string'&&v.startsWith('data:'))copy.images[k]=''}) ;
  if(copy.photoPath&&copy.photo&&copy.photo.startsWith('data:'))copy.photo='';
  if(copy.bgImagePath&&copy.bgImage&&copy.bgImage.startsWith('data:'))copy.bgImage='';
  delete copy._dirty;
  return copy;
}
/* 受信時、ローカルに保持している画像キャッシュ（dataURL）を失わない */
function mergePulledImages(local,remoteData){
  if(!local)return remoteData;
  const out={...remoteData};
  if(Array.isArray(out.images)&&Array.isArray(local.images)){
    out.images=out.images.map((im,i)=>{
      const li=local.images.find(x=>x.id&&im.id&&x.id===im.id)||local.images[i];
      if(!li)return im;
      return {...im,src:im.src||li.src||'',cutout:im.cutout||li.cutout||''};
    });
  }
  if(out.images&&!Array.isArray(out.images)&&local.images)
    for(const k of Object.keys(out.images))if(!out.images[k])out.images[k]=local.images[k]||'';
  if(!out.photo&&local.photo)out.photo=local.photo;
  if(!out.bgImage&&local.bgImage)out.bgImage=local.bgImage;
  return out;
}
async function saveConflictCopy(store,loserData,loserIsLocal){
  const copy=JSON.parse(JSON.stringify(loserData));
  const stamp=new Date().toLocaleString('ja-JP');
  if(store==='items'||store==='outfits'){
    copy.id=uid();copy.name=(copy.name||'無題')+`（競合コピー ${stamp}）`;
    copy._rev=1;copy._dirty=true;copy._baseRev=0;copy._baseAt=0;
    delete copy._deletedAt;copy.updatedAt=Date.now();
    copy._ownerId=sbUser?sbUser.id:null;
    await dbPutRaw(store,copy);
  }else{
    await dbPutRaw('conflicts',{id:uid(),store,data:copy,at:Date.now(),loserIsLocal});
  }
  await notify('sync','同期の競合を保持しました',
    `${store} の同時編集を検出し、新しい方を採用しました。古い方は競合コピーとして保持しています。`);
}
async function syncNow(migrate,opts={}){
  if(syncBusy)return;
  const c=sbInit();
  if(!c||!sbUser){if(!opts.quiet)toast('ログインが必要です');return}
  if(navigator.onLine===false){setSyncState('offline');return}
  syncBusy=true;setSyncState('syncing');
  let pushed=0,pulled=0,conflictCount=0;
  try{
    if(migrate){
      /* 初回移行：未所有（_ownerId=null）の端末内データをこのアカウントへ帰属させ、全件をdirtyにする */
      for(const store of SYNC_STORES){
        for(const o of await dbAll(store)){
          if((o._ownerId??null)===null){o._ownerId=sbUser.id;o._dirty=true;await dbPutRaw(store,o)}
        }
      }
      S.settings._settingsDirty=true;
    }
    for(const store of [...SYNC_STORES,'settingsSync']){
      let local;
      if(store==='settingsSync'){
        local=[{...settingsSyncPayload(),_dirty:!!S.settings._settingsDirty,
          _baseRev:S.settings._settingsBaseRev||0,_baseAt:S.settings._settingsBaseAt||0}];
      }else{
        local=(await dbAll(store)).filter(o=>(o._ownerId??null)===sbUser.id);
      }
      const remote=await fetchAllRemote(c,store);
      const plan=planSync(local,remote);
      conflictCount+=plan.conflicts.length;
      for(const cf of plan.conflicts){
        const loser=cf.winner==='local'?cf.remote.data:cf.local;
        if(store!=='settingsSync')await saveConflictCopy(store,loser,cf.winner==='remote');
      }
      /* 受信（pull）を先に適用してから送信する */
      for(const row of plan.pull){
        if(store==='settingsSync'){applySettingsSync(row.data);await dbPutRaw('settings',S.settings)}
        else{
          const prev=await dbGet(store,row.item_id).catch(()=>null);
          const data=mergePulledImages(prev,row.data);
          data._ownerId=sbUser.id;data._dirty=false;
          data._baseRev=data._rev||0;data._baseAt=data.updatedAt||new Date(row.updated_at).getTime();
          await dbPutRaw(store,data);
        }
        pulled++;
      }
      if(plan.push.length){
        const rows=plan.push.map(o=>({user_id:sbUser.id,store,item_id:String(o.id),
          data:stripImagesForSync(store,o),
          updated_at:new Date(o.updatedAt||Date.now()).toISOString()}));
        for(let i=0;i<rows.length;i+=200){
          const {error}=await c.from('closet_data').upsert(rows.slice(i,i+200),
            {onConflict:'user_id,store,item_id'});
          if(error)throw error;
        }
        for(const o of plan.push){
          if(store==='settingsSync'){
            S.settings._settingsDirty=false;S.settings._settingsBaseRev=o._rev||0;
            S.settings._settingsBaseAt=o.updatedAt||0;await dbPutRaw('settings',S.settings);
          }else{
            const cur=await dbGet(store,o.id).catch(()=>null);
            if(cur&&(cur._rev||0)===(o._rev||0)){
              cur._dirty=false;cur._baseRev=cur._rev||0;cur._baseAt=cur.updatedAt||0;
              await dbPutRaw(store,cur);
            }
          }
          pushed++;
        }
      }
    }
    await loadAll();applyTheme();
    S.settings.lastSyncAt=Date.now();await dbPutRaw('settings',S.settings);
    setSyncState('synced');
    if(!opts.quiet)toast(`同期しました（送信${pushed}件／受信${pulled}件${conflictCount?`／競合${conflictCount}件を保持`:''}）`);
    render();
  }catch(e){
    setSyncState('error',e.message||String(e));
    if(!opts.quiet)toast('同期に失敗しました: '+e.message+'（再試行できます）');
  }finally{syncBusy=false}
}
/* ---------- 画像ストレージ（Supabase Storage・非公開バケット） ---------- */
const IMAGE_BUCKET='closet-images';
const signedUrlCache=new Map();
function dataURLtoBlobParts(d){
  const [head,b64]=d.split(',');const mime=(head.match(/:(.*?);/)||[])[1]||'image/jpeg';
  const bin=atob(b64);const arr=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
  return {blob:new Blob([arr],{type:mime}),ext:mime.includes('png')?'png':mime.includes('webp')?'webp':'jpg'};
}
async function uploadImageToStorage(dataURL){
  const c=sbInit();if(!c||!sbUser)throw new Error('ログインが必要です');
  const {blob,ext}=dataURLtoBlobParts(dataURL);
  const path=`${sbUser.id}/${uid()}.${ext}`;
  const {error}=await c.storage.from(IMAGE_BUCKET).upload(path,blob,{contentType:blob.type,upsert:false});
  if(error)throw error;
  return path;
}
async function signedImageURL(path){
  if(signedUrlCache.has(path))return signedUrlCache.get(path);
  const c=sbInit();if(!c||!sbUser)return null;
  const {data,error}=await c.storage.from(IMAGE_BUCKET).createSignedUrl(path,3600);
  if(error||!data?.signedUrl)return null;
  signedUrlCache.set(path,data.signedUrl);
  setTimeout(()=>signedUrlCache.delete(path),55*60*1000);
  return data.signedUrl;
}
/* 画像オブジェクトの表示URL解決：ローカルキャッシュ→署名URL（非同期取得後に再描画） */
function resolveImg(im){
  if(!im)return null;
  if(im.cutout)return im.cutout;
  if(im.src)return im.src;
  if(im.thumb)return im.thumb;
  const path=im.cutoutPath||im.storagePath;
  if(path){
    if(signedUrlCache.has(path))return signedUrlCache.get(path);
    signedImageURL(path).then(u=>{if(u)render()}).catch(()=>{});
  }
  return null;
}
async function makeThumb(dataURL,maxSide=320){
  try{
    const img=await loadImg(dataURL);
    const scale=Math.min(1,maxSide/Math.max(img.width,img.height));
    if(scale>=1)return dataURL;
    const cv=document.createElement('canvas');
    cv.width=Math.round(img.width*scale);cv.height=Math.round(img.height*scale);
    cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);
    return cv.toDataURL('image/jpeg',0.8);
  }catch(e){return dataURL}
}
/* ローカルdataURL画像をStorageへ移行（元データはキャッシュとして残す） */
async function migrateImagesToStorage(){
  if(!sbUser)return toast('ログインが必要です');
  if(!await confirmModal('画像をStorageへ移行',
    '<p>商品画像・コーデ画像・全身写真などを非公開Storageバケットへアップロードし、データベースには保存先パスだけを同期するようにします。端末内の画像キャッシュは残ります。</p>','移行する'))return;
  toast('画像を移行中…');
  let done=0,failed=0;
  const migrateIm=async im=>{
    if(!im)return;
    if(im.src&&im.src.startsWith('data:')&&!im.storagePath){
      try{im.storagePath=await uploadImageToStorage(im.src);done++}catch(e){failed++}
    }
    if(im.cutout&&im.cutout.startsWith('data:')&&!im.cutoutPath){
      try{im.cutoutPath=await uploadImageToStorage(im.cutout);done++}catch(e){failed++}
    }
    if(im.src&&!im.thumb)im.thumb=await makeThumb(im.src);
    if(!im.id)im.id=uid();
  };
  try{
    for(const store of ['items','trash','inspiration']){
      for(const o of await dbAll(store)){
        if((o._ownerId??null)!==sbUser.id)continue;
        let changed=false;
        for(const im of (o.images||[])){const before=im.storagePath;await migrateIm(im);
          if(im.storagePath!==before||im.thumb)changed=true}
        if(changed){o._dirty=true;o._rev=(o._rev||0)+1;o.updatedAt=Date.now();await dbPutRaw(store,o)}
      }
    }
    for(const o of await dbAll('outfits')){
      if((o._ownerId??null)!==sbUser.id)continue;
      o.imagePaths=o.imagePaths||{};let changed=false;
      for(const [k,v] of Object.entries(o.images||{})){
        if(v&&v.startsWith('data:')&&!o.imagePaths[k]){
          try{o.imagePaths[k]=await uploadImageToStorage(v);done++;changed=true}catch(e){failed++}
        }
      }
      if(changed){o._dirty=true;o._rev=(o._rev||0)+1;o.updatedAt=Date.now();await dbPutRaw('outfits',o)}
    }
    for(const p of await dbAll('fittingProfiles')){
      if((p._ownerId??null)!==sbUser.id)continue;
      if(p.photo&&p.photo.startsWith('data:')&&!p.photoPath){
        try{p.photoPath=await uploadImageToStorage(p.photo);done++;
          p._dirty=true;p._rev=(p._rev||0)+1;p.updatedAt=Date.now();await dbPutRaw('fittingProfiles',p);
        }catch(e){failed++}
      }
    }
    for(const r of await dbAll('rooms')){
      if((r._ownerId??null)!==sbUser.id)continue;
      if(r.bgImage&&r.bgImage.startsWith('data:')&&!r.bgImagePath){
        try{r.bgImagePath=await uploadImageToStorage(r.bgImage);done++;
          r._dirty=true;r._rev=(r._rev||0)+1;r.updatedAt=Date.now();await dbPutRaw('rooms',r);
        }catch(e){failed++}
      }
    }
    await loadAll();
    toast(`画像移行が完了しました（${done}枚${failed?`／失敗${failed}枚`:''}）。同期するとパスだけが送信されます`);
    scheduleSync();render();
  }catch(e){toast('画像移行に失敗しました: '+e.message)}
}

/* ---------- テスト用データ投入（手動実行のみ・本番初期状態には含まれない） ----------
   ブラウザのコンソールで __mcSeed() を実行するとテスト用アイテム等を作成し、
   __mcSeedClear() で削除できます。 */
window.__mcSeed=async()=>{
  const mk=(name,brand,category,color,dims)=>({id:uid(),name,brand,category,subcategory:'',
    color,size:'M',pricePaid:12000,listPrice:15000,purchaseDate:todayStr(),url:'',shop:'TEST',
    material:'',dims,warmth:'普通',fit:'',favorite:false,memo:'TEST-DATA',care:'',
    season:['冬'],weight:400,heel:category==='SHOES'?5:null,status:'owned',desire:3,
    priority:'中',images:[],mainImage:0,createdAt:Date.now(),updatedAt:Date.now()});
  const items=[mk('テストコート','TEST','OUTER','アイボリー',{'着丈':72,'身幅':52,'肩幅':40,'袖丈':56}),
    mk('テストニット','TEST','TOPS','淡ピンク',{'着丈':52,'身幅':46,'肩幅':38,'袖丈':55}),
    mk('テストスカート','TEST','BOTTOMS','グレー',{'総丈':42,'ウエスト':64}),
    mk('テストブーツ','TEST','SHOES','ブラック',{'筒丈':38}),
    mk('テストバッグ','TEST','BAGS','ベージュ',{'幅':26,'高さ':20})];
  for(const it of items){await dbPut('items',it);S.items.push(it)}
  const room=S.rooms[0];
  if(room){items.forEach(it=>room.placements.push({itemId:it.id,...roomAutoPos(it,room)}));
    await dbPut('rooms',room)}
  const outfit={id:uid(),name:'テストコーデ',memo:'TEST-DATA',bg:'#FFFCFC',
    itemIds:items.map(i=>i.id),flat:{},mannequin:{},images:{},folderIds:[],favorite:false,
    displayImage:'flat',createdAt:Date.now(),updatedAt:Date.now()};
  items.forEach((it,ix)=>{outfit.flat[it.id]=defaultPlacement(it,ix,'flat');
    outfit.mannequin[it.id]=defaultPlacement(it,ix,'mannequin')});
  await dbPut('outfits',outfit);S.outfits.push(outfit);
  const cal={id:uid(),date:todayStr(),outfitId:outfit.id,itemIds:outfit.itemIds,
    status:'planned',memo:'TEST-DATA',createdAt:Date.now(),updatedAt:Date.now()};
  await dbPut('calendar',cal);S.calendar.push(cal);
  render();return 'seeded: '+items.length+' items, 1 outfit, 1 calendar entry';
};
window.__mcSeedClear=async()=>{
  const testItems=S.items.filter(i=>i.memo==='TEST-DATA'||i.shop==='TEST');
  for(const it of testItems){await dbDel('items',it.id)}
  S.items=S.items.filter(i=>!testItems.includes(i));
  for(const o of S.outfits.filter(o=>o.memo==='TEST-DATA'))await dbDel('outfits',o.id);
  S.outfits=S.outfits.filter(o=>o.memo!=='TEST-DATA');
  for(const c of S.calendar.filter(c=>c.memo==='TEST-DATA'))await dbDel('calendar',c.id);
  S.calendar=S.calendar.filter(c=>c.memo!=='TEST-DATA');
  for(const r of S.rooms){r.placements=r.placements.filter(p=>itemById(p.itemId));
    await dbPut('rooms',r)}
  render();return 'cleared';
};

/* ---------- 初期化 ---------- */
$('#notifBtn').onclick=()=>notifCenterModal();
window.addEventListener('offline',()=>{toast('オフラインです。保存済みデータは閲覧できます');setSyncState('offline')});
window.addEventListener('online',()=>{toast('オンラインに戻りました');
  if(sbUser)syncNow(false,{quiet:true})});
(async()=>{
  try{
    await openDB();await loadAll();applyTheme();
    if(S.settings.pinHash)await showLockScreen();
    updateNotifBadge();runNotificationChecks();
    if(sbConfigured()){await sbRefreshUser().catch(()=>{});await onAuthChanged()}
    // 30日以上前のゴミ箱を自動削除
    const cutoff=Date.now()-30*864e5;
    for(const t of S.trash.filter(t=>t.deletedAt<cutoff))await dbDel('trash',t.id);
    S.trash=S.trash.filter(t=>t.deletedAt>=cutoff);
    nav('home',null,false);
    /* 起動時自動同期（ログイン済みの場合のみ・静かに実行） */
    if(sbUser&&navigator.onLine!==false)syncNow(false,{quiet:true});
    const addUrl=new URLSearchParams(location.search).get('addUrl');
    if(addUrl){history.replaceState(null,'',location.pathname);
      openItemForm({url:addUrl},'owned');
      toast('共有されたURLを引き継ぎました。内容を確認して保存してください')}
    if('serviceWorker' in navigator&&location.protocol.startsWith('http'))
      navigator.serviceWorker.register('sw.js').catch(()=>{});
  }catch(e){
    $('#view').innerHTML=emptyHTML('Error','データベースを開けませんでした。ブラウザの設定をご確認ください。');
  }
})();
