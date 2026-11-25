'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('motionHost',{
 getManifest:()=>ipcRenderer.invoke('motion:manifest'),
 getBattleFrames:()=>ipcRenderer.invoke('game:battle-frames'),
 reportError:message=>ipcRenderer.send('motion:renderer-error',String(message)),
 openFloating:()=>ipcRenderer.invoke('motion:open-floating'),
 openGamePanel:()=>ipcRenderer.invoke('motion:open-game'),
 beginDrag:()=>ipcRenderer.invoke('motion:drag-start'),
 endDrag:()=>ipcRenderer.send('motion:drag-end'),
 popupMenu:()=>ipcRenderer.send('motion:menu'),
 showBubble:(text,ms)=>ipcRenderer.invoke('motion:bubble',text,ms),
 saveAutoIdle:value=>ipcRenderer.send('motion:save-autonomy',Boolean(value)),
 planRoam:()=>ipcRenderer.invoke('motion:roam-plan'),
 startRoam:id=>ipcRenderer.send('motion:roam-start',id),
 stopRoam:id=>ipcRenderer.send('motion:roam-stop',id),
 onMenu:fn=>ipcRenderer.on('motion:menu-event',(_e,value)=>fn(value)),
 onVoice:fn=>ipcRenderer.on('voice:command',(_e,value)=>fn(value)),
 openVoice:()=>ipcRenderer.invoke('voice:open-panel'),
 savePersona:value=>ipcRenderer.invoke('motion:save-persona',value),
 saveOutfit:value=>ipcRenderer.invoke('motion:save-outfit',value),
 getPetState:()=>ipcRenderer.invoke('pet:state'),
 reportAction:action=>ipcRenderer.send('pet:action',action)
});
ipcRenderer.on('bubble:show',(_event,value)=>window.dispatchEvent(new CustomEvent('bubble:show',{detail:value})));
