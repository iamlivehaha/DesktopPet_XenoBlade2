'use strict';
const $=id=>document.getElementById(id);
const SLOT_KEYS=['weapon','armor','accessory','ring','bracelet'];
const GROWTH_KEYS=['hp','atk','def','luck'];
// 已穿戴的装备仍在 inventory 中，但在背包格子与融合材料中应排除
const wornUids=()=>new Set(Object.values(state?.equipment||{}).filter(Boolean).map(e=>e.uid||e));
let state=null,pendingPetState=null,currentTab='dungeons',shopFilter='',shopSort='recommend',shopSlot='',shopRarity='',shopKeyword='',shopOnlyAffordable=false,fusionSelection=[],fusionGroup=null,fuseOpen=false,fuseResult=null,autoFuse=false,autoFuseLog=null,bagPage=0,dungeonPage=null,dungeonCollapsed=false,selectedItem=null,detailOpen=false,busy=false,notice='选择副本开始练级，赚取金币与装备。',timer=null;
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const rarityTag=r=>`<span class="rarity-label r-${escapeHtml(r)}">${escapeHtml(state?.rarities?.[r]?.name||r)}</span>`;
const thumb=it=>{
 const kind=it?.kind||'equipment',slot=it?.slot||'weapon',rarity=it?.rarity||'common';
 const iconSlot=(slot==='ring'||slot==='bracelet')?'accessory':slot;
 const src=it?.icon?`assets/item-icons/${it.icon}.png`:kind==='equipment'?`assets/item-icons/${iconSlot}-${rarity}.png`:`assets/item-icons/${kind}-${rarity}.png`;
 return `<span class="item-thumb r-${escapeHtml(rarity)}${it?'':' empty'}"><img src="${src}" alt=""></span>`;
};
const effectText=eff=>Object.entries(eff||{}).filter(([,v])=>v).map(([k,v])=>`${{satiety:'饱食',mood:'心情',energy:'精力',hp:'血量'}[k]||k} +${v}`).join(' · ');
const statsText=it=>{
 const parts=['atk:'+it.atk,'def:'+it.def,'luck:'+it.luck].filter(x=>!x.endsWith(':0')).map(x=>({atk:'攻击 +',def:'防御 +',luck:'幸运 +'})[x.split(':')[0]]+x.split(':')[1]);
 const g=it.growth;if(g&&state?.growthLabels){const label=state.growthLabels[g.stat]||g.stat;if(g.chance)parts.push(`${label}升级概率 +${Math.round(g.chance*100)}%`);if(g.amount)parts.push(`${label}升级点数 +${g.amount}`);}
 return parts.join(' · ')||'无属性加成';
};
const growthEffectText=g=>{const label=state?.growthLabels?.[g.stat]||g.stat;const p=[];if(g.chance)p.push(`升级触发概率 +${Math.round(g.chance*100)}%`);if(g.amount)p.push(`每次增长点数 +${g.amount}`);return `${label} · ${p.join('、')||'无'}`;};
const fusionFee=tier=>Math.max(10,Math.round(20*Math.pow(1.22,tier)/5)*5);
function setNotice(text){notice=text;$('game-feedback').textContent=text;}
let appearance={persona:'mythra',outfit:'default'};
function applyAppearance(next){
 appearance={persona:next?.persona==='pyra'?'pyra':'mythra',outfit:next?.outfit==='new'?'new':'default'};
 document.documentElement.dataset.persona=appearance.persona;
 document.documentElement.dataset.outfit=appearance.outfit;
}
function refreshAppearance(){
 window.gameHost.getAppearance().then(async a=>{
  const changed=a?.persona!==appearance.persona||a?.outfit!==appearance.outfit;
  applyAppearance(a);
  if(changed){
   battleFrames=await window.gameHost.getBattleFrames().catch(()=>null);
   if(battle&&battleFrames){
    const f=(battleFrames.slash||battleFrames.run||[])[battle.frame%Math.max(1,(battleFrames.slash||battleFrames.run||[]).length)];
    if(f)$('battle-actor-img').src=personaAsset(f.asset);
    $('battle-ally').hidden=true;
   }
  }
  paint();
 }).catch(()=>{});
}
let battle=null,battleFrames=null,battleStartingId=null;
const ULT_MAX=100,ULT_PER_HIT=14,ULT_BOSS_BONUS=10;
const personaAsset=a=>String(a||'').replace('/mythra/',`/${battleFrames?.persona||'mythra'}/`);
// 另一人格的同一资源路径：在 mythra/pyra 目录间切换（保留 outfit-new 前缀）
const otherPersonaAsset=a=>{const p=battleFrames?.persona||'mythra';const other=p==='pyra'?'mythra':'pyra';return String(a||'').replace(new RegExp(`/${p}/`),`/${other}/`);};
function stopBattle(startingId=null){
 if(battle){clearTimeout(battle.timer);clearTimeout(battle.encounter);clearInterval(battle.progressTimer);battle=null;}
 battleStartingId=startingId;
 $('battle-stage').hidden=true;$('battle-enemy').hidden=true;
 $('battle-actor').classList.remove('slashing','hurt');$('enemy-body').classList.remove('counter');$('battle-stage').classList.remove('slashing','ultimate','fused');
 $('battle-ally').hidden=true;$('battle-ally').classList.remove('slashing');$('ult-bar').hidden=true;
}
function showDamage(value,ult=false){
 const el=$('battle-damage');el.textContent='-'+value;el.classList.remove('show','ult');if(ult)el.classList.add('ult');void el.offsetWidth;el.classList.add('show');
}
function showHeroDamage(value){
 const el=$('hero-damage');if(!el)return;
 el.textContent='-'+value;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');
}
function enemyCounter(enemy){
 if(!battle||battle.mode!=='slash'||enemy.hp<=0)return;
 const body=$('enemy-body'),actor=$('battle-actor');
 body.classList.remove('counter');void body.offsetWidth;body.classList.add('counter');
 actor.classList.remove('hurt');void actor.offsetWidth;actor.classList.add('hurt');
 battle.timer=setTimeout(()=>{
  body.classList.remove('counter');actor.classList.remove('hurt');
  if(!battle||battle.mode!=='slash'||enemy.hp<=0)return;
  const base=enemy.atk||6;
  const damage=Math.max(1,Math.round(base*(0.7+Math.random()*0.6)));
  window.__gamePanelQA=window.__gamePanelQA||{};
  window.__gamePanelQA.counterCount=(window.__gamePanelQA.counterCount||0)+1;
  window.__gamePanelQA.lastHeroDamage=damage;
  window.gameHost.enemyAttack(damage).then(res=>{
   showHeroDamage(res?.damage||damage);
   if(res?.aborted){stopBattle();setNotice('血量耗尽，已退出副本。');return;}
   battle.timer=setTimeout(()=>{if(battle&&battle.mode==='slash'&&enemy.hp>0)slashOnce(enemy);},420);
  }).catch(()=>{});
 },260);
}
function updateUlt(){
 if(!battle)return;
 const charge=Math.min(ULT_MAX,battle.charge||0);
 $('ult-fill').style.width=(charge/ULT_MAX*100)+'%';
 const ready=charge>=ULT_MAX&&!battle.ultimate;
 $('ult-btn').disabled=!ready;
 $('ult-btn').textContent=ready?'双人合击！':'蓄力中';
 // 条满自动播放双人合击（仅在普通斩击阶段触发，避免重入）
 if(ready&&battle.mode==='slash'&&!battle.autoUlt){battle.autoUlt=true;castUltimate();}
}
function updateHp(enemy){$('enemy-hp-bar').style.width=Math.max(0,enemy.hp/enemy.maxHp*100)+'%';}
function runFrames(){
 if(!battle||battle.mode!=='run')return;
 const frames=battleFrames?.run||[],f=frames[battle.frame++%frames.length];
 if(f)$('battle-actor-img').src=personaAsset(f.asset);
 if(f)battle.timer=setTimeout(runFrames,f.ms);
}
function slashOnce(enemy){
 if(!battle||battle.mode!=='slash')return;
 const attacks=battleFrames?.attacks||{},names=Object.keys(attacks);
 const attack=names.length?attacks[names[battle.slashIndex%names.length]]:null;
 const frames=attack?.frames||battleFrames?.slash||[];
 if(!frames.length){battle.mode='run';runFrames();scheduleEncounter(1200);return;}
 const actor=$('battle-actor'),stage=$('battle-stage');
 actor.classList.remove('slashing');stage.classList.remove('slashing');
 void actor.offsetWidth;
 actor.classList.add('slashing');stage.classList.add('slashing');
 let index=0;
 const hitAt=attack?.hitAt??Math.floor(frames.length*0.5);
 const step=()=>{
  if(!battle||battle.mode!=='slash'||index>=frames.length){
   actor.classList.remove('slashing');stage.classList.remove('slashing');
   if(battle&&battle.mode==='slash'){
    battle.slashIndex++;
    if(enemy.hp<=0)killEnemy(enemy);
    else if(battle.slashIndex%2===0)battle.timer=setTimeout(()=>enemyCounter(enemy),220);
    else{battle.timer=setTimeout(()=>slashOnce(enemy),160);}
   }
   return;
  }
  const f=frames[index];
  $('battle-actor-img').src=personaAsset(f.asset);
  if(index===hitAt){
   const damage=Math.max(1,Math.round(battle.atk*(0.8+Math.random()*0.5)));
   window.__gamePanelQA=window.__gamePanelQA||{};window.__gamePanelQA.lastSlashDamage=damage;
   enemy.hp=Math.max(0,enemy.hp-damage);updateHp(enemy);showDamage(damage);
   const body=$('enemy-body');body.classList.add('hit');setTimeout(()=>body.classList.remove('hit'),140);
   battle.charge=Math.min(ULT_MAX,(battle.charge||0)+ULT_PER_HIT+(enemy.isBoss?ULT_BOSS_BONUS:0));updateUlt();
  }
  // 满条可能已在 updateUlt 中切入大招，交出控制权，避免覆盖大招定时器
  if(!battle||battle.mode!=='slash')return;
  index++;battle.timer=setTimeout(step,f.ms);
 };
 step();
}
function killEnemy(enemy){
 if(!battle)return;
 const boss=Boolean(enemy.isBoss);battle.index++;
 $('battle-actor').classList.remove('slashing','hurt');$('enemy-body').classList.remove('counter');$('battle-stage').classList.remove('slashing','ultimate','fused');$('battle-ally').hidden=true;
 $('battle-enemy').hidden=true;
 if(boss)window.gameHost.reportBossDefeated().catch(()=>{});
 const dungeon=state?.dungeons?.find(d=>d.id===battle.id);
 $('battle-hud-text').textContent=`${dungeon?.name||'副本'} · ${battle.index}/${battle.enemies.length}`;
 battle.mode='run';runFrames();scheduleEncounter(1500);
}
function scheduleEncounter(ms){
 if(!battle)return;
 battle.encounter=setTimeout(()=>{
  if(!battle)return;
  if(battle.index>=battle.enemies.length){scheduleEncounter(1600);return;}
  const enemy=battle.enemies[battle.index];
  $('battle-enemy').hidden=false;
  $('enemy-body').classList.toggle('boss',Boolean(enemy.isBoss));
  $('enemy-name').textContent=`Lv.${enemy.level||1} ${enemy.name}`+(enemy.isBoss?' · BOSS':'');
  $('enemy-img').src=`assets/monster-icons/${enemy.icon||'slime'}.png`;
  updateHp(enemy);battle.currentEnemy=enemy;battle.mode='slash';slashOnce(enemy);
 },ms);
}
async function startBattle(game){
 const id=game.activeRun?.id,config=game.activeRun?.battle;
 if(!config||battleStartingId===id)return;
 battleStartingId=id;
 stopBattle(id);
 if(!battleFrames)battleFrames=await window.gameHost.getBattleFrames().catch(()=>null);
 if(!battleFrames){battleStartingId=null;return;}
 battle={...config,id:game.activeRun.id,mode:'run',frame:0,slashIndex:0,charge:0,ultimate:false,autoUlt:false,currentEnemy:null,
  start:Date.now(),end:game.activeRun.endsAt,timer:null,encounter:null,progressTimer:null};
 $('battle-stage').hidden=false;$('battle-enemy').hidden=true;$('battle-ally').hidden=true;
 $('battle-stage').classList.remove('ultimate','fused');$('ult-bar').hidden=false;updateUlt();
 const dungeon=state?.dungeons?.find(d=>d.id===battle.id);
 $('battle-hud-text').textContent=`${dungeon?.name||'副本'} · 0/${config.enemies.length}`;
 runFrames();scheduleEncounter(1200);
 battle.progressTimer=setInterval(()=>{
  if(!battle)return;
  const total=Math.max(1,battle.end-battle.start);
  $('battle-progress').style.width=Math.min(100,Math.max(0,(Date.now()-battle.start)/total*100))+'%';
 },120);
}
function castUltimate(){
 if(!battle||battle.mode!=='slash'||battle.charge<ULT_MAX||battle.ultimate)return;
 const enemy=battle.currentEnemy||battle.enemies?.[battle.index];
 if(!enemy)return;
 battle.ultimate=true;battle.autoUlt=true;battle.charge=0;updateUlt();
 battle.mode='ultimate';clearTimeout(battle.timer);clearTimeout(battle.encounter);
 // 双人合击：主角保留 ult-slash 合体帧，伙伴显示另一人格的攻击帧同屏协同
 const ult=battleFrames?.ultimate,fused=Boolean(ult?.frames?.length);
 const frames=fused?ult.frames:(battleFrames?.slash||[]);
 const actor=$('battle-actor'),ally=$('battle-ally'),stage=$('battle-stage');
 const allyFrames=(()=>{const a=battleFrames?.attacks?.slash1||battleFrames?.attacks?.[Object.keys(battleFrames?.attacks||{})[0]];return (a?.frames||battleFrames?.slash||[]).map(f=>otherPersonaAsset(f.asset));})();
 ally.hidden=false;
 if(allyFrames.length)$('battle-ally-img').src=allyFrames[0];
 actor.classList.remove('slashing');ally.classList.remove('slashing');stage.classList.remove('slashing','ultimate','fused');
 void actor.offsetWidth;
 actor.classList.add('slashing');ally.classList.add('slashing');stage.classList.add('slashing','ultimate');
 if(fused)stage.classList.add('fused');
 let index=0;const hitAt=ult?.hitAt??Math.floor(Math.max(1,frames.length)*0.5);
 const step=()=>{
  if(!battle||battle.mode!=='ultimate'||index>=frames.length){
   actor.classList.remove('slashing');ally.classList.remove('slashing');stage.classList.remove('slashing','ultimate','fused');ally.hidden=true;
   if(battle&&battle.mode==='ultimate'){
    battle.ultimate=false;battle.mode='run';battle.autoUlt=false;
    if(enemy.hp<=0)killEnemy(enemy);else battle.timer=setTimeout(()=>slashOnce(enemy),220);
   }
   return;
  }
  const f=frames[index]||{asset:'assets/transition/ult-slash-0.png',ms:110};
  $('battle-actor-img').src=fused?f.asset:personaAsset(f.asset);
  if(allyFrames.length)$('battle-ally-img').src=allyFrames[index%allyFrames.length];
  if(index===hitAt){
   const damage=Math.max(1,Math.round(battle.atk*(8+Math.random()*3)));
   window.__gamePanelQA=window.__gamePanelQA||{};window.__gamePanelQA.lastUltDamage=damage;
   enemy.hp=Math.max(0,enemy.hp-damage);updateHp(enemy);showDamage(damage,true);
   const body=$('enemy-body');body.classList.add('hit');setTimeout(()=>body.classList.remove('hit'),220);
  }
  index++;battle.timer=setTimeout(step,f.ms||110);
 };
 step();
}
function paintHero(){
 if(!state)return;
 $('hero-name').textContent=`Lv.${state.level}/${state.maxLevel} · ${state.rankName}`;
 $('hero-gold').textContent=`${state.gold} 金`;
 $('exp-bar').style.width=(state.expToNext?Math.min(100,state.exp/state.expToNext*100):100)+'%';
 $('exp-text').textContent=state.expToNext?`${state.exp} / ${state.expToNext} EXP`:'已达等级上限';
 $('power-text').textContent=`战力 ${state.power} · ${state.rank}/20 分段 · 通关 ${state.totalRuns} 次`;
 $('bag-count').textContent=`${state.inventory.length}/${state.maxBag}`;
}
function renderDungeons(){
 const run=state.activeRun;
 const activeHtml=run?`<div class="active-run"><b>正在挑战：${escapeHtml(state.dungeons.find(d=>d.id===run.id)?.name||run.id)}</b><span id="run-countdown">剩余 ${Math.ceil(run.remaining/1000)} 秒</span></div>`:'';
 const cycling=state.cycle?.enabled&&state.cycle?.id;
 const cycleBar=`<div class="cycle-bar"><label><input type="checkbox" id="cycle-toggle" ${cycling?'checked':''}> 循环挑战</label>
  <span>${cycling?`循环中：${escapeHtml(state.dungeons.find(d=>d.id===state.cycle.id)?.name||state.cycle.id)}`:'开启后自动重复当前副本'}</span></div>`;
 const groups=Array.from({length:Math.ceil(state.dungeons.length/4)},(_,i)=>({
  index:i,items:state.dungeons.slice(i*4,i*4+4),min:i*40+1,max:i*40+40,unlocked:state.level>=i*40+1,
 }));
 if(dungeonPage===null)dungeonPage=Math.min(groups.length-1,Math.floor((state.level-1)/40));
 dungeonPage=Math.max(0,Math.min(groups.length-1,dungeonPage||0));
 const group=groups[dungeonPage];
 const tabs=groups.map(g=>`<button class="tier-tab ${g.index===dungeonPage?'active':''} ${g.unlocked?'':'locked'}" data-action="dungeon-page" data-page="${g.index}">${escapeHtml(g.items[0]?.chapterName||`第${g.index+1}章`)}<em>Lv.${g.min}-${g.max}</em></button>`).join('');
 const tierName=group.items[0]?.chapterName||`第${group.index+1}章`;
 const head=`<div class="tier-head"><div><b>${escapeHtml(tierName)}</b><span>Lv.${group.min}-${group.max} · 每 40 级一分水岭 · ${group.items.length} 个副本</span></div>
  <button class="tiny ghost" data-action="dungeon-collapse">${dungeonCollapsed?'展开列表':'收起列表'}</button></div>`;
 const cards=group.items.map(d=>{
  const locked=!d.unlocked,disabled=locked||Boolean(run)||busy||state.gold<d.fee;
  const label=locked?`需要 Lv.${d.minLevel}`:run?'副本进行中':state.gold<d.fee?'金币不足':'开始挑战';
  const foes=(d.enemies||[]).map(e=>escapeHtml(e.name)).join('、');
  return `<div class="card ${d.recommended?'recommended':''}" data-id="${d.id}"><div class="card-head"><b>${escapeHtml(d.name)}</b><em>Lv.${d.minLevel}-${d.maxLevel} · ${Math.round(d.duration/1000)} 秒</em></div>
   <p>${escapeHtml(d.desc)} · 入场 ${d.fee} 金${d.recommended?' · 推荐':''}</p>
   <div class="meta-row"><span>经验 ${d.exp[0]}-${d.exp[1]}</span><span>金币 ${d.gold[0]}-${d.gold[1]}</span><span>掉落率 ${Math.round(d.drop*100)}%</span><span>已通关 ${state.runs[d.id]?.clears||0} 次</span></div>
   ${d.boss||foes?`<div class="dungeon-foes"><span class="foe-boss">首领 ${escapeHtml(d.boss||'未知')}</span>${foes?`<span>出没 ${foes}</span>`:''}</div>`:''}
   <button data-action="start" data-id="${d.id}" ${disabled?'disabled':''}>${label}</button>
   <button class="tiny ghost" data-action="cycle" data-id="${d.id}" ${locked||busy?'disabled':''}>${state.cycle?.id===d.id&&state.cycle?.enabled?'取消循环':'设为循环'}</button></div>`;
 }).join('');
 $('dungeon-cards').innerHTML=activeHtml+cycleBar+`<div class="tier-panel"><div class="tier-tabs">${tabs}</div>${head}${dungeonCollapsed?'':`<div class="dungeon-grid">${cards}</div>`}</div>`;
 const toggle=$('cycle-toggle');
 if(toggle)toggle.addEventListener('change',()=>{
  const id=state.cycle?.enabled?state.cycle.id:state.activeRun?.id||state.dungeons.find(d=>d.unlocked&&state.level<=d.maxLevel)?.id||state.dungeons[0].id;
  run(()=>window.gameHost.setCycle(toggle.checked,id),toggle.checked?'已开启循环挑战':'已关闭循环挑战');
 });
 if(timer)clearInterval(timer);
 if(run)timer=setInterval(()=>{
  const el=$('run-countdown');if(!el){clearInterval(timer);return;}
  const left=Math.max(0,Math.ceil((run.endsAt-Date.now())/1000));
  el.textContent=`剩余 ${left} 秒`;
 },1000);
}
function closeItemModal(){detailOpen=false;selectedItem=null;paint();}
function renderItemModal(sel){
 const root=$('item-modal');if(!root)return;
 if(!detailOpen||!sel||!state){root.hidden=true;root.innerHTML='';return;}
 const consumable=sel.kind&&sel.kind!=='equipment';
 const worn=!consumable&&Object.values(state.equipment).some(e=>e?.uid===sel.uid);
 const meta=consumable
  ? `<span>类别 ${escapeHtml(state.itemKinds[sel.kind]||sel.kind)}</span><span>等级 Lv.${sel.levelReq||1}</span><span>效果 ${escapeHtml(effectText(sel.effect)||'无')}</span>`
  : `<span>部位 ${escapeHtml(state.slots[sel.slot]||'')}</span><span>需要 Lv.${sel.levelReq||1}</span><span>属性 ${escapeHtml(statsText(sel))}</span>${sel.growth?`<span class="growth-tag">成长：${escapeHtml(growthEffectText(sel.growth))}</span>`:''}`;
 const count=(sel.count||1)>1?`<span class="stack-count">持有 ×${sel.count}</span>`:'';
 const actions=[];
 if(consumable)actions.push(`<button data-action="use" data-uid="${sel.uid}">使用 1 个</button>`);
 else actions.push(`<button data-action="${worn?'unequip-slot':'equip'}" data-uid="${sel.uid}" data-slot="${sel.slot}" ${!worn&&state.level<(sel.levelReq||1)?'disabled':''}>${worn?'卸下':'装备'}</button>`);
 const selectable=!consumable&&!worn&&state.fusion?.[sel.rarity];
 if(selectable)actions.push(`<button class="ghost ${fusionSelection.includes(sel.uid)?'active':''}" data-action="fuse-select" data-uid="${sel.uid}">${fusionSelection.includes(sel.uid)?'已选材料':'选为材料'}</button>`);
 actions.push(`<button class="ghost" data-action="sell-one" data-uid="${sel.uid}">出售 1 个</button>`);
 actions.push(`<button class="danger" data-action="sell" data-uid="${sel.uid}">出售全部${(sel.count||1)>1?` ×${sel.count}`:''}</button>`);
 root.innerHTML=`<div class="card item-modal-card">
  <button class="item-modal-close" data-action="modal-close" aria-label="关闭物品详情">×</button>
  <div class="item-modal-head"><span class="item-modal-thumb">${thumb(sel)}</span><div class="item-modal-title"><b class="item-modal-name">${escapeHtml(sel.name)}</b><div>${rarityTag(sel.rarity)}${count}</div></div></div>
  <div class="item-modal-meta">${meta}</div>
  <div class="item-modal-actions">${actions.join('')}</div>
 </div>`;
 root.hidden=false;
}
function renderDropChest(){
 const root=$('drop-chest');if(!root)return;
 const drop=state?.pendingDrop;
 if(!drop){root.hidden=true;root.innerHTML='';return;}
 root.innerHTML=`<button class="drop-chest-btn" data-action="collect-drop" aria-label="拾取掉落宝箱">
  <span class="drop-chest-box" aria-hidden="true"></span>
  <span class="drop-chest-name">${escapeHtml(drop.name)}</span>
  <span>${rarityTag(drop.rarity)}</span><span class="drop-chest-hint">点击拾取</span>
 </button>`;
 root.hidden=false;
}
function fusionGroups(){
 if(!state)return [];
 const map=new Map(),worn=wornUids();
 for(const it of state.inventory||[]){
  if(worn.has(it.uid))continue;
  if(it?.kind!=='equipment'||!state.fusion?.[it.rarity])continue;
  const key=`${it.slot}|${it.tier??0}|${it.rarity}`;
  if(!map.has(key))map.set(key,{key,slot:it.slot,tier:it.tier??0,rarity:it.rarity,rule:state.fusion[it.rarity],fee:fusionFee(it.tier??0),items:[]});
  map.get(key).items.push(it);
 }
 return [...map.values()].filter(g=>g.items.length>=2);
}
// 自动融合：开启后循环选材并执行融合，直到无可融合材料、金币不足或手动关闭
async function autoFuseLoop(){
 if(!autoFuse||busy||!fuseOpen)return;
 const groups=fusionGroups();
 const group=groups.find(g=>state.gold>=g.fee);
 if(!group){
  autoFuseLog={...(autoFuseLog||{ok:0,fail:0,results:[]}),stopped:'无可融合材料或金币不足'};
  autoFuse=false;setNotice('自动融合结束：无可融合材料或金币不足。');paint();return;
 }
 const [a,b]=group.items.slice(0,2);
 await run(()=>window.gameHost.fuse(a.uid,b.uid),res=>{
  autoFuseLog=autoFuseLog||{ok:0,fail:0,results:[]};
  if(res.success)autoFuseLog.ok++;else autoFuseLog.fail++;
  autoFuseLog.results.push(res.item.name);
  fuseResult={success:res.success,item:res.item,fee:res.fee,materials:res.materials,rule:state.fusion?.[res.materials?.[0]?.rarity]};
  fusionSelection=[];fusionGroup=null;
  return `${res.success?'融合成功':'未升阶'}：获得 ${res.item.name}`;
 });
 if(autoFuse&&fuseOpen)autoFuseLoop();
}
function renderFuseModal(){
 const root=$('fuse-modal');if(!root)return;
 if(!fuseOpen||!state){root.hidden=true;root.innerHTML='';return;}
 const groups=fusionGroups();
 const a=state.inventory.find(i=>i.uid===fusionSelection[0]),b=state.inventory.find(i=>i.uid===fusionSelection[1]);
 const compatible=a&&b&&a.kind==='equipment'&&b.kind==='equipment'&&a.slot===b.slot&&(a.tier??0)===(b.tier??0)&&a.rarity===b.rarity;
 const canStart=fusionSelection.length===2&&compatible&&state.gold>=fusionFee(a?.tier??0);
 const groupHtml=groups.length?groups.map(g=>`<div class="fuse-group">
  <div class="fuse-group-head"><b>${escapeHtml(state.slots[g.slot]||g.slot)} · Tier ${g.tier+1} · ${escapeHtml(state.rarities[g.rarity]?.name||g.rarity)}</b>
   <span>成功率 ${Math.round(g.rule.chance*100)}% → ${escapeHtml(state.rarities[g.rule.to]?.name||g.rule.to)} · 费用 ${g.fee} 金${state.gold<g.fee?' · 金币不足':''}</span></div>
  <div class="fuse-options">${g.items.map(it=>`<button class="fuse-option ${fusionSelection.includes(it.uid)?'selected':''}" data-action="fuse-pick" data-uid="${it.uid}">${thumb(it)}<span>${escapeHtml(it.name)}</span><em>${escapeHtml(statsText(it))}</em></button>`).join('')}</div>
 </div>`).join(''):'<div class="empty-bag">没有可融合的装备：需要同部位、同 Tier、同稀有度的两件装备。</div>';
 const canFuse=groups.some(g=>state.gold>=g.fee);
 const autoPanel=autoFuse?`<div class="fuse-autorun"><b>自动融合进行中</b><span>成功 ${autoFuseLog?.ok||0} · 未升阶 ${autoFuseLog?.fail||0}${autoFuseLog?.stopped?` · ${escapeHtml(autoFuseLog.stopped)}`:''}</span><span class="fuse-autorun-list">${(autoFuseLog?.results||[]).slice(-6).map(escapeHtml).join('、')}</span><button class="tiny ghost" data-action="fuse-auto-stop">停止</button></div>`:'';
 root.innerHTML=`<div class="card fuse-dialog">
  <button class="item-modal-close" data-action="fuse-modal-close" aria-label="关闭融合选项">×</button>
  <div class="fuse-dialog-head">装备融合 · 选择两件材料</div>
  <div class="fuse-rule">同部位 · 同 Tier · 同稀有度 · 消耗两件材料并支付手续费</div>
  ${autoPanel||`<div class="fuse-auto"><button class="tiny" data-action="fuse-auto" ${canFuse?'':'disabled'}>自动选择一组材料</button><button class="tiny ghost" data-action="fuse-auto-run" ${canFuse?'':'disabled'}>自动融合</button><span>已选：${a?escapeHtml(a.name):'未选'} + ${b?escapeHtml(b.name):'未选'}</span></div>`}
  <div class="fuse-groups">${groupHtml}</div>
  <div class="fuse-dialog-actions"><button data-action="fuse-start" ${canStart?'':'disabled'}>开始融合</button><button class="ghost" data-action="fuse-clear">清除选择</button></div>
 </div>`;
 root.hidden=false;
}
function renderFuseResultModal(){
 const root=$('fuse-result-modal');if(!root)return;
 const r=fuseResult;
 if(!r){root.hidden=true;root.innerHTML='';return;}
 const rule=r.rule;
 root.innerHTML=`<div class="card fuse-result-dialog">
  <button class="item-modal-close" data-action="fuse-result-close" aria-label="关闭融合结果">×</button>
  <div class="fuse-result-badge ${r.success?'ok':'plain'}">${r.success?'融合成功':'融合未升阶'}</div>
  <div class="fuse-result-item">${thumb(r.item)}<div><b class="fuse-result-name">${escapeHtml(r.item.name)}</b><div>${rarityTag(r.item.rarity)} <span>${escapeHtml(statsText(r.item))}</span></div></div></div>
  <div class="fuse-result-meta">材料：${(r.materials||[]).map(m=>escapeHtml(m.name)).join(' + ')}<br>成功率 ${Math.round((rule?.chance||0)*100)}% → ${escapeHtml(state?.rarities?.[rule?.to]?.name||rule?.to||'—')} · 费用 ${r.fee} 金</div>
  <div class="fuse-result-actions"><button data-action="fuse-result-close">确定</button></div>
 </div>`;
 root.hidden=false;
}
function renderInventory(){
 if(!state)return;
 if(selectedItem&&!state.inventory.some(i=>i.uid===selectedItem)){selectedItem=null;detailOpen=false;}
 const eq=SLOT_KEYS.map(slot=>{
  const it=state.equipment[slot];
  return `<div class="equip-slot">${thumb(it||{kind:'equipment',slot,rarity:'common'})}<span>${escapeHtml(state.slots[slot])}</span><b>${it?escapeHtml(it.name):'未装备'}</b>${it?`<button data-action="unequip" data-slot="${slot}">卸下</button>`:''}</div>`;
 }).join('');
 const bagInfo=state.bag||{pages:3,maxPages:10,perPage:30,cols:5,capacity:90,used:state.inventory.length};
 if(bagPage>=bagInfo.pages)bagPage=0;
 const worn=wornUids(),bagItems=(state.inventory||[]).filter(it=>!worn.has(it.uid));
 const pageItems=bagItems.slice(bagPage*bagInfo.perPage,(bagPage+1)*bagInfo.perPage);
 const cells=[];
 for(let i=0;i<bagInfo.perPage;i++){
  const it=pageItems[i];
  if(!it){cells.push(`<button class="bag-cell empty" data-action="bag-empty" aria-label="空格"></button>`);continue;}
  const consumable=it.kind&&it.kind!=='equipment';
  const count=(it.count||1)>1?`<em class="bag-count">${it.count}</em>`:'';
  cells.push(`<button class="bag-cell r-${escapeHtml(it.rarity)} ${selectedItem===it.uid?'selected':''}" data-action="bag-select" data-uid="${it.uid}" title="${escapeHtml(it.name)}">
   ${thumb(it)}<span class="bag-cell-name">${escapeHtml(it.name)}</span>${count}</button>`);
 }
 const bagGrid=`<div class="bag-grid">${cells.join('')}</div>`;
 const pageBtns=Array.from({length:bagInfo.pages},(_,p)=>`<button class="page-btn ${p===bagPage?'active':''}" data-action="bag-page" data-page="${p}">${p+1}</button>`).join('');
 const expand=bagInfo.pages<bagInfo.maxPages?`<button class="tiny" data-action="bag-expand" ${state.gold<bagInfo.expandCost?'disabled':''}>扩容 +1 页（${bagInfo.expandCost} 金）</button>`:`<span class="bag-max">已达最大 ${bagInfo.maxPages} 页</span>`;
 const wornCount=worn.size;
 const bagBar=`<div class="bag-toolbar"><div class="bag-pages">${pageBtns}</div><div class="bag-expand">${expand}<span>背包 ${bagItems.length}/${bagInfo.capacity}${wornCount?` · 已穿戴 ${wornCount} 件`:''} · 最多 ${bagInfo.maxPages} 页</span></div></div>`;
 const sel=state.inventory.find(i=>i.uid===selectedItem);
 const a=state.inventory.find(i=>fusionSelection[0]===i.uid),b=state.inventory.find(i=>fusionSelection[1]===i.uid);
 const auto=state.autoUse||{enabled:false,thresholds:{mood:35,energy:30,hp:40}};
 const autoPanel=`<div class="auto-panel"><label><input type="checkbox" id="auto-use-toggle" ${auto.enabled?'checked':''}> 副本后自动使用道具</label>
  <span>心情 &lt;${auto.thresholds.mood} · 精力 &lt;${auto.thresholds.energy} · 血量 &lt;${auto.thresholds.hp} 时自动消耗背包补给</span></div>`;
 const fusePanel=`<div class="fuse-panel"><div class="section-title">装备融合 · 同部位同 Tier 同稀有度</div>
  <div class="fuse-status">材料：${a?escapeHtml(a.name):'未选'} + ${b?escapeHtml(b.name):'未选'}</div>
  <div class="fuse-actions"><button class="tiny" data-action="fuse-open">打开融合选项</button><button class="tiny ghost" data-action="fuse-clear">清除选择</button></div></div>`;
 const st=state.stats||{atk:state.atk||0,def:0,luck:0,power:state.power||0};
 const pet=pendingPetState||{};
 const statRow=(label,value,extra='')=>`<div class="stat-row"><span>${label}</span><b>${value}</b>${extra}</div>`;
 const growth=state.growth||{hp:0,atk:0,def:0,luck:0};
 const gb=state.growthBonuses||{};
 const labels=state.growthLabels||{};
 const growthRow=k=>{const g=gb[k]||{chance:0,amount:0};const extra=[g.chance?`概+${Math.round(g.chance*100)}%`:'',g.amount?`点+${g.amount}`:''].filter(Boolean).join(' ');return statRow(`${labels[k]||k}成长`,`+${growth[k]||0}`,extra?`<em class="growth-bonus">${extra}</em>`:'');};
 const charPanel=`<aside class="char-panel">
  <div class="char-head"><span class="char-avatar">${escapeHtml(state.rankName||'Tier 1')}</span><div><b>Lv.${state.level}/${state.maxLevel}</b><small>${SLOT_KEYS.map(s=>escapeHtml(state.slots[s]||'')).join(' · ')}</small></div></div>
  <div class="section-title">基础属性</div>
  ${statRow('生命上限',st.hp??100)}${statRow('攻击力',st.atk)}${statRow('防御力',st.def)}${statRow('幸运值',st.luck)}${statRow('战力',st.power)}
  <div class="section-title">成长属性 · 每次升级有概率增长</div>
  ${GROWTH_KEYS.map(growthRow).join('')}
  <div class="section-title">当前状态</div>
  ${statRow('饱食度',pet.satiety??'—')}${statRow('心情值',pet.mood??'—')}${statRow('精力值',pet.energy??'—')}${statRow('血量',pet.hp??'—')}
  <div class="section-title">装备加成</div>
  ${SLOT_KEYS.map(slot=>{const it=state.equipment[slot];return statRow(state.slots[slot],it?`${it.atk||0}/${it.def||0}/${it.luck||0}`:'—');}).join('')}
 </aside>`;
 const bagContent=`<div class="bag-main"><div class="section-title">当前装备</div><div class="equip-slots">${eq}</div>${autoPanel}${fusePanel}<div class="section-title">背包 · 可堆叠 ${state.maxStack} · 出售回收三成 · 点击格子查看物品详情</div>${bagBar}${bagGrid}</div>`;
 $('tab-inventory').innerHTML=`<div class="inventory-layout">${charPanel}${bagContent}</div>`;
 renderItemModal(sel);
 const toggle=$('auto-use-toggle');if(toggle)toggle.addEventListener('change',()=>run(()=>window.gameHost.setAutoUse(toggle.checked),toggle.checked?'已开启自动使用道具':'已关闭自动使用道具'));
}
const SHOP_SORTS=[['recommend','推荐'],['level','等级需求'],['price-asc','价格↑'],['price-desc','价格↓'],['rarity','稀有度'],['power','战力']];
const shopPower=it=>it.kind==='equipment'?['atk','def','luck'].reduce((n,k)=>n+(Number(it[k])||0),0):Object.values(it.effect||{}).reduce((n,v)=>n+(Number(v)||0),0);
const shopAffordable=it=>state.level>=it.levelReq&&state.gold>=it.price;
const shopRank=r=>['common','uncommon','rare','epic','legendary'].indexOf(r);
function shopCompare(a,b){
 switch(shopSort){
  case 'level':return a.levelReq-b.levelReq||a.price-b.price;
  case 'price-asc':return a.price-b.price||a.levelReq-b.levelReq;
  case 'price-desc':return b.price-a.price||a.levelReq-b.levelReq;
  case 'rarity':return shopRank(b.rarity)-shopRank(a.rarity)||b.price-a.price;
  case 'power':return shopPower(b)-shopPower(a)||a.price-b.price;
  default:return (shopAffordable(b)?1:0)-(shopAffordable(a)?1:0)||a.levelReq-b.levelReq||a.price-b.price;
 }
}
function renderShop(){
 let list=state.shop.filter(it=>!shopFilter||it.kind===shopFilter);
 // 装备二级分类：按部位
 if(shopSlot)list=list.filter(it=>it.kind==='equipment'&&it.slot===shopSlot);
 if(shopRarity)list=list.filter(it=>it.rarity===shopRarity);
 const kw=shopKeyword.trim().toLowerCase();
 if(kw)list=list.filter(it=>it.name.toLowerCase().includes(kw));
 const total=list.length,available=list.filter(shopAffordable).length;
 if(shopOnlyAffordable)list=list.filter(shopAffordable);
 list=list.slice().sort(shopCompare);
 const cards=list.map(it=>{
  const locked=state.level<it.levelReq,poor=state.gold<it.price,consumable=it.kind!=='equipment';
  const badge=locked?'锁定':poor?'买不起':shopAffordable(it)?'可购买':'';
  const meta=consumable?`<span>${escapeHtml(state.itemKinds[it.kind]||it.kind)}</span><span>${escapeHtml(effectText(it.effect))}</span>`:
   `<span>${escapeHtml(state.slots[it.slot]||'')}</span><span>Lv.${it.levelReq}+ · ${escapeHtml(state.rarities?.[it.rarity]?.name||it.rarity)}</span><span>${escapeHtml(statsText(it))}</span>`;
  return `<div class="card with-thumb${locked?' shop-locked':''}">${thumb(it)}<div class="card-body"><div class="card-head"><b>${escapeHtml(it.name)}</b>${it.growth?'<em class="growth-mark">成长</em>':''}${rarityTag(it.rarity)}${badge?`<em class="shop-badge ${locked?'b-lock':poor?'b-poor':'b-ok'}">${badge}</em>`:''}</div>
   <div class="meta-row">${meta}</div>
   <button data-action="buy" data-uid="${it.uid}" ${locked||poor?'disabled':''}>${locked?`需要 Lv.${it.levelReq}`:poor?'金币不足':`购买 ${it.price} 金`}</button>
   ${consumable?`<button class="tiny ghost" data-action="buy-stack" data-uid="${it.uid}" data-amount="10" ${locked?'disabled':''}>买 10</button><button class="tiny ghost" data-action="buy-stack" data-uid="${it.uid}" data-amount="99" ${locked?'disabled':''}>买 99</button>`:''}</div></div>`;
 }).join('');
 const tabs=Object.entries(state.itemKinds).map(([key,name])=>`<button class="shop-tab ${shopFilter===key?'active':''}" data-shop-kind="${key}">${escapeHtml(name)}</button>`).join('');
 const slotTabs=Object.entries(state.slots).map(([key,name])=>`<button class="shop-tab shop-subtab ${shopSlot===key?'active':''}" data-shop-slot="${key}">${escapeHtml(name)}</button>`).join('');
 const rarities=['common','uncommon'].filter(r=>state.rarities?.[r]).map(r=>`<button class="shop-tab shop-subtab ${shopRarity===r?'active':''}" data-shop-rarity="${r}">${escapeHtml(state.rarities[r].name)}</button>`).join('');
 const showSub=!shopFilter||shopFilter==='equipment';
 const sortTabs=SHOP_SORTS.map(([key,name])=>`<button class="shop-sort ${shopSort===key?'active':''}" data-shop-sort="${key}">${escapeHtml(name)}</button>`).join('');
 const subBar=showSub?`<div class="shop-subrow"><span class="shop-sublabel">部位</span><button class="shop-tab shop-subtab ${!shopSlot?'active':''}" data-shop-slot="">全部</button>${slotTabs}<span class="shop-sublabel">品质</span><button class="shop-tab shop-subtab ${!shopRarity?'active':''}" data-shop-rarity="">全部</button>${rarities}</div>`:'';
 $('tab-shop').innerHTML=`<div class="section-title">商店 · 普通/精良可购买 · 稀有及以上仅副本掉落 · 装备出售回收三成</div>
  <div class="shop-tabs"><button class="shop-tab ${!shopFilter?'active':''}" data-shop-kind="">全部</button>${tabs}</div>
  ${subBar}
  <div class="shop-toolbar"><div class="shop-sorts">排序 ${sortTabs}</div>
   <div class="shop-tool-actions"><input class="shop-search" type="search" data-shop-search value="${escapeHtml(shopKeyword)}" placeholder="搜索商品名…">
   <label class="shop-toggle"><input type="checkbox" data-shop-affordable ${shopOnlyAffordable?'checked':''}> 仅看可买</label></div></div>
  <div class="shop-count">共 ${total} 件 · 当前可购买 ${available} 件${list.length!==total?` · 显示 ${list.length} 件`:''}</div>
  ${cards||'<div class="empty-bag">该筛选下暂无商品，试试调整分类或排序。</div>'}`;
}
function paint(){
 if(!state)return;
 paintHero();renderDungeons();renderInventory();renderShop();renderDropChest();renderFuseModal();renderFuseResultModal();$('game-feedback').textContent=notice;
}
async function run(action,message){
 if(busy)return;
 busy=true;paint();
 try{
  const res=await action();
  if(res?.game)state=res.game;
  setNotice(typeof message==='function'?message(res):message);
 }catch(error){setNotice('操作失败：'+(error?.message||String(error)));}
 finally{busy=false;if(state){try{state=await window.gameHost.read();}catch{}}paint();}
}
$('tabs').addEventListener('click',e=>{
 const btn=e.target.closest('button[data-tab]');if(!btn)return;
 currentTab=btn.dataset.tab;
 if(currentTab!=='inventory'){
  if(detailOpen){detailOpen=false;selectedItem=null;renderItemModal(null);}
  if(fuseOpen){autoFuse=false;fuseOpen=false;renderFuseModal();}
  if(fuseResult){fuseResult=null;renderFuseResultModal();}
 }
 for(const b of $('tabs').querySelectorAll('button'))b.classList.toggle('active',b===btn);
 for(const p of document.querySelectorAll('.tab-panel'))p.classList.toggle('active',p.id===`tab-${currentTab}`);
});
function handleGameClick(e){
 const tab=e.target.closest('button[data-shop-kind]');if(tab){shopFilter=tab.dataset.shopKind;shopSlot='';shopRarity='';renderShop();return;}
 const slotTab=e.target.closest('button[data-shop-slot]');if(slotTab){shopSlot=slotTab.dataset.shopSlot;renderShop();return;}
 const rar=e.target.closest('button[data-shop-rarity]');if(rar){shopRarity=rar.dataset.shopRarity;renderShop();return;}
 const sort=e.target.closest('button[data-shop-sort]');if(sort){shopSort=sort.dataset.shopSort;renderShop();return;}
 const b=e.target.closest('button[data-action]');if(!b)return;
 const {action,uid,id,slot}=b.dataset;
 if(action==='modal-close'){closeItemModal();return;}
 if(action==='dungeon-page'){dungeonPage=Number(b.dataset.page)||0;paint();return;}
 if(action==='dungeon-collapse'){dungeonCollapsed=!dungeonCollapsed;paint();return;}
 if(action==='collect-drop')run(()=>window.gameHost.collectDrop(),res=>`拾取成功：${res.item.name} 已放入背包。`);
 if(action==='ultimate'){castUltimate();return;}
 if(action==='fuse-open'){detailOpen=false;selectedItem=null;fuseOpen=true;paint();return;}
 if(action==='fuse-modal-close'){autoFuse=false;fuseOpen=false;paint();return;}
 if(action==='fuse-result-close'){fuseResult=null;paint();return;}
 if(action==='start')run(()=>window.gameHost.startRun(id),res=>{startBattle(res);return '副本开始，奔跑遇敌中…';});
 if(action==='cycle')run(()=>window.gameHost.setCycle(true,id),'已设为循环挑战副本，完成后自动继续。');
 if(action==='buy')run(()=>window.gameHost.buy(uid),res=>`购买成功：${res.item.name} 已放入背包。`);
 if(action==='buy-stack')run(()=>window.gameHost.buyStack(uid,Number(b.dataset.amount)),res=>`批量购买成功：${res.item.name} ×${res.item.count}。`);
 if(action==='sell')run(()=>window.gameHost.sell(uid),res=>`出售成功：+${res.gold} 金。`);
 if(action==='sell-one')run(()=>window.gameHost.sell(uid,1),res=>`出售成功：+${res.gold} 金。`);
 if(action==='use')run(()=>window.gameHost.use(uid),res=>res.say||`已使用${res.item.name}。`);
 if(action==='fuse-select'){
  if(wornUids().has(uid)){setNotice('已穿戴的装备不能作为融合材料，请先卸下。');paint();return;}
  const item=state?.inventory?.find(i=>i.uid===uid),key=item?`${item.slot}|${item.tier??0}|${item.rarity}`:null;
  if(key&&fusionGroup&&fusionGroup!==key){fusionSelection=[uid];fusionGroup=key;}
  else if(fusionSelection.includes(uid))fusionSelection=fusionSelection.filter(x=>x!==uid);
  else fusionSelection=[...fusionSelection,uid].slice(-2);
  if(!fusionSelection.length)fusionGroup=null;else if(!fusionGroup)fusionGroup=key;
  detailOpen=false;selectedItem=null;fuseOpen=true;paint();return;
 }
 if(action==='fuse-pick'){
  if(wornUids().has(uid)){setNotice('已穿戴的装备不能作为融合材料，请先卸下。');paint();return;}
  const item=state?.inventory?.find(i=>i.uid===uid),key=item?`${item.slot}|${item.tier??0}|${item.rarity}`:null;
  if(key&&fusionGroup&&fusionGroup!==key){fusionSelection=[uid];fusionGroup=key;}
  else if(fusionSelection.includes(uid))fusionSelection=fusionSelection.filter(x=>x!==uid);
  else fusionSelection=[...fusionSelection,uid].slice(-2);
  if(!fusionSelection.length)fusionGroup=null;else if(!fusionGroup)fusionGroup=key;
  paint();return;
 }
 if(action==='fuse-auto'){
  const group=fusionGroups().find(g=>state.gold>=g.fee);
  if(group){fusionSelection=group.items.slice(0,2).map(i=>i.uid);fusionGroup=group.key;}
  else setNotice('没有可自动选择的融合材料，或金币不足。');
  paint();return;
 }
 if(action==='fuse-auto-run'){
  if(busy)return;
  autoFuse=true;autoFuseLog={ok:0,fail:0,results:[]};fusionSelection=[];fusionGroup=null;
  setNotice('开始自动融合…');paint();autoFuseLoop();return;
 }
 if(action==='fuse-auto-stop'){
  autoFuse=false;setNotice('已停止自动融合。');paint();return;
 }
 if(action==='fuse-clear'){fusionSelection=[];fusionGroup=null;paint();return;}
 if(action==='bag-empty'){closeItemModal();return;}
 if(action==='bag-select'){selectedItem=uid;detailOpen=true;paint();return;}
 if(action==='bag-page'){bagPage=Number(b.dataset.page)||0;closeItemModal();return;}
 if(action==='bag-expand')run(()=>window.gameHost.expandBag(),'背包扩容成功，新增一页空间。');
 if(action==='fuse'||action==='fuse-start')run(()=>window.gameHost.fuse(fusionSelection[0],fusionSelection[1]),res=>{
  const rule=state.fusion?.[res.materials?.[0]?.rarity];
  fuseResult={success:res.success,item:res.item,fee:res.fee,materials:res.materials,rule};
  fusionSelection=[];fusionGroup=null;
  return `${res.success?'融合成功':'融合未升阶'}：获得 ${res.item.name}${res.success?'':'（保留原稀有度）'}`;
 });
 if(action==='equip')run(()=>window.gameHost.equip(uid),'装备成功，战力已更新。');
 if(action==='unequip')run(()=>window.gameHost.unequip(slot),'已卸下装备。');
 if(action==='unequip-slot')run(()=>window.gameHost.unequip(slot),'已卸下装备。');
}
$('game-main').addEventListener('click',handleGameClick);
$('game-main').addEventListener('change',e=>{
 if(e.target.matches('[data-shop-affordable]')){shopOnlyAffordable=e.target.checked;renderShop();}
});
$('game-main').addEventListener('input',e=>{
 if(e.target.matches('[data-shop-search]')){
  shopKeyword=e.target.value;
  renderShop();
  const box=$('tab-shop').querySelector('[data-shop-search]');
  if(box){box.focus();box.setSelectionRange(shopKeyword.length,shopKeyword.length);}
 }
});
$('drop-chest').addEventListener('click',handleGameClick);
for(const id of ['item-modal','fuse-modal','fuse-result-modal']){
 $(id).addEventListener('click',e=>{
  if(e.target===$(id)){
   if(id==='item-modal')closeItemModal();
   else if(id==='fuse-modal'){autoFuse=false;fuseOpen=false;paint();}
   else {fuseResult=null;paint();}
   return;
  }
  handleGameClick(e);
 });
}
$('close').addEventListener('click',()=>window.gameHost.close());
window.gameHost.onChange(next=>{state=next;const worn=wornUids();fusionSelection=fusionSelection.filter(uid=>state?.inventory?.some(i=>i.uid===uid&&!worn.has(uid))).slice(0,2);if(!fusionSelection.length)fusionGroup=null;if(selectedItem&&!state?.inventory?.some(i=>i.uid===selectedItem)){selectedItem=null;detailOpen=false;}if(next?.activeRun){if(battle?.id!==next.activeRun.id)startBattle(next);}else if(battle||battleStartingId)stopBattle();paint();});
window.gameHost.onEvent(value=>{
 if(value.type==='outfit-change'||value.type==='persona-change')refreshAppearance();
 if(value.type==='game:reward'){stopBattle();setNotice(value.say||'副本结算完成！');}
 if(value.type==='game:level-up')setNotice(value.say||'等级提升了！');
});
function paintStats(st){
 if(!st)return;
 for(const k of ['satiety','mood','energy','hp']){
  const v=Number(st[k])||0,bar=$(`status-${k}`),val=$(`status-${k}-val`);
  if(bar)bar.style.width=v+'%';
  if(val)val.textContent=v;
 }
}
window.gameHost.onPetState(next=>{pendingPetState=next;paintStats(next);if(currentTab==='inventory')renderInventory();});
window.gameHost.getPetState().then(next=>{pendingPetState=next;paintStats(next);if(currentTab==='inventory')renderInventory();}).catch(()=>{});
refreshAppearance();
window.gameHost.read().then(next=>{state=next;if(next?.activeRun)startBattle(next);paint();}).catch(()=>setNotice('读取冒险数据失败，请重新打开。'));
window.__gamePanelQA=Object.assign(window.__gamePanelQA||{},{fillUltimate:()=>{if(battle){battle.charge=ULT_MAX;updateUlt();}},
 setAppearanceForQA:(persona,outfit)=>{applyAppearance({persona,outfit});battleFrames=null;if(battle){const src=$('battle-actor-img').src;paint();return src;}paint();return '';}});
const header=document.querySelector('header');let dragging=false;
header.addEventListener('mousedown',e=>{
 if(e.button!==0||e.target.closest('button'))return;
 dragging=true;window.gameHost.dragStart(e.clientX,e.clientY);e.preventDefault();
});
window.addEventListener('mousemove',e=>{if(dragging)window.gameHost.dragMove(e.clientX,e.clientY);});
window.addEventListener('mouseup',()=>{if(dragging){dragging=false;window.gameHost.dragEnd();}});
