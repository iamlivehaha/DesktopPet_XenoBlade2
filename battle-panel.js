'use strict';
const $=id=>document.getElementById(id);
const SLOT_KEYS=['weapon','armor','accessory','ring','bracelet'];
let battle=null,battleFrames=null,battleStartingId=null,appearance={persona:'mythra',outfit:'default'};
const ULT_MAX=100,ULT_PER_HIT=14,ULT_BOSS_BONUS=10;
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MONSTER_ATTACK_STYLE={slime:'crystal-moth',goblin:'magma-beast',imp:'wraith',golem:'magma-beast',puppet:'astral-sentinel',
 'crystal-moth':'crystal-moth','magma-beast':'magma-beast',wraith:'wraith','astral-sentinel':'astral-sentinel',
 'boss-forest':'crystal-moth','boss-crystal':'astral-sentinel','boss-ruins':'magma-beast','boss-abyss':'wraith'};
const monsterStyle=enemy=>MONSTER_ATTACK_STYLE[enemy?.icon]||'crystal-moth';
const personaAsset=a=>String(a||'').replace('/mythra/',`/${battleFrames?.persona||'mythra'}/`);
const otherPersonaAsset=a=>{const p=battleFrames?.persona||'mythra';const other=p==='pyra'?'mythra':'pyra';return String(a||'').replace(new RegExp(`/${p}/`),`/${other}/`);};

function applyAppearance(a){
 appearance={persona:a?.persona==='pyra'?'pyra':'mythra',outfit:a?.outfit==='new'?'new':'default'};
 document.documentElement.dataset.persona=appearance.persona;
 document.documentElement.dataset.outfit=appearance.outfit;
}
function stopBattle(startingId=null){
 if(battle){clearTimeout(battle.timer);clearTimeout(battle.encounter);clearInterval(battle.progressTimer);battle=null;}
 battleStartingId=startingId;
 $('battle-stage').hidden=true;$('battle-enemy').hidden=true;
 $('battle-actor').classList.remove('slashing','hurt');$('enemy-body').classList.remove('counter');$('battle-stage').classList.remove('slashing','ultimate','fused');
 $('battle-ally').hidden=true;$('battle-ally').classList.remove('slashing');$('ult-bar').hidden=true;
}
function showDamage(value,ult=false){const el=$('battle-damage');el.textContent='-'+value;el.classList.remove('show','ult');if(ult)el.classList.add('ult');void el.offsetWidth;el.classList.add('show');}
function showHeroDamage(value){const el=$('hero-damage');if(!el)return;el.textContent='-'+value;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');}
function enemyCounter(enemy){
 if(!battle||battle.mode!=='slash'||enemy.hp<=0)return;
 const body=$('enemy-body'),actor=$('battle-actor'),img=$('enemy-img');
 const baseSrc=img.getAttribute('src')||`assets/monster-icons/${enemy.icon||'slime'}.png`;
 const attack=battleFrames?.monsters?.[monsterStyle(enemy)]||null;
 const frames=attack?.frames||[];
 const damage=Math.max(1,Math.round((enemy.atk||6)*(0.7+Math.random()*0.6)));
 let index=0,struck=false,aborted=false;
 body.classList.remove('counter');actor.classList.remove('hurt');void body.offsetWidth;
 body.classList.add('counter');actor.classList.add('hurt');
 const strike=()=>{
  if(struck)return;struck=true;
  window.__battleQA=window.__battleQA||{};window.__battleQA.counterCount=(window.__battleQA.counterCount||0)+1;window.__battleQA.lastHeroDamage=damage;
  window.gameHost.enemyAttack(damage).then(res=>{
   showHeroDamage(res?.damage||damage);
   if(res?.aborted){aborted=true;stopBattle();}
  }).catch(()=>{});
 };
 const finish=()=>{
  img.src=baseSrc;body.classList.remove('counter');actor.classList.remove('hurt');
  if(!battle||battle.mode!=='slash'||enemy.hp<=0||aborted)return;
  battle.timer=setTimeout(()=>{if(battle&&battle.mode==='slash'&&enemy.hp>0)slashOnce(enemy);},280);
 };
 const step=()=>{
  if(!battle||battle.mode!=='slash'||enemy.hp<=0){finish();return;}
  if(index>=frames.length){strike();battle.timer=setTimeout(finish,90);return;}
  const frame=frames[index];
  if(frame?.asset){
   img.src=frame.asset;
   window.__battleQA=window.__battleQA||{};window.__battleQA.enemyAttackFrames=(window.__battleQA.enemyAttackFrames||0)+1;
  }
  if(index===attack.hitAt)strike();
  index++;battle.timer=setTimeout(step,frame?.ms||110);
 };
 if(frames.length)battle.timer=setTimeout(step,60);
 else battle.timer=setTimeout(()=>{strike();battle.timer=setTimeout(finish,180);},260);
}
function updateUlt(){
 if(!battle)return;
 const charge=Math.min(ULT_MAX,battle.charge||0);
 $('ult-fill').style.width=(charge/ULT_MAX*100)+'%';
 const ready=charge>=ULT_MAX&&!battle.ultimate;
 $('ult-btn').disabled=!ready;$('ult-btn').textContent=ready?'双人合击！':'蓄力中';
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
 actor.classList.remove('slashing');stage.classList.remove('slashing');void actor.offsetWidth;
 actor.classList.add('slashing');stage.classList.add('slashing');
 let index=0;const hitAt=attack?.hitAt??Math.floor(frames.length*0.5);
 const step=()=>{
  if(!battle||battle.mode!=='slash'||index>=frames.length){
   actor.classList.remove('slashing');stage.classList.remove('slashing');
   if(battle&&battle.mode==='slash'){
    battle.slashIndex++;
    if(enemy.hp<=0)killEnemy(enemy);
    else if(battle.slashIndex%2===0)battle.timer=setTimeout(()=>enemyCounter(enemy),220);
    else battle.timer=setTimeout(()=>slashOnce(enemy),160);
   }
   return;
  }
  const f=frames[index];
  $('battle-actor-img').src=personaAsset(f.asset);
  if(index===hitAt){
   const damage=Math.max(1,Math.round(battle.atk*(0.8+Math.random()*0.5)));
   window.__battleQA=window.__battleQA||{};window.__battleQA.lastSlashDamage=damage;
   enemy.hp=Math.max(0,enemy.hp-damage);updateHp(enemy);showDamage(damage);
   const body=$('enemy-body');body.classList.add('hit');setTimeout(()=>body.classList.remove('hit'),140);
   battle.charge=Math.min(ULT_MAX,(battle.charge||0)+ULT_PER_HIT+(enemy.isBoss?ULT_BOSS_BONUS:0));updateUlt();
  }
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
 const dungeon=battle.dungeons?.find(d=>d.id===battle.id);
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
 battleStartingId=id;stopBattle(id);
 if(!battleFrames)battleFrames=await window.gameHost.getBattleFrames().catch(()=>null);
 if(!battleFrames){battleStartingId=null;return;}
 battle={...config,id:dungeonId(game),dungeons:game.dungeons||[],mode:'run',frame:0,slashIndex:0,charge:0,ultimate:false,autoUlt:false,currentEnemy:null,
  start:Date.now(),end:game.activeRun.endsAt,timer:null,encounter:null,progressTimer:null};
 $('battle-stage').hidden=false;$('battle-enemy').hidden=true;$('battle-ally').hidden=true;
 $('battle-stage').classList.remove('ultimate','fused');$('ult-bar').hidden=false;updateUlt();
 $('battle-title').textContent=`${(game.dungeons||[]).find(d=>d.id===id)?.name||'副本'} 战斗中`;
 $('battle-hud-text').textContent=`${(game.dungeons||[]).find(d=>d.id===id)?.name||'副本'} · 0/${config.enemies.length}`;
 runFrames();scheduleEncounter(1200);
 battle.progressTimer=setInterval(()=>{
  if(!battle)return;
  const total=Math.max(1,battle.end-battle.start);
  $('battle-progress').style.width=Math.min(100,Math.max(0,(Date.now()-battle.start)/total*100))+'%';
 },120);
}
function dungeonId(game){return game.activeRun?.id||null;}
function castUltimate(){
 if(!battle||battle.mode!=='slash'||battle.charge<ULT_MAX||battle.ultimate)return;
 const enemy=battle.currentEnemy||battle.enemies?.[battle.index];
 if(!enemy)return;
 battle.ultimate=true;battle.autoUlt=true;battle.charge=0;updateUlt();
 battle.mode='ultimate';clearTimeout(battle.timer);clearTimeout(battle.encounter);
 const ult=battleFrames?.ultimate,fused=Boolean(ult?.frames?.length);
 const frames=fused?ult.frames:(battleFrames?.slash||[]);
 const actor=$('battle-actor'),ally=$('battle-ally'),stage=$('battle-stage');
 const allyFrames=(()=>{const a=battleFrames?.attacks?.slash1||battleFrames?.attacks?.[Object.keys(battleFrames?.attacks||{})[0]];return (a?.frames||battleFrames?.slash||[]).map(f=>otherPersonaAsset(f.asset));})();
 ally.hidden=false;if(allyFrames.length)$('battle-ally-img').src=allyFrames[0];
 actor.classList.remove('slashing');ally.classList.remove('slashing');stage.classList.remove('slashing','ultimate','fused');void actor.offsetWidth;
 actor.classList.add('slashing');ally.classList.add('slashing');stage.classList.add('slashing','ultimate');if(fused)stage.classList.add('fused');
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
   window.__battleQA=window.__battleQA||{};window.__battleQA.lastUltDamage=damage;
   enemy.hp=Math.max(0,enemy.hp-damage);updateHp(enemy);showDamage(damage,true);
   const body=$('enemy-body');body.classList.add('hit');setTimeout(()=>body.classList.remove('hit'),220);
  }
  index++;battle.timer=setTimeout(step,f.ms||110);
 };
 step();
}
$('ult-btn')?.addEventListener('click',()=>castUltimate());
$('battle-minimize')?.addEventListener('click',()=>window.gameHost.battleMinimize());
// 拖动
let drag=false;
$('battle-drag').addEventListener('mousedown',e=>{if(e.button!==0)return;drag=true;window.gameHost.battleDragStart(e.clientX,e.clientY);e.preventDefault();});
window.addEventListener('mousemove',e=>{if(drag)window.gameHost.battleDragMove(e.clientX,e.clientY);});
window.addEventListener('mouseup',()=>{if(drag){drag=false;window.gameHost.battleDragEnd();}});
window.gameHost.onBattleStart?.(state=>{stopBattle();startBattle(state).catch(()=>{});});
window.gameHost.onBattleEnd?.(()=>stopBattle());
window.gameHost.getAppearance().then(applyAppearance).catch(()=>{});
window.gameHost.onEvent?.(value=>{
 if(value?.type==='persona-change'||value?.type==='outfit-change')window.gameHost.getAppearance().then(applyAppearance).catch(()=>{});
});
window.__battleQA=window.__battleQA||{};
window.__battleQA.fillUltimate=()=>{if(battle){battle.charge=ULT_MAX;updateUlt();}};
window.__battleQA.setAppearanceForQA=(persona,outfit)=>applyAppearance({persona,outfit});
window.__battleQA.getState=()=>({active:Boolean(battle),mode:battle?.mode||null,charge:battle?.charge||0,
 enemyName:document.getElementById('enemy-name').textContent,stageVisible:!document.getElementById('battle-stage').hidden,
 allyHidden:document.getElementById('battle-ally').hidden,ultDamage:window.__battleQA.lastUltDamage||0,slashDamage:window.__battleQA.lastSlashDamage||0});
