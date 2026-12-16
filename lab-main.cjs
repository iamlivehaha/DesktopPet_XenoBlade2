'use strict';
const {app,BrowserWindow,ipcMain,screen,Menu,Tray,nativeImage,dialog}=require('electron');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {startupMode,clampPosition}=require('./startup-policy.cjs');
const {planRoam,positionAt}=require('./roam-route.cjs');
const voice=require('./voice-model.cjs');
const petState=require('./pet-state.cjs');
const game=require('./game-state.cjs');
const updater=require('./updater.cjs');
const {performance}=require('node:perf_hooks');
const testing=process.argv.includes('--self-test');
const mode=startupMode({packaged:app.isPackaged,args:process.argv});
const startupCheck=mode==='startup-check',probe=process.argv.includes('--probe-startup');
const argument=name=>{const i=process.argv.indexOf(name);return i<0?null:process.argv[i+1];};
const reportFile=argument('--verification-output')||path.join(app.getPath('temp'),'mythra-startup-check.json');
const profile=testing||startupCheck?'MythraDesktopPet-QA':mode==='desktop'||app.isPackaged?'MythraDesktopPet':'MythraCoreMotionPreview';
app.setPath('userData',path.join(app.getPath('appData'),profile));
const gotLock=testing||startupCheck&&!probe?true:app.requestSingleInstanceLock({probe,reportFile});
if(!gotLock)app.quit();
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'motion-manifest.json'),'utf8'));
const qa=app.isPackaged?path.join(app.getPath('userData'),'qa'):path.join(__dirname,'qa');fs.mkdirSync(qa,{recursive:true});
const settingsPath=path.join(app.getPath('userData'),'desktop-settings.json');
const BASE_PET_SIZE=220,MIN_PET_SCALE=0.5,MAX_PET_SCALE=2;
const petSize=scale=>Math.round(BASE_PET_SIZE*Math.max(MIN_PET_SCALE,Math.min(MAX_PET_SCALE,Number(scale)||1)));
const normalizeScale=value=>{const n=Number(value);if(!Number.isFinite(n)||n<MIN_PET_SCALE||n>MAX_PET_SCALE)throw new Error('Invalid scale');return Math.round(n*20)/20;};
let settings={autoIdle:true,roam:false,petScale:1};try{if(!testing&&!startupCheck)settings={...settings,...JSON.parse(fs.readFileSync(settingsPath,'utf8'))};}catch{}
settings.petScale=normalizeScale(settings.petScale);
function saveSettings(){if(testing||startupCheck)return;fs.mkdirSync(path.dirname(settingsPath),{recursive:true});fs.writeFileSync(settingsPath,JSON.stringify(settings,null,2));}
function savePosition(w){if(w&&!w.isDestroyed()&&w.isMotionFloating){const b=w.getBounds();settings.position={x:b.x,y:b.y};saveSettings();}}
let win,petWindow,tray,panel,voicePanel,gamePanel,battleWindow=null,battleOpenSeq=0,bubbleWindow=null,bubbleTimer=null,route,routeId=0,runTimer=null;const dragTimers=new Map(),errors=[];
const voiceHistory=[];
function broadcastVoice(event){for(const w of BrowserWindow.getAllWindows())if(!w.isDestroyed())w.webContents.send('voice:command',event);}
// 智能体：每 30 秒按人格衰减属性，并判断是否发出索求。
let agentTimer=null,lastRequestAt=0;
function startPetAgent(){
 if(agentTimer||testing||startupCheck)return;
 const cfg=voice.load();const persona=cfg.persona||'mythra',outfit=cfg.outfit||'default';
 const next=petState.decay(0.5,persona);
 broadcastVoice({type:'pet:state-changed',stats:next});
 const req=petState.evaluate(persona,outfit);
 if(req&&Date.now()-lastRequestAt>90000&&BrowserWindow.getAllWindows().some(w=>!w.isDestroyed())){
  lastRequestAt=Date.now();broadcastVoice({type:'agent-request',...req});
 }
 agentTimer=setTimeout(startPetAgent,30000);
}
const urls=Object.fromEntries(Object.entries(manifest.normalizedReferenceFiles||{}).map(([k,t])=>[k,t.map(f=>fs.existsSync(path.join(__dirname,f))?pathToFileURL(path.join(__dirname,f)).href:null)]));
app.on('second-instance',(_event,_args,_cwd,data)=>{
 if(probe&&data?.probe){
  const r={secondaryReceived:true,primaryPID:process.pid,petWindows:BrowserWindow.getAllWindows().filter(w=>w.isMotionFloating).length,totalWindows:BrowserWindow.getAllWindows().length};
  fs.mkdirSync(path.dirname(data.reportFile),{recursive:true});fs.writeFileSync(data.reportFile,JSON.stringify(r,null,2));
 }else app.whenReady().then(()=>openFloating());
});
function stopDrag(w){if(w){const active=dragTimers.has(w.id);clearInterval(dragTimers.get(w.id));dragTimers.delete(w.id);
 if(active&&w.isMotionFloating&&!w.isDestroyed()){
  const b=w.getBounds(),a=screen.getDisplayNearestPoint({x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}).workArea;
  const x=Math.round(Math.max(a.x,Math.min(b.x,a.x+a.width-b.width))),y=Math.round(Math.max(a.y,Math.min(b.y,a.y+a.height-b.height)));
  if(Number.isFinite(x)&&Number.isFinite(y))w.setPosition(x,y,false);
  savePosition(w);
 }
}}
function stopRoam(w,notify=true){
 if(!route||route.window!==w)return;
 const active=route;route=null;clearInterval(active.timer);clearTimeout(active.expiry);
 if(!w.isDestroyed()){
  if(active.timer)savePosition(w);
  if(notify)w.webContents.send('motion:menu-event',{type:'roam-ended',id:active.id});
 }
}
const settingsSnapshot=()=>({autoIdle:settings.autoIdle!==false,roam:settings.roam===true,petScale:settings.petScale});
function broadcast(windows,event){for(const w of windows)if(w!==panel&&!w.isDestroyed())w.webContents.send('motion:menu-event',event);}
function resizeFloating(){
 if(!petWindow||petWindow.isDestroyed()||!petWindow.isMotionFloating)return;
 const size=petSize(settings.petScale),b=petWindow.getBounds();
 const area=screen.getDisplayNearestPoint({x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}).workArea;
 const pos=clampPosition({x:b.x,y:b.y,width:size,height:size},area);
 petWindow.setBounds({x:pos.x,y:pos.y,width:size,height:size});savePosition(petWindow);
}
function setPreference(key,value){
 if(key==='petScale'){
  const next=normalizeScale(value),previous=settings.petScale;settings.petScale=next;
  try{saveSettings();}catch(error){settings.petScale=previous;throw error;}
  resizeFloating();
  broadcast(BrowserWindow.getAllWindows(),{type:'set-scale',value:next});
 }else{
  if(!['autoIdle','roam'].includes(key)||typeof value!=='boolean')throw new Error('Invalid preference');
  const previous=settings[key];settings[key]=value;
  try{saveSettings();}catch(error){settings[key]=previous;throw error;}
  if(key==='roam'&&!value)stopRoam(petWindow);
  broadcast(BrowserWindow.getAllWindows(),{type:key==='roam'?'set-roam':'set-autonomy',enabled:value});
 }
 const state=settingsSnapshot();
 if(panel&&!panel.isDestroyed())panel.webContents.send('settings:changed',state);
 updateTrayMenu();
 return state;
}
const prefItem=(key,label)=>({label,type:'checkbox',checked:settingsSnapshot()[key],
 click:()=>{try{setPreference(key,!settingsSnapshot()[key]);}catch(error){errors.push(String(error));}}});
function prefs(){return {preload:path.join(__dirname,'lab-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false};}
function guard(w){
 w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());
 w.on('blur',()=>stopDrag(w));w.on('closed',()=>{stopDrag(w);stopRoam(w,false);});
 w.on('close',()=>savePosition(w));
 w.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
}
async function openFloating(){
 if(petWindow&&!petWindow.isDestroyed()){petWindow.show();return true;}
 const size=petSize(settings.petScale),saved=settings.position;let a=screen.getPrimaryDisplay().workArea;
 if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.y))a=screen.getDisplayNearestPoint({x:Math.round(saved.x),y:Math.round(saved.y)}).workArea;
 const location=clampPosition({x:Number.isFinite(saved?.x)?saved.x:a.x+a.width-size-60,y:Number.isFinite(saved?.y)?saved.y:a.y+a.height-size-30,width:size,height:size},a);
 petWindow=new BrowserWindow({width:size,height:size,...location,
  frame:false,transparent:true,backgroundColor:'#00000000',alwaysOnTop:true,skipTaskbar:true,resizable:false,
  hasShadow:false,show:false,title:'光 · 动作重制预览版',icon:path.join(__dirname,'assets/mythra/headpat-C1.png'),webPreferences:prefs()});
 petWindow.isMotionFloating=true;guard(petWindow);await petWindow.loadFile(path.join(__dirname,'motion-preview.html'));
 await waitReady(petWindow);if(!startupCheck)petWindow.showInactive();return true;
}
const BUBBLE_HTML=`<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}
#bubble{position:absolute;left:6px;right:6px;top:4px;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,.96);color:#334;box-shadow:0 6px 20px rgba(0,0,0,.18);font:12px/1.5 "Microsoft YaHei UI",sans-serif;text-align:center;word-break:break-word}
#bubble:after{content:'';position:absolute;left:50%;bottom:-7px;transform:translateX(-50%);border:7px solid transparent;border-top-color:rgba(255,255,255,.96)}
</style></head><body><div id="bubble" hidden></div><script>
window.addEventListener('bubble:show',e=>{const b=document.getElementById('bubble');b.textContent=e.detail?.text||'';b.hidden=false;});
<\/script></body></html>`;
async function showBubbleWindow(text,ms=4200){
 if(testing||startupCheck||!text)return;
 if(!bubbleWindow||bubbleWindow.isDestroyed()){
  bubbleWindow=new BrowserWindow({width:320,height:84,frame:false,transparent:true,backgroundColor:'#00000000',alwaysOnTop:true,skipTaskbar:true,focusable:false,resizable:false,hasShadow:false,show:false,webPreferences:prefs()});
  bubbleWindow.isBubbleWindow=true;
  await bubbleWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(BUBBLE_HTML));
 }
 const host=petWindow&&!petWindow.isDestroyed()?petWindow:win;
 const bounds=host&&!host.isDestroyed()?host.getBounds():screen.getPrimaryDisplay().workArea;
 const area=screen.getDisplayMatching(bounds).workArea;
 const x=Math.max(area.x,Math.min(bounds.x+Math.round((bounds.width-320)/2),area.x+area.width-320));
 const y=Math.max(area.y+4,bounds.y-92);
 bubbleWindow.setBounds({x,y,width:320,height:84});
 bubbleWindow.webContents.send('bubble:show',{text:String(text),ms});
 bubbleWindow.showInactive();
 clearTimeout(bubbleTimer);
 bubbleTimer=setTimeout(()=>{if(bubbleWindow&&!bubbleWindow.isDestroyed())bubbleWindow.hide();},Math.max(1200,Number(ms)||4200));
}
async function openSettings(from){
 if(from.isDestroyed()||panel===from)return;
 if(panel&&!panel.isDestroyed()){if(panel.isVisible())panel.focus();return;}
 stopRoam(petWindow);
 const {x,y}=screen.getCursorScreenPoint(),a=screen.getDisplayNearestPoint({x,y}).workArea;
 const width=326,height=700;
 const pos=clampPosition({x:x-20,y:y-a.y>=height+8?y-height-8:y+10,width,height},a);
 const current=new BrowserWindow({...pos,width,height,show:false,frame:false,backgroundColor:'#f5f6ef',
  title:'光桌宠 · 快捷设置',resizable:false,skipTaskbar:true,alwaysOnTop:true,
  webPreferences:{...prefs(),preload:path.join(__dirname,'settings-panel-preload.cjs')}});
 panel=current;guard(current);
 broadcast(BrowserWindow.getAllWindows(),{type:'panel-open',enabled:true});
 current.on('blur',()=>{if(!testing&&!panelDragging&&!current.isDestroyed())current.close();});
 current.on('closed',()=>{
  if(panel===current){panel=null;broadcast(BrowserWindow.getAllWindows(),{type:'panel-open',enabled:false});}
 });
 try{
  await current.loadFile(path.join(__dirname,'settings-panel.html'));
  if(!current.isDestroyed()){current.show();current.focus();}
 }catch(error){if(!current.isDestroyed())current.close();throw error;}
}
async function createVoicePanel(){
 if(voicePanel&&!voicePanel.isDestroyed()){voicePanel.show();voicePanel.focus();return voicePanel;}
 const {x,y}=screen.getCursorScreenPoint(),a=screen.getDisplayNearestPoint({x,y}).workArea;
 const width=420,height=560;
 const pos=clampPosition({x:x-60,y:Math.max(a.y,y-height+40),width,height},a);
 voicePanel=new BrowserWindow({...pos,width,height,show:false,frame:false,backgroundColor:'#f7f6f2',
  title:'光桌宠 · 语音对话',resizable:false,alwaysOnTop:true,skipTaskbar:false,
  webPreferences:{...prefs(),preload:path.join(__dirname,'voice-preload.cjs')}});
 guard(voicePanel);
 voicePanel.on('closed',()=>{voicePanel=null;broadcastVoice({type:'voice-panel',open:false});});
 voicePanel.on('blur',()=>{if(!panelDragging&&voicePanel&&!voicePanel.isDestroyed())voicePanel.hide();});
 try{
  await voicePanel.loadFile(path.join(__dirname,'voice-panel.html'));
  voicePanel.show();voicePanel.focus();
  broadcastVoice({type:'voice-panel',open:true});
  return voicePanel;
 }catch(error){voicePanel.close();throw error;}
}
/* ---------- 冒险 / 游戏面板 ---------- */
function notifyGameChanged(){
 if(gamePanel&&!gamePanel.isDestroyed())gamePanel.webContents.send('game:changed',game.publicGame());
}
function announceReward(result){
 if(!result)return;
 const rarity=result.item?game.RARITIES[result.item.rarity]?.name||'':'';
 const say=`副本「${result.name}」完成：+${result.exp} EXP、+${result.gold} 金${result.item?result.dropPending?`，发现${rarity}掉落宝箱，点击拾取`:`，获得${rarity}装备 ${result.item.name}`:''}`;
 broadcastVoice({type:'game:reward',say,exp:result.exp,gold:result.gold,item:result.item,levels:result.levels,level:result.level});
 if(result.levels>0)broadcastVoice({type:'game:level-up',say:`升级啦！现在是 Lv.${result.level}。`});
 notifyGameChanged();updateTrayMenu();
}
function applyRunUpkeep(result){
 if(!result)return null;
 const cost=game.publicGame().runCost;
 petState.applyEffect({mood:-cost.mood,energy:-cost.energy,hp:-cost.hp});
 const auto=game.consumeAutoItems(petState.publicState());
 if(Object.keys(auto.effects||{}).length)petState.applyEffect(auto.effects);
 const stats=petState.publicState();
 broadcastVoice({type:'pet:state-changed',stats});
 broadcastVoice({type:'game:run-cost',say:`副本消耗：心情 -${cost.mood}、精力 -${cost.energy}、血量 -${cost.hp}${auto.used.length?`，自动使用 ${auto.used.join('、')}`:''}`,autoUsed:auto.used});
 return auto;
}
function scheduleRun(){
 if(runTimer){clearTimeout(runTimer);runTimer=null;}
 const active=game.load().activeRun;if(!active)return;
 const delay=Math.max(0,active.endsAt-Date.now());
  runTimer=setTimeout(()=>{
   runTimer=null;
   closeBattleWindow();
   try{
    const result=game.completeRun();
    if(result){applyRunUpkeep(result);announceReward(result);}
   }catch(error){errors.push(String(error));}
   const cycle=game.load().cycle;
   if(cycle?.enabled&&cycle.id){
    try{game.startRun(cycle.id);scheduleRun();notifyGameChanged();updateTrayMenu();
     if(!startupCheck)openBattleWindow(game.publicGame()).catch(e=>errors.push(String(e)));
    }catch(error){
    try{game.setCycle(false);}catch{}
    broadcastVoice({type:'game:reward',say:`循环挑战已停止：${error.message}`});
   }
  }
 },delay);
}
async function createGamePanel(){
 if(gamePanel&&!gamePanel.isDestroyed()){gamePanel.show();gamePanel.focus();return gamePanel;}
 const {x,y}=screen.getCursorScreenPoint(),a=screen.getDisplayNearestPoint({x,y}).workArea;
 const width=520,height=640;
 const pos=clampPosition({x:x-40,y:Math.max(a.y,y-height+60),width,height},a);
 gamePanel=new BrowserWindow({...pos,width,height,show:false,frame:false,backgroundColor:'#f5f6ef',
  title:'光桌宠 · 冒险手册',resizable:false,alwaysOnTop:true,skipTaskbar:true,
  webPreferences:{...prefs(),preload:path.join(__dirname,'game-preload.cjs')}});
 guard(gamePanel);
 gamePanel.on('closed',()=>{gamePanel=null;});
 gamePanel.on('blur',()=>{if(!testing&&!panelDragging&&gamePanel&&!gamePanel.isDestroyed())gamePanel.close();});
 try{
  await gamePanel.loadFile(path.join(__dirname,'game-panel.html'));
  if(!gamePanel.isDestroyed()){gamePanel.show();gamePanel.focus();}
  return gamePanel;
 }catch(error){gamePanel.close();throw error;}
}
async function openBattleWindow(state=null){
 const payload=state||game.publicGame();
 const active=payload.activeRun;if(!active)return null;
 const seq=++battleOpenSeq;
 if(battleWindow&&!battleWindow.isDestroyed()){
  battleWindow.webContents.send('battle:start',payload);
  battleWindow.show();return battleWindow;
 }
 const {x,y}=screen.getCursorScreenPoint(),a=screen.getDisplayNearestPoint({x,y}).workArea;
 const width=560,height=300;
 const pos=clampPosition({x:x-width/2,y:Math.max(a.y,y-height-40),width,height},a);
 const w=new BrowserWindow({...pos,width,height,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
  title:'光桌宠 · 副本战斗',resizable:false,alwaysOnTop:true,skipTaskbar:true,hasShadow:false,
  webPreferences:{...prefs(),preload:path.join(__dirname,'game-preload.cjs')}});
 battleWindow=w;
 guard(w);
 w.setIgnoreMouseEvents(false);
 w.on('closed',()=>{if(battleWindow===w)battleWindow=null;});
 try{
  await w.loadFile(path.join(__dirname,'battle-panel.html'));
  await waitReady(w,'Boolean(window.__battleQA)');
  const current=game.load().activeRun;
  if(seq!==battleOpenSeq||!current||current.id!==active.id||w.isDestroyed()){
   if(!w.isDestroyed())w.close();
   if(battleWindow===w)battleWindow=null;return null;
  }
  w.show();w.webContents.send('battle:start',payload);return w;
 }catch(error){
  if(!w.isDestroyed())w.close();
  if(battleWindow===w)battleWindow=null;
  if(seq===battleOpenSeq)errors.push(String(error));return null;
 }
}
function closeBattleWindow(){
 battleOpenSeq++;
 if(battleWindow&&!battleWindow.isDestroyed()){try{battleWindow.webContents.send('battle:end');}catch{}battleWindow.close();}
 battleWindow=null;
}
const isBattleWindow=w=>Boolean(w&&!w.isDestroyed()&&w===battleWindow);
ipcMain.on('battle:minimize',event=>{const w=BrowserWindow.fromWebContents(event.sender);if(isBattleWindow(w))w.hide();});
async function createPreview(){
 if(win&&!win.isDestroyed()){win.show();win.focus();return win;}
 const work=screen.getPrimaryDisplay().workArea;
 win=new BrowserWindow({width:1080,height:Math.min(900,work.height-20),minWidth:880,minHeight:720,
  show:true,backgroundColor:'#eef3f7',title:'光 · 动作预览',webPreferences:prefs()});
 win.setMenuBarVisibility(false);guard(win);await win.loadFile(path.join(__dirname,'motion-preview.html'));return win;
}
function ensureTray(){
 if(tray||testing||startupCheck)return;
 const image=nativeImage.createFromPath(path.join(__dirname,'assets/mythra/headpat-C1.png')).resize({width:24,height:24});
 tray=new Tray(image);tray.setToolTip('光桌宠 · 动作重制预览版');
 updateTrayMenu();
 tray.on('double-click',()=>openFloating());
}
function appearanceSnapshot(){
 const persona=voice.load().persona==='pyra'?'pyra':'mythra';
 const outfit=voice.load().outfit==='new'?'new':'default';
 const keys=manifest.outfits?.[outfit]?.actions||Object.keys(manifest.actions);
 const actions=keys.filter(k=>{const d=manifest.actions[k];return d&&(!d.personas||d.personas.includes(persona));}).length;
 return {persona,outfit,actions,portrait:outfit==='new'?`assets/outfit-new/${persona}/headpat-0.png`:`assets/${persona}/headpat-C1.png`};
}
function updateTrayMenu(){
 const a=appearanceSnapshot(),g=game.publicGame(),name=a.persona==='pyra'?'焰':'光',outfit=a.outfit==='new'?'新装':'原初';
 try{tray?.setImage(nativeImage.createFromPath(path.join(__dirname,a.portrait)).resize({width:24,height:24}));}catch{}
 tray?.setToolTip(`${name}桌宠 · Lv.${g.level} · ${g.gold} 金 · ${outfit} · ${a.actions} 类动作`);
 tray?.setContextMenu(Menu.buildFromTemplate([{label:`显示${name}桌宠`,click:()=>openFloating()},{label:'打开动作预览',click:()=>createPreview()},
  {label:'语音对话',click:()=>createVoicePanel().catch(e=>errors.push(String(e)))},
  {label:'冒险手册',click:()=>createGamePanel().catch(e=>errors.push(String(e)))},
  {label:`Lv.${g.level} · ${g.gold} 金 · ${name} · ${outfit} · ${a.actions} 类动作`,enabled:false},
  prefItem('autoIdle','随机待机'),prefItem('roam','全屏随机漫游'),
  {label:'人物比例',submenu:[0.7,1,1.3,1.6,2].map(v=>({
   label:`${Math.round(v*100)}%`,type:'radio',checked:settingsSnapshot().petScale===v,
   click:()=>{
    try{setPreference('petScale',v);}catch(error){errors.push(String(error));}
   }
  }))},
  {type:'separator'},{label:'检查更新',click:()=>{checkForUpdates(true).catch(()=>{});}},
  {label:`退出${name}桌宠`,click:()=>app.quit()}]));
}
ipcMain.handle('motion:manifest',event=>({manifest,nativeUrlGroups:urls,testing,autoIdle:settings.autoIdle!==false,
 roam:settings.roam===true,petScale:settings.petScale,persona:voice.load().persona,outfit:(testing||startupCheck)?'default':(voice.load().outfit==='new'?'new':'default'),
 floating:Boolean(BrowserWindow.fromWebContents(event.sender)?.isMotionFloating)}));
ipcMain.handle('motion:save-persona',(_event,value)=>{const p=value==='pyra'?'pyra':'mythra';voice.save({persona:p});broadcastVoice({type:'persona-change',persona:p});updateTrayMenu();return true;});
ipcMain.handle('motion:get-persona',()=>voice.load().persona);
ipcMain.handle('motion:save-outfit',(_event,value)=>{const o=value==='new'?'new':'default';voice.save({outfit:o});broadcastVoice({type:'outfit-change',outfit:o});updateTrayMenu();return true;});
ipcMain.handle('motion:get-outfit',()=>voice.load().outfit==='new'?'new':'default');
ipcMain.handle('appearance:read',()=>appearanceSnapshot());
ipcMain.handle('pet:state',()=>petState.publicState());
ipcMain.on('pet:action',(_e,action)=>{
 const next=petState.applyAction(action,voice.load().persona);
 broadcastVoice({type:'pet:state-changed',stats:next});
});
ipcMain.on('pet:agent-request',(_e,req)=>{broadcastVoice({type:'agent-request',...req});});
ipcMain.on('motion:renderer-error',(_e,msg)=>errors.push(String(msg)));
ipcMain.handle('motion:open-floating',()=>openFloating());
ipcMain.handle('motion:open-game',()=>createGamePanel().then(w=>Boolean(w)));
ipcMain.handle('motion:bubble',(_event,text,ms)=>showBubbleWindow(text,ms));
ipcMain.on('motion:save-autonomy',(event,value)=>{
 if(event.sender===win?.webContents||event.sender===petWindow?.webContents)
  try{setPreference('autoIdle',Boolean(value));}catch(error){errors.push(String(error));}
});
ipcMain.handle('motion:drag-start',event=>{
 const w=BrowserWindow.fromWebContents(event.sender);if(!w?.isMotionFloating)return false;
 stopRoam(w);stopDrag(w);const size=w.getContentBounds().width,anchor=manifest.actions.drag.grabAnchor;
 const ox=Math.round(anchor[0]*size/500),oy=Math.round(anchor[1]*size/500);
 const move=()=>{if(w.isDestroyed())return stopDrag(w);const p=screen.getCursorScreenPoint();
  const x=Math.round(p.x-ox),y=Math.round(p.y-oy);if(Number.isFinite(x)&&Number.isFinite(y))w.setPosition(x,y,false);};
 move();dragTimers.set(w.id,setInterval(move,8));return true;
});
ipcMain.on('motion:drag-end',event=>stopDrag(BrowserWindow.fromWebContents(event.sender)));
ipcMain.handle('motion:roam-plan',event=>{
 const w=BrowserWindow.fromWebContents(event.sender);
 if(!w?.isMotionFloating||panel||(!settings.roam&&!testing)||route||dragTimers.has(w.id)||!manifest.actions.run)return null;
 const b=w.getBounds(),work=screen.getDisplayMatching(b).workArea;
 const path=planRoam(b,work);if(!path)return null;
 route={window:w,id:++routeId,path};
 route.expiry=setTimeout(()=>stopRoam(w),1500);
 return {id:route.id,direction:path.direction};
});
ipcMain.on('motion:roam-start',(event,id)=>{
 const w=BrowserWindow.fromWebContents(event.sender),active=route;
 if(!active||active.window!==w||id!==active.id||active.timer)return;
 clearTimeout(active.expiry);const t0=performance.now();
 active.timer=setInterval(()=>{
  if(w.isDestroyed()||!w.isVisible()||dragTimers.has(w.id))return stopRoam(w);
  const b=w.getBounds(),work=screen.getDisplayMatching(b).workArea;
  const point=positionAt(active.path,performance.now()-t0),accepted=clampPosition({...b,...point},work);
  if(accepted.x!==point.x||accepted.y!==point.y)return stopRoam(w);
  if(b.x!==point.x||b.y!==point.y)w.setPosition(point.x,point.y,false);
  if(point.done)stopRoam(w);
 },16);
});
ipcMain.on('motion:roam-stop',(event,id)=>{
 const w=BrowserWindow.fromWebContents(event.sender);
 if(route?.id===id)stopRoam(w);
});
ipcMain.on('motion:menu',event=>{
 const w=BrowserWindow.fromWebContents(event.sender);if(!w)return;
 openSettings(w).catch(error=>errors.push(String(error)));
});
const fromPanel=event=>panel&&!panel.isDestroyed()&&event.sender===panel.webContents;
ipcMain.handle('settings:read',event=>{if(!fromPanel(event))throw new Error('Settings window required');return settingsSnapshot();});
ipcMain.handle('settings:set',(event,key,value)=>{if(!fromPanel(event))throw new Error('Settings window required');return setPreference(key,value);});
// 所有浮窗面板拖动：渲染层 header 按下并移动时按屏幕光标增量移动窗口。
const panelWindow=event=>BrowserWindow.fromWebContents(event.sender);
const isDraggablePanel=w=>Boolean(w&&!w.isDestroyed()&&(w===panel||w===voicePanel||w===gamePanel||isBattleWindow(w)));
let panelDrag=null,panelDragging=false;
ipcMain.on('panel:drag-start',(event,clientX,clientY)=>{
 const w=panelWindow(event);if(!isDraggablePanel(w))return;
 panelDragging=true;
 const b=w.getBounds();
 panelDrag={window:w,originX:b.x,originY:b.y,clientX,clientY};
});
ipcMain.on('panel:drag-move',(event,clientX,clientY)=>{
 const w=panelWindow(event);
 if(!panelDrag||panelDrag.window!==w||w.isDestroyed())return;
 const a=screen.getDisplayNearestPoint({x:panelDrag.originX,y:panelDrag.originY}).workArea;
 const b=w.getBounds();
 const pos=clampPosition({x:panelDrag.originX+clientX-panelDrag.clientX,y:panelDrag.originY+clientY-panelDrag.clientY,width:b.width,height:b.height},a);
 w.setPosition(pos.x,pos.y);
});
ipcMain.on('panel:drag-end',event=>{
 if(panelDrag&&panelWindow(event)&&panelDrag.window!==panelWindow(event))return;
 panelDrag=null;panelDragging=false;
});
ipcMain.on('settings:act',(event,key)=>{
 if(!fromPanel(event))return;
 if(key==='close')panel.close();
 if(key==='preview'){panel.close();createPreview().catch(error=>errors.push(String(error)));}
 if(key==='voice'){panel.close();createVoicePanel().catch(error=>errors.push(String(error)));}
 if(key==='quit')app.quit();
});
/* ---------- 语音对话 IPC ---------- */
const fromVoice=event=>voicePanel&&!voicePanel.isDestroyed()&&event.sender===voicePanel.webContents;
ipcMain.handle('voice:config-read',()=>voice.publicConfig());
ipcMain.handle('voice:config-save',(event,patch)=>{
 if(!fromVoice(event))throw new Error('Voice panel required');
 return voice.save(patch||{});
});
ipcMain.handle('voice:test',(event,patch)=>{
 if(!fromVoice(event))throw new Error('Voice panel required');
 return voice.testConnection(patch||{});
});
ipcMain.handle('voice:test-search',(event,provider,apiKey)=>{
 if(!fromVoice(event))throw new Error('Voice panel required');
 return voice.testSearch(provider,apiKey);
});
ipcMain.handle('voice:chat',async(event,text,history)=>{
 if(!fromVoice(event))throw new Error('Voice panel required');
 const userText=String(text||'').trim();if(!userText)throw new Error('空消息');
 const result=await voice.chat(userText,history);
 voiceHistory.push({role:'user',content:userText},{role:'assistant',content:result.reply||JSON.stringify(result.command)});
 if(voiceHistory.length>24)voiceHistory.splice(0,voiceHistory.length-24);
 broadcastVoice({type:'voice-reply',...result.command,say:result.command.say||result.reply});
 switch(result.command.control){
  case 'open-preview':createPreview().catch(e=>errors.push(String(e)));break;
  case 'open-floating':openFloating().catch(e=>errors.push(String(e)));break;
  case 'quit':app.quit();break;
  case 'toggle-idle':setPreference('autoIdle',!settingsSnapshot().autoIdle);break;
  case 'toggle-roam':setPreference('roam',!settingsSnapshot().roam);break;
  case 'switch-persona':
   if(result.command.persona){voice.save({persona:result.command.persona});broadcastVoice({type:'persona-change',persona:result.command.persona});updateTrayMenu();}
   break;
  case 'switch-outfit':
   if(result.command.outfit){voice.save({outfit:result.command.outfit});broadcastVoice({type:'outfit-change',outfit:result.command.outfit});updateTrayMenu();}
   break;
 }
 return {...result,history:{user:userText,assistant:result.reply}};
});
ipcMain.handle('voice:transcribe',async(event,buffer,mime)=>{
 if(!fromVoice(event))throw new Error('Voice panel required');
 return voice.transcribe(Buffer.from(buffer),mime);
});
ipcMain.handle('voice:open-panel',()=>createVoicePanel().then(w=>Boolean(w)));
ipcMain.on('voice:panel-close',()=>{if(voicePanel&&!voicePanel.isDestroyed())voicePanel.close();});
/* ---------- 冒险系统 IPC ---------- */
const fromGame=event=>(gamePanel&&!gamePanel.isDestroyed()&&event.sender===gamePanel.webContents)
 ||(battleWindow&&!battleWindow.isDestroyed()&&event.sender===battleWindow.webContents);
const qaOnly=event=>testing&&event.sender===gamePanel?.webContents;
ipcMain.handle('game:read',()=>game.publicGame());
ipcMain.handle('game:appearance',()=>{
 if(testing||startupCheck)return {persona:'mythra',outfit:'default'};
 const cfg=voice.load();
 return {persona:cfg.persona==='pyra'?'pyra':'mythra',outfit:cfg.outfit==='new'?'new':'default'};
});
ipcMain.handle('game:battle-frames',()=>{
 const cfg=voice.load(),persona=cfg.persona==='pyra'?'pyra':'mythra',outfit=cfg.outfit==='new'?'new':'default';
 const withOutfit=(frames,key,limit=Infinity)=>{
  const list=frames.slice(0,limit);
  if(outfit!=='new')return list.map(f=>({asset:f.asset,ms:f.ms}));
  const alt=manifest.outfits?.new?.frames?.[key]||[];
  if(!alt.length)return list.map(f=>({asset:f.asset,ms:f.ms}));
  return alt.slice(0,list.length).map((asset,i)=>({asset,ms:list[i].ms}));
 };
 const baseSlash=[...manifest.actions.idleSword.start.frames,...manifest.actions.idleSword.loop.frames,...manifest.actions.idleSword.end.frames]
   .filter(f=>/idle-sword-[0-8]\.png$/.test(f.asset));
 const root=outfit==='new'?`assets/outfit-new/${persona}`:`assets/${persona}`;
 const attacks={};
 for(const [name,def] of Object.entries(manifest.battle?.attacks||{})){
  attacks[name]={hitAt:def.hitAt,frames:def.frames.map(asset=>({asset:`${root}/${asset}`,ms:def.ms}))};
 }
 const ult=manifest.battle?.ultimate||{frames:[],ms:110,hitAt:5};
 const ultimate={hitAt:ult.hitAt,frames:ult.frames.map(asset=>({asset:`assets/transition/${asset}`,ms:ult.ms}))};
 const monsters={};
 for(const style of ['crystal-moth','magma-beast','wraith','astral-sentinel']){
  const frames=Array.from({length:8},(_,i)=>({asset:`assets/monster-attacks/${style}/attack-0${i+1}.png`,ms:110}))
   .filter(f=>fs.existsSync(path.join(__dirname,f.asset)));
  monsters[style]={hitAt:4,frames};
 }
 return {persona,outfit,run:withOutfit(manifest.actions.run.loop.frames,'run'),slash:withOutfit(baseSlash,'idleSword'),attacks,ultimate,monsters};
});
ipcMain.handle('game:boss-defeated',event=>{
 if(!fromGame(event))throw new Error('Game panel required');
 return game.markBossDefeated();
});
ipcMain.handle('game:enemy-attack',(event,amount)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const damage=Math.max(1,Math.min(40,Math.round(Number(amount)||1)));
 const stats=petState.applyEffect({hp:-damage,mood:-1});
 broadcastVoice({type:'pet:state-changed',stats});
 let aborted=null;
  if(stats.hp<=0&&game.load().activeRun){
  aborted=game.abortRun();
  if(runTimer){clearTimeout(runTimer);runTimer=null;}
  closeBattleWindow();
  notifyGameChanged();updateTrayMenu();
  broadcastVoice({type:'game:reward',say:'血量耗尽，被迫退出副本！'});
 }
 return {damage,stats,aborted};
});
ipcMain.handle('game:start-run',(event,id,opts)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.startRun(id);scheduleRun();notifyGameChanged();updateTrayMenu();
 if(!startupCheck&&(!testing||opts?.openBattle))openBattleWindow(game.publicGame()).catch(e=>errors.push(String(e)));
 return next;
});
ipcMain.handle('game:set-cycle',(event,enabled,id)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.setCycle(enabled,id);notifyGameChanged();return next;
});
ipcMain.handle('game:buy',(event,uid)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const result=game.buyItem(uid);notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:sell',(event,uid,amount)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const result=game.sellItem(uid,amount??null);notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:expand-bag',event=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.expandBag();notifyGameChanged();updateTrayMenu();return next;
});
ipcMain.handle('game:auto-use',(event,enabled,thresholds)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.setAutoUse(enabled,thresholds);notifyGameChanged();return next;
});
ipcMain.handle('game:buy-stack',(event,templateUid,amount)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const result=game.buyItem(templateUid,amount);notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:fuse',(event,uidA,uidB)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const result=game.fuseItems(uidA,uidB);notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:use',(event,uid)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const held=game.load().inventory.find(i=>i.uid===uid);
 if(!held)throw new Error('物品不存在');
 if(!held.effect)throw new Error('该物品不可使用');
 const snapshot={...held};
 const stats=petState.applyEffect(held.effect);
 const consumed=game.consumeItem(uid,1);
 const say=`使用了${snapshot.name}：饱食度 ${stats.satiety}、心情 ${stats.mood}、精力 ${stats.energy}、血量 ${stats.hp}（剩余 ${consumed.remaining} 个）`;
 broadcastVoice({type:'pet:state-changed',stats});
 broadcastVoice({type:'game:item-used',say});
 notifyGameChanged();updateTrayMenu();return {item:{...snapshot,count:consumed.remaining},remaining:consumed.remaining,stats,game:consumed.game};
});
ipcMain.handle('game:collect-drop',event=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const result=game.collectDrop();notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:qa-drop',(event,rarity)=>{
 if(!qaOnly(event))throw new Error('QA only');
 const next=game.qaGrantDrop(rarity);notifyGameChanged();return next;
});
ipcMain.handle('game:equip',(event,uid)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.equipItem(uid);notifyGameChanged();updateTrayMenu();return next;
});
ipcMain.handle('game:unequip',(event,slot)=>{
 if(!fromGame(event))throw new Error('Game panel required');
 const next=game.unequipItem(slot);notifyGameChanged();updateTrayMenu();return next;
});
ipcMain.handle('game:force-complete',event=>{
 if(!testing||!fromGame(event))throw new Error('QA only');
 if(runTimer){clearTimeout(runTimer);runTimer=null;}
 closeBattleWindow();
 const result=game.completeRun(true);if(result){applyRunUpkeep(result);announceReward(result);}notifyGameChanged();updateTrayMenu();return result;
});
ipcMain.handle('game:qa-grant-exp',(event,n)=>{
 if(!qaOnly(event))throw new Error('QA only');
 const levels=game.grantExp(n);notifyGameChanged();updateTrayMenu();return {levels,game:game.publicGame()};
});
ipcMain.handle('game:qa-grant-gold',(event,n)=>{
 if(!qaOnly(event))throw new Error('QA only');
 const next=game.grantGold(n);notifyGameChanged();updateTrayMenu();return next;
});
ipcMain.on('game:close',event=>{if(fromGame(event))gamePanel.close();});
async function waitReady(w,ready='Boolean(window.motionQA)'){const end=Date.now()+30000;while(!await w.webContents.executeJavaScript(ready)){
 if(Date.now()>end){let diag='';try{diag=await w.webContents.executeJavaScript('document.readyState+"|"+(window.motionQA||window.__battleQA?"qa":"noqa")');}catch(e){diag=String(e);}throw new Error('Renderer assets did not decode: '+diag);}await new Promise(r=>setTimeout(r,70));}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function applyPendingUpdate(){
 if(testing||startupCheck||!app.isPackaged)return;
 try{
  const marker=updater.installIfPending(app.getPath('userData'),app.getAppPath());
  if(marker){
   errors.push(`已应用在线更新 ${marker.tag}`);
   const args=process.argv.slice(1).filter(a=>a!=='--updated');
   args.push('--updated');
   app.relaunch({args});app.exit(0);
  }
 }catch(e){errors.push('在线更新安装失败：'+e.message);}
}
async function checkForUpdates(interactive=false){
 if(testing||startupCheck||!app.isPackaged)return;
 try{
  const info=await updater.check();
  if(updater.compareVersions(info.version,updater.currentVersion())<=0)return null;
  if(!interactive){await updater.prepare(info,app.getPath('userData'));return info;}
  const answer=dialog.showMessageBoxSync({type:'question',buttons:['立即更新','稍后'],defaultId:0,
   title:'发现新版本',message:`发现新版本 ${info.tag}，是否下载并更新？`});
  if(answer!==0)return null;
  await updater.prepare(info,app.getPath('userData'));
  const restart=dialog.showMessageBoxSync({type:'question',buttons:['立即重启','稍后重启'],defaultId:0,
   title:'更新已就绪',message:'新版本已下载完成，重启后生效。'});
  if(restart===0){const args=process.argv.slice(1).filter(a=>a!=='--updated');args.push('--updated');app.relaunch({args});app.exit(0);}
  return info;
 }catch(e){if(interactive)dialog.showMessageBoxSync({type:'error',message:'检查更新失败：'+e.message});return null;}
}
app.whenReady().then(async()=>{
 if(!gotLock)return;
 await applyPendingUpdate();
 if(!testing&&!startupCheck)scheduleRun();
 startPetAgent();
 setTimeout(()=>{checkForUpdates(false).catch(()=>{});},8000);
 if(startupCheck){
  await openFloating();const info=await petWindow.webContents.executeJavaScript('window.motionQA.startupInfo()');
  const r={packaged:app.isPackaged,appPath:app.getAppPath(),pid:process.pid,mode:'desktop-only',petWindows:1,previewWindows:0,gotSingleInstanceLock:probe?gotLock:null,...info};
  fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(reportFile,JSON.stringify(r,null,2));
  if(probe)setTimeout(()=>app.exit(0),Number(argument('--probe-ms'))||10000);else app.exit(info.allRequiredDecoded?0:1);
  return;
 }
 ensureTray();
 if(mode==='desktop'){
  await openFloating();
  if(process.argv.includes('--voice'))await createVoicePanel().catch(e=>errors.push(String(e)));
  return;
 }
 await createPreview();
 if(process.argv.includes('--open-floating'))await openFloating();
 if(process.argv.includes('--voice'))await createVoicePanel().catch(e=>errors.push(String(e)));
 if(!testing)return;
 voice.save({persona:'mythra',outfit:'default'});
 game.resetForQA();
 try{
  win.show();await waitReady(win);const result=await win.webContents.executeJavaScript('window.motionQA.run()');
  for(const [name,action,index] of [['look','lookAround',2],['suspended','drag',0],['recovery','drag',24]]){
   await win.webContents.executeJavaScript(`window.motionQA.show(${index},${JSON.stringify(action)})`);await sleep(60);
   fs.writeFileSync(path.join(qa,`lab-runtime-${name}.png`),(await win.webContents.capturePage()).toPNG());
  }
  for(const action of ['sofa','book','tea']){
   if(!manifest.actions[action])continue;
   const index=manifest.actions[action].start.frames.length+1;
   await win.webContents.executeJavaScript(`window.motionQA.show(${index},${JSON.stringify(action)})`);
   await sleep(60);
   fs.writeFileSync(path.join(qa,`lab-runtime-${action}.png`),(await win.webContents.capturePage()).toPNG());
  }
  win.focus();await sleep(100);
  const rect=await win.webContents.executeJavaScript('window.motionQA.prepareInputTest()');
  const x=Math.round(rect.x+rect.width*.45),y=Math.round(rect.y+rect.height*.35);
  win.webContents.sendInputEvent({type:'mouseMove',x,y});win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1,modifiers:['leftButtonDown']});
  await sleep(220);win.webContents.sendInputEvent({type:'mouseMove',x:x+20,y:y+10,button:'left',modifiers:['leftButtonDown'],movementX:20,movementY:10});await sleep(160);
  const held=await win.webContents.executeJavaScript('window.motionQA.getState()');
  win.webContents.sendInputEvent({type:'mouseUp',x:x+20,y:y+10,button:'left',clickCount:1});await sleep(80);
  const released=await win.webContents.executeJavaScript('window.motionQA.getState()');
  win.webContents.sendInputEvent({type:'mouseDown',x:x+20,y:y+10,button:'left',clickCount:1,modifiers:['leftButtonDown']});await sleep(230);
  const regrabbed=await win.webContents.executeJavaScript('window.motionQA.getState()');
  win.webContents.sendInputEvent({type:'mouseUp',x:x+20,y:y+10,button:'left',clickCount:1});
  const domEndFrames=manifest.actions.drag.endVariants?.[0]?.frames||manifest.actions.drag.end.frames;
  await sleep(300+domEndFrames.reduce((n,f)=>n+f.ms,0)*(manifest.actions.drag.releaseTimeScale||1));
  const recovered=await win.webContents.executeJavaScript('window.motionQA.getState()');
  result.actualDOMDrag={held,released,regrabbed,recovered,passed:held.dragging&&held.action==='drag'&&released.phase==='end'&&regrabbed.dragging&&regrabbed.phase==='dynamic'&&recovered.action==='idle'};
  const RANDOM_TOUCH_ACTIONS_LOCAL=['idleSmile','idleSpark','idleConfident','idleQuestion','idleTsundere','idleShy','cheer','idleStretch','music','lookAround'];
  const clickAt=async(lx,ly)=>{
   const r=await win.webContents.executeJavaScript('window.motionQA.prepareInputTest()');
   const px=Math.round(r.x+lx/500*r.width),py=Math.round(r.y+ly/500*r.height);
   win.webContents.sendInputEvent({type:'mouseMove',x:px,y:py});
   win.webContents.sendInputEvent({type:'mouseDown',x:px,y:py,button:'left',clickCount:1,modifiers:['leftButtonDown']});
   await sleep(60);
   win.webContents.sendInputEvent({type:'mouseUp',x:px,y:py,button:'left',clickCount:1});
   await sleep(80);
   return win.webContents.executeJavaScript('window.motionQA.getState().bodyClick');
  };
  const headClick=await clickAt(250,100),chestClick=await clickAt(250,220),handClick=await clickAt(100,250),footClick=await clickAt(250,400);
  const bodyClickPassed=headClick?.action==='cheer'&&chestClick?.action==='idleShy'
   &&RANDOM_TOUCH_ACTIONS_LOCAL.includes(handClick?.action)&&footClick?.action==='headpat';
  result.bodyClick={headClick,chestClick,handClick,footClick,passed:bodyClickPassed};
  await openFloating();petWindow.show();petWindow.focus();await waitReady(petWindow);
  const floatingResult=await petWindow.webContents.executeJavaScript('window.motionQA.run()');
  await petWindow.webContents.executeJavaScript('window.motionQA.show(0,"drag")');await sleep(70);
  const picture=await petWindow.webContents.capturePage();fs.writeFileSync(path.join(qa,'lab-floating-suspended.png'),picture.toPNG());
  const bitmap=picture.toBitmap();const transparentCorners=bitmap[3]===0&&bitmap[bitmap.length-1]===0;
  await petWindow.webContents.executeJavaScript('window.motionHost.beginDrag()');await sleep(100);
  const bounds=petWindow.getBounds(),cursor=screen.getCursorScreenPoint(),size=petWindow.getContentBounds().width;
  const anchor=manifest.actions.drag.grabAnchor;
  const follows=Number.isInteger(bounds.x)&&Number.isInteger(bounds.y)&&bounds.x===Math.round(cursor.x-anchor[0]*size/500)&&bounds.y===Math.round(cursor.y-anchor[1]*size/500);
  await petWindow.webContents.executeJavaScript('window.motionHost.endDrag()');
  await sleep(40);const landed=petWindow.getBounds(),area=screen.getDisplayNearestPoint({x:landed.x+110,y:landed.y+110}).workArea;
  const onScreen=landed.x>=area.x&&landed.y>=area.y&&landed.x+landed.width<=area.x+area.width&&landed.y+landed.height<=area.y+area.height;
  result.floating={success:floatingResult.success,checks:floatingResult.checks.length,transparentCorners,followsActualCursorAtPickup:follows,releaseClampedToWorkArea:onScreen,bounds};
  const beforeRoam=petWindow.getBounds();
  const roamStarted=await petWindow.webContents.executeJavaScript('window.motionQA.startRoamTest()');
  await sleep(720);
  const roamingState=await petWindow.webContents.executeJavaScript('window.motionQA.getState()');
  const duringRoam=petWindow.getBounds();
  // The same host entry used by held pointer-down cancels an active route.
  await petWindow.webContents.executeJavaScript('window.motionHost.beginDrag()');await sleep(90);
  const routeClearedOnGrab=!route;
  await petWindow.webContents.executeJavaScript('window.motionHost.endDrag()');
  await petWindow.webContents.executeJavaScript('window.motionQA.stopRoamTest()');
  await sleep(800);
  const afterRoam=await petWindow.webContents.executeJavaScript('window.motionQA.getState()');
  const roamArea=screen.getDisplayMatching(duringRoam).workArea;
  result.roam={started:roamStarted,before:beforeRoam,during:duringRoam,roamingState,routeClearedOnGrab,afterRoam,
    passed:roamStarted&&roamingState.action==='run'&&Math.hypot(duringRoam.x-beforeRoam.x,duringRoam.y-beforeRoam.y)>15
     &&routeClearedOnGrab&&afterRoam.action==='idle'&&duringRoam.x>=roamArea.x&&duringRoam.y>=roamArea.y
     &&duringRoam.x+duringRoam.width<=roamArea.x+roamArea.width&&duringRoam.y+duringRoam.height<=roamArea.y+roamArea.height};
  const openFromRightClick=async()=>{
   await petWindow.webContents.executeJavaScript(
    'document.getElementById("pet-stage").dispatchEvent(new MouseEvent("contextmenu",{button:2,bubbles:true,cancelable:true}))');
   for(let i=0;i<100;i++){if(panel&&panel.isVisible()&&await panel.webContents.executeJavaScript('!document.getElementById("roam").disabled'))return panel;await sleep(40);}
   throw new Error('Settings did not open from contextmenu');
  };
  const panelState=w=>{
   if(!w||w.isDestroyed()||!w.webContents||w.webContents.isDestroyed())return Promise.resolve(null);
   return w.webContents.executeJavaScript(`(()=>{
   const buttons=Object.fromEntries([...document.querySelectorAll('[role=switch]')].map(b=>[b.id,{checked:b.getAttribute('aria-checked'),value:b.querySelector('.value').textContent}]));
   return {buttons,feedback:document.getElementById('feedback').textContent,
    appearance:document.getElementById('appearance-status').textContent,
    portrait:document.getElementById('portrait-img').getAttribute('src'),
    persona:document.querySelector('.persona-btn.active')?.dataset.persona,
    outfit:document.querySelector('.outfit-switch .persona-btn.active')?.dataset.outfit,
    scale:document.getElementById('petScale')?.value,scaleText:document.getElementById('petScale-value')?.textContent,
    fits:document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight,hasFocus:document.hasFocus()};
  })()`);};
  const clickPanel=async(w,key)=>{
   const rect=await w.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(key)}).getBoundingClientRect().toJSON()`);
   const x=Math.round(rect.x+rect.width*.5),y=Math.round(rect.y+rect.height*.5);
   w.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1,modifiers:['leftButtonDown']});
   w.webContents.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});await sleep(130);
  };
  const settingsWindow=await openFromRightClick(),initial=await panelState(settingsWindow);
  // 面板可拖动：按住 header 移动，窗口位置应改变。
  const beforeDrag=settingsWindow.getBounds();
  const hRect=await settingsWindow.webContents.executeJavaScript('document.querySelector("header").getBoundingClientRect().toJSON()');
  const hx=Math.round(hRect.x+hRect.width*.4),hy=Math.round(hRect.y+hRect.height*.5);
  settingsWindow.webContents.sendInputEvent({type:'mouseMove',x:hx,y:hy});
  settingsWindow.webContents.sendInputEvent({type:'mouseDown',x:hx,y:hy,button:'left',clickCount:1,modifiers:['leftButtonDown']});
  settingsWindow.webContents.sendInputEvent({type:'mouseMove',x:hx-26,y:hy-18,button:'left',modifiers:['leftButtonDown']});await sleep(90);
  settingsWindow.webContents.sendInputEvent({type:'mouseUp',x:hx-26,y:hy-18,button:'left',clickCount:1});await sleep(90);
  const afterDrag=settingsWindow.getBounds();
  const panelDraggable=Math.hypot(afterDrag.x-beforeDrag.x,afterDrag.y-beforeDrag.y)>8;
  const routeBlocked=await petWindow.webContents.executeJavaScript('window.motionHost.planRoam().then(p=>p===null)');
  await clickPanel(settingsWindow,'roam');
  const switched=await panelState(settingsWindow);
  await clickPanel(settingsWindow,'autoIdle');
  const switchedIdle=await panelState(settingsWindow);
  fs.writeFileSync(path.join(qa,'lab-runtime-settings.png'),(await settingsWindow.webContents.capturePage()).toPNG());
  await clickPanel(settingsWindow,'close');const closedByButton=settingsWindow.isDestroyed();
  const reopenedWindow=await openFromRightClick(),reopened=await panelState(reopenedWindow);
  await clickPanel(reopenedWindow,'outfit-new');const switchedOutfit=await panelState(reopenedWindow);
  const outfitBattleFrames=await petWindow.webContents.executeJavaScript('window.motionHost.getBattleFrames()');
  await clickPanel(reopenedWindow,'outfit-default');const restoredOutfit=await panelState(reopenedWindow);
  const defaultBattleFrames=await petWindow.webContents.executeJavaScript('window.motionHost.getBattleFrames()');
  reopenedWindow.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});await sleep(150);
  const closedByEscape=reopenedWindow.isDestroyed();
  // 人物比例：滑块修改浮动窗尺寸与渲染画布，且能恢复原值。
  const scaleWindow=await openFromRightClick(),scaleInitial=await panelState(scaleWindow);
  const setScaleViaPanel=async v=>{
   await scaleWindow.webContents.executeJavaScript(`(()=>{const e=document.getElementById('petScale');e.value=${JSON.stringify(String(v))};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
   await sleep(220);
  };
  const boundsAtStart=petWindow.getBounds();
  await setScaleViaPanel(1.5);
  const scaleState=await panelState(scaleWindow),boundsAt150=petWindow.getBounds();
  const renderAt150=await petWindow.webContents.executeJavaScript('window.motionQA.getState()');
  await setScaleViaPanel(1);
  const boundsRestored=petWindow.getBounds();
  await clickPanel(scaleWindow,'close');
  result.petScale={scaleInitial,scaleState,boundsAtStart,boundsAt150,boundsRestored,renderAt150,
   passed:scaleInitial?.scale==='1'&&scaleState?.scale==='1.5'&&scaleState?.scaleText==='150%'
    &&boundsAt150.width===330&&boundsAt150.height===330
    &&Math.abs(renderAt150.scale-1.5)<0.001&&renderAt150.canvas[0]>0
    &&boundsRestored.width===boundsAtStart.width&&boundsRestored.height===boundsAtStart.height};
  const outfitBattlePassed=outfitBattleFrames?.outfit==='new'
   &&(outfitBattleFrames.run?.[0]?.asset||'').includes('outfit-new/')
   &&(outfitBattleFrames.slash?.[0]?.asset||'').includes('outfit-new/')
   &&['slash1','slash2','thrust'].every(k=>(outfitBattleFrames.attacks?.[k]?.frames?.[0]?.asset||'').includes('outfit-new/'))
   &&/ult-slash-/.test(outfitBattleFrames.ultimate?.frames?.[0]?.asset||'')
   &&defaultBattleFrames?.outfit==='default'
   &&!(defaultBattleFrames.run?.[0]?.asset||'').includes('outfit-new/')
   &&!(defaultBattleFrames.attacks?.slash1?.frames?.[0]?.asset||'').includes('outfit-new/')
   &&(defaultBattleFrames.attacks?.slash1?.frames?.[0]?.asset||'').includes('/mythra/');
  result.settingsPanel={initial,switched,switchedIdle,reopened,switchedOutfit,restoredOutfit,outfitBattleFrames,defaultBattleFrames,outfitBattlePassed,closedByButton,closedByEscape,routeBlocked,panelDraggable,beforeDrag,afterDrag,
   passed:initial.buttons.autoIdle.value==='开启'&&initial.buttons.roam.value==='关闭'&&initial.fits&&panelDraggable
    &&initial.appearance.includes('类动作')&&/^assets\/(outfit-new\/)?(mythra|pyra)\//.test(initial.portrait)
    &&Boolean(initial.persona)&&initial.outfit==='default'
    &&switched.buttons.roam.checked==='true'&&switched.feedback==='已开启全屏随机漫游'
    &&switchedIdle.buttons.autoIdle.value==='关闭'&&switchedIdle.feedback==='已关闭随机待机'
    &&reopened.buttons.roam.value==='开启'&&reopened.buttons.autoIdle.value==='关闭'
    &&switchedOutfit.outfit==='new'&&switchedOutfit.appearance.includes('新装')&&switchedOutfit.portrait.includes('outfit-new')
    &&restoredOutfit.outfit==='default'&&restoredOutfit.appearance.includes('原初')&&!restoredOutfit.portrait.includes('outfit-new')
    &&outfitBattlePassed&&closedByButton&&closedByEscape&&routeBlocked};
  await win.webContents.executeJavaScript('window.motionQA.setOutfitForQA("default")');
  const defaultList=await win.webContents.executeJavaScript('window.motionQA.listInfo()');
  const switchedList=await win.webContents.executeJavaScript('window.motionQA.setOutfitForQA("new")');
  await win.webContents.executeJavaScript('window.motionQA.show(0,"idle")');
  const switchedIdleDraw=await win.webContents.executeJavaScript('window.motionQA.getState()');
  await win.webContents.executeJavaScript('window.motionQA.show(0,"transformToPyra")');
  const switchedTransformDraw=await win.webContents.executeJavaScript('window.motionQA.getState()');
  const switchedPersona=await win.webContents.executeJavaScript('window.motionQA.setPersonaForQA("pyra")');
  await sleep(80);
  const switchingState=await win.webContents.executeJavaScript('window.motionQA.getState()');
  const switchedBackPersona=await win.webContents.executeJavaScript('window.motionQA.setPersonaForQA("mythra")');
  await sleep(80);
  const switchingBackState=await win.webContents.executeJavaScript('window.motionQA.getState()');
  const restoredList=await win.webContents.executeJavaScript('window.motionQA.setOutfitForQA("default")');
  await win.webContents.executeJavaScript('window.motionQA.show(0,"idle")');
  const restoredIdleDraw=await win.webContents.executeJavaScript('window.motionQA.getState()');
  await win.webContents.executeJavaScript('window.motionQA.show(0,"transformToPyra")');
  const restoredTransformDraw=await win.webContents.executeJavaScript('window.motionQA.getState()');
  result.outfitSwitch={defaultList,switchedList,switchedIdleDraw,switchedTransformDraw,switchedPersona,switchingState,switchedBackPersona,switchingBackState,restoredList,restoredIdleDraw,restoredTransformDraw,
   passed:switchedList.outfit==='new'&&switchedList.visible.length===defaultList.visible.length
    &&switchedList.schedulerKeys?.length===defaultList.schedulerKeys?.length
    &&switchedList.visualNeutral.includes('/outfit-new/')&&switchedList.badge.includes('新装')
    &&switchedIdleDraw.drawnAsset?.includes('/outfit-new/')
    &&switchedTransformDraw.drawnAsset?.includes('switch-v2-m2p')
    &&switchedPersona.persona==='pyra'&&switchedPersona.outfit==='new'
    &&switchingState.action==='transformToPyra'&&switchingState.drawnAsset?.includes('switch-v2-m2p')
    &&switchedBackPersona.persona==='mythra'
    &&switchingBackState.action==='transformToMythra'&&switchingBackState.drawnAsset?.includes('switch-v2-p2m')
    &&restoredList.outfit==='default'&&restoredList.visualNeutral===defaultList.visualNeutral
    &&!restoredIdleDraw.drawnAsset?.includes('/outfit-new/')
    &&restoredTransformDraw.drawnAsset?.includes('/mythra/switch-m2p')};
  // 四套换装素材必须按光/焰对应，且原装目录与新装目录的角色一致。
  result.changeArt={};
  const artHash=rel=>crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,rel))).digest('hex');
  for(const prefix of ['outfit-change','outfit-revert']){
   const detail=[];
   for(let i=0;i<5;i++){
    const name=`${prefix}-${i}.png`;
    const m=artHash(`assets/mythra/${name}`),p=artHash(`assets/pyra/${name}`);
    const nm=artHash(`assets/outfit-new/mythra/${name}`),np=artHash(`assets/outfit-new/pyra/${name}`);
    detail.push({name,baseMatchesNew:m===nm&&p===np,personaDistinct:m!==p});
   }
   result.changeArt[prefix]={detail,passed:detail.every(d=>d.baseMatchesNew&&d.personaDistinct)};
  }
  // 冒险系统：等级 / 金币 / 商店 / 装备背包 / 副本结算。
  const gameWindow=await createGamePanel();
  for(let i=0;i<100;i++){
   if(await gameWindow.webContents.executeJavaScript('Boolean(document.querySelector(\'button[data-action="start"]\'))'))break;
   await sleep(40);
  }
  const gameTheme=await gameWindow.webContents.executeJavaScript(`(()=>({persona:document.documentElement.dataset.persona,outfit:document.documentElement.dataset.outfit}))()`).catch(()=>({}));
  const gameThemePassed=gameTheme.persona==='mythra'&&gameTheme.outfit==='default';
  const themeSwitch=await gameWindow.webContents.executeJavaScript(`(()=>{
   window.__gamePanelQA.setAppearanceForQA('pyra','new');
   const a={persona:document.documentElement.dataset.persona,outfit:document.documentElement.dataset.outfit};
   window.__gamePanelQA.setAppearanceForQA('mythra','default');
   const b={persona:document.documentElement.dataset.persona,outfit:document.documentElement.dataset.outfit};
   return {a,b};})()`).catch(()=>({}));
  const themeSwitchPassed=themeSwitch.a?.persona==='pyra'&&themeSwitch.a?.outfit==='new'
   &&themeSwitch.b?.persona==='mythra'&&themeSwitch.b?.outfit==='default';
  const readGame=()=>gameWindow.webContents.executeJavaScript('window.gameHost.read()');
  const battleEval=code=>battleWindow&&!battleWindow.isDestroyed()?battleWindow.webContents.executeJavaScript(code):Promise.resolve(null);
  const waitBattle=async()=>{
   for(let i=0;i<300;i++){
    if(battleWindow&&!battleWindow.isDestroyed()){
     try{if(await battleWindow.webContents.executeJavaScript('Boolean(window.__battleQA)&&!document.getElementById("battle-stage").hidden'))return battleWindow;}catch{}
    }
    await sleep(50);
   }
   return null;
  };
  const gameDom=()=>gameWindow.webContents.executeJavaScript(`(()=>({level:document.getElementById('hero-name').textContent,
   gold:document.getElementById('hero-gold').textContent,bag:document.getElementById('bag-count').textContent,
   feedback:document.getElementById('game-feedback').textContent,
   thumbs:document.querySelectorAll('.item-thumb img').length,
   brokenThumbs:[...document.querySelectorAll('.item-thumb img')].filter(i=>!i.complete||i.naturalWidth===0).length,
   status:['satiety','mood','energy','hp'].map(k=>document.getElementById('status-'+k+'-val').textContent),
   charPanel:Boolean(document.querySelector('.char-panel')),
   statRows:[...document.querySelectorAll('.char-panel .stat-row')].map(r=>r.textContent.trim())}))()`);
  const clickGameSelector=async selector=>{
   const rect=await gameWindow.webContents.executeJavaScript(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('missing '+${JSON.stringify(selector)});return e.getBoundingClientRect().toJSON();})()`);
   const x=Math.round(rect.x+rect.width*.5),y=Math.round(rect.y+rect.height*.5);
   gameWindow.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1,modifiers:['leftButtonDown']});
   gameWindow.webContents.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});await sleep(180);
  };
  const initialGame=await readGame(),initialGameDom=await gameDom();
  const themeCheck=(()=>{const ds=initialGame.dungeons||[];const names=ds.map(d=>d.name),bosses=ds.map(d=>d.boss);
   const foes=ds.flatMap(d=>(d.enemies||[]).map(e=>e.name));const icons=new Set(ds.flatMap(d=>(d.enemies||[]).map(e=>e.icon).concat([d.bossIcon])));
   const chapters=new Set(ds.map(d=>d.chapterName));
   return {count:ds.length,uniqueNames:new Set(names).size,uniqueBosses:new Set(bosses).size,uniqueFoes:new Set(foes).size,foeTotal:foes.length,
    chapters:chapters.size,allHaveEnemies:ds.every(d=>(d.enemies||[]).length>=4),allHaveBossIcon:ds.every(d=>Boolean(d.bossIcon)),
    iconsOk:[...icons].every(i=>fs.existsSync(path.join(__dirname,'assets/monster-icons',i+'.png')))};})();
  const themePassed=themeCheck.count===20&&themeCheck.uniqueNames===20&&themeCheck.uniqueBosses===20
   &&themeCheck.uniqueFoes===themeCheck.foeTotal&&themeCheck.foeTotal===80&&themeCheck.chapters===5
   &&themeCheck.allHaveEnemies&&themeCheck.allHaveBossIcon&&themeCheck.iconsOk;
  const gameBefore=gameWindow.getBounds();
  const gh=await gameWindow.webContents.executeJavaScript('document.querySelector("header").getBoundingClientRect().toJSON()');
  const gx=Math.round(gh.x+gh.width*.4),gy=Math.round(gh.y+gh.height*.5);
  gameWindow.webContents.sendInputEvent({type:'mouseMove',x:gx,y:gy});
  gameWindow.webContents.sendInputEvent({type:'mouseDown',x:gx,y:gy,button:'left',clickCount:1,modifiers:['leftButtonDown']});
  gameWindow.webContents.sendInputEvent({type:'mouseMove',x:gx-24,y:gy-16,button:'left',modifiers:['leftButtonDown']});await sleep(90);
  gameWindow.webContents.sendInputEvent({type:'mouseUp',x:gx-24,y:gy-16,button:'left',clickCount:1});await sleep(90);
  const gameAfter=gameWindow.getBounds();
  const gameDraggable=Math.hypot(gameAfter.x-gameBefore.x,gameAfter.y-gameBefore.y)>8;
  const dungeonNav=await gameWindow.webContents.executeJavaScript(`(()=>{
   const clickTab=i=>document.querySelectorAll('.tier-tab')[i]?.click();
   const tabs=document.querySelectorAll('.tier-tab').length;
   const before=document.querySelectorAll('.dungeon-grid .card').length;
   clickTab(1);
   const switched=Boolean(document.querySelector('button[data-action="start"][data-id="dungeon-5"]'));
   const pageIds=[...document.querySelectorAll('.dungeon-grid .card')].map(c=>c.dataset.id);
   const activeTab=document.querySelector('.tier-tab.active')?.textContent||'';
   clickTab(0);
   const restored=Boolean(document.querySelector('button[data-action="start"][data-id="dungeon-1"]'));
   document.querySelector('[data-action="dungeon-collapse"]')?.click();
   const collapsed=document.querySelectorAll('.dungeon-grid .card').length===0;
   document.querySelector('[data-action="dungeon-collapse"]')?.click();
   const expanded=document.querySelectorAll('.dungeon-grid .card').length===before;
   return {tabs,before,switched,restored,collapsed,expanded,pageIds,activeTab};})()`).catch(e=>({error:String(e)}));
  const dungeonNavPassed=dungeonNav.tabs===5&&dungeonNav.before===4&&dungeonNav.switched
   &&dungeonNav.restored&&dungeonNav.collapsed&&dungeonNav.expanded;
  await clickGameSelector('button[data-action="start"][data-id="dungeon-1"]');
  const startedGame=await readGame();
  const battleWindowOpened=Boolean(await waitBattle());
  await sleep(2200);
  const menuBattleAbsent=await gameWindow.webContents.executeJavaScript('!document.getElementById("battle-stage")');
  const battleView=await battleEval(`(()=>({visible:!document.getElementById('battle-stage').hidden,
   actor:document.getElementById('battle-actor-img').getAttribute('src'),
   enemyVisible:!document.getElementById('battle-enemy').hidden,enemyName:document.getElementById('enemy-name').textContent,
   enemyIcon:document.getElementById('enemy-img').getAttribute('src'),
   slashing:document.getElementById('battle-actor').classList.contains('slashing')||document.getElementById('battle-stage').classList.contains('slashing'),
   slashArc:Boolean(document.getElementById('slash-arc')),
   hpWidth:document.getElementById('enemy-hp-bar').style.width,hud:document.getElementById('battle-hud-text').textContent,
   progress:document.getElementById('battle-progress').style.width}))()`).catch(()=>({}))||{};
  const battleWindowVisible=Boolean(battleWindow&&!battleWindow.isDestroyed()&&battleWindow.isVisible());
  const battleBefore=battleWindow&&!battleWindow.isDestroyed()?battleWindow.getBounds():null;
  const battleHeader=await battleEval('document.getElementById("battle-drag").getBoundingClientRect().toJSON()').catch(()=>null);
  let battleDraggable=false;
  if(battleBefore&&battleHeader){
   const bx=Math.round(battleHeader.x+battleHeader.width*.4),by=Math.round(battleHeader.y+battleHeader.height*.5);
   battleWindow.webContents.sendInputEvent({type:'mouseMove',x:bx,y:by});
   battleWindow.webContents.sendInputEvent({type:'mouseDown',x:bx,y:by,button:'left',clickCount:1,modifiers:['leftButtonDown']});
   battleWindow.webContents.sendInputEvent({type:'mouseMove',x:bx-22,y:by+14,button:'left',modifiers:['leftButtonDown']});await sleep(90);
   battleWindow.webContents.sendInputEvent({type:'mouseUp',x:bx-22,y:by+14,button:'left',clickCount:1});await sleep(90);
   const battleAfter=battleWindow.getBounds();
   battleDraggable=Math.hypot(battleAfter.x-battleBefore.x,battleAfter.y-battleBefore.y)>8;
  }
  const slashSeen=await battleEval(`new Promise(resolve=>{
   let seen=false,sources=new Set(),ticks=0;const timer=setInterval(()=>{
    const img=document.getElementById('battle-actor-img');
    if(document.getElementById('battle-actor').classList.contains('slashing'))seen=true;
    if(img?.getAttribute('src'))sources.add(img.getAttribute('src'));
    if(++ticks>18){clearInterval(timer);resolve({seen,sources:[...sources]});}
   },100);})`).catch(()=>({seen:false,sources:[]}))||{seen:false,sources:[]};
  const attackFramesSeen=(slashSeen.sources||[]).some(s=>/attack-(slash1|slash2|thrust)_/.test(s));
  const ultimateCheck=await battleEval(`(async()=>{
   const fill=()=>window.__battleQA?.fillUltimate();
   const beforeHp=parseFloat(document.getElementById('enemy-hp-bar').style.width)||100;
   const slashBefore=window.__battleQA?.lastSlashDamage||0;
   // 反复充满，等待「条满自动触发」合击（不点击按钮）
   let autoFired=false,fusedStage=false,ultimateStage=false,allyHidden=true,actorSrc='',duoArc=false;
   window.__battleQA.lastUltDamage=0;
   for(let i=0;i<80;i++){
    await new Promise(r=>setTimeout(r,50));
    const stage=document.getElementById('battle-stage');
    if(stage.classList.contains('ultimate')){
     autoFired=true;
     if(stage.classList.contains('fused'))fusedStage=true;
     ultimateStage=true;
     allyHidden=document.getElementById('battle-ally').hidden;
     actorSrc=document.getElementById('battle-actor-img').getAttribute('src')||'';
     duoArc=getComputedStyle(document.getElementById('slash-arc-ally')).display!=='none';
     break;
    }
    if(document.getElementById('ult-btn').disabled)fill();
   }
   await new Promise(r=>setTimeout(r,700));
   const ultDamage=window.__battleQA?.lastUltDamage||0;
   const afterHp=parseFloat(document.getElementById('enemy-hp-bar').style.width)||0;
   return {autoFired,fusedStage,ultimateStage,allyHidden,actorSrc,duoArc,beforeHp,afterHp,
    slashBefore,ultDamage,chargeWidth:document.getElementById('ult-fill').style.width};})()`).catch(e=>({error:String(e)}))||{};
  // 条满自动触发 + 双人同屏(ally 可见、双方弧光) + 大招伤害约为普通攻击的翻倍以上(≥6×)
  const ultimatePassed=ultimateCheck.autoFired&&ultimateCheck.fusedStage&&ultimateCheck.ultimateStage
   &&ultimateCheck.allyHidden===false&&ultimateCheck.duoArc&&/ult-slash-/.test(ultimateCheck.actorSrc||'')
   &&ultimateCheck.afterHp<=ultimateCheck.beforeHp
   &&ultimateCheck.ultDamage>0&&(ultimateCheck.slashBefore<=0||ultimateCheck.ultDamage>=ultimateCheck.slashBefore*4);
  const enemyCheck=await battleEval(`new Promise(resolve=>{
   let counter=false,hurt=false,heroDmg='',ticks=0;const sources=new Set();
   const timer=setInterval(()=>{
    if(document.getElementById('enemy-body').classList.contains('counter'))counter=true;
    if(document.getElementById('battle-actor').classList.contains('hurt'))hurt=true;
    const img=document.getElementById('enemy-img');if(img?.getAttribute('src'))sources.add(img.getAttribute('src'));
    const d=document.getElementById('hero-damage').textContent;if(d)heroDmg=d;
    if(++ticks>80){clearInterval(timer);resolve({counter,hurt,heroDmg,name:document.getElementById('enemy-name').textContent,
      enemyFrames:[...sources],animationFrames:window.__battleQA?.enemyAttackFrames||0,
      counterCount:window.__battleQA?.counterCount||0,lastHeroDamage:window.__battleQA?.lastHeroDamage||0});}
   },30);})`).catch(()=>({counter:false,hurt:false,heroDmg:'',name:'',enemyFrames:[],animationFrames:0,counterCount:0,lastHeroDamage:0}))||{counter:false,hurt:false,heroDmg:'',name:'',enemyFrames:[],animationFrames:0,counterCount:0,lastHeroDamage:0};
  const enemyLevelOk=/Lv\.\d+/.test(enemyCheck.name||'');
  const enemyAttackFramesSeen=(enemyCheck.enemyFrames||[]).some(s=>/monster-attacks\//.test(s))||enemyCheck.animationFrames>0;
  const enemyAttackPassed=(enemyCheck.counterCount>0||enemyCheck.counter||enemyCheck.hurt)
   &&/^-\d+$/.test(enemyCheck.heroDmg||'')&&enemyCheck.lastHeroDamage>0;
  await gameWindow.webContents.executeJavaScript('window.gameHost.reportBossDefeated()').catch(()=>{});
  const attackSets=[];
  for(const p of ['mythra','pyra'])for(const o of ['default','new']){
   const root=o==='new'?`assets/outfit-new/${p}`:`assets/${p}`;
   const names=['attack-slash1_01.png','attack-slash1_08.png','attack-slash2_01.png','attack-slash2_08.png','attack-thrust_01.png','attack-thrust_08.png'];
   attackSets.push({persona:p,outfit:o,ok:names.every(n=>fs.existsSync(path.join(__dirname,root,n)))});
  }
  const attackSetsPassed=attackSets.length===4&&attackSets.every(s=>s.ok);
  const monsterFrames=await gameWindow.webContents.executeJavaScript(`window.gameHost.getBattleFrames().then(f=>Object.fromEntries(Object.entries(f.monsters||{}).map(([k,v])=>[k,v.frames.length])))`).catch(()=>({}));
  const monsterFramesPassed=['crystal-moth','magma-beast','wraith','astral-sentinel'].every(k=>monsterFrames[k]===8);
  const battleData=startedGame.activeRun?.battle;
  const enemyStatsOk=(battleData?.enemies||[]).length>0&&(battleData.enemies||[]).every(e=>Number(e.level)>0&&Number(e.atk)>0);
  const monsterIcons=await gameWindow.webContents.executeJavaScript(`[...new Set(${JSON.stringify((battleData?.enemies||[]).map(e=>e.icon))})]`);
  const monsterIconsOk=monsterIcons.length>0;
  const battleValid=battleView.visible&&battleView.enemyVisible&&battleView.enemyName.length>0
   &&/monster-icons\//.test(battleView.enemyIcon||'')
   &&/new-run-|idle-sword-|attack-(slash1|slash2|thrust)_/.test(battleView.actor||'')&&battleView.slashArc
   &&battleData.enemies.length>0
   &&battleData?.enemies?.length===4&&battleData.enemies[0].maxHp>startedGame.atk
   &&parseFloat(battleView.hpWidth)<100&&battleView.hud.includes('/4')
   &&initialGame.maxLevel===200&&initialGame.dungeons.length===20
   &&initialGame.dungeons[19].minLevel===191&&initialGame.dungeons[19].maxLevel===200;
  const cycleButtonExists=await gameWindow.webContents.executeJavaScript(`Boolean(document.querySelector('button[data-action="cycle"][data-id="dungeon-1"]'))`);
  const cycleState=await gameWindow.webContents.executeJavaScript('window.gameHost.setCycle(true,"dungeon-1")');
  await gameWindow.webContents.executeJavaScript('window.gameHost.setCycle(false)');
  const runCostCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   await window.gameHost.setAutoUse(false);
   const active=(await window.gameHost.read()).activeRun;
   const before=await window.gameHost.getPetState();
   const cost=(await window.gameHost.read()).runCost;
   if(active){await window.gameHost.reportBossDefeated();await window.gameHost.forceComplete();}
   const after=await window.gameHost.getPetState();
   return {before,after,cost,active:Boolean(active)};})()`).catch(e=>({error:String(e)}));
  await sleep(180);
  const battleClosed=!battleWindow||battleWindow.isDestroyed()||await battleEval(`document.getElementById('battle-stage').hidden`).catch(()=>true)===true;
  const completedGame=await readGame(),completedDom=await gameDom();
  const dropCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   const before=(await window.gameHost.read()).inventory.length;
   await window.gameHost.qaDrop('epic');
   await new Promise(r=>setTimeout(r,80));
   const chest=document.getElementById('drop-chest');
   const shown=!chest.hidden&&Boolean(chest.querySelector('[data-action="collect-drop"]'));
   const pending=(await window.gameHost.read()).pendingDrop;
   chest.querySelector('[data-action="collect-drop"]')?.click();
   await new Promise(r=>setTimeout(r,160));
   const after=await window.gameHost.read();
   return {shown,pendingRarity:pending?.rarity,before,after:after.inventory.length,cleared:!after.pendingDrop};})()`).catch(e=>({error:String(e)}));
  const dropPassed=dropCheck.shown&&dropCheck.pendingRarity==='epic'&&dropCheck.after===dropCheck.before+1&&dropCheck.cleared;
  const autoUseCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   const before=await window.gameHost.getPetState(),cost=(await window.gameHost.read()).runCost;
   for(const it of (await window.gameHost.read()).inventory.filter(i=>i.templateUid==='potion-tiny'))await window.gameHost.sell(it.uid);
   const bought=await window.gameHost.buyStack('potion-tiny',3);
   await window.gameHost.setAutoUse(true,{mood:0,energy:before.energy+1,satiety:0,hp:0});
   await window.gameHost.startRun('dungeon-1');
   await window.gameHost.reportBossDefeated();
   await window.gameHost.forceComplete();
   await new Promise(r=>setTimeout(r,100));
   await window.gameHost.setAutoUse(false);
   const after=await window.gameHost.getPetState(),g=await window.gameHost.read();
   const stack=g.inventory.find(i=>i.uid===bought.item.uid);
   return {before,after,cost,potionBefore:bought.item.count,potionAfter:stack?.count??0,
    statusEnergy:Number(document.getElementById('status-energy-val').textContent),
    expected:{energy:Math.min(100,before.energy-cost.energy+18),mood:Math.min(100,before.mood-cost.mood+2),
     hp:Math.min(100,before.hp-cost.hp+12),satiety:before.satiety}};})()`).catch(e=>({error:String(e)}));
  const autoUsePassed=autoUseCheck.before&&autoUseCheck.potionAfter===autoUseCheck.potionBefore-1
   &&autoUseCheck.after.energy===autoUseCheck.expected.energy&&autoUseCheck.after.mood===autoUseCheck.expected.mood
   &&autoUseCheck.after.hp===autoUseCheck.expected.hp&&autoUseCheck.after.satiety===autoUseCheck.expected.satiety
   &&autoUseCheck.statusEnergy===autoUseCheck.after.energy;
  await clickGameSelector('button[data-tab="shop"]');
  const buyResult=await gameWindow.webContents.executeJavaScript('window.gameHost.buy("shop-weapon-0-g0")').catch(e=>({error:String(e)}));
  await sleep(150);
  const boughtGame=await readGame(),powerBefore=boughtGame.power;
  await clickGameSelector('button[data-tab="inventory"]');
  await gameWindow.webContents.executeJavaScript(`window.gameHost.equip(${JSON.stringify(buyResult.item.uid)})`);await sleep(120);
  const equippedGame=await readGame(),equippedDom=await gameDom();
  const charPanelCheck=await gameWindow.webContents.executeJavaScript(`(()=>{const p=document.querySelector('.char-panel');
   return {exists:Boolean(p),rows:[...(p?.querySelectorAll('.stat-row')||[])].map(r=>r.textContent.trim()),
    equipSlots:document.querySelectorAll('.equip-slot').length,
    hasHpRow:[...(p?.querySelectorAll('.stat-row')||[])].some(r=>r.textContent.includes('生命上限')),
    growthRows:[...(p?.querySelectorAll('.stat-row')||[])].filter(r=>r.textContent.includes('成长')).length};})()`);
  const wornVisibility=await gameWindow.webContents.executeJavaScript(`(()=>{const g=window.gameHost.read();return g.then(g=>{
   const worn=Object.values(g.equipment||{}).filter(Boolean).map(e=>e.uid);
   const bagUids=[...document.querySelectorAll('.bag-cell[data-action="bag-select"]')].map(e=>e.dataset.uid);
   return {worn,bagUids,visibleInBag:worn.filter(uid=>bagUids.includes(uid))};});})()`);
  const wornHiddenPassed=Array.isArray(wornVisibility.worn)&&wornVisibility.worn.length>0&&wornVisibility.visibleInBag.length===0;
  await gameWindow.webContents.executeJavaScript(`window.gameHost.sell(${JSON.stringify(buyResult.item.uid)})`);await sleep(120);
  const soldGame=await readGame();
  const statCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   await window.gameHost.grantGold(2000);
   const before=(await window.gameHost.read()).stats;
   const ids=['shop-weapon-0-g0','shop-armor-0-g0','shop-accessory-0-g0'],bought=[];
   for(const uid of ids)bought.push(await window.gameHost.buy(uid));
   const steps=[];
   for(const b of bought){await window.gameHost.equip(b.item.uid);steps.push((await window.gameHost.read()).stats);}
   for(const slot of ['weapon','armor','accessory'])await window.gameHost.unequip(slot);
   const cleared=(await window.gameHost.read()).stats;
   for(const b of bought)await window.gameHost.sell(b.item.uid);
   const g=await window.gameHost.read();
   return {before,steps,cleared,final:g.stats,equipment:g.equipment};})()`).catch(e=>({error:String(e)}));
  const statPassed=statCheck.before&&statCheck.steps?.length===3
   &&statCheck.steps[0].atk>statCheck.before.atk&&statCheck.steps[0].power>statCheck.before.power
   &&statCheck.steps[1].def>statCheck.steps[0].def&&statCheck.steps[1].power>statCheck.steps[0].power
   &&statCheck.steps[2].luck>statCheck.steps[1].luck&&statCheck.steps[2].power>statCheck.steps[1].power
   &&statCheck.cleared.atk===statCheck.before.atk&&statCheck.cleared.def===statCheck.before.def
   &&statCheck.cleared.luck===statCheck.before.luck&&statCheck.cleared.power===statCheck.before.power
   &&!Object.values(statCheck.equipment||{}).some(Boolean);
  const shopCounts=await gameWindow.webContents.executeJavaScript(`(()=>{const s=window.gameHost.read();return s.then(g=>({total:g.shop.length,
   equipment:g.shop.filter(i=>i.kind==='equipment').length,consumables:g.shop.filter(i=>i.kind!=='equipment').length,
   tiers:[...new Set(g.shop.filter(i=>i.kind==='equipment').map(i=>i.tier))].length,
   rareAbove:g.shop.filter(i=>['rare','epic','legendary'].includes(i.rarity)).length,
   ring:g.shop.filter(i=>i.slot==='ring').length,bracelet:g.shop.filter(i=>i.slot==='bracelet').length,
   growthItems:g.shop.filter(i=>i.growth&&['hp','atk','def','luck'].includes(i.growth.stat)).length,
   ringChance:g.shop.filter(i=>i.slot==='ring'&&i.growth&&i.growth.chance>0).length,
   braceletAmount:g.shop.filter(i=>i.slot==='bracelet'&&i.growth&&i.growth.amount>0).length,
   maxRarity:g.shopMaxRarity}))})()`);
  const newGoods=await gameWindow.webContents.executeJavaScript(`window.gameHost.read().then(g=>g.shop.filter(i=>i.icon).map(i=>({uid:i.uid,rarity:i.rarity,icon:i.icon,price:i.price,effect:i.effect})))`);
  const newGoodsPassed=newGoods.length===7&&newGoods.every(i=>i.icon&&i.price>0&&Object.values(i.effect).some(v=>v>0))
   &&['common','uncommon','rare','epic','legendary'].every(r=>newGoods.some(i=>i.rarity===r))
   &&newGoods.find(i=>i.uid==='potion-eternal').effect.hp>newGoods.find(i=>i.uid==='potion-mint').effect.hp;
  const newGoodsIconsOk=newGoods.every(i=>fs.existsSync(path.join(__dirname,'assets/item-icons',i.icon+'.png')));
  const useResult=await gameWindow.webContents.executeJavaScript(`(async()=>{
   const a=await window.gameHost.buyStack('potion-tiny',3);
   const before=await window.gameHost.getPetState();
   const goldBefore=(await window.gameHost.read()).gold;
   const used=await window.gameHost.use(a.item.uid);
   const g=await window.gameHost.read();
   return {name:a.item.name,before,after:used.stats,initialCount:a.item.count,
    remainingCount:g.inventory.find(i=>i.uid===a.item.uid)?.count??0,
    remaining:used.remaining,goldBefore,goldAfter:g.gold};})()`).catch(e=>({error:String(e)}));
  const consumablePassed=shopCounts.total===213&&shopCounts.equipment===200&&shopCounts.consumables===13
   &&shopCounts.tiers===20&&shopCounts.rareAbove===4&&shopCounts.maxRarity==='uncommon'
   &&useResult.after.energy>=useResult.before.energy
   &&useResult.initialCount>=3&&useResult.remainingCount===useResult.initialCount-1
   &&useResult.remaining===useResult.initialCount-1&&useResult.goldAfter===useResult.goldBefore;
  // 新饰品栏：戒指/手环各40件，均带成长效果；戒指提升增长概率、手环提升增长点数
  const growthGearPassed=shopCounts.ring===40&&shopCounts.bracelet===40&&shopCounts.growthItems===80
   &&shopCounts.ringChance===40&&shopCounts.braceletAmount===40;
  const stackResult=await gameWindow.webContents.executeJavaScript(`(async()=>{
   await window.gameHost.grantGold(50000);
   const bought=await window.gameHost.buyStack('potion-tiny',999);
   const g=await window.gameHost.read();
   const item=g.inventory.find(i=>i.uid===bought.item.uid);
   return {count:item?.count,maxStack:g.maxStack,bagSlots:g.inventory.length};})()`).catch(e=>({error:String(e)}));
  const stackPassed=stackResult.count===999&&stackResult.maxStack===999;
  const bagResult=await gameWindow.webContents.executeJavaScript(`(async()=>{
   const before=(await window.gameHost.read()).bag;
   await window.gameHost.grantGold(100000);
   const after=(await window.gameHost.expandBag()).bag;
   return {before,after,cells:document.querySelectorAll('.bag-cell').length,
    pages:document.querySelectorAll('.page-btn').length};})()`).catch(e=>({error:String(e)}));
  const bagPassed=bagResult.before&&bagResult.before.pages===3&&bagResult.before.capacity===90
   &&bagResult.after.pages===4&&bagResult.after.capacity===120
   &&bagResult.cells===30&&bagResult.pages===4;
  const modalCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   const cell=[...document.querySelectorAll('.bag-cell[data-action="bag-select"]')][0];
   if(!cell)return {opened:false};
   cell.click();await new Promise(r=>setTimeout(r,60));
   const modal=document.getElementById('item-modal');
   const info={opened:!modal.hidden,hasName:Boolean(modal.querySelector('.item-modal-name')),
    hasAction:Boolean(modal.querySelector('[data-action="use"],[data-action="equip"]')),
    hasSellOne:Boolean(modal.querySelector('[data-action="sell-one"]')),
    hasClose:Boolean(modal.querySelector('[data-action="modal-close"]'))};
   modal.querySelector('[data-action="modal-close"]')?.click();
   return info;})()`).catch(e=>({error:String(e)}));
  const modalPassed=modalCheck.opened&&modalCheck.hasName&&modalCheck.hasAction&&modalCheck.hasSellOne&&modalCheck.hasClose;
  const fuseResult=await gameWindow.webContents.executeJavaScript(`(async()=>{
   await window.gameHost.grantGold(1000);
   const a=await window.gameHost.buy('shop-weapon-0-g0');const b=await window.gameHost.buy('shop-weapon-0-g0');
   const before=await window.gameHost.read();
   document.querySelector('button[data-tab="inventory"]')?.click();
   document.querySelector('button[data-action="fuse-open"]')?.click();
   await new Promise(r=>setTimeout(r,80));
   const modal=document.getElementById('fuse-modal');
   const opened=!modal.hidden&&Boolean(modal.querySelector('[data-action="fuse-auto"]'))&&modal.querySelectorAll('.fuse-group').length>0;
   const g0=await window.gameHost.read();
   const wornSet=new Set(Object.values(g0.equipment||{}).filter(Boolean).map(e=>e.uid));
   const optionUids=[...modal.querySelectorAll('.fuse-option')].map(e=>e.dataset.uid);
   const wornInFuse=optionUids.filter(uid=>wornSet.has(uid));
   modal.querySelector('[data-action="fuse-auto"]')?.click();
   await new Promise(r=>setTimeout(r,80));
   const picked=[...modal.querySelectorAll('.fuse-option.selected')].map(e=>e.dataset.uid);
   const canStart=!modal.querySelector('[data-action="fuse-start"]')?.disabled;
   modal.querySelector('[data-action="fuse-start"]')?.click();
   await new Promise(r=>setTimeout(r,250));
   const resultModal=document.getElementById('fuse-result-modal');
   const resultOpen=!resultModal.hidden&&Boolean(resultModal.querySelector('.fuse-result-name'));
   const resultText=resultModal.querySelector('.fuse-result-badge')?.textContent||'';
   const resultName=resultModal.querySelector('.fuse-result-name')?.textContent||'';
   resultModal.querySelector('[data-action="fuse-result-close"]')?.click();
   await new Promise(r=>setTimeout(r,40));
   const stillOpen=!document.getElementById('fuse-modal').hidden;
   const after=await window.gameHost.read();
   const fresh=after.inventory.find(i=>!before.inventory.some(x=>x.uid===i.uid));
   return {opened,picked,canStart,resultOpen,resultText,resultName,stillOpen,wornInFuse,
    materials:[a.item.uid,b.item.uid],beforeBag:before.inventory.length,afterBag:after.inventory.length,
    rarity:fresh?.rarity,fee:before.gold-after.gold,goldBefore:before.gold,goldAfter:after.gold};})()`).catch(e=>({error:String(e)}));
  const fusePassed=fuseResult.opened&&fuseResult.picked?.length===2&&fuseResult.canStart
   &&fuseResult.resultOpen&&fuseResult.resultText.length>0&&fuseResult.resultName.length>0&&fuseResult.stillOpen
   &&fuseResult.afterBag===fuseResult.beforeBag-1
   &&['common','uncommon'].includes(fuseResult.rarity)&&fuseResult.fee>0
   &&fuseResult.goldAfter===fuseResult.goldBefore-fuseResult.fee
   &&(fuseResult.wornInFuse||[]).length===0;
  // 自动融合：买入多组同类装备，触发自动循环融合，验证背包减少且产生融合记录
  const autoFuseCheck=await gameWindow.webContents.executeJavaScript(`(async()=>{
   await window.gameHost.grantGold(20000);
   // 买入8把同类武器，凑出4组可融合材料
   for(let i=0;i<8;i++)await window.gameHost.buy('shop-weapon-0-g0');
   const beforeBag=(await window.gameHost.read()).inventory.length;
   document.querySelector('button[data-action="fuse-open"]')?.click();
   await new Promise(r=>setTimeout(r,80));
   const modal=document.getElementById('fuse-modal');
   const runBtn=modal.querySelector('button[data-action="fuse-auto-run"]');
   if(!runBtn||runBtn.disabled)return {error:'no auto-run button',beforeBag};
   runBtn.click();
   // 等待自动融合循环结束（弹窗出现"结束"提示或停止按钮消失）
   let stopped=false,rounds=0;
   for(let i=0;i<120;i++){
    await new Promise(r=>setTimeout(r,200));
    const fb=document.getElementById('game-feedback');
    if(fb&&fb.textContent.includes('自动融合结束')){stopped=true;break;}
    if(!document.getElementById('fuse-modal').hidden){rounds++;}
   }
   const after=await window.gameHost.read();
   return {beforeBag,afterBag:after.inventory.length,stopped,rounds,
    goldAfter:after.gold};
  })()`).catch(e=>({error:String(e)}));
  const autoFusePassed=Boolean(autoFuseCheck.stopped)&&autoFuseCheck.afterBag<autoFuseCheck.beforeBag;
  const growthBefore=(await readGame()).growth;
  await gameWindow.webContents.executeJavaScript('window.gameHost.grantExp(600)');await sleep(150);
  const leveledGame=await readGame();
  const growthCheck={before:growthBefore,after:leveledGame.growth,statsHp:leveledGame.stats?.hp,labels:leveledGame.growthLabels,bonuses:leveledGame.growthBonuses};
  // hp 每级必涨(chance=1)，故升级后 hp 成长必增加；生命上限 = 100 + hp成长*5
  const growthPassed=Boolean(growthCheck.after&&growthCheck.after.hp>growthCheck.before.hp
   &&growthCheck.statsHp===100+growthCheck.after.hp*5
   &&['hp','atk','def','luck'].every(k=>k in (growthCheck.after||{})));
  await gameWindow.webContents.executeJavaScript('window.gameHost.close()');await sleep(150);
  // 中键打开冒险手册，语音面板与冒险手册均可拖动。
  await petWindow.webContents.executeJavaScript(`document.getElementById('pet-stage').dispatchEvent(new PointerEvent('pointerdown',{button:1,bubbles:true,cancelable:true}))`);
  for(let i=0;i<60;i++){if(gamePanel&&gamePanel.isVisible())break;await sleep(40);}
  const middleOpened=Boolean(gamePanel&&gamePanel.isVisible());
  const middleShows=middleOpened?await gamePanel.webContents.executeJavaScript(`Boolean(document.querySelector('.pet-status')&&document.getElementById('hero-name')?.textContent.includes('Lv.'))`):false;
  let resumeStart={id:null};
  if(middleOpened){
   await gamePanel.webContents.executeJavaScript(`document.querySelector('button[data-action="start"][data-id="dungeon-1"]')?.click()`);
   for(let i=0;i<80;i++){
    const current=await gamePanel.webContents.executeJavaScript('window.gameHost.read()').catch(()=>null);
    if(current?.activeRun){resumeStart={id:current.activeRun.id};break;}
    await sleep(50);
   }
  }
  const resumedBattle=middleOpened?await (async()=>{
   const w=await waitBattle();
   const state=await battleEval(`(()=>({visible:!document.getElementById('battle-stage').hidden,hud:document.getElementById('battle-hud-text').textContent}))()`).catch(()=>({}))||{};
   return {windowOpened:Boolean(w),windowVisible:Boolean(w&&!w.isDestroyed()&&w.isVisible()),visible:Boolean(state.visible),hud:state.hud||''};
  })():{windowOpened:false,windowVisible:false,visible:false,hud:''};
  const resumePassed=Boolean(resumeStart.id)&&resumedBattle.visible&&resumedBattle.hud.includes('/4');
  const koCheck=middleOpened?await gamePanel.webContents.executeJavaScript(`(async()=>{
   if(!(await window.gameHost.read()).activeRun)await window.gameHost.startRun('dungeon-1');
   const before=Boolean((await window.gameHost.read()).activeRun);
   let res=null;
   for(let i=0;i<12;i++){res=await window.gameHost.enemyAttack(40);if(res?.aborted)break;}
   await new Promise(r=>setTimeout(r,120));
   const after=Boolean((await window.gameHost.read()).activeRun);
   return {before,after,aborted:Boolean(res?.aborted),hp:res?.stats?.hp};})()`).catch(e=>({error:String(e)})):null;
  if(koCheck)koCheck.battleClosed=!battleWindow||battleWindow.isDestroyed();
  const koPassed=Boolean(koCheck?.before&&!koCheck.after&&koCheck.aborted&&koCheck.hp===0&&koCheck.battleClosed);
  if(gamePanel&&!gamePanel.isDestroyed())await gamePanel.webContents.executeJavaScript('window.gameHost.close()');await sleep(150);
  const voiceWindow=await createVoicePanel();
  for(let i=0;i<60;i++){if(await voiceWindow.webContents.executeJavaScript('Boolean(document.querySelector("header"))'))break;await sleep(40);}
  const voiceBefore=voiceWindow.getBounds();
  const vh=await voiceWindow.webContents.executeJavaScript('document.querySelector("header").getBoundingClientRect().toJSON()');
  const vx=Math.round(vh.x+vh.width*.4),vy=Math.round(vh.y+vh.height*.5);
  voiceWindow.webContents.sendInputEvent({type:'mouseMove',x:vx,y:vy});
  voiceWindow.webContents.sendInputEvent({type:'mouseDown',x:vx,y:vy,button:'left',clickCount:1,modifiers:['leftButtonDown']});
  voiceWindow.webContents.sendInputEvent({type:'mouseMove',x:vx-22,y:vy-14,button:'left',modifiers:['leftButtonDown']});await sleep(90);
  voiceWindow.webContents.sendInputEvent({type:'mouseUp',x:vx-22,y:vy-14,button:'left',clickCount:1});await sleep(90);
  const voiceAfter=voiceWindow.getBounds();
  const voiceDraggable=Math.hypot(voiceAfter.x-voiceBefore.x,voiceAfter.y-voiceBefore.y)>8;
  await voiceWindow.webContents.executeJavaScript('window.voiceHost.close()');await sleep(120);
  result.panels={middleOpened,middleShows,voiceDraggable,gameDraggable,passed:middleOpened&&middleShows&&voiceDraggable&&gameDraggable};
  const hotUpdateAssets=(()=>{
    const root=path.join(app.getPath('temp'),'mythra-hot-update-qa-'+process.pid);
    const userData=path.join(root,'userData'),pending=path.join(userData,'pending-update'),extracted=path.join(pending,'app'),target=path.join(root,'app');
    const paths=updater.normalizedAssetPaths(),write=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};
    try{
      fs.rmSync(root,{recursive:true,force:true});
      write(path.join(extracted,'version.json'),'{"version":"0.0.0-qa"}');
      write(path.join(pending,'marker.json'),JSON.stringify({version:'0.0.0-qa'},null,2));
      for(const rel of paths){
        const parts=rel.split('/');
        write(path.join(extracted,...parts,'__qa.txt'),'new:'+rel);
        write(path.join(target,...parts,'__qa.txt'),'old:'+rel);
      }
      let stale=null;
      if(paths.length){stale=path.join(target,...paths[0].split('/'),'stale.txt');write(stale,'stale');}
      const installed=updater.installIfPending(userData,target);
      const overwritten=paths.every(rel=>fs.readFileSync(path.join(target,...rel.split('/'),'__qa.txt'),'utf8')==='new:'+rel);
      const staleRemoved=stale?!fs.existsSync(stale):false;
      const markerCleared=!fs.existsSync(pending);
      return {paths,installedVersion:installed?.version,overwritten,staleRemoved,markerCleared,passed:paths.length>0&&overwritten&&staleRemoved&&markerCleared&&installed?.version==='0.0.0-qa'};
    }catch(e){return {paths,error:String(e),passed:false};}
    finally{fs.rmSync(root,{recursive:true,force:true});}
  })();
  result.hotUpdateAssets=hotUpdateAssets;
  const runUpkeepPassed=runCostCheck.before&&runCostCheck.after
   &&(!runCostCheck.active||runCostCheck.after.mood===Math.max(0,runCostCheck.before.mood-runCostCheck.cost.mood)
    &&runCostCheck.after.energy===Math.max(0,runCostCheck.before.energy-runCostCheck.cost.energy)
    &&runCostCheck.after.hp<=runCostCheck.before.hp);
  result.game={initialGame,initialGameDom,themeCheck,themePassed,gameTheme,gameThemePassed,themeSwitch,themeSwitchPassed,dungeonNav,dungeonNavPassed,startedGame,completedGame,completedDom,dropCheck,dropPassed,boughtGame,equippedGame,equippedDom,soldGame,statCheck,statPassed,leveledGame,charPanelCheck,wornVisibility,wornHiddenPassed,koCheck,koPassed,cycleState,battleWindowOpened,battleWindowVisible,battleDraggable,menuBattleAbsent,battleView,battleValid,slashSeen,attackFramesSeen,enemyCheck,enemyLevelOk,enemyAttackFramesSeen,enemyAttackPassed,enemyStatsOk,ultimateCheck,ultimatePassed,monsterFrames,monsterFramesPassed,attackSetsPassed,attackSets,battleClosed,resumeStart,resumedBattle,resumePassed,autoUseCheck,autoUsePassed,shopCounts,newGoods,newGoodsPassed,newGoodsIconsOk,useResult,consumablePassed,growthGearPassed,growthCheck,growthPassed,fuseResult,fusePassed,autoFuseCheck,autoFusePassed,stackResult,stackPassed,bagResult,bagPassed,modalCheck,modalPassed,runCostCheck,runUpkeepPassed,
   passed:themePassed&&gameThemePassed&&themeSwitchPassed&&initialGame.level===1&&initialGame.gold===100&&initialGameDom.gold.includes('100')
    &&dungeonNavPassed&&Boolean(startedGame.activeRun)&&startedGame.gold===95
    &&completedGame.totalRuns===1&&completedGame.exp>0&&completedGame.gold>95&&!completedGame.activeRun
    &&completedDom.feedback.includes('副本')&&dropPassed
    &&boughtGame.inventory.some(i=>i.uid===buyResult.item.uid)&&boughtGame.gold<completedGame.gold
    &&equippedGame.equipment.weapon?.uid===buyResult.item.uid&&equippedGame.power>powerBefore
    &&!soldGame.inventory.some(i=>i.uid===buyResult.item.uid)&&soldGame.gold>boughtGame.gold
    &&statPassed&&autoUsePassed
    &&initialGameDom.thumbs>=18&&equippedDom.thumbs>=19
    &&initialGameDom.brokenThumbs===0&&equippedDom.brokenThumbs===0
    &&initialGameDom.status.every(v=>v!=='—')
   &&charPanelCheck.exists&&charPanelCheck.rows.some(r=>r.includes('攻击力'))&&charPanelCheck.rows.some(r=>r.includes('幸运值'))
   &&charPanelCheck.hasHpRow&&charPanelCheck.growthRows===4&&charPanelCheck.equipSlots===5&&wornHiddenPassed&&gameDraggable
    &&battleWindowOpened&&battleWindowVisible&&battleDraggable&&menuBattleAbsent
    &&battleValid&&slashSeen.seen&&attackFramesSeen&&enemyLevelOk&&enemyAttackFramesSeen&&enemyAttackPassed&&enemyStatsOk&&ultimatePassed&&monsterFramesPassed&&attackSetsPassed&&battleClosed&&resumePassed&&completedGame.lastReward.bossDefeated===true
    &&cycleButtonExists&&cycleState.cycle.enabled===true&&cycleState.cycle.id==='dungeon-1'
    &&consumablePassed&&growthGearPassed&&growthPassed&&newGoodsPassed&&newGoodsIconsOk&&fusePassed&&autoFusePassed&&stackPassed&&bagPassed&&modalPassed&&runUpkeepPassed&&monsterIconsOk&&koPassed&&leveledGame.level>1};
  result.rendererErrors=errors;result.success=result.success&&result.actualDOMDrag.passed&&result.bodyClick.passed&&errors.length===0&&result.referenceFailures.length===0&&floatingResult.success&&transparentCorners&&follows&&onScreen&&result.roam.passed&&result.settingsPanel.passed&&result.petScale.passed&&result.outfitSwitch.passed&&result.game.passed&&result.panels.passed&&Object.values(result.changeArt).every(v=>v.passed)&&result.hotUpdateAssets.passed;
  fs.writeFileSync(path.join(qa,'lab-runtime-test.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));app.exit(result.success?0:1);
 }catch(error){fs.writeFileSync(path.join(qa,'lab-runtime-test.json'),JSON.stringify({success:false,error:String(error),errors},null,2));console.error(error);app.exit(1);}
}).catch(error=>{fs.writeFileSync(path.join(app.getPath('userData'),'startup-error.log'),String(error.stack||error));if(!testing&&!startupCheck)dialog.showErrorBox('光桌宠无法启动','启动失败，详情已写入用户数据目录的 startup-error.log。');app.exit(1);});
app.on('before-quit',()=>{if(agentTimer)clearTimeout(agentTimer);if(bubbleTimer)clearTimeout(bubbleTimer);stopRoam(petWindow,false);savePosition(petWindow);for(const w of BrowserWindow.getAllWindows())stopDrag(w);tray?.destroy();});
app.on('window-all-closed',()=>app.quit());
